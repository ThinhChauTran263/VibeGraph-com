//! Deterministic Weighted Modularity (Louvain + Connected-Subcommunity Refinement) clustering engine.

use petgraph::graph::{DiGraph, NodeIndex};
use petgraph::visit::EdgeRef;
use petgraph::Direction;
use rustc_hash::{FxHashMap, FxHashSet};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, VecDeque};
use vg_core::{FunctionalCluster, RelationEdge, RelationKind, SymbolKind, SymbolNode};

/// Semantic edge weight used during modularity optimization.
fn semantic_cluster_weight(kind: RelationKind, confidence: f32) -> f64 {
    let base = match kind {
        RelationKind::Calls => 1.6,
        RelationKind::Contains => 1.8,
        RelationKind::Overrides => 1.5,
        RelationKind::Implements | RelationKind::Extends => 1.4,
        RelationKind::Injects => 1.35,
        RelationKind::HandlesRoute => 1.3,
        RelationKind::Instantiates => 1.1,
        RelationKind::TypeOf | RelationKind::Returns | RelationKind::ParameterType => 0.75,
        RelationKind::Reads | RelationKind::Writes | RelationKind::Throws | RelationKind::Catches => {
            0.65
        }
        RelationKind::Imports => 0.55,
        RelationKind::StepInFlow => 0.5,
        RelationKind::Defines => 0.0,
    };
    (base * confidence as f64).max(0.0)
}

