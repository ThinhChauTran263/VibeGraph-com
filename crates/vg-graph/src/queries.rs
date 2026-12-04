//! Blast-radius impact scoring, 360-degree symbol context, git diff impact, semantic rename planning,
//! and multi-language stacktrace root-cause analysis (`FailurePathReport`).

use crate::processes::is_test_file_or_symbol;
use crate::CodeGraph;
use petgraph::graph::NodeIndex;
use petgraph::visit::EdgeRef;
use petgraph::Direction;
use regex::Regex;
use rustc_hash::FxHashSet;
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::fs;
use std::path::Path;
use std::sync::OnceLock;
use vg_core::{
    ChangeImpactReport, ExecutionFlow, FailurePathReport, ImpactDirection, ImpactProfile,
    ImpactReport, ImpactedSymbol, NodeNeighborsReport, PlannedEdit, RelationEdge, RelationKind,
    RenamePlan, ResolvedFrame, RiskLevel, SymbolConnection, SymbolContext, SymbolKind, SymbolNode,
};

/// Calibrate `RiskLevel` (`LOW | MEDIUM | HIGH | CRITICAL`) and normalized `risk_score` (`0.0..=1.0`)
/// combining direct 1-hop dependents, total blast radius, affected execution flows, and cluster spread.
pub fn score_blast_radius_risk(
    direct_count: usize,
    blast_radius_count: usize,
    affected_processes: usize,
    affected_clusters: usize,
) -> (RiskLevel, f32) {
    if blast_radius_count == 0 {
        return (RiskLevel::Low, 0.0);
    }

    let raw = (direct_count as f32 * 4.5)
        + (blast_radius_count as f32 * 1.25)
        + (affected_processes as f32 * 7.0)
        + (affected_clusters as f32 * 3.5);
    let score = (raw / 100.0).clamp(0.02, 1.0);

    let level = if direct_count >= 25
        || blast_radius_count >= 90
        || affected_processes >= 5
        || (direct_count >= 12 && affected_clusters >= 4)
    {
        RiskLevel::Critical
    } else if direct_count >= 10
        || blast_radius_count >= 30
        || affected_processes >= 3
        || (direct_count >= 6 && affected_clusters >= 3)
    {
        RiskLevel::High
    } else if direct_count >= 3
        || blast_radius_count >= 8
        || affected_processes >= 1 && blast_radius_count >= 3
        || affected_clusters >= 2 && blast_radius_count >= 4
    {
        RiskLevel::Medium
    } else {
        RiskLevel::Low
    };

    (level, score)
}

