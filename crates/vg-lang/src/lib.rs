//! `vg-lang` — Pluggable 13-language Tree-sitter AST & `.scm` query extraction engine
//! with SHA-256 incremental diffing, `.gitignore`-aware directory scanning, and low-RAM streaming.

pub mod cfg;
pub mod extractor;
pub mod queries;
pub mod structured;

use anyhow::Result;
use ignore::WalkBuilder;
use rayon::prelude::*;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

pub use extractor::{extract_file_from_str, extract_file_from_str_with_options, ExtractOptions};
pub use queries::{
    builtin_query_scm, compile_custom_query, compiled_spec, CompiledLanguageSpec,
    CustomQueryRegistry,
};
pub use vg_core::{
    ExtractedFile, FileDigest, IndexBatch, LanguageId, RelationEdge, RelationKind, SymbolKind,
    SymbolNode, UnresolvedRef, VgError,
};

/// Tuning configuration for local-first ultra-low-RAM directory indexing (`#17`).
#[derive(Debug, Clone)]
pub struct IndexerConfig {
    /// Maximum source file size in bytes (default: 2 MiB; 1 MiB in `low_memory` mode).
    pub max_file_size_bytes: u64,
    /// Optional explicit worker thread cap (`--threads`).
    pub max_threads: Option<usize>,
    /// Low-memory laptop mode (`--low-memory`): caps `rayon` threads to 2 and file size to 1 MiB.
    pub low_memory: bool,
    /// Build Control-Flow + Data-Flow + Taint Program Dependence Graph (`--pdg`).
    pub enable_pdg: bool,
    /// Optional custom `.scm` query directory (auto-discovers `.vibegraph/queries` if unset).
    pub custom_queries_dir: Option<PathBuf>,
}

impl Default for IndexerConfig {
    fn default() -> Self {
        Self {
            max_file_size_bytes: 2 * 1024 * 1024,
            max_threads: None,
            low_memory: false,
            enable_pdg: false,
            custom_queries_dir: None,
        }
    }
}

impl IndexerConfig {
    pub fn low_memory() -> Self {
        Self {
            max_file_size_bytes: 1024 * 1024,
            max_threads: Some(2),
            low_memory: true,
            enable_pdg: false,
            custom_queries_dir: None,
        }
    }

    pub fn with_pdg(mut self, enable: bool) -> Self {
        self.enable_pdg = enable;
        self
    }
}

/// Multi-language incremental workspace indexer powered by `ignore`, `sha2`, `rayon`, and `tree-sitter`.
#[derive(Debug, Clone, Default)]
pub struct WorkspaceIndexer {
    pub config: IndexerConfig,
}

fn is_ignored_artifact_or_lockfile(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    let lower = name.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "package-lock.json"
            | "pnpm-lock.yaml"
            | "yarn.lock"
            | "cargo.lock"
            | "composer.lock"
            | "poetry.lock"
            | "gemfile.lock"
            | "flake.lock"
            | "bun.lock"
            | "deno.lock"
            | "npm-shrinkwrap.json"
            | "shrinkwrap.json"
            | "tsconfig.tsbuildinfo"
    ) || lower.ends_with(".min.js")
        || lower.ends_with(".min.css")
        || lower.ends_with(".js.map")
        || lower.ends_with(".css.map")
        || lower.ends_with(".d.ts.map")
        || lower.ends_with(".snap")
}

impl WorkspaceIndexer {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_config(config: IndexerConfig) -> Self {
        Self { config }
    }

    /// Canonical Unified Contract entry point (`#11`): scan `root` respecting `.gitignore`,
    /// skip unchanged files via SHA-256 `FileDigest`, parse added/modified files in parallel
    /// via `rayon` + thread-local `tree-sitter` (dropping `Tree` + source buffer per file),
    /// and detect deleted paths.
    pub fn index_directory(
        repo_id: &str,
        root: &Path,
        prev_digests: &HashMap<String, FileDigest>,
    ) -> Result<IndexBatch> {
        Self::index_directory_with_config(repo_id, root, prev_digests, &IndexerConfig::default())
    }

