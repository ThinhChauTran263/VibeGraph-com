use anyhow::{anyhow, bail, Context, Result};
use chrono::Utc;
use regex::Regex;
use serde::ser::SerializeMap;
use serde::{Deserialize, Serialize, Serializer};
use serde_json::Value;
use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, OnceLock, RwLock};
use std::time::Instant;
use crate::task_dag::TaskDagManager;
use crate::tools::McpProfile;
use tokio::sync::broadcast;
use vg_core::pdg::{
    PdgImpactReport, PdgIndexData, PdgQueryMode, PdgQueryReport, PdgStats, SinkKind,
    TaintExplainReport,
};
use vg_core::{
    ChangeImpactReport, ExecutionFlow, ExplorerFileEntry, ExplorerResponse, ExplorerTreeNode,
    FailurePathReport, FileDigest, FunctionalCluster, GraphFilterOptions, ImpactDirection,
    ImpactProfile, ImpactReport, LanguageId, NodeNeighborsReport, RelationEdge, RelationKind,
    RenamePlan, RiskLevel, SourceFileResponse, SymbolContext, SymbolKind, SymbolNode,
};
use vg_graph::queries::score_blast_radius_risk;
use vg_graph::CodeGraph;
use vg_index::{
    HybridSearchIndex, HybridSearchResponse, RegistryEntry, SearchMode, SnapshotStore,
};
use vg_lang::{IndexerConfig, WorkspaceIndexer};

/// Maximum number of simultaneously hydrated repositories kept in RAM when `--low-memory` is enabled.
const LOW_MEMORY_MAX_HYDRATED_REPOS: usize = 2;

