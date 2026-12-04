# `vg-snap` — Zero-Copy `memmap2` CSR Binary Snapshot & SIMD String-Pool Store (`graph.vgsnap`)

Pure-Rust local-first graph snapshot engine inspired by `berezinan/graphity`'s `snap-core` and built for `vg-core` (`v2.0.0`).

## Binary Layout (`VGSNAP01`)
```text
+-------------------------------------------------------------------------+
| 0x0000 .. 0x1000  4 KiB SnapHeader ("VGSNAP01", v1, endian, generation, |
|                   counts, hub_degree_threshold, 16 SectionEntry slots)  |
+-------------------------------------------------------------------------+
| 8B-Aligned POD Sections (zero-copy cast directly from Mmap):            |
|  1. StringPool       : NUL-framed UTF-8 blob (\0 s0 \0 s1 \0 ...) + u64 |
|  2. StringLowerPool  : Parallel ASCII-lowercased NUL-framed SIMD blob   |
|  3. Nodes            : [PodNodeRecord; N] (64 B = 1 CPU cache line/node)|
|  4. SortedIdPerm     : [u32; N] sorted by canonical SymbolNode::id      |
|  5. OutCsr           : [u64; N+1] + [PodCsrEdge; E] (20 B/edge)         |
|  6. InCsr            : [u64; N+1] + [PodCsrEdge; E] (reverse callers)   |
|  7. PostingIndex     : CSR sid -> [u32] node postings                   |
|  8. MetadataKv       : [PodKvPair; M] (8 B/pair)                        |
+-------------------------------------------------------------------------+
| EOF - 48B .. EOF  SnapFooter ("VGSNPCMT", file_len, header_fnv1a64,     |
|                   payload_crc64 [ECMA-182], generation, "VGSNAPOK")     |
+-------------------------------------------------------------------------+
```

## Crash-Safe Two-Phase Commit & Windows Live-Mmap Swap
1. Writes 4 KiB zeroed header placeholder to `.graph.vgsnap.tmp.<pid>.<seq>` in target directory.
2. Streams 8B-aligned sections while computing per-section `fnv1a64` and rolling `crc64_ecma`.
3. Writes `SnapFooter`, calls `sync_data()`, seeks to offset `0`, writes `SnapHeader`, calls `sync_all()`.
4. Atomically swaps via `std::fs::rename` (`publish_snapshot`), which succeeds on Windows even while readers hold active `memmap2::Mmap` views.

## Usage
```rust
use vg_snap::{SnapEncoder, SnapReader};

// Persist snapshot
let snap_path = SnapEncoder::from_nodes_edges(".vibegraph/graph.vgsnap", &nodes, &edges)?;

// O(1) mmap open (<1 ms, <1 KiB struct heap)
let reader = SnapReader::open(&snap_path)?;
if let Some(idx) = reader.node_index_by_id("repo::src/lib.rs::function::run") {
    for caller in reader.in_neighbors(idx) {
        println!("caller={} kind={}", caller.peer_node().qualified_name(), caller.kind());
    }
}
let hits = reader.search_symbols("charge payment", 10);
let stats = reader.memory_stats();
```