pub fn compute_impact_impl(
    cg: &CodeGraph,
    target: &str,
    file_path: Option<&str>,
    direction: ImpactDirection,
    max_depth: usize,
    min_confidence: f32,
    profile: ImpactProfile,
) -> ImpactReport {
    let max_depth = max_depth.clamp(1, 32);
    let primary_seeds = cg.resolve_symbols(target, file_path);
    let target_symbols: Vec<SymbolNode> = primary_seeds
        .iter()
        .map(|&i| cg.graph[i].clone())
        .collect();

    // Expand type container seeds (`Class`, `Interface`, `Struct`, `Trait`) to also seed their
    // member callables (`Method`, `Constructor`) — matching GitNexus's OOP/JVM impact rule so
    // `impact("PaymentGateway")` discovers callers of `PaymentGateway.charge`!
    let mut expanded_seeds: Vec<NodeIndex> = primary_seeds.clone();
    let mut visited: FxHashSet<NodeIndex> = primary_seeds.iter().copied().collect();
    let mut affected_edges: Vec<RelationEdge> = Vec::new();
    let mut seen_edge_ids: FxHashSet<String> = FxHashSet::default();

    if profile != ImpactProfile::Structural {
        for &seed in &primary_seeds {
            if cg.graph[seed].kind.is_type_container() {
                for edge in cg.graph.edges_directed(seed, Direction::Outgoing) {
                    if edge.weight().kind == RelationKind::Contains
                        && cg.graph[edge.target()].kind.is_callable()
                        && visited.insert(edge.target())
                    {
                        expanded_seeds.push(edge.target());
                    }
                }
            }
        }
    }

    let mut queue: VecDeque<(NodeIndex, usize, f32, Vec<String>)> = VecDeque::new();
    for &seed in &expanded_seeds {
        queue.push_back((seed, 0, 1.0, vec![cg.graph[seed].qualified_name.clone()]));
    }

    let mut by_depth: BTreeMap<usize, Vec<ImpactedSymbol>> = BTreeMap::new();
    let mut affected_files_set = BTreeSet::new();
    let mut affected_clusters_set = BTreeSet::new();
    let mut impacted_ids = FxHashSet::default();

    while let Some((curr, depth, conf, path)) = queue.pop_front() {
        if depth >= max_depth {
            continue;
        }
        let dirs: &[Direction] = match direction {
            ImpactDirection::Upstream => &[Direction::Incoming],
            ImpactDirection::Downstream => &[Direction::Outgoing],
            ImpactDirection::Both => &[Direction::Incoming, Direction::Outgoing],
        };

        for &dir in dirs {
            for edge in cg.graph.edges_directed(curr, dir) {
                let ew = edge.weight();
                if ew.confidence < min_confidence || !ew.kind.matches_profile(profile) {
                    continue;
                }
                let next = match dir {
                    Direction::Incoming => edge.source(),
                    Direction::Outgoing => edge.target(),
                };
                if cg.graph[next].kind == SymbolKind::File && profile == ImpactProfile::CallGraph {
                    continue;
                }
                let mut e_clone = ew.clone();
                e_clone.ensure_id();
                let eid = e_clone.stable_id();
                if visited.contains(&next) {
                    // Edge connecting two already-impacted/seed nodes — record for blast-radius edge highlighting
                    if seen_edge_ids.insert(eid) {
                        affected_edges.push(e_clone);
                    }
                    continue;
                }
                visited.insert(next);
                if seen_edge_ids.insert(eid) {
                    affected_edges.push(e_clone);
                }

                let next_node = &cg.graph[next];
                let next_depth = depth + 1;
                let next_conf = (conf * ew.confidence).clamp(0.05, 1.0);
                let mut next_path = path.clone();
                next_path.push(next_node.qualified_name.clone());

                affected_files_set.insert(next_node.file_path.clone());
                if let Some(cid) = &next_node.cluster_id {
                    affected_clusters_set.insert(cid.clone());
                }
                impacted_ids.insert(next_node.id.clone());

                by_depth.entry(next_depth).or_default().push(ImpactedSymbol {
                    node: next_node.clone(),
                    depth: next_depth,
                    confidence: next_conf,
                    via_edge: ew.kind,
                    path: next_path.clone(),
                });

                queue.push_back((next, next_depth, next_conf, next_path));
            }
        }
    }

    let seed_ids: FxHashSet<String> = expanded_seeds
        .iter()
        .map(|&i| cg.graph[i].id.clone())
        .collect();
    let affected_processes: Vec<String> = cg
        .processes
        .iter()
        .filter(|p| {
            p.steps
                .iter()
                .any(|st| impacted_ids.contains(&st.symbol_id) || seed_ids.contains(&st.symbol_id))
        })
        .map(|p| p.label.clone())
        .collect();

    let direct_count = by_depth.get(&1).map_or(0, Vec::len);
    let blast_radius_count: usize = by_depth.values().map(Vec::len).sum();
    let (risk_level, risk_score) = score_blast_radius_risk(
        direct_count,
        blast_radius_count,
        affected_processes.len(),
        affected_clusters_set.len(),
    );

    let summary = format!(
        "Target '{}' ({}, profile={}, max_depth={}): {} impacted symbols ({} direct), {} files, {} execution flows, {} clusters -> {} risk (score {:.2})",
        target,
        direction.as_str(),
        profile.as_str(),
        max_depth,
        blast_radius_count,
        direct_count,
        affected_files_set.len(),
        affected_processes.len(),
        affected_clusters_set.len(),
        risk_level,
        risk_score
    );

    ImpactReport {
        repo_id: cg.repo_id.clone(),
        target: target.to_string(),
        target_symbols,
        direction,
        max_depth,
        risk_level,
        risk_score,
        blast_radius_count,
        affected_files: affected_files_set.into_iter().collect(),
        affected_processes,
        affected_clusters: affected_clusters_set.into_iter().collect(),
        affected_edges,
        by_depth,
        summary,
    }
}