/// Maximum number of pre-serialized `/api/v1/graph` JSON responses cached across parameter combinations.
const MAX_GRAPH_CACHE_ENTRIES: usize = 8;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VibeGraphEvent {
    pub event_type: String,
    pub repo_id: String,
    pub timestamp: String,
    pub risk_level: Option<RiskLevel>,
    pub summary: String,
    pub data: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnalyzeSummary {
    pub repo_id: String,
    pub path: String,
    pub files_indexed: usize,
    pub files_skipped: usize,
    pub nodes: usize,
    pub edges: usize,
    pub clusters: usize,
    pub processes: usize,
    pub language_breakdown: BTreeMap<LanguageId, usize>,
    pub duration_ms: u64,
    #[serde(default)]
    pub pdg_enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pdg_stats: Option<PdgStats>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RepoInfo {
    pub repo_id: String,
    pub root_path: String,
    pub indexed_at: String,
    pub git_head: Option<String>,
    pub git_branch: Option<String>,
    pub staleness: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub files: usize,
    #[serde(default)]
    pub files_count: usize,
    #[serde(default)]
    pub storage_bytes: u64,
    pub nodes: usize,
    pub edges: usize,
    pub clusters: usize,
    pub processes: usize,
    pub language_breakdown: BTreeMap<LanguageId, usize>,
    #[serde(default)]
    pub pdg_enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pdg_stats: Option<PdgStats>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphViewPayload {
    pub repo_id: String,
    pub nodes: Vec<SymbolNode>,
    pub edges: Vec<RelationEdge>,
    pub clusters: Vec<FunctionalCluster>,
    pub processes: Vec<ExecutionFlow>,
    pub language_breakdown: BTreeMap<LanguageId, usize>,
    #[serde(default)]
    pub node_stats: BTreeMap<SymbolKind, usize>,
    #[serde(default)]
    pub edge_stats: BTreeMap<RelationKind, usize>,
    pub total_nodes: usize,
    pub total_edges: usize,
    pub truncated: bool,
}

pub struct IndexedRepo {
    pub repo_id: String,
    pub root_path: PathBuf,
    pub indexed_at: String,
    pub git_head: Option<String>,
    pub git_branch: Option<String>,
    pub digests: HashMap<String, FileDigest>,
    pub graph: CodeGraph,
    search_index: OnceLock<HybridSearchIndex>,
}

impl IndexedRepo {
    /// Lazily constructs the BM25 + dense vector `HybridSearchIndex` on first search query.
    /// Avoids ~15–25 MB of RAM and ~100–300 ms build cost for repos that only serve graph/context/impact.
    pub fn search_index(&self, low_memory: bool) -> &HybridSearchIndex {
        self.search_index.get_or_init(|| {
            HybridSearchIndex::build_from_graph(&self.graph, low_memory)
                .expect("local FeatureHashEmbedder hybrid search index build is infallible")
        })
    }

    pub fn is_search_index_loaded(&self) -> bool {
        self.search_index.get().is_some()
    }

    pub fn search_index_memory_bytes(&self) -> usize {
        self.search_index
            .get()
            .map(|idx| idx.estimated_memory_bytes())
            .unwrap_or(0)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncFilesSummary {
    pub repo_id: String,
    pub files_updated: usize,
    pub files_removed: usize,
    pub files_unchanged: usize,
    pub nodes: usize,
    pub edges: usize,
    pub duration_ms: u64,
}

#[derive(Debug, Clone)]
pub struct EngineConfig {
    pub data_dir: PathBuf,
    pub low_memory: bool,
    pub max_threads: Option<usize>,
    pub enable_pdg: bool,
    pub custom_queries_dir: Option<PathBuf>,
    pub mcp_profile: McpProfile,
}

impl Default for EngineConfig {
    fn default() -> Self {
        let mcp_profile = std::env::var("VIBEGRAPH_MCP_PROFILE")
            .ok()
            .map(|v| McpProfile::from_str_loose(&v))
            .unwrap_or_default();
        Self {
            data_dir: PathBuf::from(".vibegraph"),
            low_memory: false,
            max_threads: None,
            enable_pdg: false,
            custom_queries_dir: None,
            mcp_profile,
        }
    }
}

struct CachedGraphBytes {
    repo_id: String,
    etag: String,
    bytes: Arc<Vec<u8>>,
}

struct EngineInner {
    repos: BTreeMap<String, IndexedRepo>,
    lazy_repos: BTreeMap<String, RegistryEntry>,
    lru_order: VecDeque<String>,
    default_repo_id: Option<String>,
    graph_version: u64,
    graph_cache: HashMap<String, CachedGraphBytes>,
}

/// Thread-safe Local-First Code Intelligence Engine shared across `vg-mcp`, `vg-server`, and `vg-cli`.
pub struct VibeGraphEngine {
    config: EngineConfig,
    inner: RwLock<EngineInner>,
    snapshots: SnapshotStore,
    event_tx: broadcast::Sender<VibeGraphEvent>,
    pub task_dag: TaskDagManager,
}

impl VibeGraphEngine {
    pub fn new(config: EngineConfig) -> Result<Arc<Self>> {
        let snapshots = SnapshotStore::new(&config.data_dir)?;
        let (event_tx, _) = broadcast::channel(256);

        let mut lazy_repos = BTreeMap::new();
        let mut default_repo_id = None;

        // Lazy snapshot hydration (P4-4 / B6): load ONLY lightweight registry metadata at boot.
        // Heavy `.vgsnap.gz` graphs decompress on-demand on the first graph/context/impact/search
        // request targeting a repository, keeping cold boot RSS ~15–20 MB and startup <10 ms.
        if let Ok(reg) = snapshots.load_registry() {
            for (repo_id, entry) in reg.repos {
                if snapshots.snapshot_path(&repo_id).exists() {
                    default_repo_id = Some(repo_id.clone());
                    lazy_repos.insert(repo_id, entry);
                }
            }
        }

        Ok(Arc::new(Self {
            config,
            inner: RwLock::new(EngineInner {
                repos: BTreeMap::new(),
                lazy_repos,
                lru_order: VecDeque::new(),
                default_repo_id,
                graph_version: 1,
                graph_cache: HashMap::new(),
            }),
            snapshots,
            event_tx,
            task_dag: TaskDagManager::new(),
        }))
    }

    pub fn hydrated_repo_count(&self) -> usize {
        self.inner.read().unwrap().repos.len()
    }

    pub fn lazy_repo_count(&self) -> usize {
        self.inner.read().unwrap().lazy_repos.len()
    }

    /// Monotonic version counter bumped on every repo analysis, incremental sync, or deletion.
    pub fn graph_version(&self) -> u64 {
        self.inner.read().unwrap().graph_version
    }

    pub fn is_repo_hydrated(&self, repo_id: &str) -> bool {
        self.inner.read().unwrap().repos.contains_key(repo_id)
    }

    pub fn is_repo_search_index_loaded(&self, repo_id: &str) -> bool {
        self.inner
            .read()
            .unwrap()
            .repos
            .get(repo_id)
            .is_some_and(IndexedRepo::is_search_index_loaded)
    }

    fn touch_lru(lru: &mut VecDeque<String>, repo_id: &str) {
        if lru.back().map(String::as_str) == Some(repo_id) {
            return;
        }
        lru.retain(|id| id != repo_id);
        lru.push_back(repo_id.to_string());
    }

    fn registry_entry_from_repo(&self, r: &IndexedRepo) -> RegistryEntry {
        if let Ok(reg) = self.snapshots.load_registry() {
            if let Some(entry) = reg.repos.get(&r.repo_id) {
                return entry.clone();
            }
        }
        let file_nodes = r
            .graph
            .node_weights()
            .filter(|n| n.kind == SymbolKind::File)
            .count();
        let snap_path = self.snapshots.snapshot_path(&r.repo_id);
        let snapshot_size_bytes = fs::metadata(&snap_path).map(|m| m.len()).unwrap_or(0);
        RegistryEntry {
            repo_id: r.repo_id.clone(),
            root_path: clean_path_display(&r.root_path),
            snapshot_file: snap_path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or_default()
                .to_string(),
            indexed_at: r.indexed_at.clone(),
            git_head: r.git_head.clone(),
            git_branch: r.git_branch.clone(),
            file_count: r.digests.len().max(file_nodes),
            node_count: r.graph.node_count(),
            edge_count: r.graph.edge_count(),
            cluster_count: r.graph.clusters().len(),
            process_count: r.graph.processes().len(),
            language_breakdown: r.graph.language_breakdown(),
            snapshot_size_bytes,
            pdg_enabled: r.graph.pdg_data().enabled,
        }
    }

    fn enforce_low_memory_lru(&self, guard: &mut EngineInner, keep_id: &str) {
        if !self.config.low_memory {
            return;
        }
        while guard.repos.len() > LOW_MEMORY_MAX_HYDRATED_REPOS {
            let Some(evict_id) = guard
                .lru_order
                .iter()
                .find(|id| id.as_str() != keep_id)
                .cloned()
            else {
                break;
            };
            guard.lru_order.retain(|id| id != &evict_id);
            if let Some(evicted) = guard.repos.remove(&evict_id) {
                guard
                    .graph_cache
                    .retain(|_, cached| cached.repo_id != evict_id);
                // Only demote back to lazy_repos if a persisted snapshot exists on disk so we can re-hydrate it.
                if self.snapshots.snapshot_path(&evict_id).exists() {
                    let entry = self.registry_entry_from_repo(&evicted);
                    guard.lazy_repos.insert(evict_id, entry);
                }
            }
        }
    }

    /// Ensures the target repository is hydrated in memory (decompressing its `.vgsnap.gz` on demand
    /// if currently lazy) and returns its canonical `repo_id`.
    pub(crate) fn ensure_repo_hydrated(&self, repo_id_opt: Option<&str>) -> Result<String> {
        let (target_id, already_hydrated, needs_lru_touch) = {
            let guard = self.inner.read().unwrap();
            let target = resolve_target_repo_id(&guard, repo_id_opt)?;
            let hydrated = guard.repos.contains_key(&target);
            let needs_touch = hydrated
                && self.config.low_memory
                && guard.lru_order.back().map(String::as_str) != Some(target.as_str());
            (target, hydrated, needs_touch)
        };

        if already_hydrated {
            if needs_lru_touch {
                let mut guard = self.inner.write().unwrap();
                if guard.repos.contains_key(&target_id) {
                    Self::touch_lru(&mut guard.lru_order, &target_id);
                }
            }
            return Ok(target_id);
        }

        // Decompress snapshot OUTSIDE the RwLock so other repos stay unblocked.
        let snap = self.snapshots.load_snapshot(&target_id)?;
        let mut graph = CodeGraph::from_parts(
            &snap.repo_id,
            snap.nodes,
            snap.edges,
            snap.clusters,
            snap.processes,
        );
        let norm_root = normalize_root_path(Path::new(&snap.root_path));
        if !snap.root_path.is_empty() {
            graph.set_root_path(&norm_root);
        }
        if let Some(pdg_data) = snap.pdg {
            graph.set_pdg(pdg_data);
        }
        let hydrated_repo = IndexedRepo {
            repo_id: snap.repo_id,
            root_path: norm_root,
            indexed_at: snap.indexed_at,
            git_head: snap.git_head,
            git_branch: snap.git_branch,
            digests: snap.digests,
            graph,
            search_index: OnceLock::new(),
        };

        let mut guard = self.inner.write().unwrap();
        guard.repos.entry(target_id.clone()).or_insert(hydrated_repo);
        guard.lazy_repos.remove(&target_id);
        Self::touch_lru(&mut guard.lru_order, &target_id);
        self.enforce_low_memory_lru(&mut guard, &target_id);
        Ok(target_id)
    }

    pub(crate) fn with_repo<T, F>(&self, repo_id_opt: Option<&str>, f: F) -> Result<T>
    where
        F: FnOnce(&IndexedRepo) -> Result<T>,
    {
        let target_id = self.ensure_repo_hydrated(repo_id_opt)?;
        let guard = self.inner.read().unwrap();
        if let Some(repo) = guard.repos.get(&target_id) {
            return f(repo);
        }
        drop(guard);
        // Rare concurrent low-memory eviction race: hydrate once more.
        let target_id = self.ensure_repo_hydrated(Some(&target_id))?;
        let guard = self.inner.read().unwrap();
        let repo = resolve_hydrated_repo(&guard, Some(&target_id))?;
        f(repo)
    }

    pub fn low_memory(&self) -> bool {
        self.config.low_memory
    }

    pub fn mcp_profile(&self) -> McpProfile {
        self.config.mcp_profile
    }

    pub fn subscribe_events(&self) -> broadcast::Receiver<VibeGraphEvent> {
        self.event_tx.subscribe()
    }

    pub fn emit_event(&self, event: VibeGraphEvent) {
        let _ = self.event_tx.send(event);
    }

    pub fn repo_ids(&self) -> Vec<String> {
        let guard = self.inner.read().unwrap();
        let mut ids: BTreeSet<String> = guard.repos.keys().cloned().collect();
        ids.extend(guard.lazy_repos.keys().cloned());
        ids.into_iter().collect()
    }

    pub fn total_graph_counts(&self) -> (usize, usize, usize) {
        let guard = self.inner.read().unwrap();
        let mut nodes = 0;
        let mut edges = 0;
        let mut index_bytes = 0;
        for r in guard.repos.values() {
            nodes += r.graph.node_count();
            edges += r.graph.edge_count();
            index_bytes += r.search_index_memory_bytes();
        }
        for entry in guard.lazy_repos.values() {
            nodes += entry.node_count;
            edges += entry.edge_count;
        }
        (nodes, edges, index_bytes)
    }

    fn build_repo_info(&self, r: &IndexedRepo) -> RepoInfo {
        let current_head = detect_git_head(&r.root_path).0;
        let staleness = match (&r.git_head, &current_head) {
            (Some(indexed), Some(cur)) if indexed == cur => "current".to_string(),
            (Some(_), Some(_)) => "behind".to_string(),
            _ => "unknown".to_string(),
        };
        let file_nodes = r
            .graph
            .node_weights()
            .filter(|n| n.kind == SymbolKind::File)
            .count();
        let files = r.digests.len().max(file_nodes);
        let storage_bytes = fs::metadata(self.snapshots.snapshot_path(&r.repo_id))
            .map(|m| m.len())
            .unwrap_or(0);
        RepoInfo {
            repo_id: r.repo_id.clone(),
            root_path: clean_path_display(&r.root_path),
            indexed_at: r.indexed_at.clone(),
            git_head: r.git_head.clone(),
            git_branch: r.git_branch.clone(),
            staleness,
            status: "ready".to_string(),
            files,
            files_count: files,
            storage_bytes,
            nodes: r.graph.node_count(),
            edges: r.graph.edge_count(),
            clusters: r.graph.clusters().len(),
            processes: r.graph.processes().len(),
            language_breakdown: r.graph.language_breakdown(),
            pdg_enabled: r.graph.pdg_data().enabled,
            pdg_stats: if r.graph.pdg_data().enabled {
                Some(r.graph.pdg_data().stats.clone())
            } else {
                None
            },
        }
    }

    fn build_lazy_repo_info(&self, e: &RegistryEntry) -> RepoInfo {
        let root_path = normalize_root_path(Path::new(&e.root_path));
        let current_head = detect_git_head(&root_path).0;
        let staleness = match (&e.git_head, &current_head) {
            (Some(indexed), Some(cur)) if indexed == cur => "current".to_string(),
            (Some(_), Some(_)) => "behind".to_string(),
            _ => "unknown".to_string(),
        };
        let storage_bytes = if e.snapshot_size_bytes > 0 {
            e.snapshot_size_bytes
        } else {
            fs::metadata(self.snapshots.snapshot_path(&e.repo_id))
                .map(|m| m.len())
                .unwrap_or(0)
        };
        let files = if e.file_count > 0 {
            e.file_count
        } else {
            e.language_breakdown.values().sum()
        };
        RepoInfo {
            repo_id: e.repo_id.clone(),
            root_path: clean_path_display(&root_path),
            indexed_at: e.indexed_at.clone(),
            git_head: e.git_head.clone(),
            git_branch: e.git_branch.clone(),
            staleness,
            status: "ready".to_string(),
            files,
            files_count: files,
            storage_bytes,
            nodes: e.node_count,
            edges: e.edge_count,
            clusters: e.cluster_count,
            processes: e.process_count,
            language_breakdown: e.language_breakdown.clone(),
            pdg_enabled: e.pdg_enabled,
            pdg_stats: None,
        }
    }

    pub fn list_repos(&self) -> Vec<RepoInfo> {
        let guard = self.inner.read().unwrap();
        let mut all_ids: BTreeSet<&str> = guard.repos.keys().map(String::as_str).collect();
        all_ids.extend(guard.lazy_repos.keys().map(String::as_str));
        all_ids
            .into_iter()
            .filter_map(|id| {
                if let Some(r) = guard.repos.get(id) {
                    Some(self.build_repo_info(r))
                } else {
                    guard.lazy_repos.get(id).map(|e| self.build_lazy_repo_info(e))
                }
            })
            .collect()
    }

    pub fn get_repo(&self, repo_id: &str) -> Result<RepoInfo> {
        let guard = self.inner.read().unwrap();
        let target_id = resolve_target_repo_id(&guard, Some(repo_id))?;
        if let Some(repo) = guard.repos.get(&target_id) {
            return Ok(self.build_repo_info(repo));
        }
        if let Some(entry) = guard.lazy_repos.get(&target_id) {
            return Ok(self.build_lazy_repo_info(entry));
        }
        bail!("repository '{}' is not indexed", repo_id)
    }

    pub fn delete_repo(&self, repo_id: &str) -> Result<bool> {
        let removed_id = {
            let mut guard = self.inner.write().unwrap();
            let existed_hydrated = guard.repos.remove(repo_id).is_some();
            let existed_lazy = guard.lazy_repos.remove(repo_id).is_some();
            guard.lru_order.retain(|id| id != repo_id);
            if existed_hydrated || existed_lazy {
                guard.graph_version = guard.graph_version.wrapping_add(1);
                guard
                    .graph_cache
                    .retain(|_, cached| cached.repo_id != repo_id);
                if guard.default_repo_id.as_deref() == Some(repo_id) {
                    guard.default_repo_id = guard
                        .repos
                        .keys()
                        .next()
                        .or_else(|| guard.lazy_repos.keys().next())
                        .cloned();
                }
                Some(repo_id.to_string())
            } else {
                None
            }
        };
        let disk_removed = self.snapshots.delete_snapshot(repo_id).unwrap_or(false);
        let deleted = removed_id.is_some() || disk_removed;
        if deleted {
            self.emit_event(VibeGraphEvent {
                event_type: "repo_deleted".to_string(),
                repo_id: repo_id.to_string(),
                timestamp: Utc::now().to_rfc3339(),
                risk_level: Some(RiskLevel::Low),
                summary: format!("Deleted repository '{}' and its persisted snapshot", repo_id),
                data: serde_json::json!({ "repo_id": repo_id, "deleted": true }),
            });
        }
        Ok(deleted)
    }

    pub fn reanalyze_repo(
        &self,
        repo_id: &str,
        incremental: bool,
        enable_pdg_override: Option<bool>,
    ) -> Result<AnalyzeSummary> {
        let (canonical_id, root_path) = {
            let guard = self.inner.read().unwrap();
            let target_id = resolve_target_repo_id(&guard, Some(repo_id))?;
            let path = if let Some(repo) = guard.repos.get(&target_id) {
                repo.root_path.clone()
            } else if let Some(entry) = guard.lazy_repos.get(&target_id) {
                normalize_root_path(Path::new(&entry.root_path))
            } else {
                bail!("repository '{}' is not indexed", repo_id);
            };
            (target_id, path)
        };
        self.analyze_with_options(
            Some(&canonical_id),
            &root_path,
            incremental,
            enable_pdg_override,
        )
    }

    /// Fast incremental push sync for a specific list of modified/added/deleted paths (`POST /api/v1/repos/{id}/sync-files`).
    pub fn sync_files(&self, repo_id: &str, paths: &[String]) -> Result<SyncFilesSummary> {
        let started = Instant::now();
        let target_id = self.ensure_repo_hydrated(Some(repo_id))?;
        let (canonical_id, root_path, prev_digests, mut graph_clone, pdg_active) = {
            let guard = self.inner.read().unwrap();
            let repo = resolve_hydrated_repo(&guard, Some(&target_id))?;
            (
                repo.repo_id.clone(),
                repo.root_path.clone(),
                repo.digests.clone(),
                repo.graph.clone(),
                repo.graph.pdg_data().enabled || self.config.enable_pdg,
            )
        };

        if paths.is_empty() {
            return Ok(SyncFilesSummary {
                repo_id: canonical_id,
                files_updated: 0,
                files_removed: 0,
                files_unchanged: 0,
                nodes: graph_clone.node_count(),
                edges: graph_clone.edge_count(),
                duration_ms: started.elapsed().as_millis() as u64,
            });
        }

        let idx_cfg = IndexerConfig {
            max_file_size_bytes: if self.config.low_memory {
                1024 * 1024
            } else {
                2 * 1024 * 1024
            },
            max_threads: self.config.max_threads.or(if self.config.low_memory {
                Some(2)
            } else {
                None
            }),
            low_memory: self.config.low_memory,
            enable_pdg: pdg_active,
            custom_queries_dir: self.config.custom_queries_dir.clone(),
        };

        let batch = WorkspaceIndexer::index_specific_files(
            &canonical_id,
            &root_path,
            paths,
            &prev_digests,
            &idx_cfg,
        )?;
        let files_updated = batch.added_or_modified.len();
        let files_removed = batch.removed_paths.len();
        let files_unchanged = batch.unchanged_paths.len();

        if files_updated == 0 && files_removed == 0 {
            return Ok(SyncFilesSummary {
                repo_id: canonical_id,
                files_updated: 0,
                files_removed: 0,
                files_unchanged,
                nodes: graph_clone.node_count(),
                edges: graph_clone.edge_count(),
                duration_ms: started.elapsed().as_millis() as u64,
            });
        }

        let (mut final_graph, final_digests) = if graph_clone.has_extracted_files() {
            let new_digests = batch.digests.clone();
            graph_clone.set_root_path(&root_path);
            graph_clone.set_pdg_enabled(pdg_active);
            graph_clone.apply_incremental(batch);
            (graph_clone, new_digests)
        } else {
            // Cold-restarted snapshot without raw extracted files: do a clean full rebuild to keep cross-file edges intact
            let full_batch = WorkspaceIndexer::index_directory_with_config(
                &canonical_id,
                &root_path,
                &HashMap::new(),
                &idx_cfg,
            )?;
            let new_digests = full_batch.digests;
            let rebuilt = CodeGraph::from_extracted_with_pdg(
                &canonical_id,
                full_batch.added_or_modified,
                pdg_active,
            )
            .with_root_path(&root_path);
            (rebuilt, new_digests)
        };

        let (git_head, git_branch) = detect_git_head(&root_path);
        let indexed_at = Utc::now().to_rfc3339();
        let _ = self.snapshots.save_graph_snapshot(
            &canonical_id,
            &root_path,
            &final_graph,
            &final_digests,
            git_head.clone(),
            git_branch.clone(),
        );
        if self.config.low_memory {
            final_graph.drop_extracted_files();
        }

        let nodes = final_graph.node_count();
        let edges = final_graph.edge_count();
        {
            let mut guard = self.inner.write().unwrap();
            guard.lazy_repos.remove(&canonical_id);
            guard.graph_version = guard.graph_version.wrapping_add(1);
            guard
                .graph_cache
                .retain(|_, cached| cached.repo_id != canonical_id);
            guard.repos.insert(
                canonical_id.clone(),
                IndexedRepo {
                    repo_id: canonical_id.clone(),
                    root_path,
                    indexed_at,
                    git_head,
                    git_branch,
                    digests: final_digests,
                    graph: final_graph,
                    search_index: OnceLock::new(),
                },
            );
            Self::touch_lru(&mut guard.lru_order, &canonical_id);
            self.enforce_low_memory_lru(&mut guard, &canonical_id);
        }

        let summary = SyncFilesSummary {
            repo_id: canonical_id.clone(),
            files_updated,
            files_removed,
            files_unchanged,
            nodes,
            edges,
            duration_ms: started.elapsed().as_millis() as u64,
        };

        self.emit_event(VibeGraphEvent {
            event_type: "index_completed".to_string(),
            repo_id: canonical_id,
            timestamp: Utc::now().to_rfc3339(),
            risk_level: Some(RiskLevel::Low),
            summary: format!(
                "Synced {} updated, {} removed file(s) in {}ms ({} nodes, {} edges)",
                files_updated, files_removed, summary.duration_ms, nodes, edges
            ),
            data: serde_json::to_value(&summary).unwrap_or(Value::Null),
        });

        Ok(summary)
    }

    pub fn analyze(
        &self,
        repo_id_opt: Option<&str>,
        path: &Path,
        incremental: bool,
    ) -> Result<AnalyzeSummary> {
        self.analyze_with_options(repo_id_opt, path, incremental, None)
    }

    pub fn analyze_with_options(
        &self,
        repo_id_opt: Option<&str>,
        path: &Path,
        incremental: bool,
        enable_pdg_override: Option<bool>,
    ) -> Result<AnalyzeSummary> {
        let started = Instant::now();
        if !path.exists() {
            bail!("repository path does not exist: {:?}", path);
        }
        let canon = normalize_root_path(&path.canonicalize().unwrap_or_else(|_| path.to_path_buf()));
        let repo_id = repo_id_opt
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                canon
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("default-repo")
                    .to_string()
            });

        self.emit_event(VibeGraphEvent {
            event_type: "analysis_progress".to_string(),
            repo_id: repo_id.clone(),
            timestamp: Utc::now().to_rfc3339(),
            risk_level: None,
            summary: format!("Scanning repository '{}'", repo_id),
            data: serde_json::json!({ "stage": "scanning", "incremental": incremental }),
        });

        let pdg_active = enable_pdg_override.unwrap_or(self.config.enable_pdg);
        if incremental {
            let needs_hydrate = {
                let guard = self.inner.read().unwrap();
                !guard.repos.contains_key(&repo_id) && guard.lazy_repos.contains_key(&repo_id)
            };
            if needs_hydrate {
                let _ = self.ensure_repo_hydrated(Some(&repo_id));
            }
        }
        let prev_digests = if incremental {
            let guard = self.inner.read().unwrap();
            match guard.repos.get(&repo_id) {
                Some(r) if !pdg_active || r.graph.pdg_data().enabled => r.digests.clone(),
                _ => HashMap::new(),
            }
        } else {
            HashMap::new()
        };

        let idx_cfg = IndexerConfig {
            max_file_size_bytes: if self.config.low_memory {
                1024 * 1024
            } else {
                2 * 1024 * 1024
            },
            max_threads: self.config.max_threads.or(if self.config.low_memory {
                Some(2)
            } else {
                None
            }),
            low_memory: self.config.low_memory,
            enable_pdg: pdg_active,
            custom_queries_dir: self.config.custom_queries_dir.clone(),
        };

        let batch = WorkspaceIndexer::index_directory_with_config(
            &repo_id,
            &canon,
            &prev_digests,
            &idx_cfg,
        )?;
        let files_indexed = batch.added_or_modified.len();
        let files_skipped = batch.unchanged_paths.len();
        let mut digests = batch.digests.clone();

        self.emit_event(VibeGraphEvent {
            event_type: "analysis_progress".to_string(),
            repo_id: repo_id.clone(),
            timestamp: Utc::now().to_rfc3339(),
            risk_level: None,
            summary: format!(
                "Building Code Property Graph for '{}' ({} modified, {} unchanged files)",
                repo_id, files_indexed, files_skipped
            ),
            data: serde_json::json!({
                "stage": "building_graph",
                "files_indexed": files_indexed,
                "files_skipped": files_skipped
            }),
        });

        let mut graph = if incremental && !prev_digests.is_empty() {
            let mut existing_opt = {
                let guard = self.inner.read().unwrap();
                guard.repos.get(&repo_id).map(|r| r.graph.clone())
            };
            if let Some(ref mut g) = existing_opt {
                let has_delta =
                    !batch.added_or_modified.is_empty() || !batch.removed_paths.is_empty();
                if has_delta && !g.has_extracted_files() && !batch.unchanged_paths.is_empty() {
                    let full_batch = WorkspaceIndexer::index_directory_with_config(
                        &repo_id,
                        &canon,
                        &HashMap::new(),
                        &idx_cfg,
                    )?;
                    digests = full_batch.digests;
                    CodeGraph::from_extracted_with_pdg(
                        &repo_id,
                        full_batch.added_or_modified,
                        pdg_active,
                    )
                    .with_root_path(&canon)
                } else {
                    g.set_root_path(&canon);
                    g.set_pdg_enabled(pdg_active);
                    g.apply_incremental(batch);
                    existing_opt.unwrap()
                }
            } else {
                CodeGraph::from_extracted_with_pdg(&repo_id, batch.added_or_modified, pdg_active)
                    .with_root_path(&canon)
            }
        } else {
            CodeGraph::from_extracted_with_pdg(&repo_id, batch.added_or_modified, pdg_active)
                .with_root_path(&canon)
        };

        let (git_head, git_branch) = detect_git_head(&canon);
        let indexed_at = Utc::now().to_rfc3339();

        let _ = self.snapshots.save_graph_snapshot(
            &repo_id,
            &canon,
            &graph,
            &digests,
            git_head.clone(),
            git_branch.clone(),
        );
        if self.config.low_memory {
            graph.drop_extracted_files();
        }

        let duration_ms = started.elapsed().as_millis() as u64;
        let summary = AnalyzeSummary {
            repo_id: repo_id.clone(),
            path: clean_path_display(&canon),
            files_indexed,
            files_skipped,
            nodes: graph.node_count(),
            edges: graph.edge_count(),
            clusters: graph.clusters().len(),
            processes: graph.processes().len(),
            language_breakdown: graph.language_breakdown(),
            duration_ms,
            pdg_enabled: graph.pdg_data().enabled,
            pdg_stats: if graph.pdg_data().enabled {
                Some(graph.pdg_data().stats.clone())
            } else {
                None
            },
        };

        // Check for architecture drift (low cohesion cluster or mega-god cluster)
        let drift_clusters: Vec<String> = graph
            .clusters()
            .iter()
            .filter(|c| c.member_ids.len() >= 15 && c.cohesion_score < 0.25)
            .map(|c| format!("{} (cohesion {:.2})", c.label, c.cohesion_score))
            .collect();

        {
            let mut guard = self.inner.write().unwrap();
            guard.default_repo_id = Some(repo_id.clone());
            guard.lazy_repos.remove(&repo_id);
            guard.graph_version = guard.graph_version.wrapping_add(1);
            guard
                .graph_cache
                .retain(|_, cached| cached.repo_id != repo_id);
            guard.repos.insert(
                repo_id.clone(),
                IndexedRepo {
                    repo_id: repo_id.clone(),
                    root_path: canon,
                    indexed_at,
                    git_head,
                    git_branch,
                    digests,
                    graph,
                    search_index: OnceLock::new(),
                },
            );
            Self::touch_lru(&mut guard.lru_order, &repo_id);
            self.enforce_low_memory_lru(&mut guard, &repo_id);
        }

        self.emit_event(VibeGraphEvent {
            event_type: "index_completed".to_string(),
            repo_id: repo_id.clone(),
            timestamp: Utc::now().to_rfc3339(),
            risk_level: Some(RiskLevel::Low),
            summary: format!(
                "Indexed '{}' in {}ms ({} files, {} nodes, {} edges)",
                repo_id, summary.duration_ms, summary.files_indexed, summary.nodes, summary.edges
            ),
            data: serde_json::to_value(&summary).unwrap_or(Value::Null),
        });

        if !drift_clusters.is_empty() {
            self.emit_event(VibeGraphEvent {
                event_type: "architecture_drift".to_string(),
                repo_id,
                timestamp: Utc::now().to_rfc3339(),
                risk_level: Some(RiskLevel::Medium),
                summary: format!(
                    "Architecture drift detected in {} low-cohesion clusters: {}",
                    drift_clusters.len(),
                    drift_clusters.join(", ")
                ),
                data: serde_json::json!({ "drift_clusters": drift_clusters }),
            });
        }

        Ok(summary)
    }

    pub fn graph_view(
        &self,
        repo_id_opt: Option<&str>,
        center: Option<&str>,
        hops: usize,
        max_nodes: Option<usize>,
        max_edges: Option<usize>,
    ) -> Result<GraphViewPayload> {
        self.graph_view_filtered(
            repo_id_opt,
            center,
            hops,
            max_nodes,
            max_edges,
            &GraphFilterOptions::default(),
        )
    }

    pub fn graph_view_filtered(
        &self,
        repo_id_opt: Option<&str>,
        center: Option<&str>,
        hops: usize,
        max_nodes: Option<usize>,
        max_edges: Option<usize>,
        filters: &GraphFilterOptions,
    ) -> Result<GraphViewPayload> {
        self.with_repo(repo_id_opt, |repo| {
            let total_nodes = repo.graph.node_count();
            let total_edges = repo.graph.edge_count();
            let node_stats = repo.graph.node_counts_by_kind();
            let edge_stats = repo.graph.edge_counts_by_kind();
            let (nodes, edges, truncated) = repo
                .graph
                .filtered_subgraph_view(center, hops, max_nodes, max_edges, filters);
            Ok(GraphViewPayload {
                repo_id: repo.repo_id.clone(),
                nodes,
                edges,
                clusters: repo.graph.clusters().to_vec(),
                processes: repo.graph.processes().to_vec(),
                language_breakdown: repo.graph.language_breakdown(),
                node_stats,
                edge_stats,
                total_nodes,
                total_edges,
                truncated,
            })
        })
    }

    /// Zero-clone, pre-serialized & ETag-cached `/api/v1/graph` responder supporting both
    /// standard `GraphViewPayload` JSON and compact integer-indexed `?format=packed` wire format (`P4-2`/`P4-3`).
    #[allow(clippy::too_many_arguments)]
    pub fn graph_view_json_bytes(
        &self,
        repo_id_opt: Option<&str>,
        center: Option<&str>,
        hops: usize,
        max_nodes: Option<usize>,
        max_edges: Option<usize>,
        filters: &GraphFilterOptions,
        packed: bool,
        include_processes: bool,
    ) -> Result<(String, Arc<Vec<u8>>)> {
        let target_id = self.ensure_repo_hydrated(repo_id_opt)?;
        let (cache_key, etag, hit) = {
            let guard = self.inner.read().unwrap();
            let key = build_graph_cache_key(
                &target_id,
                guard.graph_version,
                center,
                hops,
                max_nodes,
                max_edges,
                filters,
                packed,
                include_processes,
            );
            let hash = fnv1a_64(key.as_bytes());
            let etag = format!(
                "W/\"vg-{}-v{}-{:016x}\"",
                sanitize_etag_token(&target_id),
                guard.graph_version,
                hash
            );
            let hit = guard
                .graph_cache
                .get(&key)
                .map(|c| (c.etag.clone(), Arc::clone(&c.bytes)));
            (key, etag, hit)
        };

        if let Some(cached) = hit {
            return Ok(cached);
        }

        let bytes_vec = self.with_repo(Some(&target_id), |repo| {
            let total_nodes = repo.graph.node_count();
            let total_edges = repo.graph.edge_count();
            let node_stats = repo.graph.node_counts_by_kind();
            let edge_stats = repo.graph.edge_counts_by_kind();
            let language_breakdown = repo.graph.language_breakdown();
            let (node_refs, edge_refs, truncated) = repo
                .graph
                .collect_filtered_refs(center, hops, max_nodes, max_edges, filters);

            let wire_nodes: Vec<WireNodeRef<'_>> = node_refs
                .into_iter()
                .map(|n| {
                    if filters.compact {
                        WireNodeRef::Compact(n)
                    } else {
                        WireNodeRef::Full(n)
                    }
                })
                .collect();

            let processes: &[ExecutionFlow] = if include_processes {
                repo.graph.processes()
            } else {
                &[]
            };

            let est_cap = (wire_nodes.len() * 220
                + edge_refs.len() * if packed { 44 } else { 150 })
            .max(4096);
            let mut buf = Vec::with_capacity(est_cap);

            if packed {
                let mut edge_kinds: Vec<&'static str> = Vec::with_capacity(16);
                let mut kind_to_idx: HashMap<&'static str, usize> = HashMap::with_capacity(16);
                let mut edges_packed: Vec<(usize, usize, usize, u8, u32, Cow<'_, str>)> =
                    Vec::with_capacity(edge_refs.len());

                for (src_idx, dst_idx, ew) in edge_refs {
                    let kind_str = ew.kind.as_str();
                    let kind_idx = match kind_to_idx.get(kind_str) {
                        Some(&idx) => idx,
                        None => {
                            let idx = edge_kinds.len();
                            edge_kinds.push(kind_str);
                            kind_to_idx.insert(kind_str, idx);
                            idx
                        }
                    };
                    let conf_pct = (ew.confidence.clamp(0.0, 1.0) * 100.0).round() as u8;
                    let line_or_zero = ew.line.unwrap_or(0);
                    let id = match ew.id.as_deref() {
                        Some(existing) if !existing.is_empty() => Cow::Borrowed(existing),
                        _ => Cow::Owned(RelationEdge::make_id(
                            &ew.source_id,
                            ew.kind,
                            &ew.target_id,
                        )),
                    };
                    edges_packed.push((src_idx, dst_idx, kind_idx, conf_pct, line_or_zero, id));
                }

                let clusters: Vec<PackedClusterRef<'_>> = repo
                    .graph
                    .clusters()
                    .iter()
                    .map(|c| PackedClusterRef {
                        cluster_id: &c.cluster_id,
                        label: &c.label,
                        cohesion_score: c.cohesion_score,
                        member_ids: &[],
                        dominant_files: &c.dominant_files,
                        keywords: &c.keywords,
                    })
                    .collect();

                let payload = PackedGraphPayloadRef {
                    format: "packed",
                    repo_id: &repo.repo_id,
                    truncated,
                    total_nodes,
                    total_edges,
                    language_breakdown,
                    node_stats,
                    edge_stats,
                    edge_kinds,
                    nodes: wire_nodes,
                    edges_packed,
                    clusters,
                    processes,
                };
                serde_json::to_writer(&mut buf, &payload)?;
            } else {
                let wire_edges: Vec<WireEdgeRef<'_>> = edge_refs
                    .into_iter()
                    .map(|(_, _, ew)| WireEdgeRef {
                        edge: ew,
                        compact: filters.compact,
                    })
                    .collect();
                let payload = WireGraphPayloadRef {
                    repo_id: &repo.repo_id,
                    nodes: wire_nodes,
                    edges: wire_edges,
                    clusters: repo.graph.clusters(),
                    processes,
                    language_breakdown,
                    node_stats,
                    edge_stats,
                    total_nodes,
                    total_edges,
                    truncated,
                };
                serde_json::to_writer(&mut buf, &payload)?;
            }

            Ok(buf)
        })?;

        let arc_bytes = Arc::new(bytes_vec);
        {
            let mut guard = self.inner.write().unwrap();
            let cache_limit = if self.config.low_memory {
                2
            } else {
                MAX_GRAPH_CACHE_ENTRIES
            };
            if guard.graph_cache.len() >= cache_limit {
                if let Some(evict_key) = guard.graph_cache.keys().next().cloned() {
                    guard.graph_cache.remove(&evict_key);
                }
            }
            guard.graph_cache.insert(
                cache_key,
                CachedGraphBytes {
                    repo_id: target_id,
                    etag: etag.clone(),
                    bytes: Arc::clone(&arc_bytes),
                },
            );
        }

        Ok((etag, arc_bytes))
    }

    /// Hierarchical file tree + per-file/repo symbol & edge kind stats for the Explorer sidebar (`GET /api/v1/explorer`).
    pub fn explorer(&self, repo_id_opt: Option<&str>) -> Result<ExplorerResponse> {
        self.with_repo(repo_id_opt, |repo| {
            let mut file_map: BTreeMap<String, ExplorerFileEntry> = BTreeMap::new();
            for (fp, digest) in &repo.digests {
                let norm = fp.replace('\\', "/");
                let name = norm.rsplit('/').next().unwrap_or(&norm).to_string();
                file_map.insert(
                    norm.clone(),
                    ExplorerFileEntry {
                        path: norm,
                        name,
                        language: digest.language,
                        symbol_count: 0,
                        primary_node_id: None,
                        file_node_id: None,
                        kinds: BTreeMap::new(),
                    },
                );
            }

            for n in repo.graph.node_weights() {
                let norm = n.file_path.replace('\\', "/");
                if norm.is_empty() {
                    continue;
                }
                let entry = file_map.entry(norm.clone()).or_insert_with(|| {
                    let name = norm.rsplit('/').next().unwrap_or(&norm).to_string();
                    ExplorerFileEntry {
                        path: norm,
                        name,
                        language: n.language,
                        symbol_count: 0,
                        primary_node_id: None,
                        file_node_id: None,
                        kinds: BTreeMap::new(),
                    }
                });
                if n.kind == SymbolKind::File {
                    entry.file_node_id = Some(n.id.clone());
                } else {
                    entry.symbol_count += 1;
                    *entry.kinds.entry(n.kind).or_insert(0) += 1;
                    if entry.primary_node_id.is_none() || n.kind.is_type_container() {
                        entry.primary_node_id = Some(n.id.clone());
                    }
                }
            }

            let files: Vec<ExplorerFileEntry> = file_map.into_values().collect();
            let tree = build_explorer_tree(&files);

            Ok(ExplorerResponse {
                repo_id: repo.repo_id.clone(),
                total_files: files.len(),
                total_nodes: repo.graph.node_count(),
                total_edges: repo.graph.edge_count(),
                node_counts_by_kind: repo.graph.node_counts_by_kind(),
                edge_counts_by_kind: repo.graph.edge_counts_by_kind(),
                language_breakdown: repo.graph.language_breakdown(),
                tree,
                files,
            })
        })
    }

    /// Filterable execution flows list for the Flows sidebar (`GET /api/v1/flows`).
    pub fn list_flows(
        &self,
        repo_id_opt: Option<&str>,
        q: Option<&str>,
        entry_kind: Option<&str>,
        limit: usize,
    ) -> Result<(String, usize, Vec<ExecutionFlow>)> {
        self.with_repo(repo_id_opt, |repo| {
            let q_lower = q
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty());
            let kind_filter = entry_kind
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty() && s != "all");

            let mut matching: Vec<ExecutionFlow> = repo
                .graph
                .processes()
                .iter()
                .filter(|f| {
                    if let Some(ref kf) = kind_filter {
                        if f.entry_kind.to_ascii_lowercase() != *kf {
                            return false;
                        }
                    }
                    if let Some(ref ql) = q_lower {
                        let hit_meta = f.label.to_ascii_lowercase().contains(ql)
                            || f.route_path
                                .as_deref()
                                .is_some_and(|rp| rp.to_ascii_lowercase().contains(ql))
                            || f.http_method
                                .as_deref()
                                .is_some_and(|m| m.to_ascii_lowercase().contains(ql))
                            || f.domain
                                .as_deref()
                                .is_some_and(|d| d.to_ascii_lowercase().contains(ql));
                        if hit_meta {
                            return true;
                        }
                        return f.steps.iter().any(|st| {
                            st.name.to_ascii_lowercase().contains(ql)
                                || st.qualified_name.to_ascii_lowercase().contains(ql)
                                || st.file_path.to_ascii_lowercase().contains(ql)
                        });
                    }
                    true
                })
                .cloned()
                .collect();

            let total = matching.len();
            if limit > 0 && matching.len() > limit {
                matching.truncate(limit);
            }
            Ok((repo.repo_id.clone(), total, matching))
        })
    }

    /// Typed N-hop local neighborhood inspection (`GET /api/v1/neighbors`).
    pub fn neighbors(
        &self,
        repo_id_opt: Option<&str>,
        node_id: &str,
        file_path: Option<&str>,
        hops: usize,
    ) -> Result<NodeNeighborsReport> {
        self.with_repo(repo_id_opt, |repo| {
            repo.graph
                .node_neighbors(node_id, file_path, hops)
                .ok_or_else(|| anyhow!("node '{}' not found in repo '{}'", node_id, repo.repo_id))
        })
    }

    /// Clean, redacted source file reader accepting a project-relative path OR symbol/node ID (`GET /api/v1/source`).
    pub fn source_file(
        &self,
        repo_id_opt: Option<&str>,
        path_or_node_id: &str,
        start_line: Option<u32>,
        end_line: Option<u32>,
    ) -> Result<SourceFileResponse> {
        self.with_repo(repo_id_opt, |repo| {
            let trimmed = path_or_node_id.trim();
            if trimmed.is_empty() {
                bail!("'path' or 'node_id' is required");
            }

            // If caller passed a symbol ID / symbol query (or the path isn't a direct file), resolve via CodeGraph
            let (target_path, resolved_start, resolved_end) =
                if let Some(sym) = repo.graph.node_by_id(trimmed) {
                    let (s, e) = if sym.kind == SymbolKind::File {
                        (start_line, end_line)
                    } else {
                        (
                            start_line.or(Some(sym.start_line.saturating_sub(5).max(1))),
                            end_line.or(Some(sym.end_line + 15)),
                        )
                    };
                    (sym.file_path.clone(), s, e)
                } else {
                    let candidate = trimmed.replace('\\', "/");
                    let direct_exists = !candidate.contains("..") && {
                        let p = Path::new(&candidate);
                        if p.is_absolute() {
                            p.is_file()
                        } else {
                            repo.root_path.join(p).is_file()
                        }
                    };
                    if direct_exists {
                        (candidate, start_line, end_line)
                    } else if let Some(sym) = repo
                        .graph
                        .resolve_symbols(trimmed, None)
                        .into_iter()
                        .filter_map(|idx| {
                            repo.graph
                                .node_by_index(idx)
                                .cloned()
                                .or_else(|| repo.graph.symbol_context(trimmed, None).map(|c| c.symbol))
                        })
                        .next()
                    {
                        let (s, e) = if sym.kind == SymbolKind::File {
                            (start_line, end_line)
                        } else {
                            (
                                start_line.or(Some(sym.start_line.saturating_sub(5).max(1))),
                                end_line.or(Some(sym.end_line + 15)),
                            )
                        };
                        (sym.file_path, s, e)
                    } else {
                        (candidate, start_line, end_line)
                    }
                };

            read_safe_source_file(
                &repo.root_path,
                &target_path,
                resolved_start,
                resolved_end,
            )
        })
    }

    pub fn impact(
        &self,
        repo_id_opt: Option<&str>,
        target: &str,
        direction: ImpactDirection,
        max_depth: usize,
        min_confidence: f32,
        profile: ImpactProfile,
        include_tests: bool,
    ) -> Result<ImpactReport> {
        self.impact_with_file(
            repo_id_opt,
            target,
            None,
            direction,
            max_depth,
            min_confidence,
            profile,
            include_tests,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn impact_with_file(
        &self,
        repo_id_opt: Option<&str>,
        target: &str,
        file_path: Option<&str>,
        direction: ImpactDirection,
        max_depth: usize,
        min_confidence: f32,
        profile: ImpactProfile,
        include_tests: bool,
    ) -> Result<ImpactReport> {
        let mut report = self.with_repo(repo_id_opt, |repo| {
            let mut rep = repo.graph.compute_impact_with_file(
                target,
                file_path,
                direction,
                max_depth,
                min_confidence,
                profile,
            );
            if !include_tests {
                for list in rep.by_depth.values_mut() {
                    list.retain(|item| !looks_like_test(&item.node.file_path, &item.node.name));
                }
                rep.by_depth.retain(|_, v| !v.is_empty());

                let mut kept_ids: HashSet<String> = rep
                    .target_symbols
                    .iter()
                    .map(|s| s.id.clone())
                    .collect();
                let mut affected_files_set = BTreeSet::new();
                let mut affected_clusters_set = BTreeSet::new();
                for list in rep.by_depth.values() {
                    for item in list {
                        kept_ids.insert(item.node.id.clone());
                        affected_files_set.insert(item.node.file_path.clone());
                        if let Some(cid) = &item.node.cluster_id {
                            affected_clusters_set.insert(cid.clone());
                        }
                    }
                }
                rep.affected_files = affected_files_set.into_iter().collect();
                rep.affected_clusters = affected_clusters_set.into_iter().collect();
                rep.affected_edges.retain(|e| {
                    kept_ids.contains(&e.source_id) && kept_ids.contains(&e.target_id)
                });
                rep.affected_processes = repo
                    .graph
                    .processes()
                    .iter()
                    .filter(|p| p.steps.iter().any(|st| kept_ids.contains(&st.symbol_id)))
                    .map(|p| p.label.clone())
                    .collect();
                let direct_count = rep.by_depth.get(&1).map_or(0, Vec::len);
                rep.blast_radius_count = rep.by_depth.values().map(Vec::len).sum();
                let (lvl, score) = score_blast_radius_risk(
                    direct_count,
                    rep.blast_radius_count,
                    rep.affected_processes.len(),
                    rep.affected_clusters.len(),
                );
                rep.risk_level = lvl;
                rep.risk_score = score;
                rep.summary = format!(
                    "Target '{}' ({}, profile={}, max_depth={}, include_tests=false): {} impacted symbols ({} direct), {} files, {} execution flows, {} clusters -> {} risk (score {:.2})",
                    target,
                    direction.as_str(),
                    profile.as_str(),
                    max_depth,
                    rep.blast_radius_count,
                    direct_count,
                    rep.affected_files.len(),
                    rep.affected_processes.len(),
                    rep.affected_clusters.len(),
                    rep.risk_level,
                    rep.risk_score
                );
            }
            Ok(rep)
        })?;

        if matches!(report.risk_level, RiskLevel::High | RiskLevel::Critical) {
            self.emit_event(VibeGraphEvent {
                event_type: "blast_radius_alert".to_string(),
                repo_id: report.repo_id.clone(),
                timestamp: Utc::now().to_rfc3339(),
                risk_level: Some(report.risk_level),
                summary: report.summary.clone(),
                data: serde_json::json!({
                    "target": report.target,
                    "risk_level": report.risk_level,
                    "blast_radius_count": report.blast_radius_count,
                    "affected_files": report.affected_files,
                    "affected_processes": report.affected_processes,
                }),
            });
        }

        let _ = &mut report;
        Ok(report)
    }

    pub fn query(
        &self,
        repo_id_opt: Option<&str>,
        query: &str,
        limit: usize,
        mode: SearchMode,
        include_source: bool,
        include_flows: bool,
    ) -> Result<HybridSearchResponse> {
        self.query_filtered(
            repo_id_opt,
            query,
            limit,
            mode,
            include_source,
            include_flows,
            &[],
            &[],
            None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn query_filtered(
        &self,
        repo_id_opt: Option<&str>,
        query: &str,
        limit: usize,
        mode: SearchMode,
        include_source: bool,
        include_flows: bool,
        kinds: &[SymbolKind],
        languages: &[LanguageId],
        file_glob: Option<&str>,
    ) -> Result<HybridSearchResponse> {
        let low_memory = self.config.low_memory;
        self.with_repo(repo_id_opt, |repo| {
            let mut res = repo.search_index(low_memory).search_filtered(
                query,
                limit,
                mode,
                include_flows,
                kinds,
                languages,
                file_glob,
            );

            if include_source {
                let mut budget_chars = 16_000usize;
                for hit in &mut res.hits {
                    if budget_chars == 0 {
                        break;
                    }
                    let span_opt = hit
                        .symbol
                        .as_ref()
                        .map(|s| (s.start_line, s.end_line))
                        .or_else(|| {
                            repo.graph
                                .node_by_id(&hit.doc_id)
                                .map(|s| (s.start_line, s.end_line))
                        });
                    if let (Some(fp), Some((start_l, end_l))) = (&hit.file_path, span_opt) {
                        if let Ok(snippet) =
                            read_safe_redacted_snippet(&repo.root_path, fp, start_l, end_l)
                        {
                            budget_chars = budget_chars.saturating_sub(snippet.len());
                            hit.source_snippet = Some(snippet);
                        }
                    }
                }
            }

            Ok(res)
        })
    }

    pub fn context(
        &self,
        repo_id_opt: Option<&str>,
        symbol: &str,
        file_path: Option<&str>,
        include_callers: bool,
        include_callees: bool,
        include_source: bool,
    ) -> Result<SymbolContext> {
        self.with_repo(repo_id_opt, |repo| {
            let mut ctx = repo
                .graph
                .symbol_context(symbol, file_path)
                .ok_or_else(|| {
                    anyhow!("symbol '{}' not found in repo '{}'", symbol, repo.repo_id)
                })?;

            if !include_callers {
                ctx.callers.clear();
            }
            if !include_callees {
                ctx.callees.clear();
            }
            if include_source {
                let snippet = read_safe_redacted_snippet(
                    &repo.root_path,
                    &ctx.symbol.file_path,
                    ctx.symbol.start_line,
                    ctx.symbol.end_line,
                )
                .ok();
                ctx.source_snippet = snippet.clone();
                ctx.source_content = snippet;
            } else {
                ctx.source_snippet = None;
                ctx.source_content = None;
            }

            Ok(ctx)
        })
    }

    pub fn detect_changes(
        &self,
        repo_id_opt: Option<&str>,
        repo_path_opt: Option<&str>,
        scope: Option<&str>,
        base_ref: Option<&str>,
        head_ref: Option<&str>,
        diff_text: Option<&str>,
        explicit_files: Option<&[String]>,
        max_depth: usize,
    ) -> Result<ChangeImpactReport> {
        let report = self.with_repo(repo_id_opt, |repo| {
            let work_dir = repo_path_opt
                .map(PathBuf::from)
                .unwrap_or_else(|| repo.root_path.clone());

            let changed_files: Vec<String> = if let Some(files) = explicit_files {
                if !files.is_empty() {
                    files.to_vec()
                } else if let Some(dt) = diff_text {
                    parse_files_from_diff_text(dt)
                } else {
                    collect_git_diff_files(&work_dir, scope, base_ref, head_ref)
                }
            } else if let Some(dt) = diff_text {
                parse_files_from_diff_text(dt)
            } else {
                collect_git_diff_files(&work_dir, scope, base_ref, head_ref)
            };

            Ok(repo.graph.detect_changes_impact(&changed_files, max_depth))
        })?;

        if matches!(
            report.impact.risk_level,
            RiskLevel::High | RiskLevel::Critical
        ) {
            self.emit_event(VibeGraphEvent {
                event_type: "blast_radius_alert".to_string(),
                repo_id: report.repo_id.clone(),
                timestamp: Utc::now().to_rfc3339(),
                risk_level: Some(report.impact.risk_level),
                summary: report.impact.summary.clone(),
                data: serde_json::to_value(&report).unwrap_or(Value::Null),
            });
        }

        Ok(report)
    }

    pub fn rename_plan(
        &self,
        repo_id_opt: Option<&str>,
        symbol: &str,
        new_name: &str,
        file_path: Option<&str>,
    ) -> Result<RenamePlan> {
        self.with_repo(repo_id_opt, |repo| {
            Ok(repo.graph.plan_rename(symbol, new_name, file_path))
        })
    }

    pub fn explain_failure_path(
        &self,
        repo_id_opt: Option<&str>,
        stacktrace: &str,
        error_message: Option<&str>,
    ) -> Result<FailurePathReport> {
        self.with_repo(repo_id_opt, |repo| {
            Ok(repo.graph.explain_failure_path(stacktrace, error_message))
        })
    }

    pub fn read_repo_file(
        &self,
        repo_id_opt: Option<&str>,
        rel_path: &str,
        start_line: u32,
        end_line: u32,
    ) -> Result<String> {
        self.with_repo(repo_id_opt, |repo| {
            read_safe_redacted_snippet(&repo.root_path, rel_path, start_line, end_line)
        })
    }

    pub fn repo_clusters(&self, repo_id_opt: Option<&str>) -> Result<(String, Vec<FunctionalCluster>)> {
        self.with_repo(repo_id_opt, |repo| {
            Ok((repo.repo_id.clone(), repo.graph.clusters().to_vec()))
        })
    }

    pub fn repo_processes(&self, repo_id_opt: Option<&str>) -> Result<(String, Vec<ExecutionFlow>)> {
        self.with_repo(repo_id_opt, |repo| {
            Ok((repo.repo_id.clone(), repo.graph.processes().to_vec()))
        })
    }

    pub fn repo_root_path(&self, repo_id_opt: Option<&str>) -> Option<PathBuf> {
        let guard = self.inner.read().unwrap();
        let target_id = resolve_target_repo_id(&guard, repo_id_opt).ok()?;
        if let Some(r) = guard.repos.get(&target_id) {
            return Some(r.root_path.clone());
        }
        guard
            .lazy_repos
            .get(&target_id)
            .map(|e| normalize_root_path(Path::new(&e.root_path)))
    }

    pub fn pdg_overview(&self, repo_id_opt: Option<&str>) -> Result<PdgIndexData> {
        self.with_repo(repo_id_opt, |repo| Ok(repo.graph.pdg_data().clone()))
    }

    pub fn pdg_query(
        &self,
        repo_id_opt: Option<&str>,
        target: &str,
        mode: PdgQueryMode,
        limit: usize,
    ) -> Result<PdgQueryReport> {
        self.with_repo(repo_id_opt, |repo| {
            Ok(repo.graph.pdg_query(target, mode, limit))
        })
    }

    pub fn pdg_impact(
        &self,
        repo_id_opt: Option<&str>,
        target: &str,
        line: Option<u32>,
        max_depth: usize,
    ) -> Result<PdgImpactReport> {
        let (repo_id, report) = self.with_repo(repo_id_opt, |repo| {
            Ok((
                repo.repo_id.clone(),
                repo.graph.compute_pdg_impact(target, line, max_depth),
            ))
        })?;
        if matches!(report.risk, RiskLevel::High | RiskLevel::Critical) {
            self.emit_event(VibeGraphEvent {
                event_type: "blast_radius_alert".to_string(),
                repo_id,
                timestamp: Utc::now().to_rfc3339(),
                risk_level: Some(report.risk),
                summary: format!(
                    "PDG impact on '{}' affects {} statements ({} taint findings)",
                    target,
                    report.affected_statement_count,
                    report.taint_findings_in_target.len()
                ),
                data: serde_json::to_value(&report).unwrap_or(Value::Null),
            });
        }
        Ok(report)
    }

    pub fn explain_taint(
        &self,
        repo_id_opt: Option<&str>,
        target: Option<&str>,
        sink_kind: Option<SinkKind>,
        limit: usize,
    ) -> Result<TaintExplainReport> {
        self.with_repo(repo_id_opt, |repo| {
            Ok(repo.graph.explain_taint(target, sink_kind, limit))
        })
    }
}

fn resolve_target_repo_id(guard: &EngineInner, repo_id_opt: Option<&str>) -> Result<String> {
    if let Some(id) = repo_id_opt.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        if guard.repos.contains_key(id) || guard.lazy_repos.contains_key(id) {
            return Ok(id.to_string());
        }
        // Fallback: match by repo root suffix across hydrated & lazy registries
        if let Some(r) = guard
            .repos
            .values()
            .find(|r| r.root_path.to_string_lossy().replace('\\', "/").ends_with(id))
        {
            return Ok(r.repo_id.clone());
        }
        if let Some(e) = guard
            .lazy_repos
            .values()
            .find(|e| e.root_path.replace('\\', "/").ends_with(id))
        {
            return Ok(e.repo_id.clone());
        }
        let mut available: BTreeSet<&str> = guard.repos.keys().map(String::as_str).collect();
        available.extend(guard.lazy_repos.keys().map(String::as_str));
        bail!(
            "repository '{}' is not indexed (available: {:?})",
            id,
            available.into_iter().collect::<Vec<_>>()
        );
    }

    if let Some(def) = &guard.default_repo_id {
        if guard.repos.contains_key(def) || guard.lazy_repos.contains_key(def) {
            return Ok(def.clone());
        }
    }

    if let Some(first) = guard.repos.keys().next() {
        return Ok(first.clone());
    }
    if let Some(first) = guard.lazy_repos.keys().next() {
        return Ok(first.clone());
    }
    bail!("no repositories indexed yet; call /api/v1/analyze or vibegraph_analyze first")
}

fn resolve_hydrated_repo<'a>(
    guard: &'a EngineInner,
    repo_id_opt: Option<&str>,
) -> Result<&'a IndexedRepo> {
    let target_id = resolve_target_repo_id(guard, repo_id_opt)?;
    guard
        .repos
        .get(&target_id)
        .ok_or_else(|| anyhow!("repository '{}' is not hydrated", target_id))
}

const COMPACT_METADATA_KEYS: [&str; 4] = ["http_method", "route_path", "springLayer", "db_model"];

fn has_compact_metadata(meta: &BTreeMap<String, String>) -> bool {
    !meta.is_empty() && COMPACT_METADATA_KEYS.iter().any(|k| meta.contains_key(*k))
}

struct CompactMetadataRef<'a>(&'a BTreeMap<String, String>);

impl Serialize for CompactMetadataRef<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
        let count = COMPACT_METADATA_KEYS
            .iter()
            .filter(|k| self.0.contains_key(**k))
            .count();
        let mut map = serializer.serialize_map(Some(count))?;
        for k in COMPACT_METADATA_KEYS {
            if let Some(v) = self.0.get(k) {
                map.serialize_entry(k, v)?;
            }
        }
        map.end()
    }
}

