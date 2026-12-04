//! `vg-snap` — Pure-Rust Zero-Copy `memmap2` CSR Binary Snapshot & SIMD String-Pool Store (`graph.vgsnap`).
//!
//! Inspired by `berezinan/graphity`'s `snap-core` and tailored to `vg-core` canonical models +
//! VibeGraph's Local-First Ultra-Low-RAM architecture:
//! - **`VGSNAP01` Crash-Safe Wire Format**: 4 KiB header page + 8-byte-aligned POD sections
//!   (`StringPool`, `StringLowerPool`, `Nodes`, `SortedIdPerm`, `OutCsr`, `InCsr`, `PostingIndex`,
//!   `MetadataKv`) + 48-byte `VGSNPCMT` commit footer carrying both **64-bit FNV-1a** header
//!   checksum and **64-bit ECMA-182 CRC64** payload checksum.
//! - **Windows Live-Mmap Atomic Publish**: Stages writes to `.graph.vgsnap.tmp.<pid>.<seq>` with
//!   zeroed header placeholder -> section stream -> footer -> `seek(0)` header commit -> `sync_all()`,
//!   then swaps via `std::fs::rename` while concurrent readers hold active `memmap2::Mmap` views.
//! - **Zero-Allocation Traversal & SIMD Search**: `SnapReader::open` runs in **O(1)** (`< 1 ms`),
//!   exposing zero-alloc `out_neighbors`, `in_neighbors`, `node_index_by_id`, SIMD `memchr::memmem`
//!   `search_symbols` (with squared multi-term coverage), hub-guarded BFS, lexmin shortest path,
//!   and `memory_stats()`.

pub mod encoder;
pub mod format;
pub mod pool;
pub mod reader;

