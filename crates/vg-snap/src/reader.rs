use crate::format::{
    bytes_as_pod, bytes_as_pod_slice, crc64_ecma, decode_language, decode_relation_kind,
    decode_symbol_kind, fnv1a64, PodCsrEdge, PodKvPair, PodNodeRecord, SectionEntry, SectionKind,
    SnapFooter, SnapHeader, COMMIT_TAG, ENDIAN_TAG, FOOTER_MAGIC, FOOTER_SIZE, FORMAT_VERSION,
    HEADER_SIZE, MAGIC, NODE_FLAG_EXPORTED, NONE_LINE,
};
use crate::pool::{MatchTier, StringPoolView};
use anyhow::{bail, Context, Result};
use memmap2::{Mmap, MmapOptions};
use rustc_hash::{FxHashMap, FxHashSet};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::mem::size_of;
use std::path::{Path, PathBuf};
use vg_core::{ImpactDirection, LanguageId, RelationEdge, RelationKind, SymbolKind, SymbolNode};

/// Live memory & disk telemetry for a mapped `.vgsnap` store (powers `/api/v1/health`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SnapMemoryStats {
    pub file_bytes: u64,
    pub mmap_bytes: usize,
    /// Exact Rust heap bytes owned by `SnapReader` itself (excluding OS demand-paged mmap).
    pub struct_heap_bytes: usize,
    /// Current OS resident set size (RSS) of the process, if supported by the host OS.
    pub process_rss_bytes: Option<u64>,
    pub node_count: u64,
    pub edge_count: u64,
    pub string_count: u64,
    pub string_pool_bytes: u64,
    pub nodes_section_bytes: u64,
    pub csr_section_bytes: u64,
    pub postings_section_bytes: u64,
    pub bytes_per_node: f64,
    pub bytes_per_edge: f64,
}

/// Peeks the 64-bit `generation` counter from a `.vgsnap` footer in a single 48-byte read
/// without memory-mapping the file.
pub fn peek_generation(path: impl AsRef<Path>) -> Result<u64> {
    let mut file = File::open(path.as_ref())?;
    let len = file.metadata()?.len();
    if len < (HEADER_SIZE + FOOTER_SIZE) as u64 {
        bail!("Snapshot file smaller than header + footer");
    }
    file.seek(SeekFrom::End(-(FOOTER_SIZE as i64)))?;
    let mut buf = [0u8; FOOTER_SIZE];
    file.read_exact(&mut buf)?;
    let footer = bytes_as_pod::<SnapFooter>(&buf)
        .ok_or_else(|| anyhow::anyhow!("Unaligned footer buffer"))?;
    if footer.footer_magic != FOOTER_MAGIC || footer.commit_tag != COMMIT_TAG {
        bail!("Invalid snapshot commit footer");
    }
    if footer.total_file_len != len {
        bail!("Snapshot file length mismatch");
    }
    Ok(footer.generation)
}

/// Bounded viewport / N-hop local subgraph slice materialized directly from `Mmap` CSR slices.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SnapSubgraph {
    pub nodes: Vec<SymbolNode>,
    pub edges: Vec<RelationEdge>,
    pub truncated: bool,
    pub total_nodes: usize,
    pub total_edges: usize,
}

#[derive(Clone, Copy)]
struct SectionBounds {
    offset: usize,
    byte_len: usize,
}

/// Zero-copy `memmap2` CSR snapshot reader (`Send + Sync`).
///
/// `SnapReader::open` validates the 4 KiB `VGSNAP01` header and 48 B `VGSNPCMT` footer in **O(1)**
/// without copying header/section data onto the heap or touching interior section pages, keeping
/// cold RSS near zero and letting the OS kernel demand-page hot adjacency/string slices on access.
pub struct SnapReader {
    path: PathBuf,
    mmap: Mmap,
    string_pool_bounds: SectionBounds,
    lower_pool_bounds: SectionBounds,
    nodes_bounds: SectionBounds,
    sorted_perm_bounds: SectionBounds,
    out_csr_bounds: SectionBounds,
    in_csr_bounds: SectionBounds,
    postings_bounds: SectionBounds,
    meta_kv_bounds: SectionBounds,
}

impl SnapReader {
    /// Opens and validates a `.vgsnap` file via read-only `memmap2::Mmap` in O(1) time.
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        let path_buf = path.as_ref().to_path_buf();
        let file = File::open(&path_buf)
            .with_context(|| format!("Failed to open snapshot {}", path_buf.display()))?;
        let file_len = file.metadata()?.len();
        if file_len < (HEADER_SIZE + FOOTER_SIZE) as u64 {
            bail!(
                "Snapshot {} is truncated ({} bytes)",
                path_buf.display(),
                file_len
            );
        }

        // SAFETY: Snapshot files are immutable once committed; updates write to a fresh temp file
        // and atomically rename over the path, leaving existing mapped inodes intact.
        let mmap = unsafe { MmapOptions::new().map(&file) }
            .with_context(|| format!("Failed to mmap snapshot {}", path_buf.display()))?;

        if mmap.len() as u64 != file_len {
            bail!("Mapped length mismatch on {}", path_buf.display());
        }

        let header_bytes = &mmap[..HEADER_SIZE];
        let header = *bytes_as_pod::<SnapHeader>(header_bytes)
            .ok_or_else(|| anyhow::anyhow!("Misaligned SnapHeader"))?;

        if header.magic != MAGIC {
            bail!(
                "Invalid snapshot magic in {} (expected VGSNAP01)",
                path_buf.display()
            );
        }
        if header.endian_tag != ENDIAN_TAG {
            bail!("Snapshot endianness mismatch in {}", path_buf.display());
        }
        if header.format_version != FORMAT_VERSION {
            bail!(
                "Unsupported VGSNAP format version {} (expected {})",
                header.format_version,
                FORMAT_VERSION
            );
        }