struct CompactNodeRef<'a>(&'a SymbolNode);

impl Serialize for CompactNodeRef<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
        let n = self.0;
        let has_meta = has_compact_metadata(&n.metadata);
        let field_count = 8
            + usize::from(n.visibility.is_some())
            + usize::from(n.is_exported)
            + usize::from(n.cluster_id.is_some())
            + usize::from(has_meta);
        let mut map = serializer.serialize_map(Some(field_count))?;
        map.serialize_entry("id", &n.id)?;
        map.serialize_entry("name", &n.name)?;
        map.serialize_entry("qualified_name", &n.qualified_name)?;
        map.serialize_entry("kind", &n.kind)?;
        map.serialize_entry("language", &n.language)?;
        map.serialize_entry("file_path", &n.file_path)?;
        map.serialize_entry("start_line", &n.start_line)?;
        map.serialize_entry("end_line", &n.end_line)?;
        if let Some(ref vis) = n.visibility {
            map.serialize_entry("visibility", vis)?;
        }
        if n.is_exported {
            map.serialize_entry("is_exported", &true)?;
        }
        if let Some(ref cid) = n.cluster_id {
            map.serialize_entry("cluster_id", cid)?;
        }
        if has_meta {
            map.serialize_entry("metadata", &CompactMetadataRef(&n.metadata))?;
        }
        map.end()
    }
}