    /// Configurable variant supporting `--low-memory` and `--threads` caps (`#17`).
    pub fn index_directory_with_config(
        repo_id: &str,
        root: &Path,
        prev_digests: &HashMap<String, FileDigest>,
        config: &IndexerConfig,
    ) -> Result<IndexBatch> {
        let root_canon = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
        let queries_dir = config
            .custom_queries_dir
            .clone()
            .or_else(|| {
                std::env::var_os("VIBEGRAPH_QUERIES_DIR")
                    .map(PathBuf::from)
                    .filter(|p| p.is_dir())
            })
            .unwrap_or_else(|| root_canon.join(".vibegraph").join("queries"));
        let custom_queries = CustomQueryRegistry::load_from_dir(&queries_dir);
        let extract_opts = ExtractOptions {
            enable_pdg: config.enable_pdg,
            custom_queries: (!custom_queries.is_empty()).then_some(&custom_queries),
        };
        let max_bytes = if config.low_memory {
            config.max_file_size_bytes.min(1024 * 1024)
        } else {
            config.max_file_size_bytes
        };

        let mut candidate_files: Vec<(PathBuf, String, LanguageId)> = Vec::new();
        let walker = WalkBuilder::new(&root_canon)
            .hidden(true)
            .git_ignore(true)
            .git_global(false)
            .git_exclude(true)
            .filter_entry(|entry| {
                if entry.depth() == 0 {
                    return true;
                }
                let name = entry.file_name().to_string_lossy();
                !matches!(
                    name.as_ref(),
                    ".git"
                        | "node_modules"
                        | "target"
                        | "dist"
                        | "build"
                        | "out"
                        | ".vibegraph"
                        | ".gitnexus"
                        | ".ref_repos"
                        | "_ref"
                        | "legacy-v1-java"
                        | "__pycache__"
                        | ".venv"
                        | "venv"
                        | "vendor"
                )
            })
            .build();

        for entry in walker.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            if is_ignored_artifact_or_lockfile(path) {
                continue;
            }
            let Some(lang) = LanguageId::from_path(path) else {
                continue;
            };
            if lang == LanguageId::Unknown {
                continue;
            }
            let rel_path = path
                .strip_prefix(&root_canon)
                .unwrap_or(path)
                .to_string_lossy()
                .replace('\\', "/");
            candidate_files.push((path.to_path_buf(), rel_path, lang));
        }

        candidate_files.sort_by(|a, b| a.1.cmp(&b.1));

        let seen_paths: HashSet<String> = candidate_files
            .iter()
            .map(|(_, rel, _)| rel.clone())
            .collect();

        let mut removed_paths: Vec<String> = prev_digests
            .keys()
            .filter(|k| !seen_paths.contains(*k))
            .cloned()
            .collect();
        removed_paths.sort();

        enum FileOutcome {
            Unchanged(String, FileDigest),
            Extracted(ExtractedFile),
            Skipped,
        }

        let process_one = |(abs_path, rel_path, lang): (PathBuf, String, LanguageId)| -> FileOutcome {
            let Ok(meta) = fs::metadata(&abs_path) else {
                return FileOutcome::Skipped;
            };
            if meta.len() > max_bytes {
                return FileOutcome::Skipped;
            }
            let Ok(bytes) = fs::read(&abs_path) else {
                return FileOutcome::Skipped;
            };
            let sha256 = sha256_hex(&bytes);
            let last_modified_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);

            let digest = FileDigest {
                file_path: rel_path.clone(),
                sha256: sha256.clone(),
                size_bytes: meta.len(),
                language: lang,
                last_modified_ms,
            };

            if let Some(prev) = prev_digests.get(&rel_path) {
                if prev.sha256 == sha256 {
                    // Drop `bytes` immediately without even UTF-8 decoding or AST parsing!
                    drop(bytes);
                    return FileOutcome::Unchanged(rel_path, digest);
                }
            }

            let Ok(source) = String::from_utf8(bytes) else {
                return FileOutcome::Skipped;
            };

            let res = extract_file_from_str_with_options(
                repo_id,
                &rel_path,
                &source,
                lang,
                digest,
                &extract_opts,
            );
            // Explicitly drop `source` String right after AST extraction (#17 O(1) RAM invariant)
            drop(source);