        let footer_start = mmap.len() - FOOTER_SIZE;
        let footer = *bytes_as_pod::<SnapFooter>(&mmap[footer_start..])
            .ok_or_else(|| anyhow::anyhow!("Misaligned SnapFooter"))?;

        if footer.footer_magic != FOOTER_MAGIC || footer.commit_tag != COMMIT_TAG {
            bail!("Incomplete or uncommitted snapshot footer in {}", path_buf.display());
        }
        if footer.total_file_len != file_len {
            bail!(
                "Footer file_len {} != actual {} in {}",
                footer.total_file_len,
                file_len,
                path_buf.display()
            );
        }
        if footer.generation != header.generation {
            bail!("Header/footer generation mismatch in {}", path_buf.display());
        }

        let actual_header_fnv = fnv1a64(header_bytes);
        if actual_header_fnv != footer.header_fnv1a64 {
            bail!(
                "Header FNV-1a checksum mismatch in {} (expected {:#x}, got {:#x})",
                path_buf.display(),
                footer.header_fnv1a64,
                actual_header_fnv
            );
        }

        let sec_count = header.section_count as usize;
        if sec_count > header.sections.len() {
            bail!("Invalid section_count {} in header", sec_count);
        }

        let find_sec = |target: SectionKind| -> Result<SectionBounds> {
            let entry: &SectionEntry = header.sections[..sec_count]
                .iter()
                .find(|s| SectionKind::from_u32(s.kind) == Some(target))
                .ok_or_else(|| anyhow::anyhow!("Missing required section {:?}", target))?;
            let offset = usize::try_from(entry.offset)?;
            let byte_len = usize::try_from(entry.byte_len)?;
            let end = offset
                .checked_add(byte_len)
                .ok_or_else(|| anyhow::anyhow!("Section {:?} bounds overflow", target))?;
            if offset < HEADER_SIZE || offset % 8 != 0 || end > footer_start {
                bail!(
                    "Section {:?} out of bounds or unaligned (offset={}, len={}, footer={})",
                    target,
                    offset,
                    byte_len,
                    footer_start
                );
            }
            Ok(SectionBounds { offset, byte_len })
        };

        let string_pool_bounds = find_sec(SectionKind::StringPool)?;
        let lower_pool_bounds = find_sec(SectionKind::StringLowerPool)?;
        let nodes_bounds = find_sec(SectionKind::Nodes)?;
        let sorted_perm_bounds = find_sec(SectionKind::SortedIdPerm)?;
        let out_csr_bounds = find_sec(SectionKind::OutCsr)?;
        let in_csr_bounds = find_sec(SectionKind::InCsr)?;
        let postings_bounds = find_sec(SectionKind::PostingIndex)?;
        let meta_kv_bounds = find_sec(SectionKind::MetadataKv)?;

        let reader = Self {
            path: path_buf,
            mmap,
            string_pool_bounds,
            lower_pool_bounds,
            nodes_bounds,
            sorted_perm_bounds,
            out_csr_bounds,
            in_csr_bounds,
            postings_bounds,
            meta_kv_bounds,
        };

        // Validate O(1) section headers & exact slice lengths without scanning payload interiors.
        let _ = reader.exact_pool()?;
        let _ = reader.lower_pool()?;
        let _ = reader.pod_nodes_checked()?;
        let _ = reader.sorted_perm_checked()?;
        let _ = reader.out_csr_checked()?;
        let _ = reader.in_csr_checked()?;
        let _ = reader.postings_checked()?;
        let _ = reader.meta_kv_checked()?;