pub fn symbol_context_impl(
    cg: &CodeGraph,
    query: &str,
    file_path: Option<&str>,
) -> Option<SymbolContext> {
    let matches = cg.resolve_symbols(query, file_path);
    let idx = *matches.first()?;
    let symbol = cg.graph[idx].clone();

    let mut callers = Vec::new();
    let mut importers = Vec::new();
    let mut incoming = Vec::new();
    let mut seen_in_edges: FxHashSet<(NodeIndex, RelationKind)> = FxHashSet::default();
    let mut seen_callers: FxHashSet<NodeIndex> = FxHashSet::default();
    let mut seen_importers: FxHashSet<NodeIndex> = FxHashSet::default();

    for edge in cg.graph.edges_directed(idx, Direction::Incoming) {
        let src_idx = edge.source();
        let ew = edge.weight();
        if !seen_in_edges.insert((src_idx, ew.kind)) {
            continue;
        }
        let src = &cg.graph[src_idx];
        incoming.push(SymbolConnection {
            other_node: src.clone(),
            relation_kind: ew.kind,
            direction: "incoming".to_string(),
            confidence: ew.confidence,
            line: ew.line,
        });
        match ew.kind {
            RelationKind::Calls | RelationKind::HandlesRoute | RelationKind::Instantiates => {
                if seen_callers.insert(src_idx) {
                    callers.push(src.clone());
                }
            }
            RelationKind::Imports => {
                if seen_importers.insert(src_idx) {
                    importers.push(src.clone());
                }
            }
            _ => {}
        }
    }

    let mut callees = Vec::new();
    let mut type_refs = Vec::new();
    let mut outgoing = Vec::new();
    let mut seen_out_edges: FxHashSet<(NodeIndex, RelationKind)> = FxHashSet::default();
    let mut seen_callees: FxHashSet<NodeIndex> = FxHashSet::default();
    let mut seen_type_refs: FxHashSet<NodeIndex> = FxHashSet::default();

    for edge in cg.graph.edges_directed(idx, Direction::Outgoing) {
        let dst_idx = edge.target();
        let ew = edge.weight();
        if !seen_out_edges.insert((dst_idx, ew.kind)) {
            continue;
        }
        let dst = &cg.graph[dst_idx];
        outgoing.push(SymbolConnection {
            other_node: dst.clone(),
            relation_kind: ew.kind,
            direction: "outgoing".to_string(),
            confidence: ew.confidence,
            line: ew.line,
        });
        match ew.kind {
            RelationKind::Calls | RelationKind::HandlesRoute | RelationKind::Instantiates => {
                if seen_callees.insert(dst_idx) {
                    callees.push(dst.clone());
                }
            }
            RelationKind::Extends
            | RelationKind::Implements
            | RelationKind::Overrides
            | RelationKind::TypeOf
            | RelationKind::Returns
            | RelationKind::ParameterType
            | RelationKind::Injects
            | RelationKind::Throws
            | RelationKind::Catches => {
                if seen_type_refs.insert(dst_idx) {
                    type_refs.push(dst.clone());
                }
            }
            _ => {}
        }
    }

    let cluster = symbol
        .cluster_id
        .as_ref()
        .and_then(|cid| cg.clusters.iter().find(|c| &c.cluster_id == cid))
        .cloned();

    let processes: Vec<ExecutionFlow> = cg
        .processes
        .iter()
        .filter(|p| p.steps.iter().any(|s| s.symbol_id == symbol.id))
        .cloned()
        .collect();

    let source_snippet = cg
        .root_path
        .as_deref()
        .and_then(|root| read_redacted_snippet(root, &symbol.file_path, symbol.start_line, symbol.end_line));
    let source_content = source_snippet.clone();

    Some(SymbolContext {
        symbol,
        callers,
        callees,
        importers,
        type_refs,
        incoming,
        outgoing,
        cluster,
        processes,
        source_snippet,
        source_content,
    })
}

pub fn node_neighbors_impl(
    cg: &CodeGraph,
    query: &str,
    file_path: Option<&str>,
    hops: usize,
) -> Option<NodeNeighborsReport> {
    let matches = cg.resolve_symbols(query, file_path);
    let center_idx = *matches.first()?;
    let center = cg.graph[center_idx].clone();
    let max_hops = hops.clamp(1, 5);

    let mut incoming = Vec::new();
    let mut seen_in: FxHashSet<(NodeIndex, RelationKind)> = FxHashSet::default();
    for e in cg.graph.edges_directed(center_idx, Direction::Incoming) {
        let ew = e.weight();
        if seen_in.insert((e.source(), ew.kind)) {
            incoming.push(SymbolConnection {
                other_node: cg.graph[e.source()].clone(),
                relation_kind: ew.kind,
                direction: "incoming".to_string(),
                confidence: ew.confidence,
                line: ew.line,
            });
        }
    }

    let mut outgoing = Vec::new();
    let mut seen_out: FxHashSet<(NodeIndex, RelationKind)> = FxHashSet::default();
    for e in cg.graph.edges_directed(center_idx, Direction::Outgoing) {
        let ew = e.weight();
        if seen_out.insert((e.target(), ew.kind)) {
            outgoing.push(SymbolConnection {
                other_node: cg.graph[e.target()].clone(),
                relation_kind: ew.kind,
                direction: "outgoing".to_string(),
                confidence: ew.confidence,
                line: ew.line,
            });
        }
    }

    // Bounded N-hop neighborhood BFS (capped at 400 nodes to keep UI responsive on huge hubs)
    let mut visited: FxHashSet<NodeIndex> = FxHashSet::default();
    let mut ordered_nodes: Vec<NodeIndex> = Vec::new();
    let mut q: VecDeque<(NodeIndex, usize)> = VecDeque::new();
    visited.insert(center_idx);
    ordered_nodes.push(center_idx);
    q.push_back((center_idx, 0));

    while let Some((curr, depth)) = q.pop_front() {
        if depth >= max_hops || ordered_nodes.len() >= 400 {
            break;
        }
        for dir in [Direction::Incoming, Direction::Outgoing] {
            for e in cg.graph.edges_directed(curr, dir) {
                let nbr = match dir {
                    Direction::Incoming => e.source(),
                    Direction::Outgoing => e.target(),
                };
                if visited.insert(nbr) {
                    ordered_nodes.push(nbr);
                    if ordered_nodes.len() >= 400 {
                        break;
                    }
                    q.push_back((nbr, depth + 1));
                }
            }
            if ordered_nodes.len() >= 400 {
                break;
            }
        }
    }

    let nodes: Vec<SymbolNode> = ordered_nodes
        .iter()
        .map(|&idx| cg.graph[idx].clone())
        .collect();
    let mut edges: Vec<RelationEdge> = Vec::new();
    for e in cg.graph.edge_references() {
        if visited.contains(&e.source()) && visited.contains(&e.target()) {
            let mut ew = e.weight().clone();
            ew.ensure_id();
            edges.push(ew);
        }
    }

    Some(NodeNeighborsReport {
        repo_id: cg.repo_id.clone(),
        node: center,
        hops: max_hops,
        incoming,
        outgoing,
        nodes,
        edges,
    })
}