            match res {
                Ok(ef) => FileOutcome::Extracted(ef),
                Err(_) => FileOutcome::Skipped,
            }
        };

        let thread_cap = config
            .max_threads
            .or(if config.low_memory { Some(2) } else { None });

        let outcomes: Vec<FileOutcome> = if let Some(n_threads) = thread_cap {
            if let Ok(pool) = rayon::ThreadPoolBuilder::new()
                .num_threads(n_threads.max(1))
                .build()
            {
                pool.install(|| candidate_files.into_par_iter().map(process_one).collect())
            } else {
                candidate_files.into_par_iter().map(process_one).collect()
            }
        } else {
            candidate_files.into_par_iter().map(process_one).collect()
        };

        let mut added_or_modified = Vec::new();
        let mut unchanged_paths = Vec::new();
        let mut digests = HashMap::with_capacity(outcomes.len());

        for outcome in outcomes {
            match outcome {
                FileOutcome::Unchanged(rel, digest) => {
                    digests.insert(rel.clone(), digest);
                    unchanged_paths.push(rel);
                }
                FileOutcome::Extracted(ef) => {
                    digests.insert(ef.digest.file_path.clone(), ef.digest.clone());
                    added_or_modified.push(ef);
                }
                FileOutcome::Skipped => {}
            }
        }

        Ok(IndexBatch {
            added_or_modified,
            unchanged_paths,
            removed_paths,
            digests,
        })
    }

    /// Incrementally re-parse or remove ONLY the specified repository-relative (or confined absolute) paths.
    /// Ideal for sidecar push sync (`POST /api/v1/repos/{id}/sync-files`) with zero duplicate OS file watchers.
    pub fn index_specific_files(
        repo_id: &str,
        root: &Path,
        paths: &[String],
        prev_digests: &HashMap<String, FileDigest>,
        config: &IndexerConfig,
    ) -> Result<IndexBatch> {
        let root_canon = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
        let queries_dir = config
            .custom_queries_dir
            .clone()
            .or_else(|| {
                std::env::var_os("VIBEGRAPH_QUERIES_DIR")
                    .map(PathBuf::from)
                    .filter(|p| p.is_dir())
            })
            .unwrap_or_else(|| root_canon.join(".vibegraph").join("queries"));
        let custom_queries = CustomQueryRegistry::load_from_dir(&queries_dir);
        let extract_opts = ExtractOptions {
            enable_pdg: config.enable_pdg,
            custom_queries: (!custom_queries.is_empty()).then_some(&custom_queries),
        };
        let max_bytes = if config.low_memory {
            config.max_file_size_bytes.min(1024 * 1024)
        } else {
            config.max_file_size_bytes
        };

        let mut digests = prev_digests.clone();
        let mut added_or_modified = Vec::new();
        let mut unchanged_paths = Vec::new();
        let mut removed_paths = Vec::new();
        let mut seen = HashSet::new();

        for raw in paths {
            let trimmed = raw.trim().replace('\\', "/");
            if trimmed.is_empty() || trimmed.contains("..") {
                continue;
            }
            let raw_path = Path::new(&trimmed);
            let (abs_path, rel_path) = if raw_path.is_absolute() {
                let abs_norm = raw_path.canonicalize().unwrap_or_else(|_| raw_path.to_path_buf());
                if !abs_norm.starts_with(&root_canon) {
                    continue;
                }
                let rel = abs_norm
                    .strip_prefix(&root_canon)
                    .unwrap_or(&abs_norm)
                    .to_string_lossy()
                    .replace('\\', "/");
                (abs_norm, rel)
            } else {
                let rel = trimmed.trim_start_matches("./").trim_start_matches('/').to_string();
                let abs = root_canon.join(&rel);
                (abs, rel)
            };

            if rel_path.is_empty() || !seen.insert(rel_path.clone()) {
                continue;
            }
            if rel_path.split('/').any(|seg| {
                matches!(
                    seg,
                    ".git"
                        | "node_modules"
                        | "target"
                        | "dist"
                        | "build"
                        | "out"
                        | ".vibegraph"
                        | "__pycache__"
                        | ".venv"
                        | "venv"
                        | "vendor"
                )
            }) {
                continue;
            }

            if !abs_path.exists() {
                if digests.remove(&rel_path).is_some() {
                    removed_paths.push(rel_path);
                }
                continue;
            }
            if !abs_path.is_file() || is_ignored_artifact_or_lockfile(&abs_path) {
                continue;
            }
            // Confine symlinks inside `root_canon`
            let Ok(canon_file) = abs_path.canonicalize() else {
                continue;
            };
            if !canon_file.starts_with(&root_canon) {
                continue;
            }
            let Some(lang) = LanguageId::from_path(&canon_file) else {
                continue;
            };
            if lang == LanguageId::Unknown {
                continue;
            }
            let Ok(meta) = fs::metadata(&canon_file) else {
                continue;
            };
            if meta.len() > max_bytes {
                continue;
            }
            let Ok(bytes) = fs::read(&canon_file) else {
                continue;
            };
            let sha256 = sha256_hex(&bytes);
            let last_modified_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            let digest = FileDigest {
                file_path: rel_path.clone(),
                sha256: sha256.clone(),
                size_bytes: meta.len(),
                language: lang,
                last_modified_ms,
            };

            if let Some(prev) = digests.get(&rel_path) {
                if prev.sha256 == sha256 {
                    unchanged_paths.push(rel_path);
                    continue;
                }
            }

            let Ok(source) = String::from_utf8(bytes) else {
                continue;
            };
            if let Ok(ef) = extract_file_from_str_with_options(
                repo_id,
                &rel_path,
                &source,
                lang,
                digest.clone(),
                &extract_opts,
            ) {
                digests.insert(rel_path, digest);
                added_or_modified.push(ef);
            }
        }

        Ok(IndexBatch {
            added_or_modified,
            unchanged_paths,
            removed_paths,
            digests,
        })
    }

    /// Canonical Unified Contract entry point (`#11`): parse a single in-memory source string.
    pub fn extract_source(
        repo_id: &str,
        rel_path: &str,
        source: &str,
        lang: LanguageId,
    ) -> Result<ExtractedFile> {
        let normalized_path = rel_path.replace('\\', "/");
        let digest = FileDigest {
            file_path: normalized_path.clone(),
            sha256: sha256_hex(source.as_bytes()),
            size_bytes: source.len() as u64,
            language: lang,
            last_modified_ms: 0,
        };
        Ok(extract_file_from_str(
            repo_id,
            &normalized_path,
            source,
            lang,
            digest,
        )?)
    }

    /// Instance convenience method forwarding `self.config`.
    pub fn index(&self, repo_id: &str, root: &Path, prev: &HashMap<String, FileDigest>) -> Result<IndexBatch> {
        Self::index_directory_with_config(repo_id, root, prev, &self.config)
    }
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_builtin_scm_queries_compile_cleanly() {
        for &lang in LanguageId::ALL_SUPPORTED {
            if queries::tree_sitter_language(lang, "src/sample.ts").is_none() {
                continue;
            }
            let sample_path = match lang {
                LanguageId::TypeScript => "src/App.ts",
                LanguageId::OCaml => "src/impl.ml",
                _ => "src/sample.src",
            };
            let spec = compiled_spec(lang, sample_path)
                .unwrap_or_else(|e| panic!("query failed to compile for {lang}: {e}"));
            assert!(!spec.query_source.trim().is_empty());
        }
        // Also verify TSX & OCaml interface grammars specifically
        let tsx_spec = compiled_spec(LanguageId::TypeScript, "src/View.tsx")
            .expect("TSX query failed to compile");
        assert_eq!(tsx_spec.language_id, LanguageId::TypeScript);
        compiled_spec(LanguageId::OCaml, "src/Types.mli")
            .expect("OCaml mli query failed to compile");
    }

    #[test]
    fn extracts_symbols_closures_and_routes_across_all_13_languages() {
        let samples: &[(LanguageId, &str, &str, &[&str])] = &[
            (
                LanguageId::Java,
                "src/OrderController.java",
                r#"
                package com.demo.orders;
                import com.demo.pay.PaymentGateway;
                @RestController
                @RequestMapping("/api/orders")
                public class OrderController implements Auditable {
                    private final PaymentGateway gateway;
                    @PostMapping("/checkout")
                    public Receipt checkout(List<Item> items) {
                        return items.stream().map(i -> gateway.charge(i)).findFirst().orElse(null);
                    }
                }
                "#,
                &["OrderController", "checkout", "POST /api/orders/checkout"],
            ),
            (
                LanguageId::TypeScript,
                "src/controller.ts",
                r#"
                import { BillingClient } from './gateway';
                export interface OrderDto { id: string; }
                export class BillingController implements Handler {
                    authorizeBatch(items: OrderDto[]) {
                        return items.map((x) => this.verifyItem(x));
                    }
                    verifyItem(x: OrderDto) { return true; }
                }
                export const mountRoutes = (app: any) => {
                    app.post('/api/ts/pay', (req: any) => req);
                };
                "#,
                &["OrderDto", "BillingController", "authorizeBatch", "mountRoutes", "POST /api/ts/pay"],
            ),
            (
                LanguageId::JavaScript,
                "src/cart.js",
                r#"
                import { Store } from './store.js';
                class CartService extends BaseService {
                    reserveAll(skus) {
                        return skus.map(s => this.checkSku(s));
                    }
                    checkSku(s) { return s; }
                }
                const buildRouter = (router) => {
                    router.get('/api/js/cart', () => {});
                };
                "#,
                &["CartService", "reserveAll", "buildRouter", "GET /api/js/cart"],
            ),
            (
                LanguageId::Python,
                "app/service.py",
                r#"
                from app.ledger import SqliteLedger
                class SettlementService(BaseService):
                    def settle_all(self, rows):
                        return [self.commit_row(r) for r in rows]
                    def commit_row(self, r):
                        return r
                @router.post("/api/py/settle")
                def post_settle(req):
                    return SettlementService().settle_all(req)
                "#,
                &["SettlementService", "settle_all", "post_settle", "POST /api/py/settle"],
            ),
            (
                LanguageId::Rust,
                "src/engine.rs",
                r#"
                use crate::vault::VaultStore;
                pub trait Processor { fn process(&self); }
                pub struct Engine { pub count: usize }
                impl Processor for Engine {
                    fn process(&self) {
                        let items = [1, 2];
                        let _: Vec<_> = items.iter().map(|x| helper(*x)).collect();
                    }
                }
                pub fn helper(v: i32) -> i32 { v + 1 }
                "#,
                &["Processor", "Engine", "process", "helper"],
            ),
            (
                LanguageId::Go,
                "pkg/server.go",
                r#"
                package server
                import "fmt"
                type Notifier interface { Notify(msg string) error }
                type WebhookNotifier struct {}
                func (w *WebhookNotifier) Notify(msg string) error {
                    sendWire(msg)
                    return nil
                }
                func sendWire(m string) { fmt.Println(m) }
                "#,
                &["Notifier", "WebhookNotifier", "Notify", "sendWire"],
            ),
            (
                LanguageId::C,
                "src/codec.c",
                r#"
                #include "codec.h"
                typedef struct Frame { int len; } Frame;
                int encode_frame(const Frame *f) { return validate_frame(f); }
                int validate_frame(const Frame *f) { return f->len; }
                "#,
                &["Frame", "encode_frame", "validate_frame"],
            ),
            (
                LanguageId::Cpp,
                "src/pricing.cpp",
                r#"
                #include "pricing.hpp"
                namespace billing {
                    class PricingEngine : public BaseEngine {
                    public:
                        double quote(double x) { return applyTax(x); }
                        double applyTax(double x) { return x * 1.1; }
                    };
                }
                "#,
                &["PricingEngine", "quote", "applyTax"],
            ),
            (
                LanguageId::CSharp,
                "Controllers/TaxController.cs",
                r#"
                using System;
                namespace Billing.Api;
                public interface ITaxCalc { decimal Calc(decimal x); }
                [Route("/api/cs/tax")]
                public class TaxController : ITaxCalc {
                    [HttpPost("compute")]
                    public decimal Calc(decimal x) => Normalize(x);
                    private decimal Normalize(decimal x) => x;
                }
                "#,
                &["ITaxCalc", "TaxController", "Calc", "POST /api/cs/tax/compute"],
            ),
            (
                LanguageId::Php,
                "app/FraudController.php",
                r#"<?php
                namespace App\Http;
                use App\Services\Scanner;
                interface AuditableInterface {}
                class FraudController implements AuditableInterface {
                    #[Route('/api/php/scan', methods: ['POST'])]
                    public function scanBatch(array $txs): array {
                        return array_map(fn($t) => $this->checkOne($t), $txs);
                    }
                    private function checkOne($t) { return $t; }
                }
                "#,
                &["AuditableInterface", "FraudController", "scanBatch", "POST /api/php/scan"],
            ),
            (
                LanguageId::Ruby,
                "app/orders.rb",
                r#"
                require_relative 'adapter'
                module Billing
                  class OrdersService < BaseService
                    def ship_all(pkgs)
                      pkgs.map { |p| dispatch_one(p) }
                    end
                    def dispatch_one(p)
                      p
                    end
                  end
                end
                "#,
                &["Billing", "OrdersService", "ship_all", "dispatch_one"],
            ),
            (
                LanguageId::Kotlin,
                "src/Risk.kt",
                r#"
                package demo.risk
                interface Evaluator { fun score(v: Int): Int }
                class DefaultEvaluator : Evaluator {
                    override fun score(v: Int): Int = clampScore(v)
                    private fun clampScore(v: Int): Int = v
                }
                "#,
                &["Evaluator", "DefaultEvaluator", "score", "clampScore"],
            ),
            (
                LanguageId::Swift,
                "Sources/Signer.swift",
                r#"
                import Foundation
                protocol SignerProtocol { func sign(msg: String) -> String }
                struct EdSigner: SignerProtocol {
                    func sign(msg: String) -> String { return digest(msg: msg) }
                    func digest(msg: String) -> String { return msg }
                }
                "#,
                &["SignerProtocol", "EdSigner", "sign", "digest"],
            ),
        ];

        for (lang, path, code, expected_names) in samples {
            let ef = WorkspaceIndexer::extract_source("test_repo", path, code, *lang)
                .unwrap_or_else(|e| panic!("failed extracting {lang}: {e}"));
            let names: HashSet<&str> = ef.nodes.iter().map(|n| n.name.as_str()).collect();
            for exp in *expected_names {
                assert!(
                    names.contains(exp),
                    "language {lang} missing expected symbol '{exp}'; got: {names:?}"
                );
            }
            assert!(
                !ef.raw_refs.is_empty(),
                "language {lang} should emit call/import/heritage refs"
            );
        }
    }

    #[test]
    fn incremental_sha256_indexing_tracks_added_unchanged_modified_and_removed() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let a_path = tmp.path().join("alpha.rs");
        let b_path = tmp.path().join("beta.py");
        fs::write(&a_path, "pub fn alpha() -> i32 { 1 }\n").unwrap();
        fs::write(&b_path, "def beta():\n    return 2\n").unwrap();

        let batch1 = WorkspaceIndexer::index_directory("demo", tmp.path(), &HashMap::new()).unwrap();
        assert_eq!(batch1.added_or_modified.len(), 2);
        assert!(batch1.unchanged_paths.is_empty());
        assert!(batch1.removed_paths.is_empty());

        // Second pass with no changes -> 0 parsed, 2 unchanged
        let batch2 = WorkspaceIndexer::index_directory("demo", tmp.path(), &batch1.digests).unwrap();
        assert_eq!(batch2.added_or_modified.len(), 0);
        assert_eq!(batch2.unchanged_paths.len(), 2);

        // Modify alpha.rs and delete beta.py
        fs::write(&a_path, "pub fn alpha() -> i32 { 42 }\npub fn extra() {}\n").unwrap();
        fs::remove_file(&b_path).unwrap();

        let batch3 = WorkspaceIndexer::index_directory_with_config(
            "demo",
            tmp.path(),
            &batch2.digests,
            &IndexerConfig::low_memory(),
        )
        .unwrap();
        assert_eq!(batch3.added_or_modified.len(), 1);
        assert_eq!(batch3.added_or_modified[0].digest.file_path, "alpha.rs");
        assert_eq!(batch3.removed_paths, vec!["beta.py".to_string()]);
    }

    #[test]
    fn extracts_gitnexus_and_graphity_extended_languages() {
        let samples: &[(LanguageId, &str, &str, &[&str])] = &[
            (
                LanguageId::Dart,
                "lib/service.dart",
                "import 'package:app/db.dart';\nclass LedgerService { void settle() { commit(); } }\nvoid commit() {}\n",
                &["LedgerService", "settle", "commit"],
            ),
            (
                LanguageId::Zig,
                "src/engine.zig",
                "const std = @import(\"std\");\npub const Packet = struct { id: u32 };\npub fn hashPacket(p: Packet) u32 { return p.id; }\n",
                &["Packet", "hashPacket"],
            ),
            (
                LanguageId::ObjectiveC,
                "ios/Router.m",
                "#import \"Router.h\"\n@implementation AppRouter\n- (void)navigate:(NSString *)to { [self dispatch]; }\n@end\n",
                &["AppRouter", "navigate"],
            ),
            (
                LanguageId::Vue,
                "web/OrderCard.vue",
                "<template><BaseButton /></template>\n<script setup lang=\"ts\">\nimport { formatPrice } from './fmt'\nfunction submitOrder() { return formatPrice(10) }\n</script>\n",
                &["submitOrder"],
            ),
            (
                LanguageId::Jupyter,
                "notebooks/train.ipynb",
                r##"{
                  "nbformat": 4,
                  "metadata": { "kernelspec": { "language": "python" } },
                  "cells": [
                    { "cell_type": "markdown", "source": ["# Training Pipeline"] },
                    { "cell_type": "code", "source": ["%matplotlib inline\ndef train_epoch(x):\n    return normalize(x)\n"] }
                  ]
                }"##,
                &["Training Pipeline", "train_epoch"],
            ),
            (
                LanguageId::Cobol,
                "mainframe/PAYROLL.cbl",
                "       IDENTIFICATION DIVISION.\n       PROGRAM-ID. PAYROLL.\n       PROCEDURE DIVISION.\n       MAIN-PARA.\n           COPY PAYREC.\n           CALL 'TAXCALC'.\n",
                &["PAYROLL", "MAIN-PARA"],
            ),
            (
                LanguageId::Scala,
                "app/Router.scala",
                "package api\nobject Router { def dispatch(x: Int): Int = handle(x) }\n",
                &["Router", "dispatch"],
            ),
            (
                LanguageId::Elixir,
                "lib/worker.ex",
                "defmodule Billing.Worker do\n  alias Billing.Store\n  def run(job), do: Store.save(job)\nend\n",
                &["Billing.Worker", "run"],
            ),
            (
                LanguageId::Lua,
                "scripts/plugin.lua",
                "local M = {}\nfunction M.boot() return init() end\nreturn M\n",
                &["boot"],
            ),
            (
                LanguageId::Sql,
                "db/schema.sql",
                "CREATE TABLE ledger_entries (id INT PRIMARY KEY);\n",
                &["ledger_entries"],
            ),
            (
                LanguageId::Bash,
                "scripts/deploy.sh",
                "deploy_app() {\n  echo \"ok\"\n}\ndeploy_app\n",
                &["deploy_app"],
            ),
            (
                LanguageId::Hcl,
                "infra/main.tf",
                "module \"vpc\" {\n  source = \"./modules/vpc\"\n}\nresource \"aws_s3_bucket\" \"logs\" {\n  bucket = \"vg\"\n}\n",
                &["module.vpc", "resource.aws_s3_bucket.logs"],
            ),
            (
                LanguageId::Solidity,
                "contracts/Vault.sol",
                "contract Vault { function deposit() public { emitLog(); } }\n",
                &["Vault", "deposit"],
            ),
            (
                LanguageId::Haskell,
                "src/Core.hs",
                "module Core where\ndata Token = Token Int\nparse :: Int -> Int\nparse x = x\n",
                &["Core", "Token", "parse"],
            ),
            (
                LanguageId::OCaml,
                "src/parser.ml",
                "module Lexer = struct let scan x = x end\n",
                &["Lexer", "scan"],
            ),
            (
                LanguageId::R,
                "analysis/fit.R",
                "fit_model <- function(df) { summary(df) }\n",
                &["fit_model"],
            ),
            (
                LanguageId::Julia,
                "src/solve.jl",
                "module Solver\nfunction step(x) return x + 1 end\nend\n",
                &["Solver", "step"],
            ),
            (
                LanguageId::Groovy,
                "src/Build.groovy",
                "class BuildTask { def run() { println 'hi' } }\n",
                &["BuildTask", "run"],
            ),
            (
                LanguageId::Fortran,
                "src/mat.f90",
                "module mat\ncontains\nsubroutine solve()\nend subroutine\nend module\n",
                &["mat", "solve"],
            ),
            (
                LanguageId::Erlang,
                "src/sup.erl",
                "-module(sup).\nstart() -> ok.\n",
                &["sup", "start"],
            ),
            (
                LanguageId::Pascal,
                "src/Unit1.pas",
                "unit Unit1;\ninterface\nuses SysUtils;\nprocedure RunJob; begin end;\nimplementation\nend.\n",
                &["RunJob"],
            ),
            (
                LanguageId::PowerShell,
                "scripts/check.ps1",
                "class HealthProbe {}\nfunction Invoke-Probe { Write-Output 'ok' }\n",
                &["HealthProbe", "Invoke-Probe"],
            ),
            (
                LanguageId::Verilog,
                "rtl/alu.sv",
                "module alu(input logic a);\nfunction int add(int x); return x; endfunction\nendmodule\n",
                &["alu", "add"],
            ),
            (
                LanguageId::Bsl,
                "1c/Module.bsl",
                "Процедура Выполнить() Экспорт\nКонецПроцедуры\n",
                &["Выполнить"],
            ),
            (
                LanguageId::CommonLisp,
                "src/core.lisp",
                "(defun eval-expr (x) (+ x 1))\n",
                &["eval-expr"],
            ),
            (
                LanguageId::Nix,
                "flake.nix",
                "{ build = pkgs: pkgs.hello; }\n",
                &["build"],
            ),
            (
                LanguageId::Make,
                "Makefile",
                "APP := vibegraph\nbuild:\n\techo ok\n",
                &["build", "APP"],
            ),
            (
                LanguageId::CMake,
                "CMakeLists.txt",
                "function(add_vg_target name)\nendfunction()\n",
                &["add_vg_target"],
            ),
            (
                LanguageId::Markdown,
                "README.md",
                "# VibeGraph Architecture\nSee [Engine](crates/vg-graph/src/lib.rs) and `CodeGraph()`.\n",
                &["VibeGraph Architecture"],
            ),
            (
                LanguageId::Dockerfile,
                "Dockerfile",
                "FROM rust:1.90 AS builder\nEXPOSE 8585\n",
                &["builder"],
            ),
            (
                LanguageId::Perl,
                "bin/lint.pl",
                "package Linter;\nsub check { warn('ok'); }\n",
                &["Linter", "check"],
            ),
            (
                LanguageId::VbNet,
                "Legacy/Auth.vb",
                "Public Class AuthService\nPublic Sub SignIn()\nEnd Sub\nEnd Class\n",
                &["AuthService", "SignIn"],
            ),
            (
                LanguageId::Apex,
                "force-app/Acc.cls",
                "public with sharing class AccHandler { public void handle() {} }\n",
                &["AccHandler", "handle"],
            ),
            (
                LanguageId::Razor,
                "Pages/Home.razor",
                "@page \"/home\"\n@inject NavigationManager Nav\n<OrderCard />\n",
                &["/home", "Nav"],
            ),
            (
                LanguageId::Blade,
                "views/home.blade.php",
                "@extends('layouts.app')\n@section('content')\n<x-alert />\n",
                &["content"],
            ),
            (
                LanguageId::Sln,
                "Vibe.sln",
                "Project(\"{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}\") = \"Core\", \"Core\\Core.csproj\", \"{1111}\"\n",
                &["Core"],
            ),
            (
                LanguageId::Robot,
                "tests/auth.robot",
                "*** Keywords ***\nLogin User\n    Input Text\n",
                &["Login User"],
            ),
            (
                LanguageId::Dm,
                "world.dm",
                "/mob/player\n/mob/player/proc/Attack()\n",
                &["player", "Attack"],
            ),
            (
                LanguageId::Yaml,
                "ci.yml",
                "jobs:\n  build:\n    runs-on: ubuntu\n",
                &["jobs", "build"],
            ),
            (
                LanguageId::Toml,
                "Cargo.toml",
                "[workspace]\nresolver = \"2\"\n",
                &["workspace", "resolver"],
            ),
            (
                LanguageId::Json,
                "package.json",
                "{\"name\": \"vg\", \"scripts\": {}}\n",
                &["name", "scripts"],
            ),
            (
                LanguageId::Html,
                "index.html",
                "<main><section></section></main>\n",
                &["main", "section"],
            ),
            (
                LanguageId::Css,
                "theme.css",
                ".canvas { color: red; }\n",
                &[".canvas"],
            ),
        ];

        for (lang, path, code, expected) in samples {
            let ef = WorkspaceIndexer::extract_source("ext_repo", path, code, *lang)
                .unwrap_or_else(|e| panic!("failed extracting {lang} ({path}): {e}"));
            let names: HashSet<&str> = ef.nodes.iter().map(|n| n.name.as_str()).collect();
            for exp in *expected {
                assert!(
                    names.contains(exp),
                    "language {lang} missing expected symbol '{exp}'; got: {names:?}"
                );
            }
        }
    }

    #[test]
    fn dynamic_scm_loading_and_pdg_cfg_extraction_work_end_to_end() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let qdir = tmp.path().join(".vibegraph").join("queries");
        fs::create_dir_all(&qdir).unwrap();
        // Custom .extra.scm adds constant extraction rule on top of Python built-ins
        fs::write(
            qdir.join("python.extra.scm"),
            "(expression_statement (assignment left: (identifier) @name right: (integer))) @definition.constant\n",
        )
        .unwrap();
        fs::write(
            tmp.path().join("app.py"),
            "MAX_RETRIES = 3\ndef handle(req):\n    if req.args:\n        return run_cmd(req.args)\n    return None\n",
        )
        .unwrap();

        let cfg = IndexerConfig::default().with_pdg(true);
        let batch =
            WorkspaceIndexer::index_directory_with_config("dyn", tmp.path(), &HashMap::new(), &cfg)
                .unwrap();
        assert_eq!(batch.added_or_modified.len(), 1);
        let ef = &batch.added_or_modified[0];
        assert!(ef.nodes.iter().any(|n| n.name == "MAX_RETRIES" && n.kind == SymbolKind::Constant));
        assert!(ef.nodes.iter().any(|n| n.name == "handle"));
        assert!(!ef.pdg_cfgs.is_empty(), "expected FunctionCfg when enable_pdg=true");
    }

    #[test]
    fn skips_lockfiles_and_manifests_artifacts_while_keeping_project_manifests() {
        let tmp = tempfile::tempdir().expect("tempdir");
        fs::write(tmp.path().join("package.json"), "{\"name\": \"app\", \"version\": \"1.0.0\"}").unwrap();
        fs::write(tmp.path().join("package-lock.json"), "{\"name\": \"app\", \"packages\": {}}").unwrap();
        fs::write(tmp.path().join("pnpm-lock.yaml"), "lockfileVersion: '9.0'\npackages:\n  a: 1\n").unwrap();
        fs::write(tmp.path().join("Cargo.lock"), "version = 3\n[[package]]\nname = \"foo\"\n").unwrap();
        fs::write(tmp.path().join("bundle.min.js"), "function a(){}").unwrap();
        fs::write(tmp.path().join("Cargo.toml"), "[package]\nname = \"app\"\n").unwrap();

        let batch = WorkspaceIndexer::index_directory("lock_test", tmp.path(), &HashMap::new()).unwrap();
        let paths: HashSet<&str> = batch
            .added_or_modified
            .iter()
            .map(|f| f.digest.file_path.as_str())
            .collect();
        assert!(paths.contains("package.json"));
        assert!(paths.contains("Cargo.toml"));
        assert!(!paths.contains("package-lock.json"));
        assert!(!paths.contains("pnpm-lock.yaml"));
        assert!(!paths.contains("Cargo.lock"));
        assert!(!paths.contains("bundle.min.js"));
    }

    #[test]
    fn spring_class_prefix_lombok_multiline_and_cpg_edges() {
        let java_src = r#"package com.acme.shop;

import org.springframework.web.bind.annotation.*;

@Entity
@Table(name = "orders")
public class OrderEntity {
    public String orderCode;
}

@RestController
@RequestMapping("/api/v2/orders")
@RequiredArgsConstructor
@Slf4j
public class OrderController {
    private final OrderService orderService;

    @GetMapping("/{id}")
    public OrderEntity getOrder(OrderRequest req) {
        String code = req.orderCode;
        return this.orderService.findByCode(code);
    }

    @Operation(summary = "Create an order")
    @PostMapping("/create")
    public OrderEntity createOrder(OrderRequest req) {
        return java.util.Optional.of(req).map(this::mapOrder).orElseGet(OrderEntity::new);
    }

    @RequestMapping(
        value = "/cancel",
        method = RequestMethod.DELETE
    )
    public void cancelOrder(OrderRequest req) {
        this.orderService.delete(req);
    }
}
"#;

        let ef = WorkspaceIndexer::extract_source(
            "shop",
            "src/main/java/com/acme/shop/OrderController.java",
            java_src,
            LanguageId::Java,
        )
        .expect("extract java");

        let route_names: Vec<&str> = ef
            .nodes
            .iter()
            .filter(|n| n.kind == SymbolKind::Route)
            .map(|n| n.name.as_str())
            .collect();
        assert!(
            route_names.contains(&"GET /api/v2/orders/{id}"),
            "expected class-prefixed GET route despite Lombok annotations; got {:?}",
            route_names
        );
        assert!(
            route_names.contains(&"POST /api/v2/orders/create"),
            "expected POST route when @Operation precedes @PostMapping; got {:?}",
            route_names
        );
        assert!(
            route_names.contains(&"DELETE /api/v2/orders/cancel"),
            "expected multiline @RequestMapping DELETE route; got {:?}",
            route_names
        );

        let ctrl = ef
            .nodes
            .iter()
            .find(|n| n.name == "OrderController" && n.kind == SymbolKind::Class)
            .expect("OrderController class");
        assert_eq!(ctrl.metadata.get("springLayer").map(String::as_str), Some("CONTROLLER"));

        let entity = ef
            .nodes
            .iter()
            .find(|n| n.name == "OrderEntity" && n.kind == SymbolKind::Class)
            .expect("OrderEntity class");
        assert_eq!(entity.metadata.get("db_model").map(String::as_str), Some("true"));
        assert_eq!(entity.metadata.get("springLayer").map(String::as_str), Some("ENTITY"));

        assert!(
            ef.raw_refs
                .iter()
                .any(|r| r.kind == RelationKind::Reads && r.target_name == "orderCode"),
            "expected Reads ref for field access `req.orderCode`"
        );
        assert!(
            ef.raw_refs
                .iter()
                .any(|r| r.kind == RelationKind::ParameterType && r.target_name == "OrderRequest"),
            "expected ParameterType ref for `OrderRequest`"
        );
        assert!(
            ef.raw_refs
                .iter()
                .any(|r| r.kind == RelationKind::Returns && r.target_name == "OrderEntity"),
            "expected Returns ref for `OrderEntity`"
        );
        assert!(
            ef.raw_refs
                .iter()
                .any(|r| r.kind == RelationKind::Calls && r.target_name == "mapOrder"),
            "expected Calls ref for Java method reference `this::mapOrder`"
        );
        assert!(
            ef.raw_refs
                .iter()
                .any(|r| r.kind == RelationKind::Instantiates && r.target_name == "OrderEntity"),
            "expected Instantiates ref for Java constructor reference `OrderEntity::new`"
        );
    }
}