        Ok(reader)
    }

    /// Opens a snapshot and performs full end-to-end section FNV-1a + payload CRC64 verification.
    pub fn open_verified(path: impl AsRef<Path>) -> Result<Self> {
        let reader = Self::open(path)?;
        reader.verify_checksums()?;
        Ok(reader)
    }

    /// Verifies every section's 64-bit FNV-1a checksum AND the full payload ECMA-182 CRC64.
    pub fn verify_checksums(&self) -> Result<()> {
        let header = self.header_ref();
        let footer = self.footer_ref();
        let sec_count = header.section_count as usize;
        for entry in &header.sections[..sec_count] {
            let start = entry.offset as usize;
            let end = start + (entry.byte_len as usize);
            let actual = fnv1a64(&self.mmap[start..end]);
            if actual != entry.fnv1a64 {
                bail!(
                    "Section kind={} FNV-1a mismatch (expected {:#x}, got {:#x})",
                    entry.kind,
                    entry.fnv1a64,
                    actual
                );
            }
        }
        let footer_start = self.mmap.len() - FOOTER_SIZE;
        let payload = &self.mmap[HEADER_SIZE..footer_start];
        let actual_crc = crc64_ecma(payload);
        if actual_crc != footer.payload_crc64 {
            bail!(
                "Payload CRC64 mismatch (expected {:#x}, got {:#x})",
                footer.payload_crc64,
                actual_crc
            );
        }
        Ok(())
    }

    #[inline]
    fn header_ref(&self) -> &SnapHeader {
        bytes_as_pod::<SnapHeader>(&self.mmap[..HEADER_SIZE])
            .expect("SnapHeader validated at open()")
    }

    #[inline]
    fn footer_ref(&self) -> &SnapFooter {
        let footer_start = self.mmap.len() - FOOTER_SIZE;
        bytes_as_pod::<SnapFooter>(&self.mmap[footer_start..])
            .expect("SnapFooter validated at open()")
    }

    #[inline]
    pub fn path(&self) -> &Path {
        &self.path
    }

    #[inline]
    pub fn generation(&self) -> u64 {
        self.header_ref().generation
    }

    #[inline]
    pub fn node_count(&self) -> usize {
        self.header_ref().node_count as usize
    }

    #[inline]
    pub fn edge_count(&self) -> usize {
        self.header_ref().edge_count as usize
    }

    #[inline]
    pub fn string_count(&self) -> usize {
        self.header_ref().string_count as usize
    }

    #[inline]
    pub fn hub_degree_threshold(&self) -> u32 {
        self.header_ref().hub_degree_threshold
    }

    #[inline]
    pub fn repo_id(&self) -> &str {
        let sid = self.header_ref().repo_id_sid;
        self.exact_pool()
            .ok()
            .and_then(|p| p.get_str(sid))
            .unwrap_or("default")
    }

    /// Returns O(1) memory & section footprint statistics, including live OS RSS.
    pub fn memory_stats(&self) -> SnapMemoryStats {
        let header = self.header_ref();
        let footer = self.footer_ref();
        let file_bytes = footer.total_file_len;
        let mmap_bytes = self.mmap.len();
        let struct_heap_bytes = size_of::<Self>() + self.path.as_os_str().len();
        let n = header.node_count.max(1) as f64;
        let e = header.edge_count.max(1) as f64;
        let string_pool_bytes =
            (self.string_pool_bounds.byte_len + self.lower_pool_bounds.byte_len) as u64;
        let nodes_section_bytes =
            (self.nodes_bounds.byte_len + self.meta_kv_bounds.byte_len + self.sorted_perm_bounds.byte_len)
                as u64;
        let csr_section_bytes =
            (self.out_csr_bounds.byte_len + self.in_csr_bounds.byte_len) as u64;
        let postings_section_bytes = self.postings_bounds.byte_len as u64;

        SnapMemoryStats {
            file_bytes,
            mmap_bytes,
            struct_heap_bytes,
            process_rss_bytes: current_process_rss_bytes(),
            node_count: header.node_count,
            edge_count: header.edge_count,
            string_count: header.string_count,
            string_pool_bytes,
            nodes_section_bytes,
            csr_section_bytes,
            postings_section_bytes,
            bytes_per_node: (file_bytes as f64) / n,
            bytes_per_edge: (csr_section_bytes as f64) / e,
        }
    }

    /// O(log N) exact lookup of a symbol's dense `node_idx` (`0..node_count`) by `SymbolNode::id`
    /// with **zero heap allocations**.
    pub fn node_index_by_id(&self, id: &str) -> Option<u32> {
        let perm = self.sorted_perm();
        let nodes = self.pod_nodes();
        let pool = self.exact_pool().ok()?;
        let target = id.as_bytes();
        let pos = perm
            .binary_search_by(|&idx| {
                let sid = nodes[idx as usize].id_sid;
                let bytes = pool.get_bytes(sid).unwrap_or(b"");
                bytes.cmp(target)
            })
            .ok()?;
        Some(perm[pos])
    }

    /// Zero-copy view of node `node_idx` borrowing `&str` slices directly from `Mmap`.
    #[inline]
    pub fn node_view(&self, node_idx: u32) -> Option<NodeView<'_>> {
        let idx = node_idx as usize;
        let nodes = self.pod_nodes();
        if idx >= nodes.len() {
            return None;
        }
        Some(NodeView {
            reader: self,
            node_idx,
            rec: &nodes[idx],
        })
    }

    /// Iterates over all nodes in dense index order (`0..node_count`) with zero allocations.
    pub fn nodes_iter(&self) -> impl ExactSizeIterator<Item = NodeView<'_>> + '_ {
        let nodes = self.pod_nodes();
        nodes.iter().enumerate().map(move |(i, rec)| NodeView {
            reader: self,
            node_idx: i as u32,
            rec,
        })
    }

    /// Materializes an owned `vg_core::SymbolNode` by canonical ID.
    pub fn get_symbol_by_id(&self, id: &str) -> Option<SymbolNode> {
        let idx = self.node_index_by_id(id)?;
        self.node_view(idx).map(|v| v.to_symbol_node())
    }

    /// Zero-allocation forward CSR iterator (`u -> v`) over outgoing edges of `node_idx`.
    #[inline]
    pub fn out_neighbors(&self, node_idx: u32) -> NeighborIter<'_> {
        let (offsets, edges) = self.out_csr();
        let idx = node_idx as usize;
        if idx + 1 >= offsets.len() {
            return NeighborIter {
                reader: self,
                slice: &[],
            };
        }
        let start = offsets[idx] as usize;
        let end = offsets[idx + 1] as usize;
        NeighborIter {
            reader: self,
            slice: &edges[start..end],
        }
    }

    /// Zero-allocation reverse CSR iterator (`caller -> target`) over incoming edges of `node_idx`.
    #[inline]
    pub fn in_neighbors(&self, node_idx: u32) -> NeighborIter<'_> {
        let (offsets, edges) = self.in_csr();
        let idx = node_idx as usize;
        if idx + 1 >= offsets.len() {
            return NeighborIter {
                reader: self,
                slice: &[],
            };
        }
        let start = offsets[idx] as usize;
        let end = offsets[idx + 1] as usize;
        NeighborIter {
            reader: self,
            slice: &edges[start..end],
        }
    }

    #[inline]
    pub fn out_neighbors_by_id(&self, id: &str) -> NeighborIter<'_> {
        match self.node_index_by_id(id) {
            Some(idx) => self.out_neighbors(idx),
            None => NeighborIter {
                reader: self,
                slice: &[],
            },
        }
    }

    #[inline]
    pub fn in_neighbors_by_id(&self, id: &str) -> NeighborIter<'_> {
        match self.node_index_by_id(id) {
            Some(idx) => self.in_neighbors(idx),
            None => NeighborIter {
                reader: self,
                slice: &[],
            },
        }
    }

    /// SIMD-accelerated symbol search across `name`, `qualified_name`, and `file_path`.
    ///
    /// Combines single-pass `memchr::memmem` scans over the NUL-framed lowercase string pool with
    /// CSR posting lists, field multipliers (`name=3.0x`, `qualified_name=1.6x`, `file_path=0.8x`),
    /// IDF-like rarity weighting, and `graphity`'s squared multi-term coverage `(matched / n_terms)^2`.
    pub fn search_symbols(&self, query: &str, limit: usize) -> Vec<SymbolSearchHit<'_>> {
        if limit == 0 || self.node_count() == 0 {
            return Vec::new();
        }
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Vec::new();
        }

        let Ok(lower_pool) = self.lower_pool() else {
            return Vec::new();
        };
        let (poff, pnodes) = self.postings();
        let nodes = self.pod_nodes();
        let total_n = (nodes.len() as f32).max(1.0);

        let terms: Vec<String> = trimmed
            .split(|c: char| c.is_whitespace() || c == ':' || c == '/' || c == '\\')
            .filter(|t| !t.is_empty())
            .map(|t| t.to_ascii_lowercase())
            .collect();

        let full_lower = trimmed.to_ascii_lowercase();
        let n_terms = terms.len().max(1);

        // `(accum_score, best_tier, matched_term_mask)`
        let mut candidates: FxHashMap<u32, (f32, MatchTier, u32)> = FxHashMap::default();

        // Full-query pass (captures exact/prefix matches on qualified or compound names).
        lower_pool.scan_simd(full_lower.as_bytes(), |sid, tier| {
            let s = sid as usize;
            if s + 1 >= poff.len() {
                return;
            }
            let slice = &pnodes[poff[s] as usize..poff[s + 1] as usize];
            if slice.is_empty() {
                return;
            }
            let idf = (1.0 + total_n / (1.0 + slice.len() as f32)).ln();
            for &node_idx in slice {
                let rec = &nodes[node_idx as usize];
                let field_mult = if rec.name_sid == sid {
                    3.0
                } else if rec.qualified_name_sid == sid {
                    1.8
                } else {
                    0.8
                };
                let delta = tier.base_weight() * field_mult * idf * 1.5;
                let entry = candidates
                    .entry(node_idx)
                    .or_insert((0.0, tier, 0));
                entry.0 += delta;
                if tier > entry.1 {
                    entry.1 = tier;
                }
            }
        });

        // Multi-term pass with bitmask coverage tracking (up to 32 query tokens).
        if terms.len() > 1 || terms.first().map(String::as_str) != Some(full_lower.as_str()) {
            for (t_idx, term) in terms.iter().take(32).enumerate() {
                let bit = 1u32 << t_idx;
                lower_pool.scan_simd(term.as_bytes(), |sid, tier| {
                    let s = sid as usize;
                    if s + 1 >= poff.len() {
                        return;
                    }
                    let slice = &pnodes[poff[s] as usize..poff[s + 1] as usize];
                    if slice.is_empty() {
                        return;
                    }
                    let idf = (1.0 + total_n / (1.0 + slice.len() as f32)).ln();
                    for &node_idx in slice {
                        let rec = &nodes[node_idx as usize];
                        let field_mult = if rec.name_sid == sid {
                            2.5
                        } else if rec.qualified_name_sid == sid {
                            1.5
                        } else {
                            0.75
                        };
                        let delta = tier.base_weight() * field_mult * idf;
                        let entry = candidates
                            .entry(node_idx)
                            .or_insert((0.0, tier, 0));
                        entry.0 += delta;
                        if tier > entry.1 {
                            entry.1 = tier;
                        }
                        entry.2 |= bit;
                    }
                });
            }
        } else {
            for val in candidates.values_mut() {
                val.2 = 1;
            }
        }

        let effective_terms = n_terms.min(32) as f32;
        let mut hits: Vec<SymbolSearchHit<'_>> = candidates
            .into_iter()
            .map(|(node_idx, (raw_score, best_tier, mask))| {
                let rec = &nodes[node_idx as usize];
                let matched = (mask.count_ones().max(1) as f32).min(effective_terms);
                let coverage = matched / effective_terms;
                let coverage_sq = coverage * coverage;
                let degree_boost =
                    1.0 + ((1 + rec.in_degree + rec.out_degree) as f32).ln() * 0.05;
                let export_boost = if (rec.flags & NODE_FLAG_EXPORTED) != 0 {
                    1.05
                } else {
                    1.0
                };
                let score = raw_score * coverage_sq * degree_boost * export_boost;
                SymbolSearchHit {
                    node_idx,
                    score,
                    match_tier: best_tier,
                    node: NodeView {
                        reader: self,
                        node_idx,
                        rec,
                    },
                }
            })
            .collect();

        hits.sort_unstable_by(|a, b| {
            b.score
                .total_cmp(&a.score)
                .then_with(|| a.node_idx.cmp(&b.node_idx))
        });
        hits.truncate(limit);
        hits
    }

    /// Hub-guarded multi-hop BFS directly over the mmap'd CSR arrays.
    ///
    /// When `guard_hubs` is `true`, super-hubs (`in_degree + out_degree >= hub_degree_threshold`)
    /// are included when reached, but transit expansion through them is halted unless the hub
    /// was itself one of `seeds` (preventing utility/logger super-hub explosion).
    pub fn bfs_neighborhood(
        &self,
        seeds: &[u32],
        max_hops: usize,
        direction: ImpactDirection,
        guard_hubs: bool,
    ) -> Vec<(u32, usize)> {
        let n = self.node_count();
        let hub_cap = self.hub_degree_threshold();
        let nodes = self.pod_nodes();
        let mut visited: FxHashSet<u32> = FxHashSet::default();
        let mut seed_set: FxHashSet<u32> = FxHashSet::default();
        let mut queue: VecDeque<(u32, usize)> = VecDeque::new();
        let mut result: Vec<(u32, usize)> = Vec::new();

        for &s in seeds {
            if (s as usize) < n && visited.insert(s) {
                seed_set.insert(s);
                queue.push_back((s, 0));
            }
        }

        while let Some((curr, hop)) = queue.pop_front() {
            result.push((curr, hop));
            if hop >= max_hops {
                continue;
            }
            if guard_hubs && !seed_set.contains(&curr) {
                let rec = &nodes[curr as usize];
                if rec.in_degree.saturating_add(rec.out_degree) >= hub_cap {
                    continue;
                }
            }

            if matches!(direction, ImpactDirection::Downstream | ImpactDirection::Both) {
                for edge in self.out_neighbors(curr) {
                    if visited.insert(edge.peer_idx()) {
                        queue.push_back((edge.peer_idx(), hop + 1));
                    }
                }
            }
            if matches!(direction, ImpactDirection::Upstream | ImpactDirection::Both) {
                for edge in self.in_neighbors(curr) {
                    if visited.insert(edge.peer_idx()) {
                        queue.push_back((edge.peer_idx(), hop + 1));
                    }
                }
            }
        }
        result
    }

    /// Deterministic shortest path (`src_idx -> dst_idx` over directed `out_csr`), breaking ties
    /// lexicographically by `SymbolNode::id` (ported from `graphity`'s `_lexmin_shortest_path`).
    pub fn lexmin_shortest_path(
        &self,
        src_idx: u32,
        dst_idx: u32,
        max_hops: usize,
    ) -> Option<Vec<u32>> {
        let n = self.node_count();
        if (src_idx as usize) >= n || (dst_idx as usize) >= n {
            return None;
        }
        if src_idx == dst_idx {
            return Some(vec![src_idx]);
        }

        let mut dist: FxHashMap<u32, usize> = FxHashMap::default();
        let mut best_pred: FxHashMap<u32, u32> = FxHashMap::default();
        let mut frontier: Vec<u32> = vec![src_idx];
        dist.insert(src_idx, 0);

        for depth in 1..=max_hops {
            if frontier.is_empty() {
                break;
            }
            let mut next_frontier: Vec<u32> = Vec::new();
            let mut found_dst = false;

            for &u in &frontier {
                for edge in self.out_neighbors(u) {
                    let v = edge.peer_idx();
                    match dist.get(&v).copied() {
                        None => {
                            dist.insert(v, depth);
                            best_pred.insert(v, u);
                            next_frontier.push(v);
                            if v == dst_idx {
                                found_dst = true;
                            }
                        }
                        Some(d) if d == depth => {
                            let prev_u = best_pred[&v];
                            if self.node_id_bytes(u) < self.node_id_bytes(prev_u) {
                                best_pred.insert(v, u);
                            }
                        }
                        _ => {}
                    }
                }
            }

            if found_dst {
                let mut path = Vec::with_capacity(depth + 1);
                let mut cur = dst_idx;
                path.push(cur);
                while cur != src_idx {
                    cur = best_pred[&cur];
                    path.push(cur);
                }
                path.reverse();
                return Some(path);
            }
            frontier = next_frontier;
        }
        None
    }

    /// Materializes a degree-prioritized bounded viewport subgraph (`max_nodes` / `max_edges`)
    /// with induced edges directly from `Mmap` CSR slices (for Obsidian Global Graph `/api/v1/graph`).
    pub fn bounded_subgraph(&self, max_nodes: usize, max_edges: usize) -> SnapSubgraph {
        let total_nodes = self.node_count();
        let total_edges = self.edge_count();
        if max_nodes == 0 || total_nodes == 0 {
            return SnapSubgraph {
                nodes: Vec::new(),
                edges: Vec::new(),
                truncated: total_nodes > 0,
                total_nodes,
                total_edges,
            };
        }

        let pod_nodes = self.pod_nodes();
        let selected_indices: Vec<u32> = if total_nodes <= max_nodes {
            (0..total_nodes as u32).collect()
        } else {
            let mut order: Vec<u32> = (0..total_nodes as u32).collect();
            order.sort_unstable_by(|&a, &b| {
                let da = pod_nodes[a as usize]
                    .in_degree
                    .saturating_add(pod_nodes[a as usize].out_degree);
                let db = pod_nodes[b as usize]
                    .in_degree
                    .saturating_add(pod_nodes[b as usize].out_degree);
                db.cmp(&da).then_with(|| a.cmp(&b))
            });
            order.truncate(max_nodes);
            order
        };

        self.induce_subgraph(&selected_indices, max_edges, total_nodes > max_nodes)
    }

    /// Materializes an N-hop local neighborhood subgraph around `center_id` with induced edges
    /// directly from `Mmap` CSR slices (for Obsidian Local Graph & Blast-Radius inspector).
    pub fn local_subgraph(
        &self,
        center_id: &str,
        max_hops: usize,
        max_nodes: usize,
        max_edges: usize,
    ) -> Option<SnapSubgraph> {
        let seed_idx = self.node_index_by_id(center_id)?;
        let mut reached = self.bfs_neighborhood(&[seed_idx], max_hops, ImpactDirection::Both, true);
        let truncated_nodes = reached.len() > max_nodes;
        if truncated_nodes {
            reached.truncate(max_nodes);
        }
        let selected: Vec<u32> = reached.into_iter().map(|(idx, _)| idx).collect();
        Some(self.induce_subgraph(&selected, max_edges, truncated_nodes))
    }

    fn induce_subgraph(
        &self,
        selected_indices: &[u32],
        max_edges: usize,
        nodes_truncated: bool,
    ) -> SnapSubgraph {
        let total_nodes = self.node_count();
        let total_edges = self.edge_count();
        let selected_set: FxHashSet<u32> = selected_indices.iter().copied().collect();
        let nodes: Vec<SymbolNode> = selected_indices
            .iter()
            .filter_map(|&idx| self.node_view(idx).map(|v| v.to_symbol_node()))
            .collect();

        let mut edges = Vec::new();
        let mut edges_truncated = false;
        'outer: for &u in selected_indices {
            let Some(u_view) = self.node_view(u) else {
                continue;
            };
            let u_id = u_view.id();
            for e in self.out_neighbors(u) {
                if selected_set.contains(&e.peer_idx()) {
                    if edges.len() >= max_edges {
                        edges_truncated = true;
                        break 'outer;
                    }
                    edges.push(e.to_relation_edge(u_id, true));
                }
            }
        }

        SnapSubgraph {
            nodes,
            edges,
            truncated: nodes_truncated || edges_truncated,
            total_nodes,
            total_edges,
        }
    }

    #[inline]
    fn section_bytes(&self, b: SectionBounds) -> &[u8] {
        &self.mmap[b.offset..b.offset + b.byte_len]
    }

    #[inline]
    fn exact_pool(&self) -> Result<StringPoolView<'_>> {
        StringPoolView::from_section_bytes(self.section_bytes(self.string_pool_bounds))
    }

    #[inline]
    fn lower_pool(&self) -> Result<StringPoolView<'_>> {
        StringPoolView::from_section_bytes(self.section_bytes(self.lower_pool_bounds))
    }

    fn pod_nodes_checked(&self) -> Result<&[PodNodeRecord]> {
        let raw = self.section_bytes(self.nodes_bounds);
        let needed = self.node_count()
            .checked_mul(size_of::<PodNodeRecord>())
            .ok_or_else(|| anyhow::anyhow!("Nodes byte length overflow"))?;
        if needed > raw.len() {
            bail!("Nodes section truncated");
        }
        bytes_as_pod_slice::<PodNodeRecord>(&raw[..needed])
            .ok_or_else(|| anyhow::anyhow!("Misaligned Nodes section"))
    }

    #[inline]
    fn pod_nodes(&self) -> &[PodNodeRecord] {
        let raw = self.section_bytes(self.nodes_bounds);
        let needed = self.node_count() * size_of::<PodNodeRecord>();
        bytes_as_pod_slice::<PodNodeRecord>(&raw[..needed]).unwrap_or(&[])
    }

    fn sorted_perm_checked(&self) -> Result<&[u32]> {
        let raw = self.section_bytes(self.sorted_perm_bounds);
        let needed = self.node_count()
            .checked_mul(size_of::<u32>())
            .ok_or_else(|| anyhow::anyhow!("SortedIdPerm overflow"))?;
        if needed > raw.len() {
            bail!("SortedIdPerm section truncated");
        }
        bytes_as_pod_slice::<u32>(&raw[..needed])
            .ok_or_else(|| anyhow::anyhow!("Misaligned SortedIdPerm section"))
    }

    #[inline]
    fn sorted_perm(&self) -> &[u32] {
        let raw = self.section_bytes(self.sorted_perm_bounds);
        let needed = self.node_count() * size_of::<u32>();
        bytes_as_pod_slice::<u32>(&raw[..needed]).unwrap_or(&[])
    }

    fn csr_checked(&self, bounds: SectionBounds) -> Result<(&[u64], &[PodCsrEdge])> {
        let raw = self.section_bytes(bounds);
        let edge_count = self.header_ref().edge_count;
        let off_bytes = (self.node_count() + 1)
            .checked_mul(size_of::<u64>())
            .ok_or_else(|| anyhow::anyhow!("CSR offsets overflow"))?;
        let edge_bytes = (edge_count as usize)
            .checked_mul(size_of::<PodCsrEdge>())
            .ok_or_else(|| anyhow::anyhow!("CSR edges overflow"))?;
        let total = off_bytes
            .checked_add(edge_bytes)
            .ok_or_else(|| anyhow::anyhow!("CSR total overflow"))?;
        if total > raw.len() {
            bail!("CSR section truncated");
        }
        let offsets = bytes_as_pod_slice::<u64>(&raw[..off_bytes])
            .ok_or_else(|| anyhow::anyhow!("Misaligned CSR offsets"))?;
        let edges = bytes_as_pod_slice::<PodCsrEdge>(&raw[off_bytes..total])
            .ok_or_else(|| anyhow::anyhow!("Misaligned CSR edges"))?;
        if offsets.last().copied().unwrap_or(0) != edge_count {
            bail!("CSR terminal offset mismatch");
        }
        Ok((offsets, edges))
    }

    #[inline]
    fn out_csr_checked(&self) -> Result<(&[u64], &[PodCsrEdge])> {
        self.csr_checked(self.out_csr_bounds)
    }

    #[inline]
    fn in_csr_checked(&self) -> Result<(&[u64], &[PodCsrEdge])> {
        self.csr_checked(self.in_csr_bounds)
    }

    #[inline]
    fn out_csr(&self) -> (&[u64], &[PodCsrEdge]) {
        let raw = self.section_bytes(self.out_csr_bounds);
        let off_bytes = (self.node_count() + 1) * size_of::<u64>();
        let edge_bytes = self.edge_count() * size_of::<PodCsrEdge>();
        let offsets = bytes_as_pod_slice::<u64>(&raw[..off_bytes]).unwrap_or(&[]);
        let edges =
            bytes_as_pod_slice::<PodCsrEdge>(&raw[off_bytes..off_bytes + edge_bytes]).unwrap_or(&[]);
        (offsets, edges)
    }

    #[inline]
    fn in_csr(&self) -> (&[u64], &[PodCsrEdge]) {
        let raw = self.section_bytes(self.in_csr_bounds);
        let off_bytes = (self.node_count() + 1) * size_of::<u64>();
        let edge_bytes = self.edge_count() * size_of::<PodCsrEdge>();
        let offsets = bytes_as_pod_slice::<u64>(&raw[..off_bytes]).unwrap_or(&[]);
        let edges =
            bytes_as_pod_slice::<PodCsrEdge>(&raw[off_bytes..off_bytes + edge_bytes]).unwrap_or(&[]);
        (offsets, edges)
    }

    fn postings_checked(&self) -> Result<(&[u64], &[u32])> {
        let raw = self.section_bytes(self.postings_bounds);
        if raw.len() < 16 {
            bail!("PostingIndex section too short");
        }
        let sid_count = u64::from_le_bytes(raw[0..8].try_into().unwrap()) as usize;
        let entry_count = u64::from_le_bytes(raw[8..16].try_into().unwrap()) as usize;
        let poff_bytes = (sid_count + 1)
            .checked_mul(8)
            .ok_or_else(|| anyhow::anyhow!("PostingIndex poff overflow"))?;
        let nodes_start = 16 + poff_bytes;
        let nodes_end = nodes_start
            .checked_add(entry_count * 4)
            .ok_or_else(|| anyhow::anyhow!("PostingIndex nodes overflow"))?;
        if nodes_end > raw.len() {
            bail!("PostingIndex section truncated");
        }
        let poff = bytes_as_pod_slice::<u64>(&raw[16..nodes_start])
            .ok_or_else(|| anyhow::anyhow!("Misaligned PostingIndex poff"))?;
        let nodes = bytes_as_pod_slice::<u32>(&raw[nodes_start..nodes_end])
            .ok_or_else(|| anyhow::anyhow!("Misaligned PostingIndex nodes"))?;
        Ok((poff, nodes))
    }

    #[inline]
    fn postings(&self) -> (&[u64], &[u32]) {
        let raw = self.section_bytes(self.postings_bounds);
        let sid_count = u64::from_le_bytes(raw[0..8].try_into().unwrap()) as usize;
        let entry_count = u64::from_le_bytes(raw[8..16].try_into().unwrap()) as usize;
        let nodes_start = 16 + (sid_count + 1) * 8;
        let nodes_end = nodes_start + entry_count * 4;
        let poff = bytes_as_pod_slice::<u64>(&raw[16..nodes_start]).unwrap_or(&[]);
        let nodes = bytes_as_pod_slice::<u32>(&raw[nodes_start..nodes_end]).unwrap_or(&[]);
        (poff, nodes)
    }

    fn meta_kv_checked(&self) -> Result<&[PodKvPair]> {
        let raw = self.section_bytes(self.meta_kv_bounds);
        bytes_as_pod_slice::<PodKvPair>(raw)
            .ok_or_else(|| anyhow::anyhow!("Misaligned MetadataKv section"))
    }

    #[inline]
    fn meta_kv(&self) -> &[PodKvPair] {
        bytes_as_pod_slice::<PodKvPair>(self.section_bytes(self.meta_kv_bounds)).unwrap_or(&[])
    }

    #[inline]
    fn node_id_bytes(&self, idx: u32) -> &[u8] {
        let sid = self.pod_nodes()[idx as usize].id_sid;
        self.exact_pool()
            .ok()
            .and_then(|p| p.get_bytes(sid))
            .unwrap_or(b"")
    }
}

