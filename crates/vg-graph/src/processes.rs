//! Polymorphic dispatch synthesis & entry-point DFS/BFS execution flow (`ExecutionFlow`) discovery.

use crate::clusters::hex_prefix_10;
use petgraph::graph::{DiGraph, NodeIndex};
use petgraph::visit::EdgeRef;
use petgraph::Direction;
use rustc_hash::{FxHashMap, FxHashSet};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use vg_core::{ExecutionFlow, ExecutionStep, RelationEdge, RelationKind, SymbolKind, SymbolNode};

/// Synthesize `Overrides` and polymorphic `Calls` / `StepInFlow` dispatch edges between
/// interfaces/traits/base classes and their concrete implementing/subclass methods.
/// Also handles Go structural interface satisfaction (matching method sets inside the same repo/language).
pub fn synthesize_polymorphic_dispatch(
    graph: &mut DiGraph<SymbolNode, RelationEdge>,
    seen_edges: &mut FxHashSet<(String, String, RelationKind)>,
) {
    // Collect explicit `(sub_type_idx, super_type_idx)` pairs from `Implements` and `Extends`
    let mut hierarchy_pairs: Vec<(NodeIndex, NodeIndex)> = Vec::new();
    for edge in graph.edge_references() {
        if matches!(
            edge.weight().kind,
            RelationKind::Implements | RelationKind::Extends
        ) {
            hierarchy_pairs.push((edge.source(), edge.target()));
        }
    }

    // Map each container `NodeIndex` -> `method_name -> NodeIndex`
    let mut container_methods: FxHashMap<NodeIndex, FxHashMap<String, NodeIndex>> =
        FxHashMap::default();
    for edge in graph.edge_references() {
        if edge.weight().kind == RelationKind::Contains {
            let member_idx = edge.target();
            if graph[member_idx].kind.is_callable() {
                container_methods
                    .entry(edge.source())
                    .or_default()
                    .insert(graph[member_idx].name.clone(), member_idx);
            }
        }
    }

    // Go structural interface satisfaction: if a Go `Struct` implements all callable names of a Go `Interface`
    let go_interfaces: Vec<NodeIndex> = graph
        .node_indices()
        .filter(|&i| {
            graph[i].language == vg_core::LanguageId::Go && graph[i].kind == SymbolKind::Interface
        })
        .collect();
    if !go_interfaces.is_empty() {
        let go_structs: Vec<NodeIndex> = graph
            .node_indices()
            .filter(|&i| {
                graph[i].language == vg_core::LanguageId::Go && graph[i].kind == SymbolKind::Struct
            })
            .collect();
        for iface_idx in go_interfaces {
            let Some(iface_methods) = container_methods.get(&iface_idx) else {
                continue;
            };
            if iface_methods.is_empty() {
                continue;
            }
            for &st_idx in &go_structs {
                if let Some(st_methods) = container_methods.get(&st_idx) {
                    if iface_methods.keys().all(|m| st_methods.contains_key(m)) {
                        hierarchy_pairs.push((st_idx, iface_idx));
                    }
                }
            }
        }
    }

    // Group concrete implementing methods per abstract/base method
    let mut iface_method_impls: FxHashMap<NodeIndex, Vec<NodeIndex>> = FxHashMap::default();
    let mut new_edges: Vec<(NodeIndex, NodeIndex, RelationEdge)> = Vec::new();

    for (sub_idx, sup_idx) in hierarchy_pairs {
        let (Some(sub_methods), Some(sup_methods)) = (
            container_methods.get(&sub_idx),
            container_methods.get(&sup_idx),
        ) else {
            continue;
        };
        for (m_name, &sup_m_idx) in sup_methods {
            if let Some(&sub_m_idx) = sub_methods.get(m_name) {
                if sub_m_idx == sup_m_idx {
                    continue;
                }
                iface_method_impls
                    .entry(sup_m_idx)
                    .or_default()
                    .push(sub_m_idx);

                let sub_id = graph[sub_m_idx].id.clone();
                let sup_id = graph[sup_m_idx].id.clone();
                if seen_edges.insert((sub_id.clone(), sup_id.clone(), RelationKind::Overrides)) {
                    new_edges.push((
                        sub_m_idx,
                        sup_m_idx,
                        RelationEdge {
                            id: Some(RelationEdge::make_id(
                                &sub_id,
                                RelationKind::Overrides,
                                &sup_id,
                            )),
                            source_id: sub_id,
                            target_id: sup_id,
                            kind: RelationKind::Overrides,
                            confidence: 1.0,
                            line: Some(graph[sub_m_idx].start_line),
                            call_site: Some(m_name.clone()),
                        },
                    ));
                }
            }
        }
    }

    // Emit polymorphic dispatch forwarding edges (`Interface::method --Calls--> Impl::method`)
    // so execution flows and downstream/upstream call-graph traversals cross interface boundaries seamlessly!
    for (sup_m_idx, mut impls) in iface_method_impls {
        impls.sort_by_key(|i| i.index());
        impls.dedup();
        let conf = if impls.len() == 1 {
            0.98
        } else {
            (1.0 / impls.len() as f32).clamp(0.45, 0.85)
        };
        let sup_id = graph[sup_m_idx].id.clone();
        let m_name = graph[sup_m_idx].name.clone();

        for impl_idx in impls {
            let impl_id = graph[impl_idx].id.clone();
            if seen_edges.insert((sup_id.clone(), impl_id.clone(), RelationKind::Calls)) {
                new_edges.push((
                    sup_m_idx,
                    impl_idx,
                    RelationEdge {
                        id: Some(RelationEdge::make_id(
                            &sup_id,
                            RelationKind::Calls,
                            &impl_id,
                        )),
                        source_id: sup_id.clone(),
                        target_id: impl_id,
                        kind: RelationKind::Calls,
                        confidence: conf,
                        line: Some(graph[impl_idx].start_line),
                        call_site: Some(format!("dispatch:{m_name}")),
                    },
                ));
            }
        }
    }

    for (s, t, e) in new_edges {
        graph.add_edge(s, t, e);
    }
}

