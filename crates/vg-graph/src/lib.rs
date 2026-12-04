//! `vg-graph` — High-speed `petgraph` Code Property Graph (CPG) engine:
//! - 4-Tier Cross-File Scope, Import, Receiver/Field Type, and Polymorphic Interface/Trait Dispatch Resolution
//! - Weighted Modularity (Louvain + Connected-Subcommunity Refinement) Functional Clustering (`FunctionalCluster`)
//! - Entry-Point Discovery & Bounded DFS/BFS Execution Flow Tracing (`ExecutionFlow` + `StepInFlow`)
//! - Calibrated Upstream/Downstream Blast-Radius Impact Analysis (`ImpactReport`, `LOW`..`CRITICAL`)
//! - 360-Degree `SymbolContext`, Git Diff `ChangeImpactReport`, Semantic `RenamePlan`, Multi-Language `FailurePathReport`,
//!   and Ultra-Low-RAM Obsidian `subgraph_view` + `GraphMemoryStats` (`#17`).

pub mod clusters;
pub mod pdg;
pub mod processes;
pub mod queries;

use clusters::detect_functional_clusters;
use pdg::{build_pdg_index, compute_pdg_impact_impl, explain_taint_impl, pdg_query_impl};
use petgraph::graph::{DiGraph, NodeIndex};
use petgraph::visit::EdgeRef;
use petgraph::Direction;
use processes::{detect_execution_flows, synthesize_polymorphic_dispatch};
use queries::{
    compute_impact_impl, detect_changes_impact_impl, explain_failure_path_impl, node_neighbors_impl,
    plan_rename_impl, symbol_context_impl,
};
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::path::{Path, PathBuf};

pub use vg_core::pdg::{
    BasicBlockData, BasicBlockKind, BindingEntry, BindingKind, CdgLabel, CfgEdgeData, CfgEdgeKind,
    ControlDepEdge, FunctionCfg, FunctionPdgFunctionMeta, FunctionPdgSummary, PdgImpactReport,
    PdgIndexData, PdgQueryMode, PdgQueryReport, PdgStatementImpact, PdgStats, ProgramPoint,
    ReachingDefEdge, SanitizerKill, SinkKind, SiteArgOccurrence, SiteKind, SiteRecord,
    StatementFacts, TaintExplainReport, TaintFinding, TaintHop,
};
pub use vg_core::{
    ChangeImpactReport, ExecutionFlow, ExecutionStep, ExplorerFileEntry, ExplorerResponse,
    ExplorerTreeNode, ExtractedFile, FailurePathReport, FileDigest, FunctionalCluster,
    GraphFilterOptions, GraphMemoryStats, ImpactDirection, ImpactProfile, ImpactReport,
    ImpactedSymbol, IndexBatch, LanguageId, NodeNeighborsReport, PlannedEdit, RelationEdge,
    RelationKind, RenamePlan, ResolvedFrame, RiskLevel, SourceFileResponse, SubgraphView,
    SymbolConnection, SymbolContext, SymbolKind, SymbolNode, UnresolvedRef, VgError,
};

/// High-speed in-memory Code Property Graph backed by `petgraph::graph::DiGraph`.
#[derive(Debug, Clone)]
pub struct CodeGraph {
    pub repo_id: String,
    pub(crate) root_path: Option<PathBuf>,
    pub(crate) graph: DiGraph<SymbolNode, RelationEdge>,
    pub(crate) id_to_idx: FxHashMap<String, NodeIndex>,
    pub(crate) files: HashMap<String, ExtractedFile>,
    pub(crate) clusters: Vec<FunctionalCluster>,
    pub(crate) processes: Vec<ExecutionFlow>,
    pub(crate) pdg: PdgIndexData,
    pub(crate) pdg_enabled: bool,
}

impl CodeGraph {
    /// Build a complete `CodeGraph` from extracted files, executing 4-tier cross-file symbol
    /// resolution, polymorphic dispatch synthesis, Louvain clustering, and execution flow tracing.
    pub fn from_extracted(repo_id: &str, files: Vec<ExtractedFile>) -> Self {
        let inferred_pdg = files.iter().any(|ef| !ef.pdg_cfgs.is_empty());
        Self::from_extracted_with_pdg(repo_id, files, inferred_pdg)
    }

    /// Build a complete `CodeGraph` with explicit PDG/Data-Flow toggle (`--pdg`).
    pub fn from_extracted_with_pdg(
        repo_id: &str,
        files: Vec<ExtractedFile>,
        pdg_enabled: bool,
    ) -> Self {
        let mut file_map = HashMap::with_capacity(files.len());
        for ef in files {
            file_map.insert(ef.digest.file_path.clone(), ef);
        }
        let mut cg = Self {
            repo_id: repo_id.to_string(),
            root_path: None,
            graph: DiGraph::new(),
            id_to_idx: FxHashMap::default(),
            files: file_map,
            clusters: Vec::new(),
            processes: Vec::new(),
            pdg: PdgIndexData::default(),
            pdg_enabled,
        };
        cg.rebuild_from_files();
        cg
    }

    /// Attach a local source root path so `symbol_context` can read bounded, secret-redacted snippets.
    pub fn with_root_path(mut self, root: impl AsRef<Path>) -> Self {
        self.root_path = Some(root.as_ref().to_path_buf());
        self
    }

    /// Set or update the local source root path in place.
    pub fn set_root_path(&mut self, root: impl AsRef<Path>) {
        self.root_path = Some(root.as_ref().to_path_buf());
    }

    /// Returns `true` when raw extracted file records (`files` map) are present in memory
    /// so incremental `apply_incremental` updates preserve unchanged files on rebuild.
    pub fn has_extracted_files(&self) -> bool {
        !self.files.is_empty()
    }

    /// Release raw `ExtractedFile` cache in `--low-memory` mode after snapshot persistence
    /// to eliminate the ~45% duplicate RAM copy of nodes, edges, and unresolved refs.
    pub fn drop_extracted_files(&mut self) {
        self.files.clear();
        self.files.shrink_to_fit();
    }

    /// Reconstruct a `CodeGraph` directly from persisted snapshot parts (`vg-index` / `vg-snap`).
    pub fn from_parts(
        repo_id: &str,
        nodes: Vec<SymbolNode>,
        edges: Vec<RelationEdge>,
        clusters: Vec<FunctionalCluster>,
        processes: Vec<ExecutionFlow>,
    ) -> Self {
        let mut graph = DiGraph::with_capacity(nodes.len(), edges.len());
        let mut id_to_idx = FxHashMap::with_capacity_and_hasher(nodes.len(), Default::default());
        for node in nodes {
            let id = node.id.clone();
            let idx = graph.add_node(node);
            id_to_idx.insert(id, idx);
        }
        for mut edge in edges {
            edge.ensure_id();
            if let (Some(&src), Some(&dst)) = (
                id_to_idx.get(&edge.source_id),
                id_to_idx.get(&edge.target_id),
            ) {
                graph.add_edge(src, dst, edge);
            }
        }
        Self {
            repo_id: repo_id.to_string(),
            root_path: None,
            graph,
            id_to_idx,
            files: HashMap::new(),
            clusters,
            processes,
            pdg: PdgIndexData::default(),
            pdg_enabled: false,
        }
    }

    /// Restore persisted PDG + Taint index from a snapshot (`vg-index` / `vg-mcp`).
    pub fn set_pdg(&mut self, pdg: PdgIndexData) {
        self.pdg_enabled = pdg.enabled;
        self.pdg = pdg;
    }

    /// Enable or disable PDG computation for subsequent rebuilds.
    pub fn set_pdg_enabled(&mut self, enabled: bool) {
        self.pdg_enabled = enabled;
    }

    /// Apply an incremental `IndexBatch` cleanly: removes deleted files, updates added/modified
    /// files, and re-resolves all cross-file inbound and outbound edges without legacy `DETACH DELETE` loss.
    pub fn apply_incremental(&mut self, batch: IndexBatch) {
        let changed = !batch.removed_paths.is_empty() || !batch.added_or_modified.is_empty();
        for removed in &batch.removed_paths {
            self.files.remove(removed);
        }
        for ef in batch.added_or_modified {
            self.files.insert(ef.digest.file_path.clone(), ef);
        }
        if changed {
            self.rebuild_from_files();
        }
    }