/// Zero-copy borrowed view of a `SymbolNode` stored inside `SnapReader`'s `Mmap`.
#[derive(Clone, Copy)]
pub struct NodeView<'a> {
    reader: &'a SnapReader,
    node_idx: u32,
    rec: &'a PodNodeRecord,
}

impl<'a> std::fmt::Debug for NodeView<'a> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("NodeView")
            .field("node_idx", &self.node_idx)
            .field("id", &self.id())
            .field("name", &self.name())
            .field("kind", &self.kind())
            .field("language", &self.language())
            .finish()
    }
}

impl<'a> NodeView<'a> {
    #[inline]
    pub fn node_idx(&self) -> u32 {
        self.node_idx
    }

    #[inline]
    pub fn id(&self) -> &'a str {
        self.reader
            .exact_pool()
            .ok()
            .map(|p| p.get_str_or_empty(self.rec.id_sid))
            .unwrap_or("")
    }

    #[inline]
    pub fn name(&self) -> &'a str {
        self.reader
            .exact_pool()
            .ok()
            .map(|p| p.get_str_or_empty(self.rec.name_sid))
            .unwrap_or("")
    }

    #[inline]
    pub fn qualified_name(&self) -> &'a str {
        self.reader
            .exact_pool()
            .ok()
            .map(|p| p.get_str_or_empty(self.rec.qualified_name_sid))
            .unwrap_or("")
    }

    #[inline]
    pub fn file_path(&self) -> &'a str {
        self.reader
            .exact_pool()
            .ok()
            .map(|p| p.get_str_or_empty(self.rec.file_path_sid))
            .unwrap_or("")
    }

    #[inline]
    pub fn kind(&self) -> SymbolKind {
        decode_symbol_kind(self.rec.kind)
    }

    #[inline]
    pub fn language(&self) -> LanguageId {
        decode_language(self.rec.language)
    }

    #[inline]
    pub fn start_line(&self) -> u32 {
        self.rec.start_line
    }

    #[inline]
    pub fn end_line(&self) -> u32 {
        self.rec.end_line
    }

    #[inline]
    pub fn signature(&self) -> Option<&'a str> {
        self.reader
            .exact_pool()
            .ok()
            .and_then(|p| p.get_str(self.rec.signature_sid))
    }

    #[inline]
    pub fn doc_comment(&self) -> Option<&'a str> {
        self.reader
            .exact_pool()
            .ok()
            .and_then(|p| p.get_str(self.rec.doc_comment_sid))
    }

    #[inline]
    pub fn visibility(&self) -> Option<&'a str> {
        self.reader
            .exact_pool()
            .ok()
            .and_then(|p| p.get_str(self.rec.visibility_sid))
    }

    #[inline]
    pub fn cluster_id(&self) -> Option<&'a str> {
        self.reader
            .exact_pool()
            .ok()
            .and_then(|p| p.get_str(self.rec.cluster_id_sid))
    }

    #[inline]
    pub fn is_exported(&self) -> bool {
        (self.rec.flags & NODE_FLAG_EXPORTED) != 0
    }

    #[inline]
    pub fn out_degree(&self) -> u32 {
        self.rec.out_degree
    }

    #[inline]
    pub fn in_degree(&self) -> u32 {
        self.rec.in_degree
    }

    /// Zero-allocation iterator over `(key, value)` metadata `&str` pairs.
    pub fn metadata_iter(&self) -> impl ExactSizeIterator<Item = (&'a str, &'a str)> + 'a {
        let kv = self.reader.meta_kv();
        let start = self.rec.meta_offset as usize;
        let end = (start + self.rec.meta_len as usize).min(kv.len());
        let slice = if start <= end { &kv[start..end] } else { &[] };
        let reader = self.reader;
        slice.iter().map(move |pair| {
            let pool = reader.exact_pool().ok();
            let k = pool.map(|p| p.get_str_or_empty(pair.key_sid)).unwrap_or("");
            let v = pool.map(|p| p.get_str_or_empty(pair.val_sid)).unwrap_or("");
            (k, v)
        })
    }

    /// Materializes an owned `vg_core::SymbolNode` (for JSON/MCP responses).
    pub fn to_symbol_node(&self) -> SymbolNode {
        let mut metadata = BTreeMap::new();
        for (k, v) in self.metadata_iter() {
            metadata.insert(k.to_owned(), v.to_owned());
        }
        SymbolNode {
            id: self.id().to_owned(),
            name: self.name().to_owned(),
            qualified_name: self.qualified_name().to_owned(),
            kind: self.kind(),
            language: self.language(),
            file_path: self.file_path().to_owned(),
            start_line: self.start_line(),
            end_line: self.end_line(),
            signature: self.signature().map(str::to_owned),
            doc_comment: self.doc_comment().map(str::to_owned),
            visibility: self.visibility().map(str::to_owned),
            is_exported: self.is_exported(),
            cluster_id: self.cluster_id().map(str::to_owned),
            metadata,
        }
    }
}

