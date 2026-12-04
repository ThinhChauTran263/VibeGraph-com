use crate::format::{
    align_up_8, encode_language, encode_relation_kind, encode_symbol_kind, fnv1a64, pod_as_bytes,
    pod_slice_as_bytes, Crc64Hasher, PodCsrEdge, PodKvPair, PodNodeRecord, SectionEntry,
    SectionKind, SnapFooter, SnapHeader, COMMIT_TAG, ENDIAN_TAG, FOOTER_MAGIC, FORMAT_VERSION,
    HEADER_SIZE, HUB_DEGREE_FLOOR, MAGIC, MAX_SECTIONS, NODE_FLAG_EXPORTED, NONE_LINE,
};
use crate::pool::StringPoolBuilder;
use crate::reader::peek_generation;
use anyhow::{Context, Result};
use rustc_hash::FxHashMap;
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::{BufWriter, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use vg_core::{RelationEdge, SymbolNode};

static TMP_COUNTER: AtomicU64 = AtomicU64::new(1);

/// Summary statistics emitted when encoding a `.vgsnap` binary snapshot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SnapBuildStats {
    pub path: PathBuf,
    pub repo_id: String,
    pub file_bytes: u64,
    pub node_count: u64,
    pub edge_count: u64,
    pub dangling_edges_skipped: u64,
    pub string_count: u64,
    pub generation: u64,
    pub hub_degree_threshold: u32,
}

/// Crash-safe encoder writing `VGSNAP01` memory-mappable CSR graph snapshots (`graph.vgsnap`).
#[derive(Debug, Clone, Default)]
pub struct SnapEncoder {
    repo_id: Option<String>,
    generation: Option<u64>,
}

impl SnapEncoder {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_repo_id(mut self, repo_id: impl Into<String>) -> Self {
        self.repo_id = Some(repo_id.into());
        self
    }

    pub fn with_generation(mut self, generation: u64) -> Self {
        self.generation = Some(generation);
        self
    }

    /// Encodes `nodes` and `edges` into a crash-safe, atomically published `.vgsnap` file at `path`.
    ///
    /// Automatically infers `repo_id` from `SymbolNode::id` (`"{repo_id}::..."`) and bumps
    /// `generation` (`prev + 1`, starting at `1`) if an existing snapshot already resides at `path`.
    pub fn from_nodes_edges(
        path: impl AsRef<Path>,
        nodes: &[SymbolNode],
        edges: &[RelationEdge],
    ) -> Result<PathBuf> {
        let stats = Self::new().encode(path, nodes, edges)?;
        Ok(stats.path)
    }

    /// Encodes `nodes` and `edges` with full build telemetry (`SnapBuildStats`).
    pub fn encode(
        &self,
        path: impl AsRef<Path>,
        nodes: &[SymbolNode],
        edges: &[RelationEdge],
    ) -> Result<SnapBuildStats> {
        let node_refs: Vec<&SymbolNode> = nodes.iter().collect();
        let edge_refs: Vec<&RelationEdge> = edges.iter().collect();
        self.encode_refs(path, &node_refs, &edge_refs)
    }