enum WireNodeRef<'a> {
    Full(&'a SymbolNode),
    Compact(&'a SymbolNode),
}

impl Serialize for WireNodeRef<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
        match self {
            WireNodeRef::Full(n) => n.serialize(serializer),
            WireNodeRef::Compact(n) => CompactNodeRef(n).serialize(serializer),
        }
    }
}

struct WireEdgeRef<'a> {
    edge: &'a RelationEdge,
    compact: bool,
}

impl Serialize for WireEdgeRef<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
        let e = self.edge;
        let include_call_site = !self.compact && e.call_site.is_some();
        let field_count =
            5 + usize::from(e.line.is_some()) + usize::from(include_call_site);
        let mut map = serializer.serialize_map(Some(field_count))?;
        match e.id.as_deref() {
            Some(existing) if !existing.is_empty() => map.serialize_entry("id", existing)?,
            _ => {
                let id = RelationEdge::make_id(&e.source_id, e.kind, &e.target_id);
                map.serialize_entry("id", &id)?;
            }
        }
        map.serialize_entry("source_id", &e.source_id)?;
        map.serialize_entry("target_id", &e.target_id)?;
        map.serialize_entry("kind", &e.kind)?;
        map.serialize_entry("confidence", &e.confidence)?;
        if let Some(line) = e.line {
            map.serialize_entry("line", &line)?;
        }
        if include_call_site {
            if let Some(ref cs) = e.call_site {
                map.serialize_entry("call_site", cs)?;
            }
        }
        map.end()
    }
}