/// Zero-copy CSR adjacency edge view returned by `out_neighbors` / `in_neighbors`.
#[derive(Clone, Copy)]
pub struct NeighborView<'a> {
    reader: &'a SnapReader,
    edge: &'a PodCsrEdge,
}

impl<'a> std::fmt::Debug for NeighborView<'a> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("NeighborView")
            .field("peer_idx", &self.peer_idx())
            .field("kind", &self.kind())
            .field("confidence", &self.confidence())
            .field("line", &self.line())
            .finish()
    }
}

impl<'a> NeighborView<'a> {
    #[inline]
    pub fn peer_idx(&self) -> u32 {
        self.edge.peer_node
    }

    #[inline]
    pub fn peer_node(&self) -> NodeView<'a> {
        self.reader
            .node_view(self.edge.peer_node)
            .expect("CSR peer_node index guaranteed in-bounds")
    }

    #[inline]
    pub fn kind(&self) -> RelationKind {
        decode_relation_kind(self.edge.kind)
    }

    #[inline]
    pub fn confidence(&self) -> f32 {
        f32::from_bits(self.edge.confidence_bits)
    }

    #[inline]
    pub fn line(&self) -> Option<u32> {
        if self.edge.line == NONE_LINE {
            None
        } else {
            Some(self.edge.line)
        }
    }

    #[inline]
    pub fn call_site(&self) -> Option<&'a str> {
        self.reader
            .exact_pool()
            .ok()
            .and_then(|p| p.get_str(self.edge.call_site_sid))
    }

    /// Materializes an owned `vg_core::RelationEdge` given the direction relative to `anchor_id`.
    pub fn to_relation_edge(&self, anchor_id: &str, is_outgoing: bool) -> RelationEdge {
        let peer_id = self.peer_node().id();
        let (source_id, target_id) = if is_outgoing {
            (anchor_id.to_owned(), peer_id.to_owned())
        } else {
            (peer_id.to_owned(), anchor_id.to_owned())
        };
        let kind = self.kind();
        let id = Some(RelationEdge::make_id(&source_id, kind, &target_id));
        RelationEdge {
            id,
            source_id,
            target_id,
            kind,
            confidence: self.confidence(),
            line: self.line(),
            call_site: self.call_site().map(str::to_owned),
        }
    }
}

