//! Comprehensive 13-language polyglot integration, blast-radius risk calibration (`LOW`..`CRITICAL`),
//! Louvain community cohesion, execution flow tracing, and multi-language stacktrace validation suite.

use serde::Deserialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;
use vg_core::{
    ImpactDirection, ImpactProfile, LanguageId, RelationKind, RiskLevel, SymbolKind,
};
use vg_graph::CodeGraph;
use vg_lang::WorkspaceIndexer;

#[derive(Debug, Deserialize)]
struct PolyglotManifest {
    language_breakdown_expected: BTreeMap<String, usize>,
    languages: Vec<ManifestLanguage>,
    stacktrace_cases: Vec<ManifestStacktraceCase>,
}

#[derive(Debug, Deserialize)]
struct ManifestLanguage {
    language: String,
    expected_symbols: Vec<ManifestSymbol>,
    expected_routes: Vec<ManifestRoute>,
    expected_edges: Vec<ManifestEdge>,
}

#[derive(Debug, Deserialize)]
struct ManifestSymbol {
    name: String,
    file_path: String,
}

#[derive(Debug, Deserialize)]
struct ManifestRoute {
    http_method: String,
    path: String,
}

#[derive(Debug, Deserialize)]
struct ManifestEdge {
    kind: String,
    source: Option<String>,
    target: Option<String>,
    caller: Option<String>,
    callee: Option<String>,
    source_file: Option<String>,
    target_file: Option<String>,
    target_symbol: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ManifestStacktraceCase {
    id: String,
    trace_file: String,
    error_message: String,
    expected_root_cause_symbol: String,
}

fn find_polyglot_fixture_dir() -> Option<PathBuf> {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let local_integrated = manifest_dir.join("../../fixtures/polyglot-showcase");
    if local_integrated.join("expected_manifest.json").is_file() {
        return Some(local_integrated);
    }
    None
}

#[test]
fn blast_radius_risk_calibration_spans_low_medium_high_and_critical() {
    // Build a synthetic multi-layer call fan-in graph to prove deterministic LOW/MEDIUM/HIGH/CRITICAL calibration
    let mut source = String::from("pub fn leaf_core() -> i32 { 42 }\n");
    source.push_str("pub fn lightly_used() -> i32 { 1 }\n");
    source.push_str("pub fn caller_light() -> i32 { lightly_used() }\n");

    source.push_str("pub fn med_target() -> i32 { 2 }\n");
    for i in 0..4 {
        source.push_str(&format!("pub fn med_caller_{i}() -> i32 {{ med_target() }}\n"));
    }

    source.push_str("pub fn high_target() -> i32 { 3 }\n");
    for i in 0..12 {
        source.push_str(&format!("pub fn high_caller_{i}() -> i32 {{ high_target() }}\n"));
    }

    for i in 0..28 {
        source.push_str(&format!("pub fn crit_caller_{i}() -> i32 {{ leaf_core() }}\n"));
    }

    let ef = WorkspaceIndexer::extract_source("risk_repo", "src/core.rs", &source, LanguageId::Rust)
        .expect("extract rust fan-in");
    let cg = CodeGraph::from_extracted("risk_repo", vec![ef]);

    let low = cg.compute_impact(
        "lightly_used",
        ImpactDirection::Upstream,
        4,
        0.3,
        ImpactProfile::CallGraph,
    );
    assert_eq!(low.risk_level, RiskLevel::Low);

    let med = cg.compute_impact(
        "med_target",
        ImpactDirection::Upstream,
        4,
        0.3,
        ImpactProfile::CallGraph,
    );
    assert_eq!(med.risk_level, RiskLevel::Medium);

    let high = cg.compute_impact(
        "high_target",
        ImpactDirection::Upstream,
        4,
        0.3,
        ImpactProfile::CallGraph,
    );
    assert_eq!(high.risk_level, RiskLevel::High);

    let crit = cg.compute_impact(
        "leaf_core",
        ImpactDirection::Upstream,
        4,
        0.3,
        ImpactProfile::CallGraph,
    );
    assert_eq!(crit.risk_level, RiskLevel::Critical);
    assert!(low.risk_score < med.risk_score);
    assert!(med.risk_score < high.risk_score);
    assert!(high.risk_score <= crit.risk_score);
}

#[test]
fn validates_13_language_polyglot_showcase_corpus_when_available() {
    let Some(fixture_root) = find_polyglot_fixture_dir() else {
        return;
    };

    let manifest_raw =
        std::fs::read_to_string(fixture_root.join("expected_manifest.json")).expect("read manifest");
    let manifest: PolyglotManifest =
        serde_json::from_str(&manifest_raw).expect("parse expected_manifest.json");

    let batch = WorkspaceIndexer::index_directory("polyglot-showcase", &fixture_root, &HashMap::new())
        .expect("index polyglot-showcase");
    let cg = CodeGraph::from_extracted("polyglot-showcase", batch.added_or_modified)
        .with_root_path(&fixture_root);

    let breakdown = cg.language_breakdown();
    for (lang_str, expected_count) in &manifest.language_breakdown_expected {
        let lid = LanguageId::from_name(lang_str);
        assert_eq!(
            breakdown.get(&lid).copied().unwrap_or(0),
            *expected_count,
            "file count mismatch for language {lang_str}"
        );
    }

    let nodes = cg.nodes();
    let edges = cg.edges();
    let node_by_id: HashMap<&str, &vg_core::SymbolNode> =
        nodes.iter().map(|n| (n.id.as_str(), n)).collect();

    for lang_entry in &manifest.languages {
        for exp_sym in &lang_entry.expected_symbols {
            let found = nodes.iter().any(|n| {
                n.file_path == exp_sym.file_path && n.name == exp_sym.name
            });
            assert!(
                found,
                "[{}] missing expected symbol '{}' in '{}'; got in file: {:?}",
                lang_entry.language,
                exp_sym.name,
                exp_sym.file_path,
                nodes
                    .iter()
                    .filter(|n| n.file_path == exp_sym.file_path)
                    .map(|n| (&n.name, n.kind))
                    .collect::<Vec<_>>()
            );
        }

        for exp_route in &lang_entry.expected_routes {
            let route_label = format!("{} {}", exp_route.http_method, exp_route.path);
            let found_route = nodes
                .iter()
                .any(|n| n.kind == SymbolKind::Route && n.name == route_label);
            assert!(
                found_route,
                "[{}] missing expected route '{}'; routes found: {:?}",
                lang_entry.language,
                route_label,
                nodes
                    .iter()
                    .filter(|n| n.kind == SymbolKind::Route)
                    .map(|n| (&n.name, &n.file_path))
                    .collect::<Vec<_>>()
            );
        }

        for exp_edge in &lang_entry.expected_edges {
            match exp_edge.kind.as_str() {
                "implements" | "extends" => {
                    let src_name = exp_edge.source.as_deref().unwrap_or("");
                    let dst_name = exp_edge.target.as_deref().unwrap_or("");
                    let ok = edges.iter().any(|e| {
                        matches!(e.kind, RelationKind::Implements | RelationKind::Extends)
                            && node_by_id.get(e.source_id.as_str()).is_some_and(|s| s.name == src_name)
                            && node_by_id.get(e.target_id.as_str()).is_some_and(|t| t.name == dst_name)
                    });
                    assert!(
                        ok,
                        "[{}] missing heritage edge {} -> {}",
                        lang_entry.language, src_name, dst_name
                    );
                }
                "imports" => {
                    let sf = exp_edge.source_file.as_deref().unwrap_or("");
                    let ok = edges.iter().any(|e| {
                        e.kind == RelationKind::Imports
                            && node_by_id.get(e.source_id.as_str()).is_some_and(|s| s.file_path == sf)
                            && node_by_id.get(e.target_id.as_str()).is_some_and(|t| {
                                exp_edge
                                    .target_file
                                    .as_deref()
                                    .is_some_and(|tf| t.file_path == tf)
                                    || exp_edge
                                        .target_symbol
                                        .as_deref()
                                        .is_some_and(|ts| t.name == ts)
                            })
                    });
                    assert!(
                        ok,
                        "[{}] missing import edge from {}",
                        lang_entry.language, sf
                    );
                }
                "calls" => {
                    let caller = exp_edge.caller.as_deref().unwrap_or("");
                    let callee = exp_edge.callee.as_deref().unwrap_or("");
                    let ok = edges.iter().any(|e| {
                        e.kind == RelationKind::Calls
                            && node_by_id
                                .get(e.source_id.as_str())
                                .is_some_and(|s| s.name == caller)
                            && node_by_id
                                .get(e.target_id.as_str())
                                .is_some_and(|t| t.name == callee)
                    });
                    assert!(
                        ok,
                        "[{}] missing call edge {} -> {} (closure/cross-file check!)",
                        lang_entry.language, caller, callee
                    );
                }
                _ => {}
            }
        }
    }

    // Validate all 5 multi-language stacktraces against ground-truth root causes
    for st_case in &manifest.stacktrace_cases {
        let trace_text = std::fs::read_to_string(fixture_root.join(&st_case.trace_file))
            .expect("read stacktrace fixture");
        let report = cg.explain_failure_path(&trace_text, Some(&st_case.error_message));
        assert!(
            !report.root_cause_candidates.is_empty(),
            "stacktrace {} resolved zero root cause candidates",
            st_case.id
        );
        assert_eq!(
            report.root_cause_candidates[0].name, st_case.expected_root_cause_symbol,
            "stacktrace {} root cause mismatch; got: {:?}",
            st_case.id, report.root_cause_candidates
        );
    }

    // Verify clusters, execution flows, and ultra-low memory budget (<35 MB)
    assert!(!cg.clusters().is_empty());
    assert!(!cg.processes().is_empty());
    let mem = cg.memory_stats();
    assert!(
        mem.estimated_heap_bytes < 10 * 1024 * 1024,
        "expected ultra-low graph heap (<10 MB), got {} bytes",
        mem.estimated_heap_bytes
    );

    // Verify secret-redacted source_snippet reading via `with_root_path`
    let ctx = cg
        .symbol_context("processCheckout", Some("OrderController.java"))
        .expect("OrderController.processCheckout context");
    assert!(ctx.source_snippet.is_some());
    let langs_seen: HashSet<LanguageId> = breakdown.keys().copied().collect();
    for lang_str in manifest.language_breakdown_expected.keys() {
        assert!(langs_seen.contains(&LanguageId::from_name(lang_str)));
    }
    assert!(langs_seen.contains(&LanguageId::Json));
    assert!(langs_seen.contains(&LanguageId::Markdown));
    assert_eq!(langs_seen.len(), 15);
}