#[derive(Serialize)]
struct PackedClusterRef<'a> {
    cluster_id: &'a str,
    label: &'a str,
    cohesion_score: f32,
    member_ids: &'static [&'static str],
    dominant_files: &'a [String],
    keywords: &'a [String],
}

#[derive(Serialize)]
struct WireGraphPayloadRef<'a> {
    repo_id: &'a str,
    nodes: Vec<WireNodeRef<'a>>,
    edges: Vec<WireEdgeRef<'a>>,
    clusters: &'a [FunctionalCluster],
    processes: &'a [ExecutionFlow],
    language_breakdown: BTreeMap<LanguageId, usize>,
    node_stats: BTreeMap<SymbolKind, usize>,
    edge_stats: BTreeMap<RelationKind, usize>,
    total_nodes: usize,
    total_edges: usize,
    truncated: bool,
}

#[derive(Serialize)]
struct PackedGraphPayloadRef<'a> {
    format: &'static str,
    repo_id: &'a str,
    truncated: bool,
    total_nodes: usize,
    total_edges: usize,
    language_breakdown: BTreeMap<LanguageId, usize>,
    node_stats: BTreeMap<SymbolKind, usize>,
    edge_stats: BTreeMap<RelationKind, usize>,
    edge_kinds: Vec<&'static str>,
    nodes: Vec<WireNodeRef<'a>>,
    edges_packed: Vec<(usize, usize, usize, u8, u32, Cow<'a, str>)>,
    clusters: Vec<PackedClusterRef<'a>>,
    processes: &'a [ExecutionFlow],
}