/// Zero-allocation slice iterator over `PodCsrEdge` records in `Mmap`.
#[derive(Clone, Copy)]
pub struct NeighborIter<'a> {
    reader: &'a SnapReader,
    slice: &'a [PodCsrEdge],
}

impl<'a> NeighborIter<'a> {
    #[inline]
    pub fn as_len(&self) -> usize {
        self.slice.len()
    }
}

impl<'a> Iterator for NeighborIter<'a> {
    type Item = NeighborView<'a>;

    #[inline]
    fn next(&mut self) -> Option<Self::Item> {
        let (first, rest) = self.slice.split_first()?;
        self.slice = rest;
        Some(NeighborView {
            reader: self.reader,
            edge: first,
        })
    }

    #[inline]
    fn size_hint(&self) -> (usize, Option<usize>) {
        (self.slice.len(), Some(self.slice.len()))
    }
}

impl<'a> ExactSizeIterator for NeighborIter<'a> {}

/// Ranked hit returned by `SnapReader::search_symbols`.
#[derive(Debug, Clone, Copy)]
pub struct SymbolSearchHit<'a> {
    pub node_idx: u32,
    pub score: f32,
    pub match_tier: MatchTier,
    pub node: NodeView<'a>,
}

/// Queries the current process RSS from the OS kernel without pulling heavy sysinfo crates.
pub fn current_process_rss_bytes() -> Option<u64> {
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
            fn GetCurrentProcess() -> *mut core::ffi::c_void;
            fn K32GetProcessMemoryInfo(
                process: *mut core::ffi::c_void,
                ppsmem_counters: *mut ProcessMemoryCounters,
                cb: u32,
            ) -> i32;
        }

        // SAFETY: Standard Win32 query on current process pseudo-handle with initialized struct size.
        unsafe {
            let mut pmc = std::mem::zeroed::<ProcessMemoryCounters>();
            pmc.cb = size_of::<ProcessMemoryCounters>() as u32;
            let ok = K32GetProcessMemoryInfo(GetCurrentProcess(), &mut pmc, pmc.cb);
            if ok != 0 {
                return Some(pmc.working_set_size as u64);
            }
        }
        None
    }

    #[cfg(target_os = "linux")]
    {
        let statm = std::fs::read_to_string("/proc/self/statm").ok()?;
        let rss_pages: u64 = statm.split_whitespace().nth(1)?.parse().ok()?;
        Some(rss_pages.saturating_mul(4096))
    }

    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    {
        None
    }
}