    /// Zero-clone variant encoding borrowed `&SymbolNode` and `&RelationEdge` slices directly.
    pub fn encode_refs(
        &self,
        path: impl AsRef<Path>,
        nodes: &[&SymbolNode],
        edges: &[&RelationEdge],
    ) -> Result<SnapBuildStats> {
        let dest_path = path.as_ref().to_path_buf();
        if let Some(parent) = dest_path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).with_context(|| {
                    format!("Failed to create snapshot parent directory {}", parent.display())
                })?;
            }
        }

        let inferred_repo_id = self
            .repo_id
            .clone()
            .or_else(|| {
                nodes
                    .first()
                    .and_then(|n| n.id.split("::").next())
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
            })
            .unwrap_or_else(|| "default".to_owned());

        let generation = match self.generation {
            Some(g) => g.max(1),
            None => peek_generation(&dest_path).map(|g| g.saturating_add(1)).unwrap_or(1),
        };

        // 1. Deduplicate nodes by canonical `SymbolNode::id` (preserving input order).
        let mut id_to_idx: FxHashMap<&str, u32> =
            FxHashMap::with_capacity_and_hasher(nodes.len(), Default::default());
        let mut unique_nodes: Vec<&SymbolNode> = Vec::with_capacity(nodes.len());
        for &node in nodes {
            if id_to_idx.contains_key(node.id.as_str()) {
                continue;
            }
            let idx = u32::try_from(unique_nodes.len())
                .context("Snapshot node count exceeds u32::MAX")?;
            id_to_idx.insert(node.id.as_str(), idx);
            unique_nodes.push(node);
        }
        let node_count = unique_nodes.len();

        // 2. Intern all strings & collect metadata pairs + searchable string postings.
        let mut pool = StringPoolBuilder::with_capacity(node_count.saturating_mul(4) + 16);
        let repo_id_sid = pool.intern(&inferred_repo_id);

        let mut pod_nodes: Vec<PodNodeRecord> = Vec::with_capacity(node_count);
        let mut meta_pairs: Vec<PodKvPair> = Vec::new();
        let mut postings_by_sid: Vec<Vec<u32>> = Vec::new();

        let record_posting = |postings: &mut Vec<Vec<u32>>, sid: u32, node_idx: u32| {
            if sid == 0 {
                return;
            }
            let s = sid as usize;
            if postings.len() <= s {
                postings.resize_with(s + 1, Vec::new);
            }
            let bucket = &mut postings[s];
            if bucket.last().copied() != Some(node_idx) {
                bucket.push(node_idx);
            }
        };

        for (i, node) in unique_nodes.iter().enumerate() {
            let node_idx = i as u32;
            let id_sid = pool.intern(&node.id);
            let name_sid = pool.intern(&node.name);
            let qualified_name_sid = pool.intern(&node.qualified_name);
            let file_path_sid = pool.intern(&node.file_path);
            let signature_sid = pool.intern_opt(node.signature.as_deref());
            let doc_comment_sid = pool.intern_opt(node.doc_comment.as_deref());
            let visibility_sid = pool.intern_opt(node.visibility.as_deref());
            let cluster_id_sid = pool.intern_opt(node.cluster_id.as_deref());

            record_posting(&mut postings_by_sid, name_sid, node_idx);
            record_posting(&mut postings_by_sid, qualified_name_sid, node_idx);
            record_posting(&mut postings_by_sid, file_path_sid, node_idx);

            let meta_offset = u32::try_from(meta_pairs.len())
                .context("Metadata KV count exceeds u32::MAX")?;
            for (k, v) in &node.metadata {
                let key_sid = pool.intern(k);
                let val_sid = pool.intern(v);
                meta_pairs.push(PodKvPair { key_sid, val_sid });
            }
            let meta_len = u32::try_from(node.metadata.len())
                .context("Node metadata count exceeds u32::MAX")?;

            let mut flags = 0u16;
            if node.is_exported {
                flags |= NODE_FLAG_EXPORTED;
            }

            pod_nodes.push(PodNodeRecord {
                id_sid,
                name_sid,
                qualified_name_sid,
                file_path_sid,
                signature_sid,
                doc_comment_sid,
                visibility_sid,
                cluster_id_sid,
                start_line: node.start_line,
                end_line: node.end_line,
                meta_offset,
                meta_len,
                out_degree: 0,
                in_degree: 0,
                kind: encode_symbol_kind(node.kind),
                language: encode_language(node.language),
                flags,
                _pad: 0,
            });
        }

        // 3. Bucket & sort forward (`out_csr`) and reverse (`in_csr`) adjacency lists.
        let mut out_buckets: Vec<Vec<PodCsrEdge>> = vec![Vec::new(); node_count];
        let mut in_buckets: Vec<Vec<PodCsrEdge>> = vec![Vec::new(); node_count];
        let mut resolved_edge_count = 0u64;
        let mut dangling_edges_skipped = 0u64;

        for edge in edges {
            let (Some(&src_idx), Some(&tgt_idx)) = (
                id_to_idx.get(edge.source_id.as_str()),
                id_to_idx.get(edge.target_id.as_str()),
            ) else {
                dangling_edges_skipped += 1;
                continue;
            };
            let call_site_sid = pool.intern_opt(edge.call_site.as_deref());
            let kind_code = encode_relation_kind(edge.kind);
            let conf_bits = edge.confidence.to_bits();
            let line = edge.line.unwrap_or(NONE_LINE);

            out_buckets[src_idx as usize].push(PodCsrEdge {
                peer_node: tgt_idx,
                confidence_bits: conf_bits,
                line,
                call_site_sid,
                kind: kind_code,
                _reserved: [0; 3],
            });
            in_buckets[tgt_idx as usize].push(PodCsrEdge {
                peer_node: src_idx,
                confidence_bits: conf_bits,
                line,
                call_site_sid,
                kind: kind_code,
                _reserved: [0; 3],
            });
            resolved_edge_count += 1;
        }

        let mut total_degrees: Vec<u32> = Vec::with_capacity(node_count);
        for i in 0..node_count {
            out_buckets[i].sort_unstable_by_key(|e| (e.peer_node, e.kind, e.line));
            in_buckets[i].sort_unstable_by_key(|e| (e.peer_node, e.kind, e.line));
            let out_d = out_buckets[i].len() as u32;
            let in_d = in_buckets[i].len() as u32;
            pod_nodes[i].out_degree = out_d;
            pod_nodes[i].in_degree = in_d;
            total_degrees.push(out_d.saturating_add(in_d));
        }

        let hub_degree_threshold = compute_hub_threshold(&mut total_degrees);

        let string_count = pool.len() as u64;
        if postings_by_sid.len() < pool.len() {
            postings_by_sid.resize_with(pool.len(), Vec::new);
        }

        // 4. Build sorted ID permutation (`SortedIdPerm`) for O(log N) binary search by `SymbolNode::id`.
        let mut sorted_id_perm: Vec<u32> = (0..node_count as u32).collect();
        sorted_id_perm.sort_unstable_by(|&a, &b| {
            unique_nodes[a as usize]
                .id
                .as_bytes()
                .cmp(unique_nodes[b as usize].id.as_bytes())
        });

        // 5. Serialize all 8 sections (8-byte aligned).
        let (exact_pool_bytes, lower_pool_bytes) = pool.finish();
        let out_csr_bytes = encode_csr_section(&out_buckets, resolved_edge_count as usize);
        let in_csr_bytes = encode_csr_section(&in_buckets, resolved_edge_count as usize);
        let postings_bytes = encode_postings_section(&postings_by_sid);

        // 6. Write crash-safe staging file in the same directory, then atomically rename.
        let pid = std::process::id();
        let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let file_name = dest_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("graph.vgsnap");
        let tmp_path = dest_path.with_file_name(format!(".{}.tmp.{}.{}", file_name, pid, seq));

        let write_res = (|| -> Result<u64> {
            let mut file = OpenOptions::new()
                .create_new(true)
                .write(true)
                .read(true)
                .open(&tmp_path)
                .with_context(|| format!("Failed to create staging snapshot {}", tmp_path.display()))?;

            let mut sections = [SectionEntry::ZERO; MAX_SECTIONS];
            let mut section_idx = 0usize;
            let mut crc64 = Crc64Hasher::new();
            let mut cursor: u64 = HEADER_SIZE as u64;

            {
                let mut writer = BufWriter::with_capacity(256 * 1024, &mut file);
                // Phase 1: Reserve zeroed 4 KiB header page so an interrupted write is never mistaken
                // for a valid `VGSNAP01` file.
                writer.write_all(&[0u8; HEADER_SIZE])?;

                let mut append_section =
                    |kind: SectionKind, raw_bytes: &[u8]| -> Result<()> {
                        let aligned_len = align_up_8(raw_bytes.len());
                        let pad_len = aligned_len - raw_bytes.len();
                        let pad_zeros = [0u8; 8];

                        let mut sec_bytes_hash_buf: Option<Vec<u8>> = None;
                        let sec_hash = if pad_len == 0 {
                            crc64.update(raw_bytes);
                            fnv1a64(raw_bytes)
                        } else {
                            let mut combined = Vec::with_capacity(aligned_len);
                            combined.extend_from_slice(raw_bytes);
                            combined.extend_from_slice(&pad_zeros[..pad_len]);
                            crc64.update(&combined);
                            let h = fnv1a64(&combined);
                            sec_bytes_hash_buf = Some(combined);
                            h
                        };

                        if let Some(buf) = sec_bytes_hash_buf {
                            writer.write_all(&buf)?;
                        } else {
                            writer.write_all(raw_bytes)?;
                        }

                        sections[section_idx] = SectionEntry {
                            kind: kind as u32,
                            flags: 0,
                            offset: cursor,
                            byte_len: aligned_len as u64,
                            fnv1a64: sec_hash,
                        };
                        section_idx += 1;
                        cursor += aligned_len as u64;
                        Ok(())
                    };

                append_section(SectionKind::StringPool, &exact_pool_bytes)?;
                append_section(SectionKind::StringLowerPool, &lower_pool_bytes)?;
                append_section(SectionKind::Nodes, pod_slice_as_bytes(&pod_nodes))?;
                append_section(
                    SectionKind::SortedIdPerm,
                    pod_slice_as_bytes(&sorted_id_perm),
                )?;
                append_section(SectionKind::OutCsr, &out_csr_bytes)?;
                append_section(SectionKind::InCsr, &in_csr_bytes)?;
                append_section(SectionKind::PostingIndex, &postings_bytes)?;
                append_section(SectionKind::MetadataKv, pod_slice_as_bytes(&meta_pairs))?;

                let created_unix_ms = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);

                let mut header = SnapHeader::zeroed();
                header.magic = MAGIC;
                header.format_version = FORMAT_VERSION;
                header.endian_tag = ENDIAN_TAG;
                header.flags = 0;
                header.section_count = section_idx as u32;
                header.node_count = node_count as u64;
                header.edge_count = resolved_edge_count;
                header.string_count = string_count;
                header.generation = generation;
                header.created_unix_ms = created_unix_ms;
                header.hub_degree_threshold = hub_degree_threshold;
                header.repo_id_sid = repo_id_sid;
                header.sections = sections;

                let header_bytes = pod_as_bytes(&header);
                let header_fnv = fnv1a64(header_bytes);
                let payload_crc = crc64.finish();
                let total_file_len = cursor + ( std::mem::size_of::<SnapFooter>() as u64 );

                let footer = SnapFooter {
                    footer_magic: FOOTER_MAGIC,
                    total_file_len,
                    header_fnv1a64: header_fnv,
                    payload_crc64: payload_crc,
                    generation,
                    commit_tag: COMMIT_TAG,
                };
                writer.write_all(pod_as_bytes(&footer))?;
                writer.flush()?;

                // Phase 2: Flush sections + footer to disk, then seek to offset 0 to commit header.
                let inner = writer.into_inner().map_err(|e| e.into_error())?;
                inner.sync_data()?;
                inner.seek(SeekFrom::Start(0))?;
                inner.write_all(header_bytes)?;
                inner.sync_all()?;
                Ok(total_file_len)
            }
        })();

        let total_file_len = match write_res {
            Ok(len) => len,
            Err(err) => {
                let _ = fs::remove_file(&tmp_path);
                return Err(err);
            }
        };

        if let Err(err) = publish_snapshot(&tmp_path, &dest_path) {
            let _ = fs::remove_file(&tmp_path);
            return Err(err);
        }

        Ok(SnapBuildStats {
            path: dest_path,
            repo_id: inferred_repo_id,
            file_bytes: total_file_len,
            node_count: node_count as u64,
            edge_count: resolved_edge_count,
            dangling_edges_skipped,
            string_count,
            generation,
            hub_degree_threshold,
        })
    }
}