#[allow(clippy::too_many_arguments)]
fn build_graph_cache_key(
    repo_id: &str,
    version: u64,
    center: Option<&str>,
    hops: usize,
    max_nodes: Option<usize>,
    max_edges: Option<usize>,
    filters: &GraphFilterOptions,
    packed: bool,
    include_processes: bool,
) -> String {
    let kinds: Vec<&str> = filters.kinds.iter().map(SymbolKind::as_str).collect();
    let edge_kinds: Vec<&str> = filters.edge_kinds.iter().map(RelationKind::as_str).collect();
    let langs: Vec<&str> = filters.languages.iter().map(LanguageId::as_str).collect();
    format!(
        "{repo_id}|v{version}|c={}|h={hops}|mn={:?}|me={:?}|k={}|ek={}|l={}|fp={}|if={:?}|cmp={}|pk={packed}|ip={include_processes}",
        center.unwrap_or(""),
        max_nodes,
        max_edges,
        kinds.join(","),
        edge_kinds.join(","),
        langs.join(","),
        filters.file_prefix.as_deref().unwrap_or(""),
        filters.include_files,
        filters.compact,
    )
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        h ^= b as u64;
        h = h.wrapping_mul(0x00000100000001b3);
    }
    h
}

fn sanitize_etag_token(raw: &str) -> String {
    raw.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

/// Strip Windows extended-length path prefixes (`\\?\` or `//?/`) for clean display & confinement checks.
pub fn clean_path_display(p: &Path) -> String {
    let s = p.to_string_lossy().replace('\\', "/");
    if let Some(rest) = s.strip_prefix("//?/UNC/") {
        format!("//{rest}")
    } else if let Some(rest) = s.strip_prefix("//?/") {
        rest.to_string()
    } else {
        s
    }
}

fn normalize_root_path(p: &Path) -> PathBuf {
    let cleaned = clean_path_display(p);
    PathBuf::from(cleaned)
}

/// Check if a file path touches a blocked sensitive file or excluded build/VCS directory.
pub fn is_blocked_source_path(rel_or_path: &str) -> bool {
    let norm = rel_or_path.replace('\\', "/").to_ascii_lowercase();
    for seg in norm.split('/') {
        if matches!(
            seg,
            ".git"
                | "node_modules"
                | "target"
                | "dist"
                | "build"
                | "__pycache__"
                | ".venv"
                | ".vibegraph"
        ) {
            return true;
        }
    }
    let fname = norm.rsplit('/').next().unwrap_or(&norm);
    fname == ".env"
        || fname.starts_with(".env.")
        || fname == ".npmrc"
        || fname == ".netrc"
        || fname == "id_rsa"
        || fname == "id_dsa"
        || fname == "id_ed25519"
        || fname == "credentials.json"
        || fname == "secrets.yaml"
        || fname == "secrets.yml"
        || (fname.starts_with("service-account") && fname.ends_with(".json"))
        || fname.ends_with(".pem")
        || fname.ends_with(".key")
        || fname.ends_with(".p12")
        || fname.ends_with(".pfx")
        || fname.ends_with(".jks")
        || fname.ends_with(".keystore")
}

/// Hardened source file reader with Windows prefix normalization, symlink confinement,
/// sensitive-file & binary rejection, 300-line / 64 KiB cap, full-file PEM block redaction,
/// and clean un-numbered source output (no double line-numbering in UI viewers).
pub fn read_safe_source_file(
    repo_root: &Path,
    raw_path: &str,
    start_line: Option<u32>,
    end_line: Option<u32>,
) -> Result<SourceFileResponse> {
    let norm_root_in = normalize_root_path(repo_root);
    let canon_root = norm_root_in
        .canonicalize()
        .unwrap_or_else(|_| norm_root_in.clone());

    let mut cleaned = raw_path.trim().replace('\\', "/");
    if let Some(rest) = cleaned.strip_prefix("//?/") {
        cleaned = rest.to_string();
    }
    if cleaned.is_empty() {
        bail!("empty source file path");
    }

    let candidate = Path::new(&cleaned);
    if candidate
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        bail!("unsafe path traversal rejected: {}", raw_path);
    }

    let joined = if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        canon_root.join(candidate)
    };

    let canon_file = joined
        .canonicalize()
        .with_context(|| format!("source file not found: {}", cleaned))?;

    if !canon_file.starts_with(&canon_root) {
        bail!("path escapes repository root: {}", cleaned);
    }

    let rel_display = canon_file
        .strip_prefix(&canon_root)
        .unwrap_or(&canon_file)
        .to_string_lossy()
        .replace('\\', "/");

    if is_blocked_source_path(&rel_display) {
        bail!("access to sensitive or excluded file denied: {}", rel_display);
    }

    let meta = fs::metadata(&canon_file)?;
    const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
    if meta.len() > MAX_FILE_BYTES {
        bail!(
            "source file exceeds 2 MiB limit ({} bytes): {}",
            meta.len(),
            rel_display
        );
    }

    let raw_bytes = fs::read(&canon_file)?;
    let probe_len = raw_bytes.len().min(8192);
    if raw_bytes[..probe_len].contains(&0) {
        bail!("binary file cannot be displayed as source: {}", rel_display);
    }
    let raw = String::from_utf8(raw_bytes)
        .with_context(|| format!("source file is not valid UTF-8: {}", rel_display))?;

    let raw_lines: Vec<&str> = raw.lines().collect();
    let total_lines = raw_lines.len() as u32;
    let language = LanguageId::from_path(Path::new(&rel_display))
        .unwrap_or(LanguageId::Unknown)
        .as_str()
        .to_string();

    if raw_lines.is_empty() {
        return Ok(SourceFileResponse {
            found: true,
            relative_path: rel_display,
            language,
            start_line: 1,
            end_line: 0,
            total_lines: 0,
            content: String::new(),
            truncated: false,
            redacted: false,
            truncation_reason: None,
            warnings: Vec::new(),
        });
    }

    // Apply full-file PEM block tracking first so partial line windows inside a PEM block are still redacted 1:1
    let mut sanitized_all: Vec<String> = Vec::with_capacity(raw_lines.len());
    let mut in_pem = false;
    let mut any_redacted = false;
    for line in &raw_lines {
        if line.contains("-----BEGIN ")
            && (line.contains("PRIVATE KEY-----") || line.contains("SECRET"))
        {
            in_pem = true;
            any_redacted = true;
            sanitized_all.push("[REDACTED_PRIVATE_KEY]".to_string());
            continue;
        }
        if in_pem {
            any_redacted = true;
            if line.contains("-----END ") {
                in_pem = false;
            }
            sanitized_all.push("[REDACTED_PRIVATE_KEY]".to_string());
            continue;
        }
        if line.contains("-----END ") && line.contains("PRIVATE KEY-----") {
            // Orphan END marker (e.g. if PEM header was truncated above)
            any_redacted = true;
            sanitized_all.push("[REDACTED_PRIVATE_KEY]".to_string());
            continue;
        }
        let redacted = redact_line_secrets(line);
        if redacted != *line {
            any_redacted = true;
        }
        sanitized_all.push(redacted);
    }

    const MAX_WINDOW_LINES: usize = 300;
    const MAX_OUTPUT_BYTES: usize = 64 * 1024;

    let req_start = start_line.unwrap_or(1).max(1);
    let start_idx = (req_start as usize).saturating_sub(1);
    let mut warnings = Vec::new();
    if any_redacted {
        warnings.push("Sensitive tokens or private keys were redacted.".to_string());
    }
    if start_idx >= sanitized_all.len() {
        return Ok(SourceFileResponse {
            found: true,
            relative_path: rel_display,
            language,
            start_line: req_start,
            end_line: req_start.saturating_sub(1),
            total_lines,
            content: String::new(),
            truncated: false,
            redacted: any_redacted,
            truncation_reason: None,
            warnings,
        });
    }

    let max_span_end = (start_idx + MAX_WINDOW_LINES).min(sanitized_all.len());
    let req_end_idx = end_line
        .map(|e| (e as usize).clamp(start_idx + 1, max_span_end))
        .unwrap_or(max_span_end);

    let mut out_lines: Vec<String> = Vec::with_capacity(req_end_idx - start_idx);
    let mut byte_budget = MAX_OUTPUT_BYTES;
    let mut hit_byte_cap = false;

    for line in &sanitized_all[start_idx..req_end_idx] {
        let needed = line.len() + 1;
        if needed > byte_budget && !out_lines.is_empty() {
            hit_byte_cap = true;
            break;
        }
        byte_budget = byte_budget.saturating_sub(needed);
        out_lines.push(line.clone());
    }

    let actual_end_line = (start_idx + out_lines.len()) as u32;
    let hit_line_cap = (actual_end_line < total_lines) || (start_idx > 0);
    let truncated = hit_byte_cap || hit_line_cap;
    let truncation_reason = if hit_byte_cap {
        Some("byte_limit_64kb".to_string())
    } else if actual_end_line < total_lines {
        Some("line_window_300".to_string())
    } else {
        None
    };
    let content = out_lines.join("\n");

    Ok(SourceFileResponse {
        found: true,
        relative_path: rel_display,
        language,
        start_line: (start_idx + 1) as u32,
        end_line: actual_end_line,
        total_lines,
        content,
        truncated,
        redacted: any_redacted,
        truncation_reason,
        warnings,
    })
}

