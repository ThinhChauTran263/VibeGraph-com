pub mod bm25;
pub mod snapshot;
pub mod tokenizer;
pub mod vector;

pub use bm25::Bm25Index;
pub use snapshot::{RegistryEntry, RepoSnapshot, SnapshotRegistry, SnapshotStore};
pub use vector::{
    DenseVectorIndex, EmbeddingProvider, FeatureHashEmbedder, HttpEmbeddingProvider,
};

use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use vg_core::{ExecutionFlow, FunctionalCluster, LanguageId, SymbolKind, SymbolNode};
use vg_graph::CodeGraph;

const RRF_K: f32 = 60.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IndexDocKind {
    Symbol,
    Cluster,
    Process,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SearchMode {
    Hybrid,
    #[serde(alias = "lexical", alias = "keyword")]
    Bm25,
    #[serde(alias = "semantic")]
    Vector,
}

impl Default for SearchMode {
    fn default() -> Self {
        Self::Hybrid
    }
}

impl SearchMode {
    pub fn from_str_loose(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "bm25" | "lexical" | "keyword" => Self::Bm25,
            "vector" | "semantic" | "dense" => Self::Vector,
            _ => Self::Hybrid,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SearchHit {
    pub doc_id: String,
    pub hit_kind: IndexDocKind,
    pub rank: usize,
    pub score: f32,
    pub bm25_score: f32,
    pub vector_score: f32,
    pub name: String,
    pub qualified_name: String,
    pub file_path: Option<String>,
    pub line: Option<u32>,
    pub language: Option<LanguageId>,
    pub symbol_kind: Option<SymbolKind>,
    pub doc_excerpt: Option<String>,
    pub cluster_id: Option<String>,
    pub process_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub symbol: Option<SymbolNode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_snippet: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HybridSearchResponse {
    pub repo_id: String,
    pub query: String,
    pub mode: SearchMode,
    pub hits: Vec<SearchHit>,
    pub processes: Vec<ExecutionFlow>,
    pub clusters: Vec<FunctionalCluster>,
}

#[derive(Debug, Clone)]
struct IndexedDocument {
    doc_id: String,
    kind: IndexDocKind,
    name: String,
    qualified_name: String,
    file_path: Option<String>,
    line: Option<u32>,
    language: Option<LanguageId>,
    symbol_kind: Option<SymbolKind>,
    doc_excerpt: Option<String>,
    cluster_id: Option<String>,
    process_id: Option<String>,
    symbol: Option<SymbolNode>,
}

/// Hybrid BM25F + Pluggable Dense Vector search index with Reciprocal Rank Fusion (`K = 60`).
/// Indexes symbols, docstrings, functional clusters, and execution flows (`processes`).
#[derive(Clone)]
pub struct HybridSearchIndex {
    pub repo_id: String,
    docs: Vec<IndexedDocument>,
    bm25: Bm25Index,
    vectors: DenseVectorIndex,
    embedder: Arc<dyn EmbeddingProvider>,
    clusters_by_id: HashMap<String, FunctionalCluster>,
    processes_by_id: HashMap<String, ExecutionFlow>,
    low_memory: bool,
}

impl std::fmt::Debug for HybridSearchIndex {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HybridSearchIndex")
            .field("repo_id", &self.repo_id)
            .field("doc_count", &self.docs.len())
            .field("vocab_size", &self.bm25.vocab_size())
            .field("low_memory", &self.low_memory)
            .finish()
    }
}

impl HybridSearchIndex {
    pub fn build_from_graph(graph: &CodeGraph, low_memory: bool) -> Result<Self> {
        let embedder: Arc<dyn EmbeddingProvider> = if low_memory {
            Arc::new(FeatureHashEmbedder::low_memory())
        } else {
            Arc::new(FeatureHashEmbedder::default())
        };
        Self::build_with_provider(graph, embedder, low_memory)
    }

    pub fn build_with_provider(
        graph: &CodeGraph,
        embedder: Arc<dyn EmbeddingProvider>,
        low_memory: bool,
    ) -> Result<Self> {
        let nodes_count = graph.node_count();
        let clusters = graph.clusters();
        let processes = graph.processes();

        let mut docs = Vec::with_capacity(nodes_count + clusters.len() + processes.len());
        let mut bm25_corpus: Vec<(String, Vec<(String, u32)>)> =
            Vec::with_capacity(nodes_count + clusters.len() + processes.len());
        let mut embed_texts: Vec<String> =
            Vec::with_capacity(nodes_count + clusters.len() + processes.len());

        // 1. Index all symbols (including `SymbolKind::File` with conservative weights so filename
        //    queries find files while code identifiers still rank above files)
        for node in graph.node_weights() {
            let (fields, embed_str) = if node.kind == SymbolKind::File {
                (
                    vec![
                        (node.name.clone(), 3),
                        (node.file_path.clone(), 4),
                        (node.kind.as_str().to_string(), 1),
                    ],
                    format!("file {} {}", node.name, node.file_path),
                )
            } else {
                let mut fields = vec![
                    (node.name.clone(), 6),
                    (node.qualified_name.clone(), 4),
                    (node.file_path.clone(), 2),
                    (node.kind.as_str().to_string(), 1),
                ];
                if let Some(sig) = &node.signature {
                    fields.push((sig.clone(), 3));
                }
                if let Some(doc) = &node.doc_comment {
                    fields.push((doc.clone(), 3));
                }
                for (k, v) in &node.metadata {
                    fields.push((format!("{} {}", k, v), 2));
                }
                let embed_str = format!(
                    "{} {} {} {} {}",
                    node.name,
                    node.qualified_name,
                    node.signature.as_deref().unwrap_or(""),
                    node.doc_comment.as_deref().unwrap_or(""),
                    node.file_path
                );
                (fields, embed_str)
            };

            let doc_excerpt = node.doc_comment.as_ref().map(|d| {
                if d.len() > 240 {
                    let mut end = 240;
                    while end > 0 && !d.is_char_boundary(end) {
                        end -= 1;
                    }
                    format!("{}...", &d[..end])
                } else {
                    d.clone()
                }
            });

            bm25_corpus.push((node.name.clone(), fields));
            embed_texts.push(embed_str);
            docs.push(IndexedDocument {
                doc_id: node.id.clone(),
                kind: IndexDocKind::Symbol,
                name: node.name.clone(),
                qualified_name: node.qualified_name.clone(),
                file_path: Some(node.file_path.clone()),
                line: Some(node.start_line),
                language: Some(node.language),
                symbol_kind: Some(node.kind),
                doc_excerpt,
                cluster_id: node.cluster_id.clone(),
                process_id: None,
                symbol: if low_memory { None } else { Some(node.clone()) },
            });
        }

        // 2. Index Functional Clusters
        let mut clusters_by_id = HashMap::with_capacity(clusters.len());
        for cluster in clusters {
            clusters_by_id.insert(cluster.cluster_id.clone(), cluster.clone());
            let kw_joined = cluster.keywords.join(" ");
            let files_joined = cluster.dominant_files.join(" ");
            let fields = vec![
                (cluster.label.clone(), 5),
                (kw_joined.clone(), 4),
                (files_joined.clone(), 2),
            ];
            embed_texts.push(format!("cluster {} {} {}", cluster.label, kw_joined, files_joined));
            bm25_corpus.push((cluster.label.clone(), fields));
            docs.push(IndexedDocument {
                doc_id: cluster.cluster_id.clone(),
                kind: IndexDocKind::Cluster,
                name: cluster.label.clone(),
                qualified_name: format!("cluster::{}", cluster.label),
                file_path: cluster.dominant_files.first().cloned(),
                line: None,
                language: None,
                symbol_kind: None,
                doc_excerpt: Some(format!(
                    "Functional cluster ({} symbols, cohesion {:.2}): keywords [{}]",
                    cluster.member_ids.len(),
                    cluster.cohesion_score,
                    kw_joined
                )),
                cluster_id: Some(cluster.cluster_id.clone()),
                process_id: None,
                symbol: None,
            });
        }

        // 3. Index Execution Flows (`processes`)
        let mut processes_by_id = HashMap::with_capacity(processes.len());
        for proc_flow in processes {
            processes_by_id.insert(proc_flow.process_id.clone(), proc_flow.clone());
            let step_names: String = proc_flow
                .steps
                .iter()
                .map(|s| s.qualified_name.as_str())
                .collect::<Vec<_>>()
                .join(" ");
            let step_files: String = proc_flow
                .steps
                .iter()
                .map(|s| s.file_path.as_str())
                .collect::<Vec<_>>()
                .join(" ");
            let fields = vec![
                (proc_flow.label.clone(), 6),
                (proc_flow.entry_kind.clone(), 2),
                (step_names.clone(), 4),
                (step_files.clone(), 2),
            ];
            embed_texts.push(format!(
                "flow {} {} {}",
                proc_flow.label, proc_flow.entry_kind, step_names
            ));
            bm25_corpus.push((proc_flow.label.clone(), fields));
            docs.push(IndexedDocument {
                doc_id: proc_flow.process_id.clone(),
                kind: IndexDocKind::Process,
                name: proc_flow.label.clone(),
                qualified_name: proc_flow.label.clone(),
                file_path: proc_flow.steps.first().map(|s| s.file_path.clone()),
                line: proc_flow.steps.first().map(|s| s.line),
                language: None,
                symbol_kind: None,
                doc_excerpt: Some(format!(
                    "Execution flow ({}, {} steps): {}",
                    proc_flow.entry_kind,
                    proc_flow.steps.len(),
                    step_names
                )),
                cluster_id: proc_flow.cluster_span.first().cloned(),
                process_id: Some(proc_flow.process_id.clone()),
                symbol: None,
            });
        }

        let bm25 = Bm25Index::build(&bm25_corpus);
        let vectors = DenseVectorIndex::build(&embedder, &embed_texts)?;

        Ok(Self {
            repo_id: graph.repo_id.clone(),
            docs,
            bm25,
            vectors,
            embedder,
            clusters_by_id,
            processes_by_id,
            low_memory,
        })
    }

    pub fn doc_count(&self) -> usize {
        self.docs.len()
    }

    pub fn estimated_memory_bytes(&self) -> usize {
        self.vectors.memory_bytes() + (self.docs.len() * 256)
    }

    pub fn search(
        &self,
        query: &str,
        limit: usize,
        mode: SearchMode,
        include_flows: bool,
    ) -> HybridSearchResponse {
        self.search_filtered(query, limit, mode, include_flows, &[], &[], None)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn search_filtered(
        &self,
        query: &str,
        limit: usize,
        mode: SearchMode,
        include_flows: bool,
        kinds: &[SymbolKind],
        languages: &[LanguageId],
        file_glob: Option<&str>,
    ) -> HybridSearchResponse {
        let limit = limit.clamp(1, 200);
        let has_filters = !kinds.is_empty()
            || !languages.is_empty()
            || file_glob.is_some_and(|g| !g.trim().is_empty());
        let candidate_pool = if has_filters {
            (limit * 12).max(200)
        } else {
            (limit * 4).max(40)
        };

        let bm25_hits = match mode {
            SearchMode::Bm25 | SearchMode::Hybrid => self.bm25.search(query, candidate_pool),
            SearchMode::Vector => Vec::new(),
        };

        let vector_hits = match mode {
            SearchMode::Vector | SearchMode::Hybrid => self
                .embedder
                .embed_query(query)
                .map(|qv| self.vectors.search(&qv, candidate_pool))
                .unwrap_or_default(),
            SearchMode::Bm25 => Vec::new(),
        };

        let mut fused: HashMap<usize, (f32, f32, f32)> = HashMap::new(); // doc_idx -> (rrf_score, bm25_score, vec_score)

        match mode {
            SearchMode::Bm25 => {
                for (rank, (doc_idx, bscore)) in bm25_hits.into_iter().enumerate() {
                    let rrf = 1.0 / (RRF_K + (rank + 1) as f32);
                    fused.insert(doc_idx, (rrf + bscore * 0.01, bscore, 0.0));
                }
            }
            SearchMode::Vector => {
                for (rank, (doc_idx, vscore)) in vector_hits.into_iter().enumerate() {
                    let rrf = 1.0 / (RRF_K + (rank + 1) as f32);
                    fused.insert(doc_idx, (rrf + vscore * 0.01, 0.0, vscore));
                }
            }
            SearchMode::Hybrid => {
                for (rank, (doc_idx, bscore)) in bm25_hits.into_iter().enumerate() {
                    let rrf = 1.25 / (RRF_K + (rank + 1) as f32);
                    let entry = fused.entry(doc_idx).or_insert((0.0, 0.0, 0.0));
                    entry.0 += rrf;
                    entry.1 = bscore;
                }
                for (rank, (doc_idx, vscore)) in vector_hits.into_iter().enumerate() {
                    let rrf = 0.95 / (RRF_K + (rank + 1) as f32);
                    let entry = fused.entry(doc_idx).or_insert((0.0, 0.0, 0.0));
                    entry.0 += rrf;
                    entry.2 = vscore;
                }
            }
        }

        let mut ordered: Vec<(usize, f32, f32, f32)> = fused
            .into_iter()
            .map(|(idx, (s, b, v))| (idx, s, b, v))
            .collect();
        ordered.sort_by(|a, b| {
            b.1.partial_cmp(&a.1)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.0.cmp(&b.0))
        });

        let norm_glob = file_glob
            .map(|g| g.trim().replace('\\', "/"))
            .filter(|g| !g.is_empty());

        let mut matched_cluster_ids = HashSet::new();
        let mut matched_process_ids = HashSet::new();
        let mut matched_symbol_ids = HashSet::new();
        let mut hits = Vec::new();

        for (doc_idx, score, bm25_score, vector_score) in ordered.into_iter() {
            if hits.len() >= limit {
                break;
            }
            let d = &self.docs[doc_idx];
            if !kinds.is_empty() {
                if !d.symbol_kind.is_some_and(|sk| kinds.contains(&sk)) {
                    continue;
                }
            }
            if !languages.is_empty() {
                if !d.language.is_some_and(|l| languages.contains(&l)) {
                    continue;
                }
            }
            if let Some(ref pat) = norm_glob {
                let fp = d.file_path.as_deref().unwrap_or("");
                if !matches_file_glob(fp, pat) {
                    continue;
                }
            }
            if let Some(cid) = &d.cluster_id {
                matched_cluster_ids.insert(cid.clone());
            }
            if let Some(pid) = &d.process_id {
                matched_process_ids.insert(pid.clone());
            }
            if d.kind == IndexDocKind::Symbol {
                matched_symbol_ids.insert(d.doc_id.clone());
            }
            let rank = hits.len() + 1;
            hits.push(SearchHit {
                doc_id: d.doc_id.clone(),
                hit_kind: d.kind,
                rank,
                score,
                bm25_score,
                vector_score,
                name: d.name.clone(),
                qualified_name: d.qualified_name.clone(),
                file_path: d.file_path.clone(),
                line: d.line,
                language: d.language,
                symbol_kind: d.symbol_kind,
                doc_excerpt: d.doc_excerpt.clone(),
                cluster_id: d.cluster_id.clone(),
                process_id: d.process_id.clone(),
                symbol: d.symbol.clone(),
                source_snippet: None,
            });
        }

        let processes = if include_flows {
            let mut flows: Vec<ExecutionFlow> = self
                .processes_by_id
                .values()
                .filter(|p| {
                    matched_process_ids.contains(&p.process_id)
                        || p.steps
                            .iter()
                            .any(|st| matched_symbol_ids.contains(&st.symbol_id))
                })
                .cloned()
                .collect();
            flows.truncate(limit);
            flows
        } else {
            Vec::new()
        };

        let mut clusters: Vec<FunctionalCluster> = matched_cluster_ids
            .into_iter()
            .filter_map(|cid| self.clusters_by_id.get(&cid).cloned())
            .collect();
        clusters.truncate(limit);

        HybridSearchResponse {
            repo_id: self.repo_id.clone(),
            query: query.to_string(),
            mode,
            hits,
            processes,
            clusters,
        }
    }
}

fn matches_file_glob(file_path: &str, pattern: &str) -> bool {
    if file_path.is_empty() {
        return false;
    }
    let fp = file_path.replace('\\', "/").to_ascii_lowercase();
    let pat = pattern.replace('\\', "/").to_ascii_lowercase();
    if !pat.contains('*') {
        return fp.contains(&pat);
    }
    let parts: Vec<&str> = pat.split('*').filter(|s| !s.is_empty()).collect();
    if parts.is_empty() {
        return true;
    }
    let mut cursor = 0usize;
    for (idx, part) in parts.iter().enumerate() {
        if let Some(pos) = fp[cursor..].find(part) {
            if idx == 0 && !pat.starts_with('*') && pos != 0 {
                return false;
            }
            cursor += pos + part.len();
        } else {
            return false;
        }
    }
    if !pat.ends_with('*') {
        if let Some(last) = parts.last() {
            return fp.ends_with(last);
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::path::Path;
    use tempfile::tempdir;
    use vg_core::{ExtractedFile, FileDigest, RelationEdge, RelationKind};

    fn sample_graph() -> CodeGraph {
        let auth_id = SymbolNode::make_id(
            "demo",
            "src/auth/jwt_validator.rs",
            SymbolKind::Function,
            "validateJwtToken",
        );
        let login_id = SymbolNode::make_id(
            "demo",
            "src/api/login_controller.rs",
            SymbolKind::Function,
            "handleUserLogin",
        );
        let db_id = SymbolNode::make_id(
            "demo",
            "src/db/order_repo.rs",
            SymbolKind::Function,
            "insertOrderRecord",
        );

        let mut route_meta = BTreeMap::new();
        route_meta.insert("http_method".to_string(), "POST".to_string());
        route_meta.insert("route_path".to_string(), "/api/login".to_string());

        let files = vec![
            ExtractedFile {
                digest: FileDigest {
                    file_path: "src/auth/jwt_validator.rs".into(),
                    sha256: "aaa".into(),
                    size_bytes: 120,
                    language: LanguageId::Rust,
                    last_modified_ms: 1,
                },
                nodes: vec![SymbolNode {
                    id: auth_id.clone(),
                    name: "validateJwtToken".into(),
                    qualified_name: "auth::validateJwtToken".into(),
                    kind: SymbolKind::Function,
                    language: LanguageId::Rust,
                    file_path: "src/auth/jwt_validator.rs".into(),
                    start_line: 10,
                    end_line: 30,
                    signature: Some("pub fn validateJwtToken(token: &str) -> Result<Claims>".into()),
                    doc_comment: Some("Verifies RS256 bearer credentials and session expiry".into()),
                    visibility: Some("public".into()),
                    is_exported: true,
                    cluster_id: None,
                    metadata: BTreeMap::new(),
                }],
                raw_refs: vec![],
                edges: vec![],
                pdg_cfgs: vec![],
            },
            ExtractedFile {
                digest: FileDigest {
                    file_path: "src/api/login_controller.rs".into(),
                    sha256: "bbb".into(),
                    size_bytes: 200,
                    language: LanguageId::Rust,
                    last_modified_ms: 1,
                },
                nodes: vec![SymbolNode {
                    id: login_id.clone(),
                    name: "handleUserLogin".into(),
                    qualified_name: "api::handleUserLogin".into(),
                    kind: SymbolKind::Function,
                    language: LanguageId::Rust,
                    file_path: "src/api/login_controller.rs".into(),
                    start_line: 5,
                    end_line: 25,
                    signature: Some("pub async fn handleUserLogin()".into()),
                    doc_comment: Some("HTTP endpoint authenticating user login requests".into()),
                    visibility: Some("public".into()),
                    is_exported: true,
                    cluster_id: None,
                    metadata: route_meta,
                }],
                raw_refs: vec![],
                edges: vec![RelationEdge {
                    id: None,
                    source_id: login_id.clone(),
                    target_id: auth_id.clone(),
                    kind: RelationKind::Calls,
                    confidence: 1.0,
                    line: Some(12),
                    call_site: Some("validateJwtToken".into()),
                }],
                pdg_cfgs: vec![],
            },
            ExtractedFile {
                digest: FileDigest {
                    file_path: "src/db/order_repo.rs".into(),
                    sha256: "ccc".into(),
                    size_bytes: 150,
                    language: LanguageId::Rust,
                    last_modified_ms: 1,
                },
                nodes: vec![SymbolNode {
                    id: db_id,
                    name: "insertOrderRecord".into(),
                    qualified_name: "db::insertOrderRecord".into(),
                    kind: SymbolKind::Function,
                    language: LanguageId::Rust,
                    file_path: "src/db/order_repo.rs".into(),
                    start_line: 1,
                    end_line: 20,
                    signature: Some("pub fn insertOrderRecord()".into()),
                    doc_comment: Some("Writes purchase rows to postgres table".into()),
                    visibility: Some("public".into()),
                    is_exported: true,
                    cluster_id: None,
                    metadata: BTreeMap::new(),
                }],
                raw_refs: vec![],
                edges: vec![],
                pdg_cfgs: vec![],
            },
        ];

        CodeGraph::from_extracted("demo", files)
    }

    #[test]
    fn test_hybrid_bm25_and_vector_rrf_search() {
        let graph = sample_graph();
        let idx = HybridSearchIndex::build_from_graph(&graph, false).expect("index builds");

        // Exact + camelCase subtoken match
        let res = idx.search("validate jwt", 5, SearchMode::Hybrid, true);
        assert!(!res.hits.is_empty());
        assert_eq!(res.hits[0].name, "validateJwtToken");
        assert!(!res.processes.is_empty());

        // Semantic concept match ("password" / "oauth" -> security_auth concept -> auth symbols rank above postgres order_repo)
        let sem = idx.search("oauth session permission", 5, SearchMode::Vector, false);
        assert!(!sem.hits.is_empty());
        assert!(
            sem.hits[0].name.contains("Jwt") || sem.hits[0].name.contains("Login"),
            "expected auth-related top semantic hit, got {:?}",
            sem.hits[0].name
        );
    }

    #[test]
    fn test_snapshot_store_roundtrip_and_registry() {
        let dir = tempdir().expect("tempdir");
        let store = SnapshotStore::new(dir.path()).expect("store");
        let graph = sample_graph();
        let digests = HashMap::new();

        let entry = store
            .save_graph_snapshot(
                "demo",
                Path::new("/workspace/demo"),
                &graph,
                &digests,
                Some("abc1234".into()),
                Some("main".into()),
            )
            .expect("saved");

        assert_eq!(entry.repo_id, "demo");
        assert!(entry.snapshot_size_bytes > 0);

        let loaded = store.load_snapshot("demo").expect("loaded");
        assert_eq!(loaded.repo_id, "demo");
        assert_eq!(loaded.nodes.len(), graph.node_count());
        assert_eq!(loaded.git_head.as_deref(), Some("abc1234"));

        let reg = store.load_registry().expect("registry");
        assert!(reg.repos.contains_key("demo"));
        assert!(store.csr_snapshot_path("demo").exists());
        let csr = store.load_csr_snapshot("demo").expect("csr mmap");
        assert_eq!(csr.node_count(), graph.node_count());
    }

    #[test]
    fn test_utf8_doc_excerpt_truncation_is_char_boundary_safe() {
        let mut graph = sample_graph();
        let prefix = "a".repeat(239);
        let unicode_doc = format!("{prefix}— multi-byte em-dash and Tiếng Việt 🚀 trailing text");
        let ef = ExtractedFile {
            digest: FileDigest {
                file_path: "src/unicode.rs".into(),
                sha256: "uuu".into(),
                size_bytes: 100,
                language: LanguageId::Rust,
                last_modified_ms: 1,
            },
            nodes: vec![SymbolNode {
                id: SymbolNode::make_id("demo", "src/unicode.rs", SymbolKind::Function, "unicode_fn"),
                name: "unicode_fn".into(),
                qualified_name: "unicode::unicode_fn".into(),
                kind: SymbolKind::Function,
                language: LanguageId::Rust,
                file_path: "src/unicode.rs".into(),
                start_line: 1,
                end_line: 3,
                signature: Some("pub fn unicode_fn()".into()),
                doc_comment: Some(unicode_doc),
                visibility: Some("public".into()),
                is_exported: true,
                cluster_id: None,
                metadata: BTreeMap::new(),
            }],
            raw_refs: vec![],
            edges: vec![],
            pdg_cfgs: vec![],
        };
        graph.apply_incremental(vg_core::IndexBatch {
            added_or_modified: vec![ef],
            ..Default::default()
        });
        let idx = HybridSearchIndex::build_from_graph(&graph, true).expect("must not panic on utf-8");
        let res = idx.search("unicode_fn", 5, SearchMode::Bm25, false);
        assert!(!res.hits.is_empty());
        assert!(res.hits[0].doc_excerpt.as_deref().is_some_and(|s| s.ends_with("...")));
    }

    #[test]
    fn test_file_indexing_and_filtered_search() {
        let mut graph = sample_graph();
        let file_node = SymbolNode::new(
            "demo",
            "src/auth/jwt_validator.rs",
            SymbolKind::File,
            LanguageId::Rust,
            "jwt_validator.rs",
            "src/auth/jwt_validator.rs",
            1,
            40,
        );
        graph.apply_incremental(vg_core::IndexBatch {
            added_or_modified: vec![ExtractedFile {
                digest: FileDigest {
                    file_path: "src/auth/jwt_validator.rs".into(),
                    sha256: "file-node-test".into(),
                    size_bytes: 120,
                    language: LanguageId::Rust,
                    last_modified_ms: 2,
                },
                nodes: vec![
                    file_node,
                    SymbolNode::new(
                        "demo",
                        "src/auth/jwt_validator.rs",
                        SymbolKind::Function,
                        LanguageId::Rust,
                        "validateJwtToken",
                        "auth::validateJwtToken",
                        10,
                        30,
                    ),
                ],
                raw_refs: vec![],
                edges: vec![],
                pdg_cfgs: vec![],
            }],
            removed_paths: vec![],
            unchanged_paths: vec![],
            digests: HashMap::new(),
        });

        let idx = HybridSearchIndex::build_from_graph(&graph, false).expect("index builds");
        let file_hits = idx.search_filtered(
            "jwt_validator.rs",
            10,
            SearchMode::Bm25,
            false,
            &[SymbolKind::File],
            &[LanguageId::Rust],
            Some("src/auth/*"),
        );
        assert!(
            file_hits
                .hits
                .iter()
                .any(|h| h.symbol_kind == Some(SymbolKind::File) && h.name == "jwt_validator.rs"),
            "expected File node hit in filtered search; got {:?}",
            file_hits.hits
        );
    }
}