    fn rebuild_from_files(&mut self) {
        self.graph.clear();
        self.id_to_idx.clear();

        let mut sorted_paths: Vec<String> = self.files.keys().cloned().collect();
        sorted_paths.sort();

        // Symbol lookup tables for 4-tier resolution
        let mut by_short_name: FxHashMap<String, Vec<NodeIndex>> = FxHashMap::default();
        let mut by_qualified_name: FxHashMap<String, Vec<NodeIndex>> = FxHashMap::default();
        let mut file_index = FileIndex::default();
        let mut file_defined_symbols: FxHashMap<String, Vec<NodeIndex>> = FxHashMap::default();

        for path in &sorted_paths {
            let Some(ef) = self.files.get(path) else {
                continue;
            };
            for node in &ef.nodes {
                let idx = self.graph.add_node(node.clone());
                self.id_to_idx.insert(node.id.clone(), idx);

                if node.kind == SymbolKind::File {
                    let stem = strip_ext(path);
                    file_index.insert(path.clone(), stem, idx);
                } else {
                    file_defined_symbols
                        .entry(path.clone())
                        .or_default()
                        .push(idx);
                    by_short_name
                        .entry(node.name.clone())
                        .or_default()
                        .push(idx);
                    by_qualified_name
                        .entry(node.qualified_name.clone())
                        .or_default()
                        .push(idx);
                }
            }
        }

        let mut seen_edges: FxHashSet<(String, String, RelationKind)> = FxHashSet::default();

        // Pass 1: Insert explicit intra-file structural edges + resolve cross-file `Imports` first
        // so Pass 2 (`Calls` / `Extends` / `Implements` / `Injects`) knows which files/symbols each file imports!
        let mut imported_files_by_file: FxHashMap<String, FxHashSet<String>> = FxHashMap::default();
        let mut imported_symbols_by_file: FxHashMap<String, FxHashSet<NodeIndex>> =
            FxHashMap::default();

        for path in &sorted_paths {
            let Some(ef) = self.files.get(path) else {
                continue;
            };
            for edge in &ef.edges {
                if let (Some(&s), Some(&t)) = (
                    self.id_to_idx.get(&edge.source_id),
                    self.id_to_idx.get(&edge.target_id),
                ) {
                    if seen_edges.insert((edge.source_id.clone(), edge.target_id.clone(), edge.kind))
                    {
                        let mut e = edge.clone();
                        e.ensure_id();
                        self.graph.add_edge(s, t, e);
                    }
                }
            }

            for uref in &ef.raw_refs {
                if uref.kind != RelationKind::Imports {
                    continue;
                }
                let Some(&src_idx) = self.id_to_idx.get(&uref.from_symbol_id) else {
                    continue;
                };
                let resolved_imports = self.resolve_import_target(
                    path,
                    &uref.target_name,
                    &file_index,
                    &by_short_name,
                    &by_qualified_name,
                );
                for (dst_idx, conf) in resolved_imports {
                    if dst_idx == src_idx {
                        continue;
                    }
                    let target_fp = self.graph[dst_idx].file_path.clone();
                    imported_files_by_file
                        .entry(path.clone())
                        .or_default()
                        .insert(target_fp);
                    if self.graph[dst_idx].kind != SymbolKind::File {
                        imported_symbols_by_file
                            .entry(path.clone())
                            .or_default()
                            .insert(dst_idx);
                    }
                    let dst_id = self.graph[dst_idx].id.clone();
                    if seen_edges.insert((
                        uref.from_symbol_id.clone(),
                        dst_id.clone(),
                        RelationKind::Imports,
                    )) {
                        self.graph.add_edge(
                            src_idx,
                            dst_idx,
                            RelationEdge {
                                id: Some(RelationEdge::make_id(
                                    &uref.from_symbol_id,
                                    RelationKind::Imports,
                                    &dst_id,
                                )),
                                source_id: uref.from_symbol_id.clone(),
                                target_id: dst_id,
                                kind: RelationKind::Imports,
                                confidence: conf,
                                line: Some(uref.line),
                                call_site: Some(uref.target_name.clone()),
                            },
                        );
                    }
                }
            }
        }

        // Pass 2: Resolve all non-import references (`Calls`, `Extends`, `Implements`, `Injects`, `Instantiates`, `TypeOf`, `Writes`, `Throws`, `Catches`)
        for path in &sorted_paths {
            let Some(ef) = self.files.get(path) else {
                continue;
            };
            let imp_files = imported_files_by_file.get(path);
            let imp_syms = imported_symbols_by_file.get(path);

            for uref in &ef.raw_refs {
                if uref.kind == RelationKind::Imports {
                    continue;
                }
                let Some(&src_idx) = self.id_to_idx.get(&uref.from_symbol_id) else {
                    continue;
                };
                let src_lang = self.graph[src_idx].language;

                let targets = self.resolve_symbol_ref(
                    path,
                    src_idx,
                    src_lang,
                    &uref.target_name,
                    uref.qualifier.as_deref(),
                    uref.kind,
                    imp_files,
                    imp_syms,
                    &by_short_name,
                    &by_qualified_name,
                );

                for (dst_idx, conf) in targets {
                    if dst_idx == src_idx {
                        continue;
                    }
                    let dst_id = self.graph[dst_idx].id.clone();
                    if seen_edges.insert((uref.from_symbol_id.clone(), dst_id.clone(), uref.kind)) {
                        self.graph.add_edge(
                            src_idx,
                            dst_idx,
                            RelationEdge {
                                id: Some(RelationEdge::make_id(
                                    &uref.from_symbol_id,
                                    uref.kind,
                                    &dst_id,
                                )),
                                source_id: uref.from_symbol_id.clone(),
                                target_id: dst_id,
                                kind: uref.kind,
                                confidence: conf,
                                line: Some(uref.line),
                                call_site: Some(uref.target_name.clone()),
                            },
                        );
                    }
                }
            }
        }

        // Pass 3: Synthesize polymorphic interface/trait/subclass `Overrides` and dispatch `Calls` edges
        synthesize_polymorphic_dispatch(&mut self.graph, &mut seen_edges);

        // Pass 4: Weighted Louvain + Leiden-refinement community clustering
        self.clusters = detect_functional_clusters(&mut self.graph);

        // Pass 5: Entry-point ranking + bounded DFS execution flows (`ExecutionFlow` + `StepInFlow`)
        self.processes = detect_execution_flows(&mut self.graph, &mut seen_edges);

        // Pass 6: Intra & Inter-procedural PDG (CHK Post-Dominators, Ferrante CDG, Reaching Defs & Taint)
        if !self.pdg_enabled && self.files.values().any(|ef| !ef.pdg_cfgs.is_empty()) {
            self.pdg_enabled = true;
        }
        self.pdg = build_pdg_index(self, &self.files, self.pdg_enabled);
    }