/// Safe project-relative source reader returning clean, un-numbered, secret-redacted lines.
pub fn read_safe_redacted_snippet(
    repo_root: &Path,
    rel_path: &str,
    start_line: u32,
    end_line: u32,
) -> Result<String> {
    let resp = read_safe_source_file(
        repo_root,
        rel_path,
        Some(start_line.max(1)),
        Some(end_line.max(start_line.max(1))),
    )?;
    Ok(resp.content)
}

/// Redact API keys, cloud tokens, JWT/bearer tokens, and quoted/unquoted credential assignments on a single line.
pub fn redact_line_secrets(line: &str) -> String {
    static TOKEN_AND_QUOTED_RE: OnceLock<Regex> = OnceLock::new();
    static UNQUOTED_ASSIGN_RE: OnceLock<Regex> = OnceLock::new();
    let re1 = TOKEN_AND_QUOTED_RE.get_or_init(|| {
        Regex::new(
            r#"(?i)(AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,}|Bearer\s+[A-Za-z0-9._-]{16,}|(?:api[_-]?key|secret|password|passwd|pwd|token|auth[_-]?token|access[_-]?token|private[_-]?key|client[_-]?secret|jwt[_-]?secret|signing[_-]?key)\s*[:=]\s*['"][^'"]{6,}['"])"#,
        )
        .expect("valid secret regex")
    });
    let re2 = UNQUOTED_ASSIGN_RE.get_or_init(|| {
        Regex::new(
            r#"(?i)\b((?:[a-z0-9_.-]*\.)?(?:api[_-]?key|secret|password|passwd|pwd|auth[_-]?token|access[_-]?token|private[_-]?key|client[_-]?secret|jwt[_-]?secret|db_pass(?:word)?))\s*([:=])\s*([^\s'"`,;#\)\]]{6,})"#,
        )
        .expect("valid unquoted secret regex")
    });
    let step1 = re1.replace_all(line, "[REDACTED_SECRET]");
    re2.replace_all(&step1, "$1$2[REDACTED_SECRET]")
        .into_owned()
}

