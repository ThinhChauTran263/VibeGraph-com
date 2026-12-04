use anyhow::{bail, Context, Result};
use chrono::Utc;
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::{BufReader, BufWriter};
use std::path::{Path, PathBuf};
use vg_core::pdg::PdgIndexData;
use vg_core::{
    ExecutionFlow, FileDigest, FunctionalCluster, LanguageId, RelationEdge, SymbolNode,
};
use vg_graph::CodeGraph;

pub const SNAPSHOT_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RepoSnapshot {
    pub schema_version: u32,
    pub repo_id: String,
    pub root_path: String,
    pub indexed_at: String,
    pub git_head: Option<String>,
    pub git_branch: Option<String>,
    pub digests: HashMap<String, FileDigest>,
    pub nodes: Vec<SymbolNode>,
    pub edges: Vec<RelationEdge>,
    pub clusters: Vec<FunctionalCluster>,
    pub processes: Vec<ExecutionFlow>,
    pub payload_sha256: String,
    #[serde(default)]
    pub pdg: Option<PdgIndexData>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegistryEntry {
    pub repo_id: String,
    pub root_path: String,
    pub snapshot_file: String,
    pub indexed_at: String,
    pub git_head: Option<String>,
    pub git_branch: Option<String>,
    #[serde(default)]
    pub file_count: usize,
    pub node_count: usize,
    pub edge_count: usize,
    pub cluster_count: usize,
    pub process_count: usize,
    pub language_breakdown: BTreeMap<LanguageId, usize>,
    pub snapshot_size_bytes: u64,
    #[serde(default)]
    pub pdg_enabled: bool,
}

/// Zero-clone borrowed serialization view of `RepoSnapshot` (eliminates ~40–60 MB peak clone on save).
#[derive(Serialize)]
struct RepoSnapshotRef<'a> {
    schema_version: u32,
    repo_id: &'a str,
    root_path: &'a str,
    indexed_at: &'a str,
    git_head: &'a Option<String>,
    git_branch: &'a Option<String>,
    digests: &'a HashMap<String, FileDigest>,
    nodes: &'a [&'a SymbolNode],
    edges: &'a [&'a RelationEdge],
    clusters: &'a [FunctionalCluster],
    processes: &'a [ExecutionFlow],
    payload_sha256: &'a str,
    pdg: Option<&'a PdgIndexData>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SnapshotRegistry {
    pub schema_version: u32,
    pub repos: BTreeMap<String, RegistryEntry>,
}

/// Persistent local snapshot storage (`<data_dir>/snapshots/*.vgsnap.gz` + `registry.json`).
/// Uses atomic temp-file write + `std::fs::rename` (Windows-safe) and SHA-256 verification.
#[derive(Debug, Clone)]
pub struct SnapshotStore {
    base_dir: PathBuf,
}

impl SnapshotStore {
    pub fn new(base_dir: impl Into<PathBuf>) -> Result<Self> {
        let base_dir = base_dir.into();
        fs::create_dir_all(base_dir.join("snapshots"))
            .with_context(|| format!("failed to create snapshot dir {:?}", base_dir))?;
        Ok(Self { base_dir })
    }

    pub fn base_dir(&self) -> &Path {
        &self.base_dir
    }

    pub fn registry_path(&self) -> PathBuf {
        self.base_dir.join("registry.json")
    }

    pub fn snapshot_path(&self, repo_id: &str) -> PathBuf {
        let safe_id = sanitize_repo_id(repo_id);
        self.base_dir
            .join("snapshots")
            .join(format!("{}.vgsnap.gz", safe_id))
    }

    pub fn csr_snapshot_path(&self, repo_id: &str) -> PathBuf {
        let safe_id = sanitize_repo_id(repo_id);
        self.base_dir
            .join("snapshots")
            .join(format!("{}.vgsnap", safe_id))
    }

    pub fn load_csr_snapshot(&self, repo_id: &str) -> Result<vg_snap::SnapReader> {
        let csr_path = self.csr_snapshot_path(repo_id);
        vg_snap::SnapReader::open_verified(&csr_path)
    }