    fn resolve_import_target(
        &self,
        src_file: &str,
        raw_spec: &str,
        file_index: &FileIndex,
        by_short_name: &FxHashMap<String, Vec<NodeIndex>>,
        by_qualified_name: &FxHashMap<String, Vec<NodeIndex>>,
    ) -> Vec<(NodeIndex, f32)> {
        let mut results = Vec::new();
        let src_dir = src_file.rsplit_once('/').map(|(d, _)| d).unwrap_or("");

        // Handle Rust braced imports (`crate::storage::{LocalVaultStore, TokenItem, VaultStore}`)
        if let Some((prefix, rest)) = raw_spec.split_once('{') {
            let prefix_path = prefix
                .trim()
                .trim_start_matches("crate::")
                .trim_start_matches("super::")
                .trim_start_matches("self::")
                .trim_end_matches("::")
                .replace("::", "/");
            if !prefix_path.is_empty() {
                file_index.match_candidate(&prefix_path, &mut results, 0.96);
            }
            let items = rest.trim_end_matches('}');
            for item in items.split(',') {
                let sym_name = item.split_whitespace().next().unwrap_or("").trim();
                if let Some(cands) = by_short_name.get(sym_name) {
                    for &c in cands.iter().take(2) {
                        results.push((c, 0.96));
                    }
                }
            }
            if !results.is_empty() {
                return results;
            }
        }

        // Resolve relative path (`./gateway`, `../ledger`, `'shipping_adapter'`, `"codec.h"`)
        let clean_spec = raw_spec
            .trim()
            .trim_start_matches("crate::")
            .trim_start_matches("self::");

        let candidate_rel = if clean_spec.starts_with("./") || clean_spec.starts_with("../") {
            resolve_relative_posix(src_dir, clean_spec)
        } else if clean_spec.starts_with('.') {
            resolve_python_relative_import(src_dir, clean_spec)
        } else if !clean_spec.contains('/') && !clean_spec.contains("::") && !clean_spec.contains('\\')
            && (!clean_spec.contains('.') || clean_spec.ends_with(".h") || clean_spec.ends_with(".hpp") || clean_spec.ends_with(".php") || clean_spec.ends_with(".js") || clean_spec.ends_with(".ts"))
        {
            if src_dir.is_empty() {
                strip_known_code_ext(clean_spec)
            } else {
                format!("{src_dir}/{}", strip_known_code_ext(clean_spec))
            }
        } else {
            strip_known_code_ext(&clean_spec.replace("::", "/").replace('\\', "/").replace('.', "/"))
        };

        if let Some(&f_idx) = file_index.by_full_path.get(clean_spec) {
            results.push((f_idx, 0.96));
        }
        if !src_dir.is_empty() {
            let rel_full = format!("{src_dir}/{clean_spec}");
            if let Some(&f_idx) = file_index.by_full_path.get(&rel_full) {
                results.push((f_idx, 0.96));
            }
        }
        file_index.match_candidate(&candidate_rel, &mut results, 0.96);

        let candidate_parent = candidate_rel.rsplit_once('/').map(|(p, _)| p).unwrap_or("");
        if !candidate_parent.is_empty() {
            file_index.match_candidate(candidate_parent, &mut results, 0.96);
        }

        // Also match qualified/short symbol imports (e.g. `import com.demo.PaymentGateway;` -> `PaymentGateway`,
        // or nested member imports `import com.demo.PaymentGateway.LineItem;` -> `LineItem` + `PaymentGateway`).
        if let Some(cands) = by_qualified_name.get(clean_spec) {
            for &c in cands {
                results.push((c, 0.98));
            }
            if let Some((parent_qname, _)) = clean_spec.rsplit_once('.') {
                if let Some(parent_cands) = by_qualified_name.get(parent_qname) {
                    for &pc in parent_cands {
                        if self.graph[pc].file_path != src_file {
                            results.push((pc, 0.94));
                        }
                    }
                }
            }
        } else if let Some(tail) = clean_spec
            .rsplit(&['.', ':', '/', '\\'][..])
            .next()
            .filter(|t| !t.is_empty() && *t != "*")
        {
            if let Some(cands) = by_short_name.get(tail) {
                for &c in cands {
                    if self.graph[c].file_path != src_file {
                        results.push((c, 0.92));
                    }
                }
            }
        }

        results.sort_by(|a, b| {
            b.1.partial_cmp(&a.1)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.0.index().cmp(&b.0.index()))
        });
        results.dedup_by_key(|(idx, _)| *idx);
        results.truncate(6);
        results
    }

    #[allow(clippy::too_many_arguments)]
    fn resolve_symbol_ref(
        &self,
        src_file: &str,
        src_idx: NodeIndex,
        src_lang: LanguageId,
        target_name: &str,
        qualifier: Option<&str>,
        kind: RelationKind,
        imp_files: Option<&FxHashSet<String>>,
        imp_syms: Option<&FxHashSet<NodeIndex>>,
        by_short_name: &FxHashMap<String, Vec<NodeIndex>>,
        by_qualified_name: &FxHashMap<String, Vec<NodeIndex>>,
    ) -> Vec<(NodeIndex, f32)> {
        if is_universal_builtin_call(target_name, kind) {
            return Vec::new();
        }

        // 1. Direct qualified lookup (`Qualifier.target_name`)
        if let Some(q) = qualifier {
            let q_key = format!("{q}.{target_name}");
            if let Some(cands) = by_qualified_name.get(&q_key) {
                let filtered: Vec<(NodeIndex, f32)> = cands
                    .iter()
                    .copied()
                    .filter(|&c| self.kind_compatible(kind, self.graph[c].kind))
                    .map(|c| (c, 0.98))
                    .collect();
                if !filtered.is_empty() {
                    return filtered;
                }
            }
        }

        let Some(cands) = by_short_name.get(target_name) else {
            return Vec::new();
        };

        let src_dir = src_file.rsplit_once('/').map(|(d, _)| d).unwrap_or("");
        let src_qname_prefix = self.graph[src_idx]
            .qualified_name
            .rsplit_once('.')
            .map(|(p, _)| p)
            .unwrap_or("");

        let mut ranked: Vec<(NodeIndex, f32)> = Vec::new();
        for &cand_idx in cands {
            let cand = &self.graph[cand_idx];
            if !self.kind_compatible(kind, cand.kind) {
                continue;
            }
            // Prefer same language (except C <-> Cpp headers and TS <-> JS interop!)
            let lang_ok = cand.language == src_lang
                || matches!(
                    (src_lang, cand.language),
                    (LanguageId::Cpp, LanguageId::C)
                        | (LanguageId::C, LanguageId::Cpp)
                        | (LanguageId::TypeScript, LanguageId::JavaScript)
                        | (LanguageId::JavaScript, LanguageId::TypeScript)
                        | (LanguageId::Kotlin, LanguageId::Java)
                        | (LanguageId::Java, LanguageId::Kotlin)
                );
            if !lang_ok {
                continue;
            }

            let qual_matches = qualifier.is_some_and(|q| {
                cand.qualified_name
                    .to_ascii_lowercase()
                    .contains(&q.to_ascii_lowercase())
            });

            let mut score: f32;
            if cand.file_path == src_file {
                // Tier 1: Same-file definition (highest boost if inside same class/struct container!)
                score = if !src_qname_prefix.is_empty()
                    && cand.qualified_name.starts_with(src_qname_prefix)
                {
                    0.99
                } else {
                    0.96
                };
            } else if imp_syms.is_some_and(|s| s.contains(&cand_idx))
                || imp_files.is_some_and(|f| f.contains(&cand.file_path))
            {
                // Tier 2: Explicitly imported file or symbol
                score = 0.95;
            } else if !src_dir.is_empty() && cand.file_path.starts_with(src_dir) {
                // Tier 3: Same package / directory sibling (Java, Go, C#, Kotlin, Swift, C)
                score = 0.88;
            } else if cands.len() == 1 && cand.is_exported {
                // Tier 4a: Workspace-unique exported symbol
                score = 0.72;
            } else if qual_matches {
                // Tier 4b: Qualifier explicitly disambiguates the owner type
                score = 0.70;
            } else if matches!(
                kind,
                RelationKind::Extends
                    | RelationKind::Implements
                    | RelationKind::Injects
                    | RelationKind::TypeOf
                    | RelationKind::Returns
                    | RelationKind::ParameterType
                    | RelationKind::Throws
                    | RelationKind::Catches
            ) && cand.is_exported
                && cands.len() <= 3
            {
                score = 0.66;
            } else {
                // Avoid creating false hub edges to ambiguous unrelated symbols across the workspace
                continue;
            }

            if qual_matches {
                score = (score + 0.05).min(0.99);
            }

            ranked.push((cand_idx, score));
        }

        ranked.sort_by(|a, b| {
            b.1.partial_cmp(&a.1)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.0.index().cmp(&b.0.index()))
        });

        // Keep top match (plus co-equal top-tier matches if tied within 0.01, e.g. interface + concrete impl)
        if let Some(&(_, best_score)) = ranked.first() {
            ranked.retain(|&(_, s)| best_score - s <= 0.03);
            ranked.truncate(2);
        }
        ranked
    }

    fn kind_compatible(&self, rel: RelationKind, target_kind: SymbolKind) -> bool {
        match rel {
            RelationKind::Calls => target_kind.is_callable() || target_kind.is_type_container(),
            RelationKind::Extends
            | RelationKind::Implements
            | RelationKind::TypeOf
            | RelationKind::Returns
            | RelationKind::ParameterType
            | RelationKind::Injects
            | RelationKind::Throws
            | RelationKind::Catches => {
                target_kind.is_type_container() || target_kind == SymbolKind::Annotation
            }
            RelationKind::Instantiates => {
                target_kind.is_type_container() || target_kind == SymbolKind::Constructor
            }
            RelationKind::Writes | RelationKind::Reads => {
                matches!(
                    target_kind,
                    SymbolKind::Field
                        | SymbolKind::Property
                        | SymbolKind::Variable
                        | SymbolKind::Constant
                )
            }
            _ => target_kind != SymbolKind::File,
        }
    }

    /// Resolve a user/MCP query string (ID, qualified name, short name, or file path) to matching `NodeIndex`es.
    pub fn resolve_symbols(&self, query: &str, file_path: Option<&str>) -> Vec<NodeIndex> {
        if let Some(&idx) = self.id_to_idx.get(query) {
            return vec![idx];
        }
        let q_norm = query.trim();
        if q_norm.is_empty() {
            return Vec::new();
        }
        let q_lower = q_norm.to_ascii_lowercase();
        let fp_norm = file_path.map(|f| f.replace('\\', "/"));

        let mut exact_non_file = Vec::new();
        let mut exact_file = Vec::new();
        let mut suffix_matches = Vec::new();

        for idx in self.graph.node_indices() {
            let n = &self.graph[idx];
            if let Some(ref fp) = fp_norm {
                if n.file_path != *fp && !n.file_path.ends_with(fp) {
                    continue;
                }
            }
            if n.qualified_name == q_norm || n.name == q_norm {
                if n.kind == SymbolKind::File {
                    exact_file.push(idx);
                } else {
                    exact_non_file.push(idx);
                }
            } else if n.file_path == q_norm {
                exact_file.push(idx);
            } else if n.name.to_ascii_lowercase() == q_lower
                || n.qualified_name
                    .to_ascii_lowercase()
                    .ends_with(&format!(".{q_lower}"))
            {
                suffix_matches.push(idx);
            }
        }

        if !exact_non_file.is_empty() {
            exact_non_file
        } else if !suffix_matches.is_empty() {
            suffix_matches
        } else {
            exact_file
        }
    }

    /// Upstream/Downstream/Both blast-radius analysis with LOW/MEDIUM/HIGH/CRITICAL risk scoring.
    pub fn compute_impact(
        &self,
        target: &str,
        direction: ImpactDirection,
        max_depth: usize,
        min_confidence: f32,
        profile: ImpactProfile,
    ) -> ImpactReport {
        compute_impact_impl(self, target, None, direction, max_depth, min_confidence, profile)
    }

    /// Blast-radius analysis with optional `file_path` disambiguation.
    pub fn compute_impact_with_file(
        &self,
        target: &str,
        file_path: Option<&str>,
        direction: ImpactDirection,
        max_depth: usize,
        min_confidence: f32,
        profile: ImpactProfile,
    ) -> ImpactReport {
        compute_impact_impl(
            self,
            target,
            file_path,
            direction,
            max_depth,
            min_confidence,
            profile,
        )
    }

    /// 360-degree symbol context (callers, callees, importers, type refs, cluster, processes, redacted source).
    pub fn symbol_context(&self, query: &str, file_path: Option<&str>) -> Option<SymbolContext> {
        symbol_context_impl(self, query, file_path)
    }

    /// Typed N-hop local neighborhood inspection (`GET /api/v1/neighbors`).
    pub fn node_neighbors(
        &self,
        query: &str,
        file_path: Option<&str>,
        hops: usize,
    ) -> Option<NodeNeighborsReport> {
        node_neighbors_impl(self, query, file_path, hops)
    }

    /// Git diff / changed-file blast-radius report with affected test suite discovery.
    pub fn detect_changes_impact(
        &self,
        changed_files: &[String],
        max_depth: usize,
    ) -> ChangeImpactReport {
        detect_changes_impact_impl(self, changed_files, max_depth)
    }

    /// Multi-file graph-verified semantic rename planner across declarations, overrides, and call sites.
    pub fn plan_rename(
        &self,
        symbol: &str,
        new_name: &str,
        file_path: Option<&str>,
    ) -> RenamePlan {
        plan_rename_impl(self, symbol, new_name, file_path)
    }

    /// Multi-language stacktrace root-cause resolver across Java, TS/JS, Python, Rust, Go, C#, PHP, and Ruby.
    pub fn explain_failure_path(
        &self,
        stacktrace: &str,
        error_message: Option<&str>,
    ) -> FailurePathReport {
        explain_failure_path_impl(self, stacktrace, error_message)
    }

    /// Viewport-budgeted & optional N-hop local neighborhood subgraph slice for smooth 60fps Obsidian Graph Studio (`#17`).
    /// Note: `max_nodes = Some(0)` and `max_edges = Some(0)` mean uncapped (`usize::MAX`).
    pub fn subgraph_view(
        &self,
        center_query: Option<&str>,
        hops: usize,
        max_nodes: Option<usize>,
        max_edges: Option<usize>,
    ) -> (Vec<SymbolNode>, Vec<RelationEdge>, bool) {
        self.filtered_subgraph_view(
            center_query,
            hops,
            max_nodes,
            max_edges,
            &GraphFilterOptions::default(),
        )
    }

    /// Zero-clone O(N + E) filtered subgraph selector returning borrowed node references and
    /// dense index-mapped edges `(src_idx_in_nodes, dst_idx_in_nodes, &RelationEdge)`.
    /// Skips degree computation/sorting completely when uncapped (`max_nodes` is `None` or `Some(0)`).
    pub fn collect_filtered_refs<'a>(
        &'a self,
        center_query: Option<&str>,
        hops: usize,
        max_nodes: Option<usize>,
        max_edges: Option<usize>,
        filters: &GraphFilterOptions,
    ) -> (Vec<&'a SymbolNode>, Vec<(usize, usize, &'a RelationEdge)>, bool) {
        let node_cap = match max_nodes {
            None | Some(0) => usize::MAX,
            Some(n) => n,
        };
        let edge_cap = match max_edges {
            None | Some(0) => usize::MAX,
            Some(n) => n,
        };

        let norm_prefix = filters.file_prefix.as_deref().map(|p| {
            p.replace('\\', "/")
                .trim_start_matches("./")
                .trim_start_matches('/')
                .trim_end_matches('/')
                .to_string()
        });
        let prefix_with_slash = norm_prefix
            .as_deref()
            .filter(|s| !s.is_empty())
            .map(|p| format!("{p}/"));

        let matches_node = |n: &SymbolNode| -> bool {
            if filters.include_files == Some(false) && n.kind == SymbolKind::File {
                return false;
            }
            if !filters.kinds.is_empty() && !filters.kinds.contains(&n.kind) {
                return false;
            }
            if !filters.languages.is_empty() && !filters.languages.contains(&n.language) {
                return false;
            }
            if let Some(ref pfx) = norm_prefix {
                if !pfx.is_empty() {
                    let fp = n.file_path.as_str();
                    if !(fp == pfx
                        || fp.starts_with(pfx)
                        || prefix_with_slash
                            .as_deref()
                            .is_some_and(|ps| fp.starts_with(ps)))
                    {
                        return false;
                    }
                }
            }
            true
        };

        let mut candidate_indices: Vec<NodeIndex> = if let Some(center) = center_query {
            let seeds = self.resolve_symbols(center, None);
            let mut visited: FxHashSet<NodeIndex> = seeds.iter().copied().collect();
            let mut q: VecDeque<(NodeIndex, usize)> = seeds.into_iter().map(|s| (s, 0)).collect();
            let max_hops = hops.clamp(1, 6);
            while let Some((curr, d)) = q.pop_front() {
                if d >= max_hops {
                    continue;
                }
                for dir in [Direction::Incoming, Direction::Outgoing] {
                    for e in self.graph.edges_directed(curr, dir) {
                        if !filters.edge_kinds.is_empty()
                            && !filters.edge_kinds.contains(&e.weight().kind)
                        {
                            continue;
                        }
                        let nbr = match dir {
                            Direction::Incoming => e.source(),
                            Direction::Outgoing => e.target(),
                        };
                        if visited.insert(nbr) {
                            q.push_back((nbr, d + 1));
                        }
                    }
                }
            }
            visited
                .into_iter()
                .filter(|&idx| matches_node(&self.graph[idx]))
                .collect()
        } else {
            self.graph
                .node_indices()
                .filter(|&idx| matches_node(&self.graph[idx]))
                .collect()
        };

        let total_candidates = candidate_indices.len();
        if candidate_indices.len() > node_cap {
            let mut ranked: Vec<(NodeIndex, usize)> = candidate_indices
                .into_iter()
                .map(|idx| {
                    let deg = self.graph.edges_directed(idx, Direction::Incoming).count()
                        + self.graph.edges_directed(idx, Direction::Outgoing).count();
                    (idx, deg)
                })
                .collect();
            ranked.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.index().cmp(&b.0.index())));
            ranked.truncate(node_cap);
            candidate_indices = ranked.into_iter().map(|(i, _)| i).collect();
        }

        // Dense O(1) mapping from petgraph NodeIndex -> output position (avoids FxHashSet on edge pass!)
        let mut out_pos = vec![u32::MAX; self.graph.node_count()];
        let mut nodes: Vec<&'a SymbolNode> = Vec::with_capacity(candidate_indices.len());
        for (pos, idx) in candidate_indices.into_iter().enumerate() {
            out_pos[idx.index()] = pos as u32;
            nodes.push(&self.graph[idx]);
        }

        let mut edges: Vec<(usize, usize, &'a RelationEdge)> =
            Vec::with_capacity(self.graph.edge_count().min(edge_cap));
        let mut edge_truncated = false;
        for e in self.graph.edge_references() {
            let s_pos = out_pos[e.source().index()];
            if s_pos == u32::MAX {
                continue;
            }
            let t_pos = out_pos[e.target().index()];
            if t_pos == u32::MAX {
                continue;
            }
            let ew = e.weight();
            if !filters.edge_kinds.is_empty() && !filters.edge_kinds.contains(&ew.kind) {
                continue;
            }
            if edges.len() >= edge_cap {
                edge_truncated = true;
                break;
            }
            edges.push((s_pos as usize, t_pos as usize, ew));
        }

        let truncated = total_candidates > nodes.len() || edge_truncated;
        (nodes, edges, truncated)
    }

    /// Server-side filtered, compact-capable viewport subgraph slice for 10k-25k+ graphs.
    pub fn filtered_subgraph_view(
        &self,
        center_query: Option<&str>,
        hops: usize,
        max_nodes: Option<usize>,
        max_edges: Option<usize>,
        filters: &GraphFilterOptions,
    ) -> (Vec<SymbolNode>, Vec<RelationEdge>, bool) {
        let (node_refs, edge_refs, truncated) =
            self.collect_filtered_refs(center_query, hops, max_nodes, max_edges, filters);
        let nodes: Vec<SymbolNode> = node_refs
            .into_iter()
            .map(|n| {
                if filters.compact {
                    compact_symbol_node(n)
                } else {
                    n.clone()
                }
            })
            .collect();
        let edges: Vec<RelationEdge> = edge_refs
            .into_iter()
            .map(|(_, _, ew)| {
                let mut edge_out = ew.clone();
                edge_out.ensure_id();
                if filters.compact {
                    edge_out.call_site = None;
                }
                edge_out
            })
            .collect();
        (nodes, edges, truncated)
    }

    /// Typed wrapper around `subgraph_view` returning `SubgraphView`.
    pub fn viewport_subgraph(
        &self,
        center_query: Option<&str>,
        hops: usize,
        max_nodes: Option<usize>,
        max_edges: Option<usize>,
    ) -> SubgraphView {
        let total_nodes = self.node_count();
        let total_edges = self.edge_count();
        let (nodes, edges, truncated) = self.subgraph_view(center_query, hops, max_nodes, max_edges);
        SubgraphView {
            nodes,
            edges,
            truncated,
            total_nodes,
            total_edges,
        }
    }

    /// Live memory & graph cardinality telemetry for `/api/v1/health` (`#17`).
    pub fn memory_stats(&self) -> GraphMemoryStats {
        let node_bytes: usize = self
            .graph
            .node_weights()
            .map(|n| std::mem::size_of::<SymbolNode>() + n.estimated_heap_bytes())
            .sum();
        let edge_bytes: usize = self
            .graph
            .edge_weights()
            .map(|e| std::mem::size_of::<RelationEdge>() + e.estimated_heap_bytes())
            .sum();
        let files_bytes: usize = self
            .files
            .values()
            .map(ExtractedFile::estimated_heap_bytes)
            .sum();
        let file_count = self
            .graph
            .node_weights()
            .filter(|n| n.kind == SymbolKind::File)
            .count();

        GraphMemoryStats {
            node_count: self.node_count(),
            edge_count: self.edge_count(),
            cluster_count: self.clusters.len(),
            process_count: self.processes.len(),
            file_count,
            estimated_heap_bytes: node_bytes + edge_bytes + files_bytes,
        }
    }

    pub fn node_count(&self) -> usize {
        self.graph.node_count()
    }

    pub fn edge_count(&self) -> usize {
        self.graph.edge_count()
    }

    pub fn nodes(&self) -> Vec<SymbolNode> {
        self.graph.node_weights().cloned().collect()
    }

    pub fn edges(&self) -> Vec<RelationEdge> {
        self.graph.edge_weights().cloned().collect()
    }

    /// Zero-clone iterator over all `SymbolNode`s in the graph.
    pub fn node_weights(&self) -> impl Iterator<Item = &SymbolNode> {
        self.graph.node_weights()
    }

    /// Zero-clone iterator over all `RelationEdge`s in the graph.
    pub fn edge_weights(&self) -> impl Iterator<Item = &RelationEdge> {
        self.graph.edge_weights()
    }

    /// Direct O(1) node lookup by canonical symbol ID without cloning the graph.
    pub fn node_by_id(&self, id: &str) -> Option<&SymbolNode> {
        self.id_to_idx.get(id).map(|&idx| &self.graph[idx])
    }

    /// Direct O(1) node lookup by `petgraph::NodeIndex` without cloning the graph.
    pub fn node_by_index(&self, idx: NodeIndex) -> Option<&SymbolNode> {
        self.graph.node_weight(idx)
    }

    /// Full-graph node counts grouped by `SymbolKind` (unaffected by viewport truncation).
    pub fn node_counts_by_kind(&self) -> BTreeMap<SymbolKind, usize> {
        let mut counts = BTreeMap::new();
        for n in self.graph.node_weights() {
            *counts.entry(n.kind).or_insert(0) += 1;
        }
        counts
    }

    /// Full-graph edge counts grouped by `RelationKind` (unaffected by viewport truncation).
    pub fn edge_counts_by_kind(&self) -> BTreeMap<RelationKind, usize> {
        let mut counts = BTreeMap::new();
        for e in self.graph.edge_weights() {
            *counts.entry(e.kind).or_insert(0) += 1;
        }
        counts
    }

    pub fn clusters(&self) -> &[FunctionalCluster] {
        &self.clusters
    }

    pub fn processes(&self) -> &[ExecutionFlow] {
        &self.processes
    }

    pub fn pdg_data(&self) -> &PdgIndexData {
        &self.pdg
    }

    /// Query CFG / Control-Dependence (`controls`) / Reaching-Definitions (`flows`) for a target function or file.
    pub fn pdg_query(
        &self,
        target: &str,
        mode: PdgQueryMode,
        limit: usize,
    ) -> PdgQueryReport {
        pdg_query_impl(self, target, mode, limit)
    }

    /// Forward CDG + Reaching-Definitions + Inter-procedural statement-level PDG blast radius (`--pdg`).
    pub fn compute_pdg_impact(
        &self,
        target: &str,
        line: Option<u32>,
        max_depth: usize,
    ) -> PdgImpactReport {
        compute_pdg_impact_impl(self, target, line, max_depth)
    }

    /// Query detected intra/inter-procedural taint paths and sanitizer kills.
    pub fn explain_taint(
        &self,
        target: Option<&str>,
        sink_kind: Option<SinkKind>,
        limit: usize,
    ) -> TaintExplainReport {
        explain_taint_impl(self, target, sink_kind, limit)
    }

    pub fn language_breakdown(&self) -> BTreeMap<LanguageId, usize> {
        let mut map = BTreeMap::new();
        for n in self.graph.node_weights() {
            if n.kind == SymbolKind::File {
                *map.entry(n.language).or_insert(0) += 1;
            }
        }
        if map.is_empty() {
            for n in self.graph.node_weights() {
                *map.entry(n.language).or_insert(0) += 1;
            }
        }
        map
    }
}