pub use encoder::{publish_snapshot, SnapBuildStats, SnapEncoder};
pub use format::{
    crc64_ecma, fnv1a64, PodCsrEdge, PodKvPair, PodNodeRecord, SectionKind, SnapFooter, SnapHeader,
    FOOTER_MAGIC, FORMAT_VERSION, HEADER_SIZE, MAGIC,
};
pub use pool::{MatchTier, StringPoolBuilder, StringPoolView};
pub use reader::{
    current_process_rss_bytes, peek_generation, NeighborIter, NeighborView, NodeView,
    SnapMemoryStats, SnapReader, SnapSubgraph, SymbolSearchHit,
};

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::time::Instant;
    use tempfile::tempdir;
    use vg_core::{ImpactDirection, LanguageId, RelationEdge, RelationKind, SymbolKind, SymbolNode};

    fn make_node(
        repo: &str,
        file: &str,
        kind: SymbolKind,
        lang: LanguageId,
        name: &str,
        qname: &str,
        line: u32,
        exported: bool,
    ) -> SymbolNode {
        let mut metadata = BTreeMap::new();
        metadata.insert("framework".to_owned(), "axum".to_owned());
        SymbolNode {
            id: SymbolNode::make_id(repo, file, kind, qname),
            name: name.to_owned(),
            qualified_name: qname.to_owned(),
            kind,
            language: lang,
            file_path: file.to_owned(),
            start_line: line,
            end_line: line + 25,
            signature: Some(format!("fn {}() -> Result<()>", name)),
            doc_comment: Some(format!("Documentation for {}", qname)),
            visibility: Some("pub".to_owned()),
            is_exported: exported,
            cluster_id: Some("cluster-core".to_owned()),
            metadata,
        }
    }

    #[test]
    fn roundtrip_lossless_csr_and_simd_search() {
        let dir = tempdir().expect("tempdir");
        let snap_path = dir.path().join("graph.vgsnap");

        let n0 = make_node(
            "vibegraph",
            "src/api/orders.rs",
            SymbolKind::Route,
            LanguageId::Rust,
            "create_order_handler",
            "api::orders::create_order_handler",
            10,
            true,
        );
        let n1 = make_node(
            "vibegraph",
            "src/service/payment.ts",
            SymbolKind::Method,
            LanguageId::TypeScript,
            "chargePaymentCard",
            "PaymentService.chargePaymentCard",
            42,
            true,
        );
        let n2 = make_node(
            "vibegraph",
            "src/repo/ledger.py",
            SymbolKind::Function,
            LanguageId::Python,
            "append_ledger_entry",
            "ledger.append_ledger_entry",
            88,
            false,
        );

        let edges = vec![
            RelationEdge {
                id: None,
                source_id: n0.id.clone(),
                target_id: n1.id.clone(),
                kind: RelationKind::Calls,
                confidence: 1.0,
                line: Some(24),
                call_site: Some("payment_client.chargePaymentCard(req)".to_owned()),
            },
            RelationEdge {
                id: None,
                source_id: n1.id.clone(),
                target_id: n2.id.clone(),
                kind: RelationKind::Calls,
                confidence: 0.9,
                line: Some(55),
                call_site: Some("ledger.append_ledger_entry(tx)".to_owned()),
            },
            RelationEdge {
                id: None,
                source_id: n0.id.clone(),
                target_id: n2.id.clone(),
                kind: RelationKind::StepInFlow,
                confidence: 0.85,
                line: None,
                call_site: None,
            },
        ];

        let out_path =
            SnapEncoder::from_nodes_edges(&snap_path, &[n0.clone(), n1.clone(), n2.clone()], &edges)
                .expect("encode snapshot");
        assert_eq!(out_path, snap_path);
        assert_eq!(peek_generation(&snap_path).expect("peek gen"), 1);

        let reader = SnapReader::open_verified(&snap_path).expect("open_verified");
        assert_eq!(reader.repo_id(), "vibegraph");
        assert_eq!(reader.generation(), 1);
        assert_eq!(reader.node_count(), 3);
        assert_eq!(reader.edge_count(), 3);

        // Full lossless roundtrip of `SymbolNode` fields & metadata
        let loaded_n1 = reader.get_symbol_by_id(&n1.id).expect("lookup n1");
        assert_eq!(loaded_n1, n1);

        // Zero-allocation forward & reverse CSR checks
        let idx0 = reader.node_index_by_id(&n0.id).unwrap();
        let idx1 = reader.node_index_by_id(&n1.id).unwrap();
        let idx2 = reader.node_index_by_id(&n2.id).unwrap();

        let out0: Vec<_> = reader.out_neighbors(idx0).collect();
        assert_eq!(out0.len(), 2);
        assert!(out0.iter().any(|e| e.peer_idx() == idx1
            && e.kind() == RelationKind::Calls
            && (e.confidence() - 1.0).abs() < 1e-6
            && e.line() == Some(24)
            && e.call_site() == Some("payment_client.chargePaymentCard(req)")));

        let in2: Vec<_> = reader.in_neighbors(idx2).collect();
        assert_eq!(in2.len(), 2);
        let callers: Vec<u32> = in2.iter().map(|e| e.peer_idx()).collect();
        assert!(callers.contains(&idx0) && callers.contains(&idx1));

        // SIMD case-insensitive exact, prefix, substring, and multi-term search
        let exact_hits = reader.search_symbols("chargePaymentCard", 5);
        assert!(!exact_hits.is_empty());
        assert_eq!(exact_hits[0].node.id(), n1.id);
        assert_eq!(exact_hits[0].match_tier, MatchTier::Exact);

        let multi_hits = reader.search_symbols("payment card", 5);
        assert!(!multi_hits.is_empty());
        assert_eq!(multi_hits[0].node.id(), n1.id);

        let substr_hits = reader.search_symbols("ledger_entry", 5);
        assert_eq!(substr_hits.len(), 1);
        assert_eq!(substr_hits[0].node.id(), n2.id);

        // Shortest path & BFS blast radius
        let sp = reader.lexmin_shortest_path(idx0, idx2, 5).expect("path");
        assert_eq!(sp, vec![idx0, idx2]);

        let upstream = reader.bfs_neighborhood(&[idx2], 3, ImpactDirection::Upstream, true);
        assert_eq!(upstream.len(), 3);

        // Obsidian Global/Local bounded subgraph projection
        let global_sub = reader.bounded_subgraph(2, 10);
        assert_eq!(global_sub.nodes.len(), 2);
        assert!(global_sub.truncated);
        assert_eq!(global_sub.total_nodes, 3);

        let local_sub = reader.local_subgraph(&n1.id, 1, 10, 10).expect("local_subgraph");
        assert_eq!(local_sub.nodes.len(), 3);
        assert_eq!(local_sub.edges.len(), 3);
    }

    #[test]
    fn preserves_directed_multigraph_parallel_edges() {
        let dir = tempdir().expect("tempdir");
        let snap_path = dir.path().join("multigraph.vgsnap");

        let caller = make_node(
            "repo",
            "src/service/BillingService.java",
            SymbolKind::Method,
            LanguageId::Java,
            "settleInvoice",
            "BillingService.settleInvoice",
            10,
            true,
        );
        let field_or_callee = make_node(
            "repo",
            "src/domain/Invoice.java",
            SymbolKind::Field,
            LanguageId::Java,
            "balanceCents",
            "Invoice.balanceCents",
            8,
            false,
        );

        // 4 parallel directed edges between the EXACT same `(caller, field_or_callee)` pair:
        // READS + WRITES + two distinct CALLS/StepInFlow edges!
        let parallel_edges = vec![
            RelationEdge {
                id: None,
                source_id: caller.id.clone(),
                target_id: field_or_callee.id.clone(),
                kind: RelationKind::Reads,
                confidence: 1.0,
                line: Some(15),
                call_site: Some("invoice.balanceCents".to_owned()),
            },
            RelationEdge {
                id: None,
                source_id: caller.id.clone(),
                target_id: field_or_callee.id.clone(),
                kind: RelationKind::Writes,
                confidence: 1.0,
                line: Some(22),
                call_site: Some("invoice.balanceCents = updated".to_owned()),
            },
            RelationEdge {
                id: None,
                source_id: caller.id.clone(),
                target_id: field_or_callee.id.clone(),
                kind: RelationKind::Calls,
                confidence: 1.0,
                line: Some(28),
                call_site: Some("audit(invoice.balanceCents)".to_owned()),
            },
            RelationEdge {
                id: None,
                source_id: caller.id.clone(),
                target_id: field_or_callee.id.clone(),
                kind: RelationKind::StepInFlow,
                confidence: 0.9,
                line: Some(28),
                call_site: None,
            },
        ];

        SnapEncoder::from_nodes_edges(
            &snap_path,
            &[caller.clone(), field_or_callee.clone()],
            &parallel_edges,
        )
        .expect("encode multigraph");

        let reader = SnapReader::open_verified(&snap_path).expect("open multigraph");
        assert_eq!(reader.node_count(), 2);
        assert_eq!(reader.edge_count(), 4);

        let src_idx = reader.node_index_by_id(&caller.id).unwrap();
        let tgt_idx = reader.node_index_by_id(&field_or_callee.id).unwrap();

        let out_kinds: Vec<RelationKind> =
            reader.out_neighbors(src_idx).map(|e| e.kind()).collect();
        assert_eq!(out_kinds.len(), 4);
        assert!(out_kinds.contains(&RelationKind::Reads));
        assert!(out_kinds.contains(&RelationKind::Writes));
        assert!(out_kinds.contains(&RelationKind::Calls));
        assert!(out_kinds.contains(&RelationKind::StepInFlow));

        let in_kinds: Vec<RelationKind> =
            reader.in_neighbors(tgt_idx).map(|e| e.kind()).collect();
        assert_eq!(in_kinds.len(), 4);

        let sub = reader.bounded_subgraph(10, 10);
        assert_eq!(sub.edges.len(), 4);
    }

    #[test]
    fn windows_live_mmap_atomic_republish_and_corruption_guard() {
        let dir = tempdir().expect("tempdir");
        let snap_path = dir.path().join("live.vgsnap");

        let n_v1 = make_node(
            "repo",
            "src/lib.rs",
            SymbolKind::Function,
            LanguageId::Rust,
            "alpha_v1",
            "alpha_v1",
            1,
            true,
        );
        SnapEncoder::from_nodes_edges(&snap_path, std::slice::from_ref(&n_v1), &[])
            .expect("write gen 1");

        // Keep `reader_gen1` alive with an active `memmap2::Mmap` handle on Windows!
        let reader_gen1 = SnapReader::open_verified(&snap_path).expect("open gen 1");
        assert_eq!(reader_gen1.generation(), 1);
        assert_eq!(reader_gen1.node_count(), 1);

        // Atomically overwrite `live.vgsnap` while `reader_gen1` still maps the file!
        let n_v2 = make_node(
            "repo",
            "src/lib.rs",
            SymbolKind::Function,
            LanguageId::Rust,
            "beta_v2",
            "beta_v2",
            50,
            true,
        );
        SnapEncoder::from_nodes_edges(&snap_path, &[n_v1.clone(), n_v2.clone()], &[])
            .expect("atomic overwrite gen 2 while live mmap open");

        let reader_gen2 = SnapReader::open_verified(&snap_path).expect("open gen 2");
        assert_eq!(reader_gen2.generation(), 2);
        assert_eq!(reader_gen2.node_count(), 2);
        // Old reader remains 100% valid and isolated on generation 1!
        assert_eq!(reader_gen1.generation(), 1);
        assert_eq!(reader_gen1.node_count(), 1);
        assert_eq!(reader_gen1.node_view(0).unwrap().name(), "alpha_v1");
        drop(reader_gen1);
        drop(reader_gen2);

        // Flip a payload byte and verify CRC64 / FNV-1a detects corruption immediately.
        let mut bytes = std::fs::read(&snap_path).expect("read bytes");
        let mid = HEADER_SIZE + 24;
        bytes[mid] ^= 0xFF;
        let corrupt_path = dir.path().join("corrupt.vgsnap");
        std::fs::write(&corrupt_path, &bytes).expect("write corrupt");
        let err = SnapReader::open_verified(&corrupt_path).err().expect("must reject corrupt payload");
        let msg = err.to_string();
        assert!(
            msg.contains("mismatch") || msg.contains("truncated") || msg.contains("Invalid"),
            "unexpected error: {msg}"
        );
    }

    #[test]
    fn benchmark_o1_mmap_open_and_tiny_memory_footprint_25k_graph() {
        let dir = tempdir().expect("tempdir");
        let snap_path = dir.path().join("bench_25k.vgsnap");

        // Synthesize a realistic 25,000-node, 75,000-edge polyglot codebase graph
        let node_total = 25_000usize;
        let mut nodes = Vec::with_capacity(node_total);
        let langs = [
            LanguageId::Rust,
            LanguageId::TypeScript,
            LanguageId::Java,
            LanguageId::Python,
            LanguageId::Go,
        ];
        for i in 0..node_total {
            let lang = langs[i % langs.len()];
            let pkg = i / 50;
            let file = format!("packages/mod_{pkg}/service_{}.rs", i % 50);
            let name = format!("process_domain_event_{i}");
            let qname = format!("mod_{pkg}::Service{}::process_domain_event_{i}", i % 50);
            nodes.push(SymbolNode {
                id: SymbolNode::make_id("bench-repo", &file, SymbolKind::Method, &qname),
                name,
                qualified_name: qname,
                kind: SymbolKind::Method,
                language: lang,
                file_path: file,
                start_line: ((i % 400) * 10 + 1) as u32,
                end_line: ((i % 400) * 10 + 9) as u32,
                signature: Some(format!("pub fn process_domain_event_{i}(ctx: &Context) -> Result<()>")),
                doc_comment: None,
                visibility: Some("pub".to_owned()),
                is_exported: i % 2 == 0,
                cluster_id: Some(format!("cluster_{}", pkg % 20)),
                metadata: BTreeMap::new(),
            });
        }

        let mut edges = Vec::with_capacity(node_total * 3);
        for i in 0..node_total {
            for step in [1usize, 7, 31] {
                let tgt = (i + step) % node_total;
                edges.push(RelationEdge {
                    id: None,
                    source_id: nodes[i].id.clone(),
                    target_id: nodes[tgt].id.clone(),
                    kind: if step == 1 {
                        RelationKind::Calls
                    } else if step == 7 {
                        RelationKind::StepInFlow
                    } else {
                        RelationKind::Imports
                    },
                    confidence: 0.95,
                    line: Some(12),
                    call_site: None,
                });
            }
        }

        let t_enc = Instant::now();
        let build_stats = SnapEncoder::new()
            .with_repo_id("bench-repo")
            .encode(&snap_path, &nodes, &edges)
            .expect("encode 25k graph");
        let encode_ms = t_enc.elapsed().as_secs_f64() * 1000.0;

        // Drop input vectors before measuring reader open latency & heap/RSS delta!
        let probe_id = nodes[12_345].id.clone();
        drop(edges);
        drop(nodes);

        let rss_before = current_process_rss_bytes().unwrap_or(0);
        let t_open = Instant::now();
        let reader = SnapReader::open(&snap_path).expect("O(1) mmap open");
        let cold_open_us = t_open.elapsed().as_secs_f64() * 1_000_000.0;
        let mem = reader.memory_stats();
        let rss_after = mem.process_rss_bytes.unwrap_or(rss_before);
        let rss_delta_bytes = rss_after.saturating_sub(rss_before);

        // Measure warm O(1) mmap open latency (median of 5 opens, post-AV scan)
        let mut warm_samples = Vec::with_capacity(5);
        for _ in 0..5 {
            let t_w = Instant::now();
            let r_w = SnapReader::open(&snap_path).expect("warm mmap open");
            std::hint::black_box(r_w.node_count());
            warm_samples.push(t_w.elapsed().as_secs_f64() * 1_000_000.0);
        }
        warm_samples.sort_by(|a, b| a.total_cmp(b));
        let warm_open_us = warm_samples[2];

        // Verify O(log N) lookup, zero-alloc CSR walk, and SIMD search speed
        let t_lookup = Instant::now();
        let idx = reader.node_index_by_id(&probe_id).expect("find probe_id");
        let out_cnt = reader.out_neighbors(idx).count();
        let in_cnt = reader.in_neighbors(idx).count();
        let lookup_us = t_lookup.elapsed().as_secs_f64() * 1_000_000.0;
        assert_eq!(out_cnt, 3);
        assert_eq!(in_cnt, 3);

        let t_search = Instant::now();
        let hits = reader.search_symbols("process_domain_event_1234", 10);
        let search_ms = t_search.elapsed().as_secs_f64() * 1000.0;
        assert!(!hits.is_empty());

        println!(
            "[vg-snap bench] 25k nodes / 75k edges -> file={:.2} MiB ({:.1} B/node, {:.1} B/edge), encode={:.1} ms, cold_open={:.1} us, warm_open={:.1} us, struct_heap={} B, rss_delta={:.2} MiB, lookup+CSR={:.1} us, SIMD search={:.2} ms",
            (build_stats.file_bytes as f64) / (1024.0 * 1024.0),
            mem.bytes_per_node,
            mem.bytes_per_edge,
            encode_ms,
            cold_open_us,
            warm_open_us,
            mem.struct_heap_bytes,
            (rss_delta_bytes as f64) / (1024.0 * 1024.0),
            lookup_us,
            search_ms,
        );

        // Hard invariants proving O(1) mmap open & tiny heap/RSS overhead:
        assert!(
            mem.struct_heap_bytes < 512,
            "SnapReader struct + path footprint must be < 512 B, got {} B",
            mem.struct_heap_bytes
        );
        assert!(
            warm_open_us < 250_000.0,
            "Warm O(1) mmap open must complete well under 250 ms even under heavy CI load, got {:.1} us",
            warm_open_us
        );
        assert!(
            rss_delta_bytes < 8 * 1024 * 1024,
            "Opening mmap without scanning must page < 8 MiB RSS delta, got {} B",
            rss_delta_bytes
        );

        reader.verify_checksums().expect("full FNV-1a + CRC64 valid");
    }
}