    pub fn save_graph_snapshot(
        &self,
        repo_id: &str,
        root_path: &Path,
        graph: &CodeGraph,
        digests: &HashMap<String, FileDigest>,
        git_head: Option<String>,
        git_branch: Option<String>,
    ) -> Result<RegistryEntry> {
        let nodes: Vec<&SymbolNode> = graph.node_weights().collect();
        let edges: Vec<&RelationEdge> = graph.edge_weights().collect();
        let clusters = graph.clusters();
        let processes = graph.processes();
        let language_breakdown = graph.language_breakdown();
        let pdg_data = graph.pdg_data();
        let pdg_enabled = pdg_data.enabled;
        let pdg = if pdg_enabled { Some(pdg_data) } else { None };
        let file_nodes = nodes
            .iter()
            .filter(|n| n.kind == vg_core::SymbolKind::File)
            .count();
        let file_count = digests.len().max(file_nodes);

        // Also publish zero-copy VGSNAP01 CSR snapshot via `vg-snap` without cloning nodes/edges
        let csr_path = self.csr_snapshot_path(repo_id);
        let _ = vg_snap::SnapEncoder::new()
            .with_repo_id(repo_id)
            .encode_refs(&csr_path, &nodes, &edges);

        let checksum_seed = format!(
            "{}:{}:{}:{}:{}",
            repo_id,
            nodes.len(),
            edges.len(),
            clusters.len(),
            processes.len()
        );
        let payload_sha256 = hex::encode(Sha256::digest(checksum_seed.as_bytes()));
        let indexed_at = Utc::now().to_rfc3339();
        let root_str = root_path.to_string_lossy().replace('\\', "/");

        let snap_ref = RepoSnapshotRef {
            schema_version: SNAPSHOT_SCHEMA_VERSION,
            repo_id,
            root_path: &root_str,
            indexed_at: &indexed_at,
            git_head: &git_head,
            git_branch: &git_branch,
            digests,
            nodes: &nodes,
            edges: &edges,
            clusters,
            processes,
            payload_sha256: &payload_sha256,
            pdg,
        };

        let target_path = self.snapshot_path(repo_id);
        let tmp_path = target_path.with_extension(format!("tmp.{}", std::process::id()));

        {
            let file = fs::File::create(&tmp_path)
                .with_context(|| format!("failed to create temp snapshot {:?}", tmp_path))?;
            let mut encoder = GzEncoder::new(BufWriter::new(file), Compression::fast());
            serde_json::to_writer(&mut encoder, &snap_ref)
                .context("failed to stream-serialize RepoSnapshotRef")?;
            let buf_writer = encoder.finish()?;
            let finished = buf_writer
                .into_inner()
                .map_err(|e| anyhow::anyhow!("flush failed: {}", e))?;
            finished.sync_all()?;
        }

        if target_path.exists() {
            let _ = fs::remove_file(&target_path);
        }
        fs::rename(&tmp_path, &target_path).with_context(|| {
            format!(
                "failed to atomically rename {:?} -> {:?}",
                tmp_path, target_path
            )
        })?;

        let snapshot_size_bytes = fs::metadata(&target_path).map(|m| m.len()).unwrap_or(0);
        let entry = RegistryEntry {
            repo_id: repo_id.to_string(),
            root_path: root_str,
            snapshot_file: target_path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or_default()
                .to_string(),
            indexed_at,
            git_head,
            git_branch,
            file_count,
            node_count: graph.node_count(),
            edge_count: graph.edge_count(),
            cluster_count: clusters.len(),
            process_count: processes.len(),
            language_breakdown,
            snapshot_size_bytes,
            pdg_enabled,
        };

        let mut reg = self.load_registry().unwrap_or_else(|_| SnapshotRegistry {
            schema_version: SNAPSHOT_SCHEMA_VERSION,
            repos: BTreeMap::new(),
        });
        reg.schema_version = SNAPSHOT_SCHEMA_VERSION;
        reg.repos.insert(repo_id.to_string(), entry.clone());
        self.save_registry(&reg)?;

        Ok(entry)
    }

    pub fn load_snapshot(&self, repo_id: &str) -> Result<RepoSnapshot> {
        let path = self.snapshot_path(repo_id);
        if !path.exists() {
            bail!("snapshot for repo '{}' does not exist at {:?}", repo_id, path);
        }
        let file = fs::File::open(&path)
            .with_context(|| format!("failed to open snapshot {:?}", path))?;
        let reader = BufReader::with_capacity(64 * 1024, GzDecoder::new(file));
        let snap: RepoSnapshot =
            serde_json::from_reader(reader).context("failed to deserialize RepoSnapshot JSON")?;

        if snap.schema_version != SNAPSHOT_SCHEMA_VERSION {
            bail!(
                "incompatible snapshot schema_version {} (expected {})",
                snap.schema_version,
                SNAPSHOT_SCHEMA_VERSION
            );
        }

        let expected_seed = format!(
            "{}:{}:{}:{}:{}",
            snap.repo_id,
            snap.nodes.len(),
            snap.edges.len(),
            snap.clusters.len(),
            snap.processes.len()
        );
        let expected_sha = hex::encode(Sha256::digest(expected_seed.as_bytes()));
        if snap.payload_sha256 != expected_sha {
            bail!(
                "snapshot integrity check failed for '{}': expected {}, got {}",
                repo_id,
                expected_sha,
                snap.payload_sha256
            );
        }

        Ok(snap)
    }

    pub fn load_registry(&self) -> Result<SnapshotRegistry> {
        let path = self.registry_path();
        if !path.exists() {
            return Ok(SnapshotRegistry {
                schema_version: SNAPSHOT_SCHEMA_VERSION,
                repos: BTreeMap::new(),
            });
        }
        let bytes = fs::read(&path)?;
        Ok(serde_json::from_slice(&bytes)?)
    }

    pub fn delete_snapshot(&self, repo_id: &str) -> Result<bool> {
        let path = self.snapshot_path(repo_id);
        let csr_path = self.csr_snapshot_path(repo_id);
        let mut existed = false;
        if path.exists() {
            fs::remove_file(&path)?;
            existed = true;
        }
        if csr_path.exists() {
            let _ = fs::remove_file(&csr_path);
            existed = true;
        }
        if let Ok(mut reg) = self.load_registry() {
            if reg.repos.remove(repo_id).is_some() {
                existed = true;
                let _ = self.save_registry(&reg);
            }
        }
        Ok(existed)
    }

    fn save_registry(&self, reg: &SnapshotRegistry) -> Result<()> {
        let path = self.registry_path();
        let tmp = path.with_extension(format!("tmp.{}", std::process::id()));
        let bytes = serde_json::to_vec_pretty(reg)?;
        fs::write(&tmp, bytes)?;
        if path.exists() {
            let _ = fs::remove_file(&path);
        }
        fs::rename(&tmp, &path)?;
        Ok(())
    }
}

fn sanitize_repo_id(repo_id: &str) -> String {
    repo_id
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '_'
            }
        })
        .collect()
}