#[derive(Default)]
struct FileIndex {
    by_full_path: FxHashMap<String, NodeIndex>,
    by_stem: FxHashMap<String, Vec<NodeIndex>>,
    by_stem_suffix: FxHashMap<String, Vec<NodeIndex>>,
}

impl FileIndex {
    fn insert(&mut self, full_path: String, stem: String, idx: NodeIndex) {
        self.by_full_path.insert(full_path, idx);
        self.by_stem.entry(stem.clone()).or_default().push(idx);
        self.by_stem_suffix
            .entry(stem.clone())
            .or_default()
            .push(idx);
        for (byte_pos, ch) in stem.char_indices() {
            if ch == '/' {
                let suffix = &stem[byte_pos + 1..];
                if !suffix.is_empty() {
                    self.by_stem_suffix
                        .entry(suffix.to_string())
                        .or_default()
                        .push(idx);
                }
            }
        }
    }

    fn match_candidate(&self, candidate: &str, out: &mut Vec<(NodeIndex, f32)>, conf: f32) {
        if candidate.is_empty() {
            return;
        }
        if let Some(idxs) = self.by_stem_suffix.get(candidate) {
            for &idx in idxs {
                out.push((idx, conf));
            }
        }
        for (byte_pos, ch) in candidate.char_indices() {
            if ch == '/' {
                let suffix = &candidate[byte_pos + 1..];
                if !suffix.is_empty() {
                    if let Some(idxs) = self.by_stem.get(suffix) {
                        for &idx in idxs {
                            out.push((idx, conf));
                        }
                    }
                }
            }
        }
    }
}