/// Atomically publishes a staged snapshot over `dest_path`.
///
/// Uses `std::fs::rename` directly, which on Windows (`SetFileInformationByHandle` / `FileRenameInfoEx`
/// with POSIX semantics on Win10+) succeeds even when concurrent readers hold active `memmap2::Mmap`
/// handles on `dest_path` (unlike `MoveFileExW` / Python `os.replace`).
pub fn publish_snapshot(staging_path: &Path, dest_path: &Path) -> Result<()> {
    fs::rename(staging_path, dest_path).with_context(|| {
        format!(
            "Failed to atomically rename staging snapshot {} -> {}",
            staging_path.display(),
            dest_path.display()
        )
    })
}

fn compute_hub_threshold(degrees: &mut [u32]) -> u32 {
    if degrees.is_empty() {
        return HUB_DEGREE_FLOOR;
    }
    degrees.sort_unstable();
    let p99_idx = ((degrees.len() - 1) * 99) / 100;
    degrees[p99_idx].max(HUB_DEGREE_FLOOR)
}

fn encode_csr_section(buckets: &[Vec<PodCsrEdge>], total_edges: usize) -> Vec<u8> {
    let mut offsets: Vec<u64> = Vec::with_capacity(buckets.len() + 1);
    let mut flat_edges: Vec<PodCsrEdge> = Vec::with_capacity(total_edges);
    let mut running = 0u64;
    for bucket in buckets {
        offsets.push(running);
        flat_edges.extend_from_slice(bucket);
        running += bucket.len() as u64;
    }
    offsets.push(running);

    let offsets_bytes = pod_slice_as_bytes(&offsets);
    let edges_bytes = pod_slice_as_bytes(&flat_edges);
    let aligned = align_up_8(offsets_bytes.len() + edges_bytes.len());
    let mut out = Vec::with_capacity(aligned);
    out.extend_from_slice(offsets_bytes);
    out.extend_from_slice(edges_bytes);
    out.resize(aligned, 0);
    out
}

fn encode_postings_section(postings_by_sid: &[Vec<u32>]) -> Vec<u8> {
    let sid_count = postings_by_sid.len() as u64;
    let total_entries: usize = postings_by_sid.iter().map(Vec::len).sum();
    let mut poff: Vec<u64> = Vec::with_capacity(postings_by_sid.len() + 1);
    let mut flat_nodes: Vec<u32> = Vec::with_capacity(total_entries);
    let mut running = 0u64;
    for list in postings_by_sid {
        poff.push(running);
        flat_nodes.extend_from_slice(list);
        running += list.len() as u64;
    }
    poff.push(running);

    let poff_bytes = pod_slice_as_bytes(&poff);
    let nodes_bytes = pod_slice_as_bytes(&flat_nodes);
    let unaligned = 16 + poff_bytes.len() + nodes_bytes.len();
    let aligned = align_up_8(unaligned);
    let mut out = Vec::with_capacity(aligned);
    out.extend_from_slice(&sid_count.to_le_bytes());
    out.extend_from_slice(&(total_entries as u64).to_le_bytes());
    out.extend_from_slice(poff_bytes);
    out.extend_from_slice(nodes_bytes);
    out.resize(aligned, 0);
    out
}