/// Run deterministic weighted Louvain modularity optimization + connected-component refinement
/// over non-`File` symbols, stamping `cluster_id` onto each `SymbolNode` and returning sorted `FunctionalCluster`s.
pub fn detect_functional_clusters(
    graph: &mut DiGraph<SymbolNode, RelationEdge>,
) -> Vec<FunctionalCluster> {
    let nodes: Vec<NodeIndex> = graph
        .node_indices()
        .filter(|&idx| graph[idx].kind != SymbolKind::File)
        .collect();

    if nodes.is_empty() {
        return Vec::new();
    }

    let n = nodes.len();
    let mut node_to_pos: FxHashMap<NodeIndex, usize> = FxHashMap::with_capacity_and_hasher(n, Default::default());
    for (pos, &idx) in nodes.iter().enumerate() {
        node_to_pos.insert(idx, pos);
    }

    // Build undirected weighted adjacency list `adj[u] = Vec<(v, weight)>`
    let mut adj_map: Vec<BTreeMap<usize, f64>> = vec![BTreeMap::new(); n];

    for edge in graph.edge_references() {
        let w = semantic_cluster_weight(edge.weight().kind, edge.weight().confidence);
        if w <= 0.0 {
            continue;
        }
        let (Some(&u), Some(&v)) = (node_to_pos.get(&edge.source()), node_to_pos.get(&edge.target()))
        else {
            continue;
        };
        if u == v {
            continue;
        }
        *adj_map[u].entry(v).or_insert(0.0) += w;
        *adj_map[v].entry(u).or_insert(0.0) += w;
    }

    // Add gentle intra-file & intra-directory structural affinity so disconnected helper functions
    // in the same module group cleanly rather than fragmenting into noisy singletons.
    let mut by_file: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    let mut by_dir: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (pos, &idx) in nodes.iter().enumerate() {
        let fp = &graph[idx].file_path;
        by_file.entry(fp.clone()).or_default().push(pos);
        let dir = fp.rsplit_once('/').map(|(d, _)| d).unwrap_or("root");
        by_dir.entry(dir.to_string()).or_default().push(pos);
    }

    for members in by_file.values() {
        if members.len() > 1 {
            let w = 0.65 / (1.0 + (members.len() as f64 / 32.0).max(1.0).ln());
            let anchor = members[0];
            for &m in &members[1..] {
                *adj_map[anchor].entry(m).or_insert(0.0) += w;
                *adj_map[m].entry(anchor).or_insert(0.0) += w;
            }
        }
    }
    for members in by_dir.values() {
        if members.len() > 1 {
            let w = 0.28 / (1.0 + (members.len() as f64 / 48.0).max(1.0).ln());
            let anchor = members[0];
            for &m in &members[1..] {
                *adj_map[anchor].entry(m).or_insert(0.0) += w;
                *adj_map[m].entry(anchor).or_insert(0.0) += w;
            }
        }
    }

    let adj: Vec<Vec<(usize, f64)>> = adj_map
        .into_iter()
        .map(|m| m.into_iter().collect())
        .collect();

    let degrees: Vec<f64> = adj
        .iter()
        .map(|nbrs| nbrs.iter().map(|(_, w)| *w).sum::<f64>())
        .collect();
    let total_weight_2m: f64 = degrees.iter().sum::<f64>().max(1e-9);

    // Phase 1: Deterministic Louvain local modularity maximization
    let mut comm: Vec<usize> = (0..n).collect();
    let mut sigma_tot: Vec<f64> = degrees.clone();
    let resolution_gamma = 1.0_f64;

    for _pass in 0..12 {
        let mut moved = false;
        for u in 0..n {
            let k_u = degrees[u];
            if k_u <= 0.0 {
                continue;
            }
            let old_c = comm[u];
            sigma_tot[old_c] = (sigma_tot[old_c] - k_u).max(0.0);

            let mut comm_weights: BTreeMap<usize, f64> = BTreeMap::new();
            comm_weights.insert(old_c, 0.0);
            for &(v, w) in &adj[u] {
                *comm_weights.entry(comm[v]).or_insert(0.0) += w;
            }

            let k_u_old = *comm_weights.get(&old_c).unwrap_or(&0.0);
            let base_gain =
                k_u_old - resolution_gamma * sigma_tot[old_c] * k_u / total_weight_2m;

            let mut best_c = old_c;
            let mut best_delta = 0.0_f64;

            for (&cand_c, &k_u_in) in &comm_weights {
                let gain =
                    k_u_in - resolution_gamma * sigma_tot[cand_c] * k_u / total_weight_2m;
                let delta = gain - base_gain;
                if delta > best_delta + 1e-9 {
                    best_delta = delta;
                    best_c = cand_c;
                }
            }

            comm[u] = best_c;
            sigma_tot[best_c] += k_u;
            if best_c != old_c {
                moved = true;
            }
        }
        if !moved {
            break;
        }
    }

    // Phase 2: Leiden-style connected-subcommunity refinement (splits disconnected community islands)
    let mut refined_comm = vec![usize::MAX; n];
    let mut next_cid = 0usize;
    for start in 0..n {
        if refined_comm[start] != usize::MAX {
            continue;
        }
        let target_c = comm[start];
        let assigned = next_cid;
        next_cid += 1;
        refined_comm[start] = assigned;
        let mut q = VecDeque::new();
        q.push_back(start);
        while let Some(u) = q.pop_front() {
            for &(v, _) in &adj[u] {
                if refined_comm[v] == usize::MAX && comm[v] == target_c {
                    refined_comm[v] = assigned;
                    q.push_back(v);
                }
            }
        }
    }

    // Phase 3: Micro-cluster coalescing — merge tiny 1-2 node singleton islands into the
    // largest multi-symbol community sharing the same file, directory, or top-level module path.
    if n > 12 {
        let mut comm_sizes: BTreeMap<usize, usize> = BTreeMap::new();
        for &cid in &refined_comm {
            *comm_sizes.entry(cid).or_insert(0) += 1;
        }
        let mut file_best_comm: BTreeMap<String, (usize, usize)> = BTreeMap::new();
        let mut dir_best_comm: BTreeMap<String, (usize, usize)> = BTreeMap::new();
        let mut top_best_comm: BTreeMap<String, (usize, usize)> = BTreeMap::new();

        for (pos, &cid) in refined_comm.iter().enumerate() {
            let sz = comm_sizes.get(&cid).copied().unwrap_or(1);
            if sz < 3 {
                continue;
            }
            let fp = &graph[nodes[pos]].file_path;
            file_best_comm
                .entry(fp.clone())
                .and_modify(|e| {
                    if sz > e.1 {
                        *e = (cid, sz);
                    }
                })
                .or_insert((cid, sz));
            let dir = fp.rsplit_once('/').map(|(d, _)| d).unwrap_or("root").to_string();
            dir_best_comm
                .entry(dir.clone())
                .and_modify(|e| {
                    if sz > e.1 {
                        *e = (cid, sz);
                    }
                })
                .or_insert((cid, sz));
            let top = dir.split('/').take(2).collect::<Vec<_>>().join("/");
            top_best_comm
                .entry(top)
                .and_modify(|e| {
                    if sz > e.1 {
                        *e = (cid, sz);
                    }
                })
                .or_insert((cid, sz));
        }

        for pos in 0..n {
            let cid = refined_comm[pos];
            if comm_sizes.get(&cid).copied().unwrap_or(1) <= 2 {
                let fp = &graph[nodes[pos]].file_path;
                let dir = fp.rsplit_once('/').map(|(d, _)| d).unwrap_or("root").to_string();
                let top = dir.split('/').take(2).collect::<Vec<_>>().join("/");
                if let Some(&(target_cid, _)) = file_best_comm
                    .get(fp)
                    .or_else(|| dir_best_comm.get(&dir))
                    .or_else(|| top_best_comm.get(&top))
                {
                    refined_comm[pos] = target_cid;
                }
            }
        }
    }

    // Group positions by refined community ID
    let mut grouped: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    for (pos, &cid) in refined_comm.iter().enumerate() {
        grouped.entry(cid).or_default().push(pos);
    }

    let mut clusters: Vec<FunctionalCluster> = Vec::with_capacity(grouped.len());
    for members in grouped.into_values() {
        if members.is_empty() {
            continue;
        }
        let member_pos_set: FxHashSet<usize> = members.iter().copied().collect();
        let mut internal_w = 0.0_f64;
        let mut incident_w = 0.0_f64;
        let mut file_counts: BTreeMap<String, usize> = BTreeMap::new();
        let mut dir_counts: BTreeMap<String, usize> = BTreeMap::new();
        let mut kw_counts: BTreeMap<String, usize> = BTreeMap::new();
        let mut member_ids: Vec<String> = Vec::with_capacity(members.len());

        for &pos in &members {
            let idx = nodes[pos];
            let node = &graph[idx];
            member_ids.push(node.id.clone());
            *file_counts.entry(node.file_path.clone()).or_insert(0) += 1;
            let dir = node
                .file_path
                .rsplit_once('/')
                .map(|(d, _)| d.to_string())
                .unwrap_or_else(|| "root".to_string());
            *dir_counts.entry(dir).or_insert(0) += 1;

            for tok in tokenize_identifier(&node.name) {
                if tok.len() >= 3 && !is_generic_stopword(&tok) {
                    *kw_counts.entry(tok).or_insert(0) += 1;
                }
            }

            for &(nbr, w) in &adj[pos] {
                incident_w += w;
                if member_pos_set.contains(&nbr) {
                    internal_w += w;
                }
            }
        }

        member_ids.sort();
        let anchor_seed = member_ids[0].as_bytes();
        let hash = hex_prefix_10(&Sha256::digest(anchor_seed));
        let cluster_id = format!("cluster_{hash}");

        let cohesion_score = if incident_w <= 1e-9 {
            1.0
        } else {
            ((internal_w / incident_w) as f32).clamp(0.1, 1.0)
        };

        let mut dom_files: Vec<(String, usize)> = file_counts.into_iter().collect();
        dom_files.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        let dominant_files: Vec<String> =
            dom_files.into_iter().take(5).map(|(f, _)| f).collect();

        let mut kws: Vec<(String, usize)> = kw_counts.into_iter().collect();
        kws.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        let keywords: Vec<String> = kws.into_iter().take(6).map(|(k, _)| k).collect();

        let top_dir = dir_counts
            .into_iter()
            .max_by(|a, b| a.1.cmp(&b.1).then_with(|| b.0.cmp(&a.0)))
            .map(|(d, _)| d)
            .unwrap_or_else(|| "root".to_string());

        let label = build_cluster_label(&top_dir, &keywords, &dominant_files);

        for &pos in &members {
            let idx = nodes[pos];
            graph[idx].cluster_id = Some(cluster_id.clone());
        }

        clusters.push(FunctionalCluster {
            cluster_id,
            label,
            cohesion_score,
            member_ids,
            dominant_files,
            keywords,
        });
    }

    // Also stamp `File` nodes with the dominant cluster of the symbols they define
    let file_indices: Vec<NodeIndex> = graph
        .node_indices()
        .filter(|&i| graph[i].kind == SymbolKind::File)
        .collect();
    for f_idx in file_indices {
        let mut counts: BTreeMap<String, usize> = BTreeMap::new();
        for edge in graph.edges_directed(f_idx, Direction::Outgoing) {
            if edge.weight().kind == RelationKind::Defines {
                if let Some(cid) = &graph[edge.target()].cluster_id {
                    *counts.entry(cid.clone()).or_insert(0) += 1;
                }
            }
        }
        if let Some((best_cid, _)) = counts.into_iter().max_by_key(|(_, c)| *c) {
            graph[f_idx].cluster_id = Some(best_cid);
        }
    }

    clusters.sort_by(|a, b| {
        b.member_ids
            .len()
            .cmp(&a.member_ids.len())
            .then_with(|| a.cluster_id.cmp(&b.cluster_id))
    });
    clusters
}