fn compact_symbol_node(n: &SymbolNode) -> SymbolNode {
    let mut compact_meta = BTreeMap::new();
    for key in ["http_method", "route_path", "springLayer", "db_model"] {
        if let Some(v) = n.metadata.get(key) {
            compact_meta.insert(key.to_string(), v.clone());
        }
    }
    SymbolNode {
        id: n.id.clone(),
        file_path: n.file_path.clone(),
        kind: n.kind,
        language: n.language,
        name: n.name.clone(),
        qualified_name: n.qualified_name.clone(),
        start_line: n.start_line,
        end_line: n.end_line,
        visibility: n.visibility.clone(),
        signature: None,
        doc_comment: None,
        is_exported: n.is_exported,
        cluster_id: n.cluster_id.clone(),
        metadata: compact_meta,
    }
}

fn strip_ext(path: &str) -> String {
    path.rsplit_once('.')
        .map(|(s, _)| s.to_string())
        .unwrap_or_else(|| path.to_string())
}

fn strip_known_code_ext(spec: &str) -> String {
    for ext in [
        ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".rs", ".go", ".h", ".hpp", ".c",
        ".cpp", ".cs", ".php", ".rb", ".kt", ".swift", ".java",
    ] {
        if let Some(stripped) = spec.strip_suffix(ext) {
            return stripped.to_string();
        }
    }
    spec.to_string()
}