fn build_explorer_tree(files: &[ExplorerFileEntry]) -> Vec<ExplorerTreeNode> {
    #[derive(Default)]
    struct DirAccum {
        dirs: BTreeMap<String, DirAccum>,
        files: Vec<ExplorerFileEntry>,
    }

    let mut root = DirAccum::default();
    for f in files {
        let parts: Vec<&str> = f.path.split('/').filter(|s| !s.is_empty()).collect();
        if parts.is_empty() {
            continue;
        }
        let mut curr = &mut root;
        for dir_part in &parts[..parts.len() - 1] {
            curr = curr.dirs.entry((*dir_part).to_string()).or_default();
        }
        curr.files.push(f.clone());
    }

    fn materialize(accum: DirAccum, prefix: &str) -> Vec<ExplorerTreeNode> {
        let mut out = Vec::new();
        for (dir_name, child_accum) in accum.dirs {
            let dir_path = if prefix.is_empty() {
                dir_name.clone()
            } else {
                format!("{prefix}/{dir_name}")
            };
            let children = materialize(child_accum, &dir_path);
            let file_count: usize = children.iter().map(|c| c.file_count).sum();
            let symbol_count: usize = children.iter().map(|c| c.symbol_count).sum();
            out.push(ExplorerTreeNode {
                name: dir_name,
                path: dir_path,
                kind: "dir".to_string(),
                language: None,
                primary_node_id: None,
                file_node_id: None,
                file_count,
                symbol_count,
                children,
            });
        }
        let mut sorted_files = accum.files;
        sorted_files.sort_by(|a, b| a.name.cmp(&b.name));
        for f in sorted_files {
            out.push(ExplorerTreeNode {
                name: f.name,
                path: f.path,
                kind: "file".to_string(),
                language: Some(f.language),
                primary_node_id: f.primary_node_id,
                file_node_id: f.file_node_id,
                file_count: 1,
                symbol_count: f.symbol_count,
                children: Vec::new(),
            });
        }
        out
    }

    materialize(root, "")
}

pub fn parse_files_from_diff_text(diff_text: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut files = Vec::new();
    for line in diff_text.lines() {
        if let Some(rest) = line.strip_prefix("+++ b/") {
            let p = rest.trim().to_string();
            if p != "/dev/null" && !p.is_empty() && seen.insert(p.clone()) {
                files.push(p);
            }
        } else if let Some(rest) = line.strip_prefix("diff --git a/") {
            if let Some((_, b_part)) = rest.rsplit_once(" b/") {
                let p = b_part.trim().to_string();
                if !p.is_empty() && seen.insert(p.clone()) {
                    files.push(p);
                }
            }
        }
    }
    files
}

fn collect_git_diff_files(
    work_dir: &Path,
    scope: Option<&str>,
    base_ref: Option<&str>,
    head_ref: Option<&str>,
) -> Vec<String> {
    let mut args = vec!["--no-pager".to_string(), "diff".to_string(), "--name-only".to_string()];

    if let Some(base) = base_ref.filter(|s| !s.is_empty()) {
        let head = head_ref.filter(|s| !s.is_empty()).unwrap_or("HEAD");
        args.push(format!("{}...{}", base, head));
    } else {
        match scope.unwrap_or("all") {
            "staged" => args.push("--cached".to_string()),
            "unstaged" => {}
            _ => args.push("HEAD".to_string()),
        }
    }

    let output = Command::new("git")
        .args(&args)
        .current_dir(work_dir)
        .output();

    match output {
        Ok(out) if out.status.success() => String::from_utf8_lossy(&out.stdout)
            .lines()
            .map(|l| l.trim().replace('\\', "/"))
            .filter(|l| !l.is_empty())
            .collect(),
        _ => Vec::new(),
    }
}

fn resolve_git_dir(start_dir: &Path) -> Option<PathBuf> {
    let mut cur = Some(start_dir);
    while let Some(dir) = cur {
        let dot_git = dir.join(".git");
        if dot_git.is_dir() {
            return Some(dot_git);
        }
        if dot_git.is_file() {
            if let Ok(text) = fs::read_to_string(&dot_git) {
                if let Some(rest) = text.trim().strip_prefix("gitdir:") {
                    let p = Path::new(rest.trim());
                    return Some(if p.is_absolute() {
                        p.to_path_buf()
                    } else {
                        dir.join(p)
                    });
                }
            }
        }
        cur = dir.parent();
    }
    None
}

fn read_git_ref_sha(git_dir: &Path, ref_name: &str) -> Option<String> {
    let loose = git_dir.join(ref_name);
    if let Ok(sha) = fs::read_to_string(&loose) {
        let trimmed = sha.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    let packed = git_dir.join("packed-refs");
    if let Ok(contents) = fs::read_to_string(&packed) {
        for line in contents.lines() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') || line.starts_with('^') {
                continue;
            }
            if let Some((sha, name)) = line.split_once(' ') {
                if name.trim() == ref_name && !sha.is_empty() {
                    return Some(sha.to_string());
                }
            }
        }
    }
    None
}

/// Fast pure-Rust `.git/HEAD` reader (~0.1 ms, zero `git.exe` subprocess spawning on Windows).
fn detect_git_head(repo_dir: &Path) -> (Option<String>, Option<String>) {
    let Some(git_dir) = resolve_git_dir(repo_dir) else {
        return (None, None);
    };
    let Ok(head_raw) = fs::read_to_string(git_dir.join("HEAD")) else {
        return (None, None);
    };
    let trimmed = head_raw.trim();
    if let Some(ref_path) = trimmed.strip_prefix("ref:") {
        let ref_name = ref_path.trim();
        let branch = ref_name
            .strip_prefix("refs/heads/")
            .unwrap_or(ref_name)
            .to_string();
        let sha = read_git_ref_sha(&git_dir, ref_name);
        (sha, Some(branch))
    } else if !trimmed.is_empty() {
        (Some(trimmed.to_string()), Some("HEAD".to_string()))
    } else {
        (None, None)
    }
}

fn looks_like_test(file_path: &str, name: &str) -> bool {
    let lower = file_path.to_ascii_lowercase();
    lower.contains("/test/")
        || lower.contains("/tests/")
        || lower.contains("__tests__")
        || lower.ends_with("test.java")
        || lower.ends_with(".test.ts")
        || lower.ends_with(".spec.ts")
        || lower.ends_with("_test.rs")
        || lower.ends_with("_test.go")
        || name.to_ascii_lowercase().starts_with("test")
}

/// Cross-platform live RSS memory footprint query for Local-First Ultra-Low-RAM telemetry (#17).
pub fn current_process_rss_bytes() -> u64 {
    #[cfg(target_os = "windows")]
    {
        #[repr(C)]
        struct ProcessMemoryCounters {
            cb: u32,
            page_fault_count: u32,
            peak_working_set_size: usize,
            working_set_size: usize,
            quota_peak_paged_pool_usage: usize,
            quota_paged_pool_usage: usize,
            quota_peak_non_paged_pool_usage: usize,
            quota_non_paged_pool_usage: usize,
            pagefile_usage: usize,
            peak_pagefile_usage: usize,
        }

        #[link(name = "kernel32")]
        extern "system" {
            fn GetCurrentProcess() -> *mut std::ffi::c_void;
            fn K32GetProcessMemoryInfo(
                process: *mut std::ffi::c_void,
                ppsmem_counters: *mut ProcessMemoryCounters,
                cb: u32,
            ) -> i32;
        }

        unsafe {
            let mut counters: ProcessMemoryCounters = std::mem::zeroed();
            counters.cb = std::mem::size_of::<ProcessMemoryCounters>() as u32;
            if K32GetProcessMemoryInfo(GetCurrentProcess(), &mut counters, counters.cb) != 0 {
                return counters.working_set_size as u64;
            }
        }
        0
    }

    #[cfg(target_os = "linux")]
    {
        if let Ok(statm) = std::fs::read_to_string("/proc/self/statm") {
            if let Some(rss_pages) = statm.split_whitespace().nth(1) {
                if let Ok(pages) = rss_pages.parse::<u64>() {
                    return pages * 4096;
                }
            }
        }
        0
    }

    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    {
        0
    }
}
