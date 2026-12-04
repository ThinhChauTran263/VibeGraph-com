//! Integration validation across ALL 57 supported languages in `LanguageId::ALL_SUPPORTED`
//! plus project-local `.vibegraph/queries/*.extra.scm` dynamic `.scm` query loading and `--pdg`.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use vg_core::pdg::PdgQueryMode;
use vg_core::{LanguageId, SymbolKind};
use vg_graph::CodeGraph;
use vg_lang::{IndexerConfig, WorkspaceIndexer};

fn find_polyglot_57_dir() -> PathBuf {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let cand = manifest_dir
        .parent()
        .and_then(|p| p.parent())
        .map(|p| p.join("fixtures").join("polyglot-57-showcase"))
        .expect("workspace root");
    assert!(
        cand.join("README.md").exists(),
        "missing fixtures/polyglot-57-showcase at {}",
        cand.display()
    );
    cand
}

#[test]
fn polyglot_57_showcase_covers_all_supported_languages_custom_scm_and_pdg() {
    let root = find_polyglot_57_dir();
    let cfg = IndexerConfig::default().with_pdg(true);
    let batch = WorkspaceIndexer::index_directory_with_config(
        "polyglot57",
        &root,
        &HashMap::new(),
        &cfg,
    )
    .expect("index polyglot-57-showcase");

    let langs_seen: HashSet<LanguageId> = batch
        .added_or_modified
        .iter()
        .map(|ef| ef.digest.language)
        .collect();

    let missing: Vec<_> = LanguageId::ALL_SUPPORTED
        .iter()
        .filter(|l| !langs_seen.contains(l))
        .collect();
    assert!(
        missing.is_empty(),
        "Missing languages in polyglot-57-showcase ({} / 57 seen): {:?}",
        langs_seen.len(),
        missing
    );
    assert_eq!(langs_seen.len(), 57);

    let cg = CodeGraph::from_extracted_with_pdg("polyglot57", batch.added_or_modified, true);
    let pdg = cg.pdg_data();
    assert!(pdg.enabled);
    assert!(
        pdg.stats.functions_analyzed >= 10,
        "expected >= 10 functions in PDG summary, got {}",
        pdg.stats.functions_analyzed
    );

    let all_nodes = cg.viewport_subgraph(None, 1, None, None).nodes;

    // Custom `.vibegraph/queries/*.extra.scm` symbols verified alongside Graphity extensions (`.metal`, `.xaml`)
    let constants: HashSet<&str> = all_nodes
        .iter()
        .filter(|n| n.kind == SymbolKind::Constant)
        .map(|n| n.name.as_str())
        .collect();
    assert!(constants.contains("MAX_RETRIES"), "python.extra.scm missed MAX_RETRIES");
    assert!(constants.contains("API_VERSION"), "typescript.extra.scm missed API_VERSION");
    assert!(constants.contains("PANEL_COLS"), "typescript.extra.scm on .tsx missed PANEL_COLS");

    let all_names: HashSet<&str> = all_nodes.iter().map(|n| n.name.as_str()).collect();
    assert!(all_names.contains("computeBlur"), "missing .metal symbol");
    assert!(all_names.contains("MainWindow"), "missing .xaml symbol");

    let pdg_all = cg.pdg_query("handleRequest", PdgQueryMode::All, 50);
    assert!(pdg_all.matched_functions >= 1);
    assert!(!pdg_all.blocks.is_empty());
}