fn build_cluster_label(
    top_dir: &str,
    keywords: &[String],
    dominant_files: &[String],
) -> String {
    let short_dir = if top_dir == "root" || top_dir.is_empty() {
        dominant_files
            .first()
            .and_then(|f| f.rsplit('/').next())
            .and_then(|b| b.split('.').next())
            .unwrap_or("core")
            .to_string()
    } else {
        let segs: Vec<&str> = top_dir.split('/').filter(|s| !s.is_empty()).collect();
        if segs.len() >= 2 {
            format!("{}/{}", segs[segs.len() - 2], segs[segs.len() - 1])
        } else {
            segs.first().copied().unwrap_or("core").to_string()
        }
    };

    if let Some(kw) = keywords.first() {
        if !short_dir.to_ascii_lowercase().contains(kw) {
            return format!("{short_dir} ({kw})");
        }
    }
    short_dir
}

pub fn tokenize_identifier(name: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut cur = String::new();
    for ch in name.chars() {
        if !ch.is_alphanumeric() {
            if !cur.is_empty() {
                tokens.push(cur.to_ascii_lowercase());
                cur.clear();
            }
        } else if ch.is_uppercase()
            && !cur.is_empty()
            && cur.chars().last().is_some_and(|p| p.is_lowercase())
        {
            tokens.push(cur.to_ascii_lowercase());
            cur.clear();
            cur.push(ch);
        } else {
            cur.push(ch);
        }
    }
    if !cur.is_empty() {
        tokens.push(cur.to_ascii_lowercase());
    }
    tokens
}

fn is_generic_stopword(tok: &str) -> bool {
    matches!(
        tok,
        "get"
            | "set"
            | "new"
            | "init"
            | "run"
            | "impl"
            | "default"
            | "base"
            | "main"
            | "post"
            | "put"
            | "delete"
            | "any"
            | "api"
            | "app"
            | "src"
    )
}

pub fn hex_prefix_10(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(10);
    for &b in bytes.iter().take(5) {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}