/// Discover ranked entry points (`Route` handlers, CLI `main`, controllers, zero-in-degree APIs),
/// trace bounded DFS execution paths across `Calls`, round-robin deduplicate by terminal sink,
/// emit `StepInFlow` edges, and return `ExecutionFlow`s.
pub fn detect_execution_flows(
    graph: &mut DiGraph<SymbolNode, RelationEdge>,
    seen_edges: &mut FxHashSet<(String, String, RelationKind)>,
) -> Vec<ExecutionFlow> {
    let mut candidates: Vec<(NodeIndex, f32, String, Option<NodeIndex>)> = Vec::new();

    for idx in graph.node_indices() {
        let node = &graph[idx];
        if !node.kind.is_callable() {
            continue;
        }

        let mut route_target: Option<NodeIndex> = None;
        let mut out_calls = 0usize;
        for edge in graph.edges_directed(idx, Direction::Outgoing) {
            match edge.weight().kind {
                RelationKind::Calls => out_calls += 1,
                RelationKind::HandlesRoute => route_target = Some(edge.target()),
                _ => {}
            }
        }

        let in_calls = graph
            .edges_directed(idx, Direction::Incoming)
            .filter(|e| e.weight().kind == RelationKind::Calls)
            .count();

        let has_route = route_target.is_some() || node.metadata.contains_key("route_path");
        if out_calls == 0 && !has_route {
            continue;
        }

        let lname = node.name.to_ascii_lowercase();
        let is_test = is_test_file_or_symbol(&node.file_path, &lname);
        let is_entry_pattern = lname == "main"
            || lname.starts_with("handle")
            || lname.starts_with("serve")
            || lname.starts_with("register")
            || lname.starts_with("mount")
            || lname.starts_with("process")
            || lname.starts_with("execute")
            || lname.starts_with("post_")
            || lname.starts_with("get_")
            || lname.ends_with("controller")
            || lname.ends_with("handler");

        let (entry_kind, mult) = if has_route {
            ("http_route", 3.5_f32)
        } else if lname == "main" {
            ("cli_main", 2.8_f32)
        } else if is_entry_pattern && in_calls == 0 {
            ("handler", 2.1_f32)
        } else if in_calls == 0 && node.is_exported && !is_test {
            ("exported_api", 1.5_f32)
        } else {
            continue;
        };

        let test_penalty = if is_test { 0.25 } else { 1.0 };
        let score = ((out_calls + 1) as f32 / (in_calls + 1) as f32) * mult * test_penalty;
        candidates.push((idx, score, entry_kind.to_string(), route_target));
    }

    candidates.sort_by(|a, b| {
        b.1.partial_cmp(&a.1)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.0.index().cmp(&b.0.index()))
    });
    candidates.truncate(300);

    // Precompute enclosing type name (`Contains` parent) for fast step enrichment
    let mut parent_type_name: FxHashMap<NodeIndex, String> = FxHashMap::default();
    for e in graph.edge_references() {
        if e.weight().kind == RelationKind::Contains && graph[e.source()].kind.is_type_container() {
            parent_type_name.insert(e.target(), graph[e.source()].name.clone());
        }
    }

    // Trace bounded DFS paths from each candidate entry point
    struct RawTrace {
        entry_idx: NodeIndex,
        entry_kind: String,
        route_idx: Option<NodeIndex>,
        path: Vec<(NodeIndex, f32)>,
    }

    let max_depth = 10usize;
    let max_branching = 4usize;
    let mut raw_traces: Vec<RawTrace> = Vec::new();

    for (entry_idx, _, entry_kind, route_idx) in candidates {
        let mut entry_traces: Vec<Vec<(NodeIndex, f32)>> = Vec::new();
        let mut stack: Vec<(NodeIndex, Vec<(NodeIndex, f32)>)> =
            vec![(entry_idx, vec![(entry_idx, 1.0)])];

        while let Some((curr, path)) = stack.pop() {
            if entry_traces.len() >= 8 {
                break;
            }
            let mut callees: Vec<(NodeIndex, f32)> = graph
                .edges_directed(curr, Direction::Outgoing)
                .filter(|e| e.weight().kind == RelationKind::Calls)
                .map(|e| (e.target(), e.weight().confidence))
                .collect();
            callees.sort_by(|a, b| {
                b.1.partial_cmp(&a.1)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| a.0.index().cmp(&b.0.index()))
            });
            callees.dedup_by_key(|(idx, _)| *idx);
            callees.retain(|(nxt, _)| !path.iter().any(|(p, _)| p == nxt));
            callees.truncate(max_branching);

            if callees.is_empty() || path.len() >= max_depth {
                if path.len() >= 3 || entry_kind == "http_route" || (entry_kind == "cli_main" && path.len() >= 2) {
                    entry_traces.push(path);
                }
            } else {
                for (nxt, e_conf) in callees.into_iter().rev() {
                    let prev_conf = path.last().map_or(1.0, |(_, c)| *c);
                    let mut next_path = path.clone();
                    next_path.push((nxt, (prev_conf * e_conf).clamp(0.1, 1.0)));
                    stack.push((nxt, next_path));
                }
            }
        }

        // Keep longest trace per `(entry_idx, terminal_idx)` pair
        let mut best_by_term: BTreeMap<usize, Vec<(NodeIndex, f32)>> = BTreeMap::new();
        for tr in entry_traces {
            let term = tr.last().map_or(entry_idx.index(), |(i, _)| i.index());
            match best_by_term.get(&term) {
                Some(existing) if existing.len() >= tr.len() => {}
                _ => {
                    best_by_term.insert(term, tr);
                }
            }
        }

        for (_, tr) in best_by_term {
            raw_traces.push(RawTrace {
                entry_idx,
                entry_kind: entry_kind.clone(),
                route_idx,
                path: tr,
            });
        }
    }

    // Round-robin selection across distinct terminals (GitNexus R2-3) so diverse domain flows surface
    raw_traces.sort_by(|a, b| {
        let a_is_route = u8::from(a.entry_kind == "http_route");
        let b_is_route = u8::from(b.entry_kind == "http_route");
        b_is_route
            .cmp(&a_is_route)
            .then_with(|| b.path.len().cmp(&a.path.len()))
    });

    let mut by_terminal: BTreeMap<usize, Vec<RawTrace>> = BTreeMap::new();
    for tr in raw_traces {
        let term = tr.path.last().map_or(tr.entry_idx.index(), |(i, _)| i.index());
        by_terminal.entry(term).or_default().push(tr);
    }

    let mut selected: Vec<RawTrace> = Vec::new();
    let max_processes = 250usize;
    let mut round = 0usize;
    loop {
        let mut added_in_round = false;
        for bucket in by_terminal.values() {
            if let Some(item) = bucket.get(round) {
                selected.push(RawTrace {
                    entry_idx: item.entry_idx,
                    entry_kind: item.entry_kind.clone(),
                    route_idx: item.route_idx,
                    path: item.path.clone(),
                });
                added_in_round = true;
                if selected.len() >= max_processes {
                    break;
                }
            }
        }
        if !added_in_round || selected.len() >= max_processes {
            break;
        }
        round += 1;
    }

    // Emit `StepInFlow` edges and build rich `ExecutionFlow` models
    let mut flows: Vec<ExecutionFlow> = Vec::with_capacity(selected.len());
    let mut step_edges: Vec<(NodeIndex, NodeIndex, RelationEdge)> = Vec::new();
    let mut used_proc_ids: FxHashSet<String> = FxHashSet::default();

    for tr in selected {
        let mut steps: Vec<ExecutionStep> = Vec::with_capacity(tr.path.len() + 2);
        let mut edge_ids: Vec<String> = Vec::with_capacity(tr.path.len() + 2);
        let mut cluster_span_set: BTreeSet<String> = BTreeSet::new();
        let mut file_set: BTreeSet<String> = BTreeSet::new();

        if let Some(r_idx) = tr.route_idx {
            let r_node = &graph[r_idx];
            if let Some(cid) = &r_node.cluster_id {
                cluster_span_set.insert(cid.clone());
            }
            file_set.insert(r_node.file_path.clone());
            steps.push(ExecutionStep {
                step_index: 0,
                symbol_id: r_node.id.clone(),
                name: r_node.name.clone(),
                kind: Some(r_node.kind),
                declaring_type: parent_type_name.get(&tr.entry_idx).cloned(),
                relation_from_prev: None,
                qualified_name: r_node.qualified_name.clone(),
                file_path: r_node.file_path.clone(),
                line: r_node.start_line,
                confidence: 1.0,
            });
            // Capture the `HandlesRoute` edge ID (`handler --HandlesRoute--> route`)
            if let Some(hr_edge) = graph
                .edges_directed(tr.entry_idx, Direction::Outgoing)
                .find(|e| e.target() == r_idx && e.weight().kind == RelationKind::HandlesRoute)
            {
                edge_ids.push(hr_edge.weight().stable_id());
            } else {
                edge_ids.push(RelationEdge::make_id(
                    &graph[tr.entry_idx].id,
                    RelationKind::HandlesRoute,
                    &r_node.id,
                ));
            }
        }

        for window in tr.path.windows(2) {
            let (u, _) = window[0];
            let (v, conf) = window[1];
            let u_id = graph[u].id.clone();
            let v_id = graph[v].id.clone();
            if let Some(call_edge) = graph
                .edges_directed(u, Direction::Outgoing)
                .find(|e| e.target() == v && e.weight().kind == RelationKind::Calls)
            {
                edge_ids.push(call_edge.weight().stable_id());
            } else {
                edge_ids.push(RelationEdge::make_id(&u_id, RelationKind::Calls, &v_id));
            }
            if seen_edges.insert((u_id.clone(), v_id.clone(), RelationKind::StepInFlow)) {
                step_edges.push((
                    u,
                    v,
                    RelationEdge {
                        id: Some(RelationEdge::make_id(
                            &u_id,
                            RelationKind::StepInFlow,
                            &v_id,
                        )),
                        source_id: u_id,
                        target_id: v_id,
                        kind: RelationKind::StepInFlow,
                        confidence: conf,
                        line: Some(graph[v].start_line),
                        call_site: None,
                    },
                ));
            }
        }

        for (pos, (node_idx, conf)) in tr.path.iter().enumerate() {
            let n = &graph[*node_idx];
            if let Some(cid) = &n.cluster_id {
                cluster_span_set.insert(cid.clone());
            }
            file_set.insert(n.file_path.clone());
            let rel_from_prev = if pos == 0 {
                tr.route_idx.map(|_| RelationKind::HandlesRoute)
            } else {
                Some(RelationKind::Calls)
            };
            let decl_type = parent_type_name.get(node_idx).cloned().or_else(|| {
                n.qualified_name
                    .rsplit_once('.')
                    .map(|(prefix, _)| prefix.rsplit('.').next().unwrap_or(prefix).to_string())
            });
            steps.push(ExecutionStep {
                step_index: steps.len(),
                symbol_id: n.id.clone(),
                name: n.name.clone(),
                kind: Some(n.kind),
                declaring_type: decl_type,
                relation_from_prev: rel_from_prev,
                qualified_name: n.qualified_name.clone(),
                file_path: n.file_path.clone(),
                line: n.start_line,
                confidence: *conf,
            });
        }

        // Optionally append a terminal `db_model` entity touched by the terminal callable
        if let Some(&(term_idx, term_conf)) = tr.path.last() {
            if let Some(db_edge) = graph.edges_directed(term_idx, Direction::Outgoing).find(|e| {
                matches!(
                    e.weight().kind,
                    RelationKind::Returns
                        | RelationKind::ParameterType
                        | RelationKind::Reads
                        | RelationKind::Writes
                        | RelationKind::Instantiates
                        | RelationKind::TypeOf
                ) && graph[e.target()]
                    .metadata
                    .get("db_model")
                    .is_some_and(|v| v == "true")
            }) {
                let db_node = &graph[db_edge.target()];
                if !steps.iter().any(|s| s.symbol_id == db_node.id) {
                    if let Some(cid) = &db_node.cluster_id {
                        cluster_span_set.insert(cid.clone());
                    }
                    file_set.insert(db_node.file_path.clone());
                    edge_ids.push(db_edge.weight().stable_id());
                    steps.push(ExecutionStep {
                        step_index: steps.len(),
                        symbol_id: db_node.id.clone(),
                        name: db_node.name.clone(),
                        kind: Some(db_node.kind),
                        declaring_type: None,
                        relation_from_prev: Some(db_edge.weight().kind),
                        qualified_name: db_node.qualified_name.clone(),
                        file_path: db_node.file_path.clone(),
                        line: db_node.start_line,
                        confidence: (term_conf * db_edge.weight().confidence).clamp(0.1, 1.0),
                    });
                }
            }
        }

        let entry_node = &graph[tr.entry_idx];
        let term_node = tr
            .path
            .last()
            .map(|(i, _)| &graph[*i])
            .unwrap_or(entry_node);

        let (http_method, route_path) = if let Some(r_idx) = tr.route_idx {
            let r_node = &graph[r_idx];
            let m = r_node
                .metadata
                .get("http_method")
                .cloned()
                .or_else(|| entry_node.metadata.get("http_method").cloned())
                .or_else(|| r_node.name.split_whitespace().next().map(str::to_string));
            let p = r_node
                .metadata
                .get("route_path")
                .cloned()
                .or_else(|| entry_node.metadata.get("route_path").cloned())
                .or_else(|| {
                    r_node
                        .name
                        .split_once(' ')
                        .map(|(_, rest)| rest.trim().to_string())
                });
            (m, p)
        } else {
            (
                entry_node.metadata.get("http_method").cloned(),
                entry_node.metadata.get("route_path").cloned(),
            )
        };

        let domain = infer_flow_domain(
            parent_type_name.get(&tr.entry_idx).map(String::as_str),
            route_path.as_deref(),
            &entry_node.file_path,
        );

        let seed_str = format!("{}->{}", entry_node.id, term_node.id);
        let hash = hex_prefix_10(&Sha256::digest(seed_str.as_bytes()));
        let mut process_id = format!("proc_{hash}");
        if !used_proc_ids.insert(process_id.clone()) {
            process_id = format!("proc_{hash}_{}", flows.len());
            used_proc_ids.insert(process_id.clone());
        }

        let label = if let Some(r_idx) = tr.route_idx {
            let r_node = &graph[r_idx];
            if term_node.id != entry_node.id {
                format!("{} -> {} -> {}", r_node.name, entry_node.name, term_node.name)
            } else {
                format!("{} -> {}", r_node.name, entry_node.name)
            }
        } else if let (Some(ref verb), Some(ref rp)) = (&http_method, &route_path) {
            format!("{verb} {rp} -> {} -> {}", entry_node.name, term_node.name)
        } else if term_node.id != entry_node.id {
            format!("{} -> {}", entry_node.name, term_node.name)
        } else {
            format!("{} flow", entry_node.qualified_name)
        };

        flows.push(ExecutionFlow {
            process_id,
            label,
            entry_point_id: entry_node.id.clone(),
            entry_kind: tr.entry_kind,
            http_method,
            route_path,
            domain,
            edge_ids,
            file_count: file_set.len(),
            steps,
            cluster_span: cluster_span_set.into_iter().collect(),
        });
    }

    for (u, v, edge) in step_edges {
        graph.add_edge(u, v, edge);
    }

    flows
}