fn resolve_relative_posix(base_dir: &str, rel_spec: &str) -> String {
    let mut stack: Vec<&str> = base_dir.split('/').filter(|s| !s.is_empty()).collect();
    for seg in rel_spec.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                stack.pop();
            }
            other => stack.push(other),
        }
    }
    strip_known_code_ext(&stack.join("/"))
}

fn resolve_python_relative_import(base_dir: &str, rel_spec: &str) -> String {
    let dots = rel_spec.bytes().take_while(|&b| b == b'.').count();
    let rest = &rel_spec[dots..];
    let mut stack: Vec<&str> = base_dir.split('/').filter(|s| !s.is_empty()).collect();
    for _ in 1..dots {
        stack.pop();
    }
    for seg in rest.split('.').filter(|s| !s.is_empty()) {
        stack.push(seg);
    }
    if rest.is_empty() {
        stack.push("__init__");
    }
    stack.join("/")
}

fn is_universal_builtin_call(name: &str, kind: RelationKind) -> bool {
    if kind != RelationKind::Calls {
        return false;
    }
    matches!(
        name,
        "println"
            | "print"
            | "eprintln"
            | "format"
            | "len"
            | "is_empty"
            | "isEmpty"
            | "isNotEmpty"
            | "iter"
            | "into_iter"
            | "collect"
            | "unwrap"
            | "expect"
            | "clone"
            | "to_string"
            | "toString"
            | "equals"
            | "hashCode"
            | "push"
            | "pop"
            | "map"
            | "filter"
            | "forEach"
            | "findFirst"
            | "orElse"
            | "stream"
            | "array_map"
            | "count"
            | "sizeof"
            | "assert"
            | "check"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use vg_lang::WorkspaceIndexer;

    #[test]
    fn cross_file_resolution_polymorphic_dispatch_clusters_processes_and_impact_work_end_to_end() {
        let f_iface = WorkspaceIndexer::extract_source(
            "shop",
            "src/pay/PaymentGateway.java",
            r#"
            package com.shop.pay;
            public interface PaymentGateway {
                Receipt charge(OrderItem item);
            }
            "#,
            LanguageId::Java,
        )
        .unwrap();

        let f_impl = WorkspaceIndexer::extract_source(
            "shop",
            "src/pay/StripeGateway.java",
            r#"
            package com.shop.pay;
            public class StripeGateway implements PaymentGateway {
                public Receipt charge(OrderItem item) {
                    return computeFee(item);
                }
                private Receipt computeFee(OrderItem item) {
                    return null;
                }
            }
            "#,
            LanguageId::Java,
        )
        .unwrap();

        let f_ctrl = WorkspaceIndexer::extract_source(
            "shop",
            "src/web/OrderController.java",
            r#"
            package com.shop.web;
            import com.shop.pay.PaymentGateway;
            @RestController
            @RequestMapping("/api/orders")
            public class OrderController {
                private final PaymentGateway gateway;
                @PostMapping("/checkout")
                public List<Receipt> processCheckout(List<OrderItem> items) {
                    validateItems(items);
                    return items.stream().map(i -> gateway.charge(i)).collect();
                }
                private void validateItems(List<OrderItem> items) {}
            }
            "#,
            LanguageId::Java,
        )
        .unwrap();

        let f_test = WorkspaceIndexer::extract_source(
            "shop",
            "src/test/OrderControllerTest.java",
            r#"
            package com.shop.web;
            public class OrderControllerTest {
                public void testCheckout() {
                    new OrderController().processCheckout(null);
                }
            }
            "#,
            LanguageId::Java,
        )
        .unwrap();

        let cg = CodeGraph::from_extracted("shop", vec![f_iface, f_impl, f_ctrl, f_test]);

        assert!(!cg.clusters().is_empty(), "expected Louvain clusters");
        assert!(!cg.processes().is_empty(), "expected traced ExecutionFlows");

        // Verify polymorphic flow crosses `OrderController.processCheckout -> PaymentGateway.charge -> StripeGateway.charge -> computeFee`!
        let has_deep_flow = cg.processes().iter().any(|p| {
            let names: Vec<&str> = p.steps.iter().map(|s| s.qualified_name.as_str()).collect();
            names.iter().any(|q| q.ends_with("processCheckout"))
                && names.iter().any(|q| q.ends_with("computeFee"))
        });
        assert!(
            has_deep_flow,
            "expected ExecutionFlow to traverse lambda call + interface dispatch to computeFee; got: {:?}",
            cg.processes()
        );

        // Upstream blast radius on `computeFee` should reach `StripeGateway.charge`, `PaymentGateway.charge`, `processCheckout`, and `testCheckout`!
        let impact = cg.compute_impact(
            "computeFee",
            ImpactDirection::Upstream,
            5,
            0.3,
            ImpactProfile::CallGraph,
        );
        assert!(
            impact.blast_radius_count >= 3,
            "expected >=3 upstream callers on computeFee, got: {:?}",
            impact
        );
        assert!(!impact.affected_processes.is_empty());

        // Symbol context on `processCheckout`
        let ctx = cg.symbol_context("processCheckout", None).expect("context");
        assert!(!ctx.callees.is_empty());
        assert!(ctx.cluster.is_some());

        // Git change impact on `StripeGateway.java` should discover `OrderControllerTest.java`!
        let chg = cg.detect_changes_impact(&["src/pay/StripeGateway.java".to_string()], 5);
        assert!(
            chg.affected_tests
                .iter()
                .any(|t| t.ends_with("OrderControllerTest.java")),
            "expected affected_tests to include OrderControllerTest.java, got {:?}",
            chg.affected_tests
        );

        // Rename plan on `charge` should include both interface, override, and call site
        let rplan = cg.plan_rename("charge", "authorizePayment", Some("StripeGateway.java"));
        assert!(
            rplan.edits.len() >= 2,
            "expected multi-file rename edits, got {:?}",
            rplan
        );

        // Memory stats & Obsidian local neighborhood subgraph
        let mem = cg.memory_stats();
        assert_eq!(mem.file_count, 4);
        assert!(mem.estimated_heap_bytes > 0 && mem.estimated_heap_bytes < 5 * 1024 * 1024);

        let sub = cg.viewport_subgraph(Some("processCheckout"), 2, Some(8), Some(20));
        assert!(!sub.nodes.is_empty() && sub.nodes.len() <= 8);
    }

    #[test]
    fn incremental_apply_preserves_cross_file_inbound_edges() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(
            tmp.path().join("lib.py"),
            "def compute_tax(x):\n    return x * 2\n",
        )
        .unwrap();
        std::fs::write(
            tmp.path().join("api.py"),
            "from lib import compute_tax\ndef handle_order(v):\n    return compute_tax(v)\n",
        )
        .unwrap();

        let b1 = WorkspaceIndexer::index_directory("inc", tmp.path(), &HashMap::new()).unwrap();
        let digests1 = b1.digests.clone();
        let mut cg = CodeGraph::from_extracted("inc", b1.added_or_modified);

        let imp1 = cg.compute_impact(
            "compute_tax",
            ImpactDirection::Upstream,
            3,
            0.3,
            ImpactProfile::CallGraph,
        );
        assert_eq!(imp1.blast_radius_count, 1);

        // Modify ONLY `lib.py` (`api.py` is unchanged!). In legacy VibeGraph `DETACH DELETE` lost inbound edges;
        // here `apply_incremental` must preserve `handle_order -> compute_tax`!
        std::fs::write(
            tmp.path().join("lib.py"),
            "def compute_tax(x):\n    return helper_rate(x)\ndef helper_rate(x):\n    return x * 3\n",
        )
        .unwrap();

        let b2 = WorkspaceIndexer::index_directory("inc", tmp.path(), &digests1).unwrap();
        assert_eq!(b2.added_or_modified.len(), 1);
        assert_eq!(b2.unchanged_paths.len(), 1);
        cg.apply_incremental(b2);

        let imp2 = cg.compute_impact(
            "helper_rate",
            ImpactDirection::Upstream,
            4,
            0.3,
            ImpactProfile::CallGraph,
        );
        assert_eq!(
            imp2.blast_radius_count, 2,
            "expected helper_rate <- compute_tax <- handle_order preserved across incremental update!"
        );
    }

    #[test]
    fn multi_language_stacktraces_resolve_accurately() {
        let py = WorkspaceIndexer::extract_source(
            "trace_demo",
            "py/ledger.py",
            "class SqliteLedger:\n    def record_entry(self, x):\n        if x == 0:\n            raise ValueError('zero')\n",
            LanguageId::Python,
        )
        .unwrap();
        let py_svc = WorkspaceIndexer::extract_source(
            "trace_demo",
            "py/order_service.py",
            "from ledger import SqliteLedger\ndef post_settlement(items):\n    return [SqliteLedger().record_entry(i) for i in items]\n",
            LanguageId::Python,
        )
        .unwrap();
        let rs = WorkspaceIndexer::extract_source(
            "trace_demo",
            "rs/storage.rs",
            "pub struct Vault;\nimpl Vault {\n    pub fn compute_digest(&self, x: u64) {\n        assert!(x > 0);\n    }\n}\n",
            LanguageId::Rust,
        )
        .unwrap();

        let cg = CodeGraph::from_extracted("trace_demo", vec![py, py_svc, rs]);

        let py_trace = r#"Traceback (most recent call last):
  File "py/order_service.py", line 3, in post_settlement
    return [SqliteLedger().record_entry(i) for i in items]
  File "py/ledger.py", line 4, in record_entry
    raise ValueError('zero')
ValueError: zero"#;
        let py_rep = cg.explain_failure_path(py_trace, Some("ValueError: zero"));
        assert_eq!(py_rep.frames.len(), 2);
        assert_eq!(py_rep.root_cause_candidates[0].name, "record_entry");

        let rs_trace = r#"thread 'main' panicked at rs/storage.rs:4:9:
assertion failed: x > 0
stack backtrace:
   0: trace_demo::storage::Vault::compute_digest
             at ./rs/storage.rs:4:9"#;
        let rs_rep = cg.explain_failure_path(rs_trace, Some("assertion failed"));
        assert!(!rs_rep.root_cause_candidates.is_empty());
        assert_eq!(rs_rep.root_cause_candidates[0].name, "compute_digest");
    }

    #[test]
    fn computes_pdg_cdg_reaching_defs_and_interproc_taint_with_sanitizer_kills() {
        use vg_lang::{extract_file_from_str_with_options, ExtractOptions};

        let opts = ExtractOptions {
            enable_pdg: true,
            custom_queries: None,
        };
        let route_src = r#"
import { runRawQuery } from './repo';

export function handleUserRequest(req, res) {
  const userId = req.query;
  const htmlSafe = escapeHtml(userId);
  res.send(htmlSafe);
  if (!userId) {
    return null;
  }
  runRawQuery(userId);
  db.query(htmlSafe);
  return htmlSafe;
}
"#;
        let repo_src = r#"
export function runRawQuery(id) {
  return db.query(id);
}
"#;
        let py_src = r#"
import os

def exec_report(request):
    cmd = request.args.get("cmd")
    os.system(cmd)
"#;

        let f1 = extract_file_from_str_with_options(
            "pdg_demo",
            "src/handler.ts",
            route_src,
            LanguageId::TypeScript,
            FileDigest {
                file_path: "src/handler.ts".to_string(),
                sha256: "h1".to_string(),
                size_bytes: route_src.len() as u64,
                language: LanguageId::TypeScript,
                last_modified_ms: 0,
            },
            &opts,
        )
        .unwrap();
        let f2 = extract_file_from_str_with_options(
            "pdg_demo",
            "src/repo.ts",
            repo_src,
            LanguageId::TypeScript,
            FileDigest {
                file_path: "src/repo.ts".to_string(),
                sha256: "h2".to_string(),
                size_bytes: repo_src.len() as u64,
                language: LanguageId::TypeScript,
                last_modified_ms: 0,
            },
            &opts,
        )
        .unwrap();
        let f3 = extract_file_from_str_with_options(
            "pdg_demo",
            "py/jobs.py",
            py_src,
            LanguageId::Python,
            FileDigest {
                file_path: "py/jobs.py".to_string(),
                sha256: "h3".to_string(),
                size_bytes: py_src.len() as u64,
                language: LanguageId::Python,
                last_modified_ms: 0,
            },
            &opts,
        )
        .unwrap();

        let cg = CodeGraph::from_extracted_with_pdg("pdg_demo", vec![f1, f2, f3], true);
        let pdg = cg.pdg_data();
        assert!(pdg.enabled);
        assert!(pdg.stats.functions_analyzed >= 3);
        assert!(pdg.stats.basic_blocks >= 8);
        assert!(pdg.stats.cdg_edges >= 1);
        assert!(pdg.stats.reaching_def_edges >= 3);

        // Sanitizer kill for XSS (`escapeHtml` -> `res.send(htmlSafe)` does NOT trigger XSS!)
        assert!(
            pdg.sanitizer_kills
                .iter()
                .any(|k| k.sanitizer == "escapeHtml" && k.neutralizes.contains(&SinkKind::Xss)),
            "expected XSS sanitizer kill; got {:?}",
            pdg.sanitizer_kills
        );
        assert!(
            !pdg.taint_findings.iter().any(|f| f.sink_kind == SinkKind::Xss),
            "escapeHtml should have neutralized XSS; findings: {:?}",
            pdg.taint_findings
        );

        // Kind-aware sanitizer DOES NOT kill SqlInjection on `db.query(htmlSafe)`!
        assert!(
            pdg.taint_findings
                .iter()
                .any(|f| f.sink_kind == SinkKind::SqlInjection && !f.interprocedural),
            "escapeHtml must NOT neutralize SqlInjection; findings: {:?}",
            pdg.taint_findings
        );

        // Inter-procedural taint from `handleUserRequest` -> `runRawQuery` -> `db.query(id)`
        assert!(
            pdg.taint_findings
                .iter()
                .any(|f| f.interprocedural && f.sink_kind == SinkKind::SqlInjection),
            "expected inter-procedural SQLi finding; findings: {:?}",
            pdg.taint_findings
        );

        // Python CommandInjection
        assert!(
            pdg.taint_findings
                .iter()
                .any(|f| f.sink_kind == SinkKind::CommandInjection && f.file_path == "py/jobs.py"),
            "expected Python os.system command-injection finding; findings: {:?}",
            pdg.taint_findings
        );

        let q_cdg = cg.pdg_query("handleUserRequest", PdgQueryMode::Controls, 50);
        assert!(q_cdg.pdg_enabled);
        assert!(!q_cdg.controls.is_empty());

        let q_flows = cg.pdg_query("handleUserRequest", PdgQueryMode::Flows, 50);
        assert!(!q_flows.flows.is_empty());

        let q_cfg = cg.pdg_query("handleUserRequest", PdgQueryMode::Cfg, 50);
        assert!(!q_cfg.blocks.is_empty());

        let impact = cg.compute_pdg_impact("handleUserRequest", Some(5), 3);
        assert!(impact.pdg_enabled);
        assert!(impact.affected_statement_count >= 2);
        assert!(impact.interprocedural_callees.iter().any(|c| c.contains("runRawQuery")));

        let taint_rep = cg.explain_taint(None, None, 20);
        assert!(taint_rep.pdg_enabled);
        assert!(!taint_rep.findings.is_empty());
    }

    #[test]
    fn phase2_subgraph_uncapped_compact_neighbors_context_and_enriched_flows() {
        let ctrl_src = r#"package com.acme;

@Entity
public class OrderModel {
    public String id;
}

@RestController
@RequestMapping("/api/orders")
@RequiredArgsConstructor
public class OrderController {
    private final OrderService service;

    @PostMapping
    public OrderModel createOrder() {
        return service.saveOrder();
    }
}
"#;
        let svc_src = r#"package com.acme;

@Service
public class OrderService {
    public OrderModel saveOrder() {
        return persistOrder();
    }

    public OrderModel persistOrder() {
        return new OrderModel();
    }
}
"#;
        let f1 = WorkspaceIndexer::extract_source("acme", "src/OrderController.java", ctrl_src, LanguageId::Java).unwrap();
        let f2 = WorkspaceIndexer::extract_source("acme", "src/OrderService.java", svc_src, LanguageId::Java).unwrap();
        let cg = CodeGraph::from_extracted("acme", vec![f1, f2]);

        // 1. max_nodes=Some(0) & max_edges=Some(0) must mean uncapped (NOT empty!)
        let (all_nodes, all_edges, truncated) = cg.subgraph_view(None, 2, Some(0), Some(0));
        assert!(!truncated);
        assert_eq!(all_nodes.len(), cg.node_count());
        assert_eq!(all_edges.len(), cg.edge_count());
        assert!(all_edges.iter().all(|e| e.id.is_some()));

        // 2. Compact + filtered subgraph strips signature/doc_comment and excludes File nodes
        let filters = GraphFilterOptions {
            kinds: vec![SymbolKind::Class, SymbolKind::Method, SymbolKind::Route],
            edge_kinds: vec![],
            languages: vec![LanguageId::Java],
            file_prefix: Some("src".to_string()),
            include_files: Some(false),
            compact: true,
        };
        let (filt_nodes, _filt_edges, _) = cg.filtered_subgraph_view(None, 2, Some(0), Some(0), &filters);
        assert!(!filt_nodes.is_empty());
        assert!(filt_nodes.iter().all(|n| n.kind != SymbolKind::File && n.signature.is_none()));

        // 3. Enriched ExecutionFlow has http_method, route_path, domain, edge_ids, step metadata, and db_model step
        let http_flow = cg
            .processes()
            .iter()
            .find(|p| p.entry_kind == "http_route")
            .expect("expected http_route ExecutionFlow");
        assert_eq!(http_flow.http_method.as_deref(), Some("POST"));
        assert_eq!(http_flow.route_path.as_deref(), Some("/api/orders"));
        assert_eq!(http_flow.domain.as_deref(), Some("Order"));
        assert!(!http_flow.edge_ids.is_empty());
        assert!(http_flow.file_count >= 1);
        assert!(http_flow.steps.iter().all(|s| !s.name.is_empty() && s.kind.is_some()));

        // 4. SymbolContext populates incoming/outgoing without multi-edge same-pair drops
        let ctx = cg.symbol_context("saveOrder", Some("src/OrderService.java")).expect("ctx");
        assert!(!ctx.incoming.is_empty());
        assert!(!ctx.outgoing.is_empty());
        assert!(ctx.callers.iter().any(|c| c.name == "createOrder"));
        assert!(ctx.callees.iter().any(|c| c.name == "persistOrder"));

        // 5. NodeNeighbors returns 1-hop typed connections & induced subgraph
        let nbrs = cg.node_neighbors("saveOrder", None, 2).expect("neighbors");
        assert_eq!(nbrs.node.name, "saveOrder");
        assert!(!nbrs.incoming.is_empty());
        assert!(!nbrs.outgoing.is_empty());
        assert!(nbrs.nodes.len() >= 3);
        assert!(!nbrs.edges.is_empty());

        // 6. Impact analysis populates `affected_edges` and respects `file_path`
        let imp = cg.compute_impact_with_file(
            "persistOrder",
            Some("src/OrderService.java"),
            ImpactDirection::Upstream,
            3,
            0.0,
            ImpactProfile::Dependency,
        );
        assert!(imp.blast_radius_count >= 2);
        assert!(!imp.affected_edges.is_empty(), "expected non-empty affected_edges");
    }
}