fn read_redacted_snippet(
    root: &Path,
    rel_file_path: &str,
    start_line: u32,
    end_line: u32,
) -> Option<String> {
    if rel_file_path.contains("..") {
        return None;
    }
    let full = root.join(rel_file_path);
    let content = fs::read_to_string(full).ok()?;
    let lo = start_line.saturating_sub(1) as usize;
    let hi = (end_line as usize).min(lo + 80);
    let snippet: String = content
        .lines()
        .skip(lo)
        .take(hi.saturating_sub(lo).max(1))
        .map(redact_line_secrets)
        .collect::<Vec<_>>()
        .join("\n");
    if snippet.is_empty() {
        None
    } else {
        Some(snippet)
    }
}

fn redact_line_secrets(line: &str) -> String {
    static QUOTED_SECRET_RE: OnceLock<Regex> = OnceLock::new();
    static UNQUOTED_SECRET_RE: OnceLock<Regex> = OnceLock::new();
    let re_q = QUOTED_SECRET_RE.get_or_init(|| {
        Regex::new(r#"(?i)(api[_-]?key|secret|password|passwd|pwd|token|bearer)\s*[:=]\s*['"][^'"]{6,}['"]"#)
            .expect("valid secret regex")
    });
    let re_u = UNQUOTED_SECRET_RE.get_or_init(|| {
        Regex::new(r#"(?i)\b(api[_-]?key|secret|password|passwd|pwd|access_token|auth_token|private_key)\s*[:=]\s*([^\s'"`,;#]{8,})"#)
            .expect("valid unquoted secret regex")
    });
    let s1 = re_q.replace_all(line, "$1 = \"[REDACTED]\"").into_owned();
    re_u.replace_all(&s1, "$1=[REDACTED]").into_owned()
}

pub fn detect_changes_impact_impl(
    cg: &CodeGraph,
    changed_files: &[String],
    max_depth: usize,
) -> ChangeImpactReport {
    let norm_files: Vec<String> = changed_files
        .iter()
        .map(|f| f.replace('\\', "/").trim_start_matches("./").to_string())
        .collect();

    let mut changed_symbols = Vec::new();
    let mut seed_indices = Vec::new();

    for idx in cg.graph.node_indices() {
        let n = &cg.graph[idx];
        if n.kind == SymbolKind::File {
            continue;
        }
        if norm_files
            .iter()
            .any(|cf| n.file_path == *cf || n.file_path.ends_with(cf))
        {
            changed_symbols.push(n.clone());
            seed_indices.push(idx);
        }
    }

    let mut visited: FxHashSet<NodeIndex> = seed_indices.iter().copied().collect();
    let mut queue: VecDeque<(NodeIndex, usize, f32, Vec<String>)> = VecDeque::new();
    for &s in &seed_indices {
        queue.push_back((s, 0, 1.0, vec![cg.graph[s].qualified_name.clone()]));
    }

    let mut by_depth: BTreeMap<usize, Vec<ImpactedSymbol>> = BTreeMap::new();
    let mut affected_files_set: BTreeSet<String> = norm_files.iter().cloned().collect();
    let mut affected_clusters_set = BTreeSet::new();
    let mut impacted_ids: FxHashSet<String> =
        changed_symbols.iter().map(|s| s.id.clone()).collect();
    let mut affected_tests_set = BTreeSet::new();

    for cs in &changed_symbols {
        if is_test_file_or_symbol(&cs.file_path, &cs.name.to_ascii_lowercase()) {
            affected_tests_set.insert(cs.file_path.clone());
        }
        if let Some(cid) = &cs.cluster_id {
            affected_clusters_set.insert(cid.clone());
        }
    }

    let mut affected_edges: Vec<RelationEdge> = Vec::new();
    let mut seen_edge_ids: FxHashSet<String> = FxHashSet::default();
    let max_depth = max_depth.clamp(1, 32);
    while let Some((curr, depth, conf, path)) = queue.pop_front() {
        if depth >= max_depth {
            continue;
        }
        for edge in cg.graph.edges_directed(curr, Direction::Incoming) {
            let ew = edge.weight();
            if matches!(ew.kind, RelationKind::Defines | RelationKind::Contains) {
                continue;
            }
            let caller = edge.source();
            let mut e_clone = ew.clone();
            e_clone.ensure_id();
            let eid = e_clone.stable_id();
            if visited.contains(&caller) {
                if seen_edge_ids.insert(eid) {
                    affected_edges.push(e_clone);
                }
                continue;
            }
            visited.insert(caller);
            if seen_edge_ids.insert(eid) {
                affected_edges.push(e_clone);
            }
            let cnode = &cg.graph[caller];
            let next_depth = depth + 1;
            let next_conf = (conf * ew.confidence).clamp(0.05, 1.0);
            let mut next_path = path.clone();
            next_path.push(cnode.qualified_name.clone());

            affected_files_set.insert(cnode.file_path.clone());
            if is_test_file_or_symbol(&cnode.file_path, &cnode.name.to_ascii_lowercase()) {
                affected_tests_set.insert(cnode.file_path.clone());
            }
            if let Some(cid) = &cnode.cluster_id {
                affected_clusters_set.insert(cid.clone());
            }
            impacted_ids.insert(cnode.id.clone());

            by_depth.entry(next_depth).or_default().push(ImpactedSymbol {
                node: cnode.clone(),
                depth: next_depth,
                confidence: next_conf,
                via_edge: ew.kind,
                path: next_path.clone(),
            });
            queue.push_back((caller, next_depth, next_conf, next_path));
        }
    }

    // Heuristic test-stem discovery when test files exist in the indexed repo without direct edges
    let changed_stems: FxHashSet<String> = norm_files
        .iter()
        .filter_map(|f| f.rsplit('/').next())
        .map(|b| b.split('.').next().unwrap_or(b).to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    for n in cg.graph.node_weights() {
        if n.kind == SymbolKind::File && is_test_file_or_symbol(&n.file_path, "") {
            let lower_fp = n.file_path.to_ascii_lowercase();
            if changed_stems.iter().any(|stem| lower_fp.contains(stem)) {
                affected_tests_set.insert(n.file_path.clone());
            }
        }
    }

    let affected_processes: Vec<String> = cg
        .processes
        .iter()
        .filter(|p| p.steps.iter().any(|st| impacted_ids.contains(&st.symbol_id)))
        .map(|p| p.label.clone())
        .collect();

    let direct_count = by_depth.get(&1).map_or(0, Vec::len);
    let blast_radius_count: usize = by_depth.values().map(Vec::len).sum();
    let (risk_level, risk_score) = score_blast_radius_risk(
        direct_count + changed_symbols.len() / 3,
        blast_radius_count,
        affected_processes.len(),
        affected_clusters_set.len(),
    );

    let summary = format!(
        "{} changed files ({} modified symbols) impact {} upstream symbols across {} flows -> {} risk",
        norm_files.len(),
        changed_symbols.len(),
        blast_radius_count,
        affected_processes.len(),
        risk_level
    );

    let impact = ImpactReport {
        repo_id: cg.repo_id.clone(),
        target: format!("git_changes({} files)", norm_files.len()),
        target_symbols: changed_symbols.clone(),
        direction: ImpactDirection::Upstream,
        max_depth,
        risk_level,
        risk_score,
        blast_radius_count,
        affected_files: affected_files_set.into_iter().collect(),
        affected_processes,
        affected_clusters: affected_clusters_set.into_iter().collect(),
        affected_edges,
        by_depth,
        summary,
    };

    ChangeImpactReport {
        repo_id: cg.repo_id.clone(),
        changed_files: norm_files,
        changed_symbols,
        impact,
        affected_tests: affected_tests_set.into_iter().collect(),
    }
}

pub fn plan_rename_impl(
    cg: &CodeGraph,
    symbol: &str,
    new_name: &str,
    file_path: Option<&str>,
) -> RenamePlan {
    let matches = cg.resolve_symbols(symbol, file_path);
    let Some(&idx) = matches.first() else {
        return RenamePlan {
            symbol_id: String::new(),
            old_name: symbol.to_string(),
            new_name: new_name.to_string(),
            edits: Vec::new(),
            review_required_count: 0,
        };
    };

    let decl = &cg.graph[idx];
    let old_name = decl.name.clone();
    let has_collision = cg
        .graph
        .node_weights()
        .any(|n| n.file_path == decl.file_path && n.name == new_name);

    let mut edits = Vec::new();
    edits.push(PlannedEdit {
        file_path: decl.file_path.clone(),
        line: decl.start_line,
        column: None,
        old_text: old_name.clone(),
        new_text: new_name.to_string(),
        confidence: 1.0,
        review_required: has_collision,
        reason: if has_collision {
            format!(
                "Declaration of {} '{}' (collision warning: '{}' already exists in {})",
                decl.kind, decl.qualified_name, new_name, decl.file_path
            )
        } else {
            format!("Declaration of {} '{}'", decl.kind, decl.qualified_name)
        },
    });

    // Include overriding / implemented interface peers + incoming call/import/type reference sites
    let mut related_targets = vec![idx];
    for edge in cg.graph.edges_directed(idx, Direction::Outgoing) {
        if edge.weight().kind == RelationKind::Overrides {
            related_targets.push(edge.target());
            let sup = &cg.graph[edge.target()];
            edits.push(PlannedEdit {
                file_path: sup.file_path.clone(),
                line: sup.start_line,
                column: None,
                old_text: sup.name.clone(),
                new_text: new_name.to_string(),
                confidence: 0.95,
                review_required: true,
                reason: format!("Base/interface declaration '{}' overridden by target", sup.qualified_name),
            });
        }
    }

    for &t_idx in &related_targets {
        for edge in cg.graph.edges_directed(t_idx, Direction::Incoming) {
            let ew = edge.weight();
            if matches!(
                ew.kind,
                RelationKind::Defines | RelationKind::Contains | RelationKind::StepInFlow
            ) {
                continue;
            }
            if ew.call_site.as_deref().is_some_and(|cs| cs.starts_with("dispatch:")) {
                continue;
            }
            let caller = &cg.graph[edge.source()];
            if ew.kind == RelationKind::Overrides {
                edits.push(PlannedEdit {
                    file_path: caller.file_path.clone(),
                    line: caller.start_line,
                    column: None,
                    old_text: caller.name.clone(),
                    new_text: new_name.to_string(),
                    confidence: 0.95,
                    review_required: false,
                    reason: format!("Overriding implementation '{}'", caller.qualified_name),
                });
                continue;
            }
            let review_required = ew.confidence < 0.85 || matches.len() > 1 || has_collision;
            edits.push(PlannedEdit {
                file_path: caller.file_path.clone(),
                line: ew.line.unwrap_or(caller.start_line),
                column: None,
                old_text: old_name.clone(),
                new_text: new_name.to_string(),
                confidence: ew.confidence,
                review_required,
                reason: format!("{} reference from '{}'", ew.kind, caller.qualified_name),
            });
        }
    }

    edits.sort_by(|a, b| a.file_path.cmp(&b.file_path).then_with(|| a.line.cmp(&b.line)));
    edits.dedup_by(|a, b| a.file_path == b.file_path && a.line == b.line);
    let review_required_count = edits.iter().filter(|e| e.review_required).count();

    RenamePlan {
        symbol_id: decl.id.clone(),
        old_name,
        new_name: new_name.to_string(),
        edits,
        review_required_count,
    }
}

struct StacktraceRegexes {
    java_v8_cs: Regex,
    python: Regex,
    rust_panic_hdr: Regex,
    rust_loc: Regex,
    go_loc: Regex,
    ruby_php: Regex,
}

fn stack_regexes() -> &'static StacktraceRegexes {
    static RE: OnceLock<StacktraceRegexes> = OnceLock::new();
    RE.get_or_init(|| StacktraceRegexes {
        // Java / Kotlin / TS / JS V8 / C#:
        // `at com.demo.OrderController.lambda$processCheckout$0(OrderController.java:34)`
        // `at StripeBillingClient.authorize (ts/gateway.ts:19:15)`
        java_v8_cs: Regex::new(
            r"at\s+([^\s(]+)\s*\(([^():]+):(\d+)(?::\d+)?\)",
        )
        .expect("valid java/v8 regex"),
        // Python: `File "py/ledger.py", line 29, in record_entry`
        python: Regex::new(r#"File\s+"([^"]+)",\s*line\s+(\d+),\s*in\s+([^\s]+)"#)
            .expect("valid python regex"),
        // Rust panic header: `thread 'main' panicked at rs/storage.rs:29:9:`
        rust_panic_hdr: Regex::new(r"panicked at\s+([^\s:]+):(\d+)(?::\d+)?")
            .expect("valid rust panic regex"),
        // Rust backtrace location: `at ./rs/storage.rs:29:9` or `at rs/storage.rs:29`
        rust_loc: Regex::new(r"^\s*at\s+([^\s:]+):(\d+)(?::\d+)?")
            .expect("valid rust loc regex"),
        // Go location: `\t/workspace/go/checkout_handler.go:33 +0x45`
        go_loc: Regex::new(r"^\s*([^\s:]+\.go):(\d+)").expect("valid go loc regex"),
        // Ruby / PHP: `rb/orders_app.rb:13:in 'ship_batch'`
        ruby_php: Regex::new(r"^([^\s:]+\.(?:rb|php)):(\d+)(?::in\s+[`']?([^`'\s]+))?")
            .expect("valid ruby/php regex"),
    })
}

pub fn explain_failure_path_impl(
    cg: &CodeGraph,
    stacktrace: &str,
    error_message: Option<&str>,
) -> FailurePathReport {
    let re = stack_regexes();
    let is_python_traceback = stacktrace.contains("Traceback (most recent call last)");
    let mut frames: Vec<ResolvedFrame> = Vec::new();
    let mut prev_fn_hint: Option<String> = None;
    let mut panic_site_hint: Option<(String, u32)> = None;

    for raw_line in stacktrace.lines().take(150) {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }

        if let Some(caps) = re.rust_panic_hdr.captures(trimmed) {
            if let (Some(f), Some(ln)) = (
                caps.get(1).map(|m| normalize_trace_path(m.as_str())),
                caps.get(2).and_then(|m| m.as_str().parse::<u32>().ok()),
            ) {
                panic_site_hint = Some((f, ln));
            }
            continue;
        }

        if let Some(caps) = re.java_v8_cs.captures(trimmed) {
            let full_fn = caps.get(1).map_or("", |m| m.as_str());
            let file = caps.get(2).map(|m| normalize_trace_path(m.as_str()));
            let line = caps.get(3).and_then(|m| m.as_str().parse::<u32>().ok());
            let short_fn = clean_trace_fn_name(full_fn);
            let resolved = resolve_frame_symbol(cg, &short_fn, file.as_deref(), line);
            frames.push(ResolvedFrame {
                raw_frame: trimmed.to_string(),
                file_path: resolved
                    .as_ref()
                    .map(|s| s.file_path.clone())
                    .or(file),
                line,
                function_name: full_fn.to_string(),
                is_in_project: resolved.is_some(),
                resolved_symbol: resolved,
            });
            prev_fn_hint = None;
            continue;
        }

        if let Some(caps) = re.python.captures(trimmed) {
            let file = caps.get(1).map(|m| normalize_trace_path(m.as_str()));
            let line = caps.get(2).and_then(|m| m.as_str().parse::<u32>().ok());
            let fn_name = caps.get(3).map_or("", |m| m.as_str());
            let clean_fn = clean_trace_fn_name(fn_name);
            let resolved = resolve_frame_symbol(cg, &clean_fn, file.as_deref(), line);
            frames.push(ResolvedFrame {
                raw_frame: trimmed.to_string(),
                file_path: resolved
                    .as_ref()
                    .map(|s| s.file_path.clone())
                    .or(file),
                line,
                function_name: fn_name.to_string(),
                is_in_project: resolved.is_some(),
                resolved_symbol: resolved,
            });
            prev_fn_hint = None;
            continue;
        }

        if let Some(caps) = re.rust_loc.captures(raw_line) {
            let file = caps.get(1).map(|m| normalize_trace_path(m.as_str()));
            let line = caps.get(2).and_then(|m| m.as_str().parse::<u32>().ok());
            let fn_name = prev_fn_hint.take().unwrap_or_else(|| "unknown".to_string());
            let short_fn = clean_trace_fn_name(&fn_name);
            let resolved = resolve_frame_symbol(cg, &short_fn, file.as_deref(), line);
            frames.push(ResolvedFrame {
                raw_frame: trimmed.to_string(),
                file_path: resolved
                    .as_ref()
                    .map(|s| s.file_path.clone())
                    .or(file),
                line,
                function_name: fn_name,
                is_in_project: resolved.is_some(),
                resolved_symbol: resolved,
            });
            continue;
        }

        if let Some(caps) = re.go_loc.captures(raw_line) {
            let file = caps.get(1).map(|m| normalize_trace_path(m.as_str()));
            let line = caps.get(2).and_then(|m| m.as_str().parse::<u32>().ok());
            let fn_name = prev_fn_hint.take().unwrap_or_else(|| "unknown".to_string());
            let short_fn = clean_trace_fn_name(&fn_name);
            let resolved = resolve_frame_symbol(cg, &short_fn, file.as_deref(), line);
            frames.push(ResolvedFrame {
                raw_frame: trimmed.to_string(),
                file_path: resolved
                    .as_ref()
                    .map(|s| s.file_path.clone())
                    .or(file),
                line,
                function_name: fn_name,
                is_in_project: resolved.is_some(),
                resolved_symbol: resolved,
            });
            continue;
        }

        if let Some(caps) = re.ruby_php.captures(trimmed) {
            let file = caps.get(1).map(|m| normalize_trace_path(m.as_str()));
            let line = caps.get(2).and_then(|m| m.as_str().parse::<u32>().ok());
            let fn_name = caps.get(3).map_or("unknown", |m| m.as_str());
            let short_fn = clean_trace_fn_name(fn_name);
            let resolved = resolve_frame_symbol(cg, &short_fn, file.as_deref(), line);
            frames.push(ResolvedFrame {
                raw_frame: trimmed.to_string(),
                file_path: resolved
                    .as_ref()
                    .map(|s| s.file_path.clone())
                    .or(file),
                line,
                function_name: fn_name.to_string(),
                is_in_project: resolved.is_some(),
                resolved_symbol: resolved,
            });
            continue;
        }

        // Rust backtrace symbol line (`0: showcase_rs::storage::LocalVaultStore::compute_digest`) or Go symbol line (`showcase/go.validateEvents(...)`)
        if trimmed.contains("::") || trimmed.ends_with(')') {
            let cleaned = trimmed
                .trim_start_matches(|c: char| c.is_ascii_digit() || c == ':' || c.is_whitespace())
                .split('(')
                .next()
                .unwrap_or(trimmed)
                .trim();
            if !cleaned.is_empty() && !cleaned.starts_with("panicked ") {
                prev_fn_hint = Some(cleaned.to_string());
            }
        }
    }

    // If a Rust panic only had a `panicked at file:line` header and no `RUST_BACKTRACE=1` frames:
    if frames.is_empty() {
        if let Some((file, line)) = panic_site_hint {
            let resolved = resolve_frame_symbol(cg, "", Some(&file), Some(line));
            let fn_name = resolved
                .as_ref()
                .map_or_else(|| "panic".to_string(), |s| s.qualified_name.clone());
            frames.push(ResolvedFrame {
                raw_frame: format!("panicked at {file}:{line}"),
                file_path: resolved
                    .as_ref()
                    .map(|s| s.file_path.clone())
                    .or(Some(file)),
                line: Some(line),
                function_name: fn_name,
                is_in_project: resolved.is_some(),
                resolved_symbol: resolved,
            });
        }
    }

    // Build ordered root_cause_candidates:
    // - Python `Traceback (most recent call last)` lists outermost first, so reverse to place the
    //   innermost throwing frame at `root_cause_candidates[0]`!
    // - Java / V8 / Rust / Go list innermost throwing frame first.
    let mut root_cause_candidates: Vec<SymbolNode> = Vec::new();
    let mut seen_ids: FxHashSet<String> = FxHashSet::default();

    let iter_frames: Box<dyn Iterator<Item = &ResolvedFrame>> = if is_python_traceback {
        Box::new(frames.iter().rev())
    } else {
        Box::new(frames.iter())
    };

    for frame in iter_frames {
        if let Some(sym) = &frame.resolved_symbol {
            if seen_ids.insert(sym.id.clone()) {
                root_cause_candidates.push(sym.clone());
            }
        }
    }

    let execution_flows: Vec<ExecutionFlow> = cg
        .processes
        .iter()
        .filter(|p| p.steps.iter().any(|st| seen_ids.contains(&st.symbol_id)))
        .cloned()
        .collect();

    let in_proj_count = frames.iter().filter(|f| f.is_in_project).count();
    let primary = root_cause_candidates
        .first()
        .map(|s| format!("{} ({}:{})", s.qualified_name, s.file_path, s.start_line))
        .unwrap_or_else(|| "no in-project frame matched".to_string());

    let summary = match error_message {
        Some(msg) if !msg.is_empty() => format!(
            "Error '{}' traced across {} frames ({} resolved in-project). Primary root-cause candidate: {}. Matched {} execution flows.",
            msg,
            frames.len(),
            in_proj_count,
            primary,
            execution_flows.len()
        ),
        _ => format!(
            "Parsed {} stack frames ({} resolved in-project). Primary root-cause candidate: {}. Matched {} execution flows.",
            frames.len(),
            in_proj_count,
            primary,
            execution_flows.len()
        ),
    };

    FailurePathReport {
        frames,
        root_cause_candidates,
        execution_flows,
        summary,
    }
}

fn normalize_trace_path(raw: &str) -> String {
    raw.trim()
        .replace('\\', "/")
        .trim_start_matches("./")
        .to_string()
}

fn clean_trace_fn_name(raw: &str) -> String {
    // Strip Rust `::{{closure}}`, Java `lambda$processCheckout$0`, Go `func1`
    let base = raw
        .trim_end_matches("::{{closure}}")
        .trim_end_matches(".<anonymous>");
    let last = base
        .rsplit(&['.', ':', '/'][..])
        .next()
        .unwrap_or(base)
        .trim();
    if let Some(rest) = last.strip_prefix("lambda$") {
        return rest.split('$').next().unwrap_or(rest).to_string();
    }
    last.to_string()
}

fn resolve_frame_symbol(
    cg: &CodeGraph,
    fn_name: &str,
    file_hint: Option<&str>,
    line_hint: Option<u32>,
) -> Option<SymbolNode> {
    // Exclude library/runtime paths (`/rustc/`, `/std/`, `node:internal`, `java.base/`) when file_hint is present
    if let Some(fh) = file_hint {
        if fh.contains("/rustc/")
            || fh.starts_with("node:")
            || fh.contains("java.base/")
            || fh.contains("/site-packages/")
            || fh.contains("/usr/local/go/src/")
        {
            return None;
        }
    }

    // 1. Exact file suffix + enclosing `[start_line..=end_line]` callable span (handles closures/lambdas!)
    if let (Some(fh), Some(ln)) = (file_hint, line_hint) {
        let fh_base = fh.rsplit('/').next().unwrap_or(fh);
        let mut span_matches: Vec<&SymbolNode> = cg
            .graph
            .node_weights()
            .filter(|n| {
                n.kind != SymbolKind::File
                    && (n.file_path == fh
                        || n.file_path.ends_with(&format!("/{fh}"))
                        || (!fh.contains('/') && n.file_path.ends_with(fh_base)))
                    && n.start_line <= ln
                    && ln <= n.end_line
            })
            .collect();

        // Prefer callables over enclosing classes!
        span_matches.sort_by(|a, b| {
            let a_call = u8::from(a.kind.is_callable());
            let b_call = u8::from(b.kind.is_callable());
            b_call.cmp(&a_call).then_with(|| {
                a.end_line
                    .saturating_sub(a.start_line)
                    .cmp(&b.end_line.saturating_sub(b.start_line))
            })
        });

        if let Some(best) = span_matches.first() {
            return Some((*best).clone());
        }
    }

    // 2. Fallback to symbol name + file suffix (only if file matches project when file_hint is provided)
    if !fn_name.is_empty() && fn_name != "unknown" && fn_name != "<module>" {
        let cands = cg.resolve_symbols(fn_name, file_hint);
        if let Some(&idx) = cands.first() {
            return Some(cg.graph[idx].clone());
        }
        if file_hint.is_none() {
            let cands_any = cg.resolve_symbols(fn_name, None);
            if let Some(&idx) = cands_any.first() {
                return Some(cg.graph[idx].clone());
            }
        }
    }

    None
}