fn infer_flow_domain(
    declaring_type: Option<&str>,
    route_path: Option<&str>,
    file_path: &str,
) -> Option<String> {
    if let Some(dt) = declaring_type {
        let stripped = dt
            .trim_end_matches("RestController")
            .trim_end_matches("Controller")
            .trim_end_matches("Resource")
            .trim_end_matches("Endpoint")
            .trim_end_matches("Handler")
            .trim_end_matches("Service")
            .trim_end_matches("Router");
        if !stripped.is_empty() && stripped.len() >= 2 {
            return Some(stripped.to_string());
        }
    }
    if let Some(rp) = route_path {
        for seg in rp.split('/') {
            let s = seg.trim();
            if s.is_empty()
                || s.starts_with('{')
                || s.starts_with(':')
                || matches!(
                    s.to_ascii_lowercase().as_str(),
                    "api" | "v1" | "v2" | "v3" | "rest" | "internal" | "public"
                )
            {
                continue;
            }
            let mut chars = s.chars();
            if let Some(first) = chars.next() {
                return Some(format!("{}{}", first.to_ascii_uppercase(), chars.as_str()));
            }
        }
    }
    let parts: Vec<&str> = file_path.split('/').collect();
    if parts.len() >= 2 {
        let dir = parts[parts.len() - 2];
        if !dir.is_empty() && !matches!(dir, "src" | "main" | "java" | "lib" | "app") {
            let mut chars = dir.chars();
            if let Some(first) = chars.next() {
                return Some(format!("{}{}", first.to_ascii_uppercase(), chars.as_str()));
            }
        }
    }
    None
}

pub fn is_test_file_or_symbol(file_path: &str, lower_name: &str) -> bool {
    let lower_fp = file_path.to_ascii_lowercase();
    lower_name.starts_with("test_")
        || lower_name.ends_with("_test")
        || lower_fp.contains("/test/")
        || lower_fp.contains("/tests/")
        || lower_fp.contains("__tests__")
        || lower_fp.ends_with("_test.rs")
        || lower_fp.ends_with("_test.go")
        || lower_fp.ends_with(".test.ts")
        || lower_fp.ends_with(".spec.ts")
        || lower_fp.ends_with(".test.js")
        || lower_fp.ends_with(".spec.js")
        || lower_fp.ends_with("test.java")
        || lower_fp.ends_with("tests.cs")
        || lower_fp.ends_with("_spec.rb")
        || lower_fp.starts_with("test_")
}
