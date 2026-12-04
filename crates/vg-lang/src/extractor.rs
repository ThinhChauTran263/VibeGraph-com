//! Multi-language Tree-sitter AST + `.scm` query symbol, relationship, heritage, DI, and route extractor.
//!
//! Memory discipline (`#17`):
//! - Reuses `tree_sitter::Parser` and `tree_sitter::QueryCursor` via `thread_local!` (zero per-file parser allocs).
//! - Streams captures and single-file AST enrichments into compact `SymbolNode`, `RelationEdge`, and `UnresolvedRef` vectors.
//! - Drops `tree_sitter::Tree` before returning `ExtractedFile` so peak AST memory is strictly O(1 file per thread).

use crate::queries::{compiled_spec, CustomQueryRegistry};
use regex::Regex;
use rustc_hash::{FxHashMap, FxHashSet};
use std::cell::RefCell;
use std::path::Path;
use std::sync::OnceLock;
use streaming_iterator::StreamingIterator;
use tree_sitter::{Node, Parser, Query, QueryCursor};
use vg_core::pdg::FunctionCfg;
use vg_core::{
    ExtractedFile, FileDigest, LanguageId, RelationEdge, RelationKind, SymbolKind, SymbolNode,
    UnresolvedRef, VgError,
};

/// Options passed into AST extraction (`--pdg` CFG harvesting and dynamic `.scm` packs).
#[derive(Default)]
pub struct ExtractOptions<'a> {
    pub enable_pdg: bool,
    pub custom_queries: Option<&'a CustomQueryRegistry>,
}

thread_local! {
    static THREAD_PARSER: RefCell<(Parser, QueryCursor)> = RefCell::new((Parser::new(), QueryCursor::new()));
}

const MAX_CONFIG_DEPTH: usize = 2;
const MAX_CONFIG_SYMBOLS_PER_FILE: usize = 20;

fn is_config_language(lang: LanguageId) -> bool {
    matches!(
        lang,
        LanguageId::Json | LanguageId::Yaml | LanguageId::Toml | LanguageId::Html | LanguageId::Css
    )
}

fn config_nesting_depth(node: Node, lang: LanguageId) -> usize {
    let mut depth = match lang {
        LanguageId::Toml => 1,
        _ => 0,
    };
    let mut cur = node.parent();
    while let Some(p) = cur {
        let k = p.kind();
        match lang {
            LanguageId::Json if matches!(k, "object" | "array") => depth += 1,
            LanguageId::Yaml
                if matches!(
                    k,
                    "block_mapping" | "block_sequence" | "flow_mapping" | "flow_sequence"
                ) =>
            {
                depth += 1
            }
            LanguageId::Toml
                if matches!(k, "table" | "table_array_element" | "inline_table" | "array") =>
            {
                depth += 1
            }
            _ => {}
        }
        cur = p.parent();
    }
    depth.max(1)
}

#[derive(Debug, Clone)]
struct RawDef {
    start_byte: usize,
    end_byte: usize,
    start_line: u32,
    end_line: u32,
    kind: SymbolKind,
    name: String,
    owner_hint: Option<String>,
}

#[derive(Debug, Clone)]
struct ActiveScope {
    id: String,
    qualified_name: String,
    kind: SymbolKind,
    start_byte: usize,
    end_byte: usize,
}

/// Mask non-`<script>` sections in Vue Single File Components (`.vue`) with spaces while
/// preserving newlines so line numbers match the original `.vue` file 1:1.
fn preprocess_vue_sfc(source: &str) -> Option<String> {
    static SCRIPT_RE: OnceLock<Regex> = OnceLock::new();
    let re = SCRIPT_RE.get_or_init(|| {
        Regex::new(r"(?is)<script\b[^>]*>(.*?)</script>").expect("valid vue script regex")
    });
    let mut masked: Vec<u8> = source
        .bytes()
        .map(|b| if b == b'\n' || b == b'\r' { b } else { b' ' })
        .collect();
    let mut found = false;
    for caps in re.captures_iter(source) {
        if let Some(body) = caps.get(1) {
            found = true;
            masked[body.start()..body.end()].copy_from_slice(body.as_str().as_bytes());
        }
    }
    if found {
        String::from_utf8(masked).ok()
    } else {
        None
    }
}

fn kind_priority(kind: SymbolKind) -> u8 {
    match kind {
        SymbolKind::Constructor | SymbolKind::Method | SymbolKind::Function => 5,
        SymbolKind::Class
        | SymbolKind::Interface
        | SymbolKind::Struct
        | SymbolKind::Enum
        | SymbolKind::Trait
        | SymbolKind::Annotation => 4,
        SymbolKind::Package | SymbolKind::Namespace | SymbolKind::Module => 3,
        SymbolKind::Field | SymbolKind::Property | SymbolKind::Constant => 2,
        SymbolKind::Variable => 1,
        SymbolKind::File | SymbolKind::Route => 0,
    }
}

fn capture_to_symbol_kind(cap_name: &str) -> Option<SymbolKind> {
    match cap_name {
        "definition.package" => Some(SymbolKind::Package),
        "definition.namespace" => Some(SymbolKind::Namespace),
        "definition.module" => Some(SymbolKind::Module),
        "definition.class" => Some(SymbolKind::Class),
        "definition.interface" => Some(SymbolKind::Interface),
        "definition.struct" => Some(SymbolKind::Struct),
        "definition.enum" => Some(SymbolKind::Enum),
        "definition.trait" => Some(SymbolKind::Trait),
        "definition.annotation" => Some(SymbolKind::Annotation),
        "definition.method" => Some(SymbolKind::Method),
        "definition.function" => Some(SymbolKind::Function),
        "definition.constructor" => Some(SymbolKind::Constructor),
        "definition.field" => Some(SymbolKind::Field),
        "definition.property" => Some(SymbolKind::Property),
        "definition.constant" => Some(SymbolKind::Constant),
        "definition.variable" => Some(SymbolKind::Variable),
        _ => None,
    }
}

/// Extract a complete `ExtractedFile` from in-memory UTF-8 source text using Tree-sitter `.scm` queries
/// and single-pass AST enrichment, dropping the `Tree` immediately before returning.
pub fn extract_file_from_str(
    repo_id: &str,
    rel_path: &str,
    raw_source: &str,
    lang: LanguageId,
    digest: FileDigest,
) -> Result<ExtractedFile, VgError> {
    extract_file_from_str_with_options(
        repo_id,
        rel_path,
        raw_source,
        lang,
        digest,
        &ExtractOptions::default(),
    )
}

/// Configurable variant supporting `--pdg` CFG harvesting and custom `.scm` query packs.
pub fn extract_file_from_str_with_options(
    repo_id: &str,
    rel_path: &str,
    raw_source: &str,
    lang: LanguageId,
    digest: FileDigest,
    options: &ExtractOptions<'_>,
) -> Result<ExtractedFile, VgError> {
    let normalized_path = rel_path.replace('\\', "/");
    let lines: Vec<&str> = raw_source.lines().collect();
    let total_lines = (lines.len() as u32).max(1);

    // 0a. Jupyter (.ipynb) hybrid JSON + code-cell AST extraction
    if lang == LanguageId::Jupyter {
        return Ok(crate::structured::extract_jupyter_notebook(
            repo_id,
            &normalized_path,
            raw_source,
            digest,
            |cell_src, synth_path, cell_lang| {
                let d = FileDigest {
                    file_path: synth_path.to_string(),
                    sha256: String::new(),
                    size_bytes: cell_src.len() as u64,
                    language: cell_lang,
                    last_modified_ms: 0,
                };
                extract_file_from_str_with_options(repo_id, synth_path, cell_src, cell_lang, d, options)
            },
        ));
    }

    // 0b. Structured/regex domain extractors (COBOL/JCL, Markdown, Dockerfile, Perl, VB.NET, Apex, Razor, Blade, SLN, Robot, DM)
    if let Some(ef) = crate::structured::extract_structured_language(
        repo_id,
        &normalized_path,
        raw_source,
        lang,
        digest.clone(),
    ) {
        return Ok(ef);
    }

    // 0c. Vue / Svelte / Astro SFC `<script>` preprocessor (1:1 line numbers preserved)
    let mut sfc_buf: Option<String> = None;
    let mut parse_lang = lang;
    let mut parse_path: &str = &normalized_path;
    if lang == LanguageId::Vue || normalized_path.to_ascii_lowercase().ends_with(".vue") {
        if let Some((script_src, script_lang)) =
            crate::structured::preprocess_vue_sfc_with_lang(raw_source)
        {
            sfc_buf = Some(script_src);
            parse_lang = script_lang;
            parse_path = if script_lang == LanguageId::TypeScript {
                "sfc_script.ts"
            } else {
                "sfc_script.js"
            };
        } else {
            sfc_buf = preprocess_vue_sfc(raw_source);
            parse_lang = LanguageId::TypeScript;
            parse_path = "sfc_script.ts";
        }
    } else if lang == LanguageId::Svelte {
        if let Some((script_src, script_lang)) =
            crate::structured::preprocess_svelte_or_astro(raw_source, &normalized_path)
        {
            sfc_buf = Some(script_src);
            parse_lang = script_lang;
            parse_path = if script_lang == LanguageId::TypeScript {
                "sfc_script.ts"
            } else {
                "sfc_script.js"
            };
        }
    }

    let source = sfc_buf.as_deref().unwrap_or(raw_source);
    let bytes = source.as_bytes();

    let spec = compiled_spec(parse_lang, parse_path)?;

    let tree = THREAD_PARSER.with(|cell| -> Result<tree_sitter::Tree, VgError> {
        let (parser, _) = &mut *cell.borrow_mut();
        parser
            .set_language(&spec.ts_language)
            .map_err(|e| VgError::LanguageSetup {
                language: lang,
                reason: e.to_string(),
            })?;
        parser.parse(source, None).ok_or_else(|| VgError::ParseFailed {
            file_path: normalized_path.clone(),
            language: lang,
        })
    })?;

    let root = tree.root_node();

    let mut raw_defs: Vec<RawDef> = Vec::new();
    let mut raw_imports: Vec<(u32, String)> = Vec::new();
    let mut raw_calls: Vec<(usize, u32, String, Option<String>, RelationKind)> = Vec::new();

    // 1. Execute primary `.scm` query (custom override if compatible with file grammar, else built-in) + optional `.extra.scm`
    let ran_override = options
        .custom_queries
        .and_then(|cq| {
            cq.with_query(false, lang, parse_lang, parse_path, &spec.ts_language, |pq| {
                execute_query_captures(
                    pq,
                    root,
                    bytes,
                    parse_lang,
                    &mut raw_defs,
                    &mut raw_imports,
                    &mut raw_calls,
                );
            })
        })
        .is_some();
    if !ran_override {
        execute_query_captures(
            &spec.query,
            root,
            bytes,
            parse_lang,
            &mut raw_defs,
            &mut raw_imports,
            &mut raw_calls,
        );
    }
    if let Some(cq) = options.custom_queries {
        cq.with_query(true, lang, parse_lang, parse_path, &spec.ts_language, |eq| {
            execute_query_captures(
                eq,
                root,
                bytes,
                parse_lang,
                &mut raw_defs,
                &mut raw_imports,
                &mut raw_calls,
            );
        });
    }

    // 2. Deduplicate overlapping definitions on `(start_byte, name)` keeping highest-priority kind
    let mut dedup_map: FxHashMap<(usize, String), RawDef> = FxHashMap::default();
    for def in raw_defs {
        let key = (def.start_byte, def.name.clone());
        match dedup_map.get(&key) {
            Some(existing) if kind_priority(existing.kind) >= kind_priority(def.kind) => {}
            _ => {
                dedup_map.insert(key, def);
            }
        }
    }
    let mut defs: Vec<RawDef> = dedup_map.into_values().collect();
    defs.sort_by(|a, b| {
        a.start_byte
            .cmp(&b.start_byte)
            .then_with(|| b.end_byte.cmp(&a.end_byte))
    });

    // 3. Emit File root node + build scoped SymbolNodes & structural Defines/Contains edges
    let mut nodes: Vec<SymbolNode> = Vec::with_capacity(defs.len() + 2);
    let mut edges: Vec<RelationEdge> = Vec::with_capacity(defs.len() * 2);
    let mut raw_refs: Vec<UnresolvedRef> = Vec::with_capacity(raw_calls.len() + raw_imports.len());

    let file_id = SymbolNode::make_id(repo_id, &normalized_path, SymbolKind::File, &normalized_path);
    let file_name = Path::new(&normalized_path)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(&normalized_path)
        .to_string();

    let mut file_node = SymbolNode::new(
        repo_id,
        normalized_path.clone(),
        SymbolKind::File,
        lang,
        file_name,
        normalized_path.clone(),
        1,
        total_lines,
    );
    file_node.visibility = Some("public".to_string());
    file_node.is_exported = true;

    // File-scoped package/namespace prefix (Java `package com.foo;`, Kotlin `package ...`, Go `package ...`, PHP `namespace ...;`, C# `namespace ...;`)
    let mut file_package: Option<(String, String)> = None; // (node_id, pkg_name)
    let mut scope_stack: Vec<ActiveScope> = Vec::new();
    let mut callable_spans: Vec<ActiveScope> = Vec::new();
    let mut type_spans: Vec<ActiveScope> = Vec::new();
    let mut type_name_to_id: FxHashMap<String, (String, String)> = FxHashMap::default();
    let mut used_ids: FxHashSet<String> = FxHashSet::default();
    used_ids.insert(file_id.clone());

    for mut def in defs {
        while let Some(top) = scope_stack.last() {
            if def.start_byte >= top.end_byte {
                scope_stack.pop();
            } else {
                break;
            }
        }

        if matches!(
            def.kind,
            SymbolKind::Package | SymbolKind::Namespace | SymbolKind::Module
        ) && def.end_byte.saturating_sub(def.start_byte) < 120
            && !matches!(
                lang,
                LanguageId::Ruby | LanguageId::Rust | LanguageId::Elixir | LanguageId::Verilog
            )
        {
            // Header declaration like `package com.example.service;` or `namespace App\Http;`
            let pkg_qname = def.name.replace('\\', ".").replace("::", ".");
            let mut pkg_node = SymbolNode::new(
                repo_id,
                normalized_path.clone(),
                def.kind,
                lang,
                pkg_qname.rsplit('.').next().unwrap_or(&pkg_qname),
                pkg_qname.clone(),
                def.start_line,
                def.end_line,
            );
            pkg_node.is_exported = true;
            pkg_node.visibility = Some("public".to_string());
            if used_ids.insert(pkg_node.id.clone()) {
                edges.push(RelationEdge::new(
                    file_id.clone(),
                    pkg_node.id.clone(),
                    RelationKind::Defines,
                    1.0,
                ));
                file_package = Some((pkg_node.id.clone(), pkg_qname));
                nodes.push(pkg_node);
            }
            continue;
        }

        // Determine parent container (explicit impl/receiver owner_hint OR enclosing lexical type/module scope)
        let explicit_owner = def
            .owner_hint
            .as_ref()
            .and_then(|hint| {
                let clean_hint = clean_type_token(hint);
                type_name_to_id
                    .get(&clean_hint)
                    .cloned()
                    .or_else(|| Some((String::new(), clean_hint)))
            });

        let lexical_parent = scope_stack
            .iter()
            .rev()
            .find(|s| s.kind.is_type_container() || s.kind.is_scope_container())
            .cloned();

        if def.kind == SymbolKind::Function {
            if explicit_owner.is_some()
                || lexical_parent
                    .as_ref()
                    .is_some_and(|p| p.kind.is_type_container())
            {
                if def.name == "init"
                    || def.name == "__init__"
                    || (lang == LanguageId::Rust && def.name == "new")
                {
                    def.kind = SymbolKind::Constructor;
                } else {
                    def.kind = SymbolKind::Method;
                }
            }
        }

        let (parent_id, qualified_name) = if let Some((oid, oqname)) = explicit_owner {
            let pid = if oid.is_empty() {
                file_id.clone()
            } else {
                oid
            };
            (pid, format!("{oqname}.{}", def.name))
        } else if let Some(parent) = lexical_parent {
            (
                parent.id.clone(),
                format!("{}.{}", parent.qualified_name, def.name),
            )
        } else if let Some((ref pkg_id, ref pkg_qname)) = file_package {
            (pkg_id.clone(), format!("{pkg_qname}.{}", def.name))
        } else {
            (file_id.clone(), def.name.clone())
        };

        let mut sym = SymbolNode::new(
            repo_id,
            normalized_path.clone(),
            def.kind,
            lang,
            def.name.clone(),
            qualified_name.clone(),
            def.start_line,
            def.end_line,
        );

        // Disambiguate overloaded methods/constructors on the same qualified_name by start_line
        if !used_ids.insert(sym.id.clone()) {
            let overloaded_qname = format!("{qualified_name}#L{}", def.start_line);
            sym.id = SymbolNode::make_id(repo_id, &normalized_path, def.kind, &overloaded_qname);
            used_ids.insert(sym.id.clone());
        }

        sym.signature = extract_signature_line(&lines, def.start_line);
        sym.doc_comment = extract_leading_doc_comment(&lines, def.start_line, lang);
        let (vis, exported) = infer_visibility_and_export(
            sym.signature.as_deref().unwrap_or(""),
            &sym.name,
            lang,
        );
        sym.visibility = Some(vis.to_string());
        sym.is_exported = exported;

        // Emit structural containment edges
        edges.push(RelationEdge::new(
            file_id.clone(),
            sym.id.clone(),
            RelationKind::Defines,
            1.0,
        ));
        if parent_id != file_id {
            edges.push(RelationEdge::new(
                parent_id,
                sym.id.clone(),
                RelationKind::Contains,
                1.0,
            ));
        }

        let scope_entry = ActiveScope {
            id: sym.id.clone(),
            qualified_name: sym.qualified_name.clone(),
            kind: sym.kind,
            start_byte: def.start_byte,
            end_byte: def.end_byte,
        };

        if sym.kind.is_type_container() {
            type_name_to_id.insert(
                sym.name.clone(),
                (sym.id.clone(), sym.qualified_name.clone()),
            );
            type_spans.push(scope_entry.clone());
            scope_stack.push(scope_entry);
        } else if sym.kind.is_scope_container() {
            scope_stack.push(scope_entry);
        } else if sym.kind.is_callable() {
            callable_spans.push(scope_entry.clone());
            scope_stack.push(scope_entry);
        }

        nodes.push(sym);
    }

    // 4. Attach imports to File node metadata + emit UnresolvedRef(Imports)
    let mut unique_imports: Vec<String> = Vec::new();
    let mut seen_imports: FxHashSet<String> = FxHashSet::default();
    for (line, imp) in raw_imports {
        if seen_imports.insert(imp.clone()) {
            unique_imports.push(imp.clone());
            raw_refs.push(UnresolvedRef {
                from_symbol_id: file_id.clone(),
                target_name: imp,
                kind: RelationKind::Imports,
                line,
                qualifier: None,
                confidence: 0.95,
            });
        }
    }
    if !unique_imports.is_empty() {
        file_node
            .metadata
            .insert("imports".to_string(), unique_imports.join(","));
    }

    // 5. Attribute calls, instantiations, and field writes to innermost enclosing callable (or type/file)
    for (byte_pos, line, target_name, qualifier, rel_kind) in raw_calls {
        let caller_id = find_innermost_scope(&callable_spans, byte_pos)
            .or_else(|| find_innermost_scope(&type_spans, byte_pos))
            .unwrap_or_else(|| file_id.clone());

        raw_refs.push(UnresolvedRef {
            from_symbol_id: caller_id,
            target_name,
            kind: rel_kind,
            line,
            qualifier,
            confidence: if rel_kind == RelationKind::Instantiates {
                0.92
            } else {
                0.88
            },
        });
    }

    // 6. AST + header enrichment: Heritage (`Extends` / `Implements`), DI/Types (`TypeOf` / `Injects` / `Throws` / `Catches`), & HTTP `Route`s
    enrich_heritage_di_and_routes(
        repo_id,
        &normalized_path,
        lang,
        root,
        bytes,
        &lines,
        &file_id,
        &type_spans,
        &callable_spans,
        &mut nodes,
        &mut edges,
        &mut raw_refs,
        &mut used_ids,
    );

    if matches!(lang, LanguageId::Vue | LanguageId::Svelte) {
        let primary_scope = callable_spans
            .first()
            .or_else(|| type_spans.first())
            .map(|s| s.id.as_str())
            .unwrap_or(&file_id);
        crate::structured::enrich_vue_template(raw_source, &file_id, primary_scope, &mut raw_refs);
    }

    if lang == LanguageId::Hcl {
        enrich_hcl_terraform_blocks(raw_source, &file_id, &mut nodes, &mut raw_refs);
    }

    if lang == LanguageId::Groovy && root.has_error() {
        enrich_groovy_syntax_recovery(
            repo_id,
            &normalized_path,
            raw_source,
            &file_id,
            &mut nodes,
            &mut edges,
            &mut raw_refs,
            &mut used_ids,
        );
    }

    let pdg_cfgs: Vec<FunctionCfg> = if options.enable_pdg {
        crate::cfg::extract_function_cfgs(&normalized_path, lang, root, bytes)
    } else {
        Vec::new()
    };

    // Insert File node at index 0
    nodes.insert(0, file_node);

    // Explicitly drop `tree` right here so peak AST RAM never outlives single-file extraction (#17)
    drop(tree);

    Ok(ExtractedFile {
        digest,
        nodes,
        raw_refs,
        edges,
        pdg_cfgs,
    })
}

#[allow(clippy::too_many_arguments)]
fn execute_query_captures(
    query: &Query,
    root: Node,
    bytes: &[u8],
    lang: LanguageId,
    raw_defs: &mut Vec<RawDef>,
    raw_imports: &mut Vec<(u32, String)>,
    raw_calls: &mut Vec<(usize, u32, String, Option<String>, RelationKind)>,
) {
    let capture_names = query.capture_names();
    let is_cfg = is_config_language(lang);
    let mut config_def_count: usize = 0;
    THREAD_PARSER.with(|cell| {
        let (_, cursor) = &mut *cell.borrow_mut();
        let mut matches = cursor.matches(query, root, bytes);
        while let Some(m) = matches.next() {
            let mut def_node: Option<(SymbolKind, Node)> = None;
            let mut def_name: Option<String> = None;
            let mut import_src: Option<(u32, String)> = None;
            let mut call_node: Option<(RelationKind, Node)> = None;
            let mut call_name: Option<String> = None;

            for cap in m.captures {
                let cname = capture_names[cap.index as usize];
                if let Some(sk) = capture_to_symbol_kind(cname) {
                    def_node = Some((sk, cap.node));
                } else if cname == "name" {
                    if let Ok(txt) = cap.node.utf8_text(bytes) {
                        let cleaned = txt.trim().trim_matches(&['"', '\'', '`'][..]).to_string();
                        if !cleaned.is_empty() {
                            def_name = Some(cleaned);
                        }
                    }
                } else if cname == "import.source" {
                    if let Ok(txt) = cap.node.utf8_text(bytes) {
                        let line = cap.node.start_position().row as u32 + 1;
                        import_src = Some((line, clean_import_specifier(txt)));
                    }
                } else if cname == "call" {
                    call_node = Some((RelationKind::Calls, cap.node));
                } else if cname == "new" {
                    call_node = Some((RelationKind::Instantiates, cap.node));
                } else if cname == "write" {
                    call_node = Some((RelationKind::Writes, cap.node));
                } else if cname == "read" {
                    call_node = Some((RelationKind::Reads, cap.node));
                } else if matches!(cname, "call.name" | "new.name" | "write.name" | "read.name") {
                    if let Ok(txt) = cap.node.utf8_text(bytes) {
                        let t = txt.trim();
                        if !t.is_empty() {
                            call_name = Some(t.to_string());
                        }
                    }
                }
            }

            if let Some((mut kind, dnode)) = def_node {
                let resolved_name = def_name.or_else(|| {
                    if kind == SymbolKind::Constructor {
                        Some("init".to_string())
                    } else {
                        None
                    }
                });
                if let Some(mut name) = resolved_name {
                    if is_cfg {
                        if config_nesting_depth(dnode, lang) > MAX_CONFIG_DEPTH
                            || config_def_count >= MAX_CONFIG_SYMBOLS_PER_FILE
                        {
                            continue;
                        }
                        config_def_count += 1;
                    }
                    let mut owner_hint = find_enclosing_impl_or_receiver_owner(dnode, bytes, lang);
                    if matches!(kind, SymbolKind::Method | SymbolKind::Function)
                        && name.contains("::")
                    {
                        if let Some((prefix, short)) = name.rsplit_once("::") {
                            owner_hint = Some(prefix.trim().to_string());
                            name = short.trim().to_string();
                            kind = SymbolKind::Method;
                        }
                    }
                    if kind == SymbolKind::Method
                        && matches!(
                            name.as_str(),
                            "constructor" | "__init__" | "__construct" | "initialize"
                        )
                    {
                        kind = SymbolKind::Constructor;
                    }
                    raw_defs.push(RawDef {
                        start_byte: dnode.start_byte(),
                        end_byte: dnode.end_byte(),
                        start_line: dnode.start_position().row as u32 + 1,
                        end_line: (dnode.end_position().row as u32 + 1)
                            .max(dnode.start_position().row as u32 + 1),
                        kind,
                        name,
                        owner_hint,
                    });
                }
            }

            if let Some((line, spec_str)) = import_src {
                if !spec_str.is_empty() {
                    raw_imports.push((line, spec_str));
                }
            }

            if let (Some((rel_kind, cnode)), Some(cname)) = (call_node, call_name) {
                let line = cnode.start_position().row as u32 + 1;
                if lang == LanguageId::Ruby
                    && rel_kind == RelationKind::Calls
                    && matches!(
                        cname.as_str(),
                        "require" | "require_relative" | "include" | "extend" | "prepend"
                    )
                {
                    if let Some(arg) = extract_first_call_arg_text(cnode, bytes) {
                        if cname.starts_with("require") {
                            raw_imports.push((line, clean_import_specifier(&arg)));
                        } else {
                            raw_calls.push((
                                cnode.start_byte(),
                                line,
                                clean_type_token(&arg),
                                None,
                                RelationKind::Implements,
                            ));
                        }
                    }
                } else if rel_kind == RelationKind::Reads && is_non_read_member_access(cnode) {
                    // Skip call targets (`foo.bar()`), assignment LHS (`this.x = 1`), and imports
                } else if !is_noise_call_keyword(&cname) {
                    let qualifier = extract_call_qualifier(cnode, bytes, &cname);
                    raw_calls.push((cnode.start_byte(), line, cname, qualifier, rel_kind));
                }
            }
        }
    });
}

fn enrich_hcl_terraform_blocks(
    raw_source: &str,
    file_id: &str,
    nodes: &mut Vec<SymbolNode>,
    raw_refs: &mut Vec<UnresolvedRef>,
) {
    static TF_BLOCK_RE: OnceLock<Regex> = OnceLock::new();
    static TF_SRC_RE: OnceLock<Regex> = OnceLock::new();
    let block_re = TF_BLOCK_RE.get_or_init(|| {
        Regex::new(r#"^\s*(resource|data|module|variable|output)\s+"([^"]+)"(?:\s+"([^"]+)")?"#)
            .unwrap()
    });
    let src_re = TF_SRC_RE.get_or_init(|| Regex::new(r#"^\s*source\s*=\s*"([^"]+)""#).unwrap());

    for (idx, line) in raw_source.lines().enumerate() {
        let ln = idx as u32 + 1;
        if let Some(caps) = block_re.captures(line) {
            let label = if let Some(m3) = caps.get(3) {
                format!("{}.{}.{}", &caps[1], &caps[2], m3.as_str())
            } else {
                format!("{}.{}", &caps[1], &caps[2])
            };
            if let Some(n) = nodes.iter_mut().find(|n| n.start_line == ln && n.kind == SymbolKind::Module) {
                n.name = label.clone();
                n.qualified_name = label;
            }
        } else if let Some(caps) = src_re.captures(line) {
            raw_refs.push(UnresolvedRef {
                from_symbol_id: file_id.to_string(),
                target_name: caps[1].to_string(),
                kind: RelationKind::Imports,
                line: ln,
                qualifier: Some("terraform-module".to_string()),
                confidence: 0.94,
            });
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn enrich_groovy_syntax_recovery(
    repo_id: &str,
    rel_path: &str,
    raw_source: &str,
    file_id: &str,
    nodes: &mut Vec<SymbolNode>,
    edges: &mut Vec<RelationEdge>,
    raw_refs: &mut Vec<UnresolvedRef>,
    used_ids: &mut FxHashSet<String>,
) {
    static GRV_IMPORT_RE: OnceLock<Regex> = OnceLock::new();
    static GRV_TYPE_RE: OnceLock<Regex> = OnceLock::new();
    static GRV_DEF_RE: OnceLock<Regex> = OnceLock::new();

    let import_re = GRV_IMPORT_RE
        .get_or_init(|| Regex::new(r"^\s*import\s+(?:static\s+)?([A-Za-z0-9_.*]+)").unwrap());
    let type_re = GRV_TYPE_RE.get_or_init(|| {
        Regex::new(r"^\s*(?:public|protected|private|abstract|final|static|\s)*\b(class|interface|trait|enum)\s+([A-Za-z_][A-Za-z0-9_]*)").unwrap()
    });
    let def_re = GRV_DEF_RE.get_or_init(|| {
        Regex::new(r"(?:public|protected|private|static|final|synchronized|\s)*\b(?:def|void|String|int|long|boolean|double|Object|List|Map)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(").unwrap()
    });

    let mut current_type: Option<(String, String, i32)> = None;
    let mut brace_depth: i32 = 0;

    for (idx, line) in raw_source.lines().enumerate() {
        let ln = idx as u32 + 1;
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with("//") || trimmed.starts_with("/*") {
            continue;
        }

        if let Some(caps) = import_re.captures(line) {
            let spec = caps[1].to_string();
            if !raw_refs.iter().any(|r| r.kind == RelationKind::Imports && r.target_name == spec) {
                raw_refs.push(UnresolvedRef {
                    from_symbol_id: file_id.to_string(),
                    target_name: spec,
                    kind: RelationKind::Imports,
                    line: ln,
                    qualifier: None,
                    confidence: 0.9,
                });
            }
        }

        if let Some(caps) = type_re.captures(line) {
            let kind = match &caps[1] {
                "interface" => SymbolKind::Interface,
                "trait" => SymbolKind::Trait,
                "enum" => SymbolKind::Enum,
                _ => SymbolKind::Class,
            };
            let name = caps[2].to_string();
            let sym_id = if let Some(existing) = nodes.iter().find(|n| n.name == name && n.kind == kind) {
                existing.id.clone()
            } else {
                let mut sym = SymbolNode::new(
                    repo_id,
                    rel_path.to_string(),
                    kind,
                    LanguageId::Groovy,
                    name.clone(),
                    name.clone(),
                    ln,
                    ln,
                );
                sym.is_exported = true;
                sym.visibility = Some("public".to_string());
                let sid = sym.id.clone();
                if used_ids.insert(sid.clone()) {
                    edges.push(RelationEdge::new(
                        file_id.to_string(),
                        sid.clone(),
                        RelationKind::Defines,
                        1.0,
                    ));
                    nodes.push(sym);
                }
                sid
            };
            current_type = Some((sym_id, name, brace_depth));
        }

        for caps in def_re.captures_iter(line) {
            let name = caps[1].to_string();
            if is_noise_call_keyword(&name) {
                continue;
            }
            let (parent_id, qname, kind) = if let Some((ref tid, ref tname, _)) = current_type {
                (tid.clone(), format!("{tname}.{name}"), SymbolKind::Method)
            } else {
                (file_id.to_string(), name.clone(), SymbolKind::Function)
            };
            if !nodes.iter().any(|n| n.qualified_name == qname && n.kind == kind) {
                let mut sym = SymbolNode::new(
                    repo_id,
                    rel_path.to_string(),
                    kind,
                    LanguageId::Groovy,
                    name,
                    qname,
                    ln,
                    ln,
                );
                sym.is_exported = true;
                sym.visibility = Some("public".to_string());
                let sid = sym.id.clone();
                if used_ids.insert(sid.clone()) {
                    edges.push(RelationEdge::new(
                        file_id.to_string(),
                        sid.clone(),
                        RelationKind::Defines,
                        1.0,
                    ));
                    if parent_id != file_id {
                        edges.push(RelationEdge::new(
                            parent_id,
                            sid.clone(),
                            RelationKind::Contains,
                            1.0,
                        ));
                    }
                    nodes.push(sym);
                }
            }
        }

        brace_depth += line.matches('{').count() as i32;
        brace_depth -= line.matches('}').count() as i32;
        if let Some((_, _, type_depth)) = current_type {
            if brace_depth <= type_depth {
                current_type = None;
            }
        }
    }
}

fn find_innermost_scope(spans: &[ActiveScope], byte_pos: usize) -> Option<String> {
    spans
        .iter()
        .filter(|s| s.start_byte <= byte_pos && byte_pos <= s.end_byte)
        .min_by_key(|s| s.end_byte.saturating_sub(s.start_byte))
        .map(|s| s.id.clone())
}

fn clean_import_specifier(raw: &str) -> String {
    let trimmed = raw
        .trim()
        .trim_start_matches("import ")
        .trim_start_matches("static ")
        .trim_start_matches("use ")
        .trim_end_matches(';')
        .trim();
    trimmed
        .trim_matches(&['"', '\'', '`', '<', '>'][..])
        .trim()
        .to_string()
}

fn clean_type_token(raw: &str) -> String {
    let base = raw
        .trim()
        .trim_start_matches('&')
        .trim_start_matches("mut ")
        .trim_start_matches('*')
        .trim_end_matches(&['?', '!', '*', '&'][..]);
    let without_generics = base.split('<').next().unwrap_or(base).split('[').next().unwrap_or(base);
    without_generics
        .rsplit(&[':', '.', '\\'][..])
        .next()
        .unwrap_or(without_generics)
        .trim()
        .to_string()
}

fn is_noise_call_keyword(name: &str) -> bool {
    matches!(
        name,
        "if"
            | "for"
            | "while"
            | "switch"
            | "catch"
            | "return"
            | "sizeof"
            | "typeof"
            | "alignof"
            | "delete"
            | "super"
            | "this"
            | "self"
            | "_"
    )
}

fn find_enclosing_impl_or_receiver_owner(
    node: Node,
    bytes: &[u8],
    lang: LanguageId,
) -> Option<String> {
    match lang {
        LanguageId::Rust => {
            let mut cur = node.parent();
            while let Some(p) = cur {
                if p.kind() == "impl_item" {
                    if let Some(ty) = p.child_by_field_name("type") {
                        if let Ok(txt) = ty.utf8_text(bytes) {
                            return Some(clean_type_token(txt));
                        }
                    }
                }
                cur = p.parent();
            }
            None
        }
        LanguageId::Go => {
            if node.kind() == "method_declaration" {
                if let Some(recv) = node.child_by_field_name("receiver") {
                    if let Ok(txt) = recv.utf8_text(bytes) {
                        // `(s *UserService)` -> `UserService`
                        let inner = txt.trim_matches(&['(', ')'][..]).trim();
                        if let Some(ty_tok) = inner.split_whitespace().last() {
                            let cleaned = clean_type_token(ty_tok);
                            if !cleaned.is_empty() {
                                return Some(cleaned);
                            }
                        }
                    }
                }
            }
            None
        }
        _ => None,
    }
}

fn extract_first_call_arg_text(call_node: Node, bytes: &[u8]) -> Option<String> {
    let args = call_node
        .child_by_field_name("arguments")
        .or_else(|| {
            let mut cursor = call_node.walk();
            let found = call_node
                .children(&mut cursor)
                .find(|c| c.kind().contains("argument"));
            found
        })?;
    let mut cursor = args.walk();
    for child in args.named_children(&mut cursor) {
        if let Ok(txt) = child.utf8_text(bytes) {
            let t = txt.trim();
            if !t.is_empty() {
                return Some(t.to_string());
            }
        }
    }
    None
}

fn is_non_read_member_access(cnode: Node) -> bool {
    let Some(parent) = cnode.parent() else {
        return false;
    };
    let pk = parent.kind();
    // Direct call target (`obj.method()` -> member_expression / attribute / field_expression / selector_expression)
    if matches!(
        pk,
        "call_expression" | "call" | "invocation_expression" | "method_invocation"
    ) {
        if parent
            .child_by_field_name("function")
            .is_some_and(|f| f.id() == cnode.id())
        {
            return true;
        }
    }
    // Assignment LHS (`this.x = 1`, `self.x += 1`, Go `s.x = 1`)
    if matches!(
        pk,
        "assignment_expression"
            | "assignment"
            | "augmented_assignment_expression"
            | "augmented_assignment"
            | "compound_assignment_expr"
    ) {
        if parent
            .child_by_field_name("left")
            .is_some_and(|l| l.id() == cnode.id())
        {
            return true;
        }
    }
    if pk == "expression_list" {
        if let Some(gp) = parent.parent() {
            if gp.kind() == "assignment_statement"
                && gp
                    .child_by_field_name("left")
                    .is_some_and(|l| l.id() == parent.id())
            {
                return true;
            }
        }
    }
    // Imports / packages / namespaces
    let mut cur = Some(parent);
    let mut hops = 0;
    while let Some(anc) = cur {
        if hops > 4 {
            break;
        }
        if matches!(
            anc.kind(),
            "import_declaration"
                | "import_statement"
                | "import_from_statement"
                | "using_directive"
                | "package_declaration"
                | "scoped_identifier"
                | "use_declaration"
        ) {
            return true;
        }
        cur = anc.parent();
        hops += 1;
    }
    false
}

fn extract_call_qualifier(call_node: Node, bytes: &[u8], callee_name: &str) -> Option<String> {
    // Check receiver/object fields on calls, field accesses, and member expressions
    for field in ["object", "value", "operand", "expression"] {
        if let Some(obj) = call_node.child_by_field_name(field) {
            if let Ok(txt) = obj.utf8_text(bytes) {
                let q = clean_qualifier_text(txt);
                if !q.is_empty() && q != callee_name {
                    return Some(q);
                }
            }
        }
    }
    if let Some(func) = call_node
        .child_by_field_name("function")
        .or_else(|| call_node.child_by_field_name("receiver"))
    {
        if let Ok(txt) = func.utf8_text(bytes) {
            if let Some((prefix, _)) = txt
                .rsplit_once('.')
                .or_else(|| txt.rsplit_once("::"))
                .or_else(|| txt.rsplit_once("->"))
            {
                let q = clean_qualifier_text(prefix);
                if !q.is_empty() && q != callee_name {
                    return Some(q);
                }
            }
        }
    }
    None
}

fn clean_qualifier_text(raw: &str) -> String {
    let trimmed = raw
        .trim()
        .trim_start_matches("this.")
        .trim_start_matches("self.")
        .trim_start_matches("$this->")
        .trim_start_matches('@')
        .trim_start_matches('$')
        .trim_end_matches('?');
    if trimmed.contains('(') || trimmed.len() > 64 {
        return String::new();
    }
    trimmed
        .rsplit(&['.', ':', '/'][..])
        .next()
        .unwrap_or(trimmed)
        .trim()
        .to_string()
}

fn extract_signature_line(lines: &[&str], start_line: u32) -> Option<String> {
    let start_idx = start_line.saturating_sub(1) as usize;
    let mut idx = start_idx;
    let max_idx = (start_idx + 12).min(lines.len());
    let mut paren_depth: i32 = 0;

    // Skip leading annotations/decorators/attributes (e.g. Java `@GetMapping` inside `method_declaration`)
    while idx < max_idx {
        let t = lines[idx].trim();
        if t.is_empty() || t.starts_with("//") || t.starts_with('*') || t.starts_with("/*") {
            idx += 1;
            continue;
        }
        if paren_depth > 0 {
            paren_depth += t.matches('(').count() as i32;
            paren_depth -= t.matches(')').count() as i32;
            idx += 1;
            continue;
        }
        if t.starts_with('@') || t.starts_with("#[") || (t.starts_with('[') && t.ends_with(']')) {
            paren_depth += t.matches('(').count() as i32;
            paren_depth -= t.matches(')').count() as i32;
            idx += 1;
            continue;
        }
        break;
    }

    let first = lines.get(idx).or_else(|| lines.get(start_idx))?.trim();
    if first.is_empty() {
        return None;
    }
    let sig = first
        .trim_end_matches('{')
        .trim_end_matches(':')
        .trim();
    if sig.len() > 220 {
        let mut end = 220;
        while !sig.is_char_boundary(end) {
            end -= 1;
        }
        Some(format!("{}...", &sig[..end]))
    } else {
        Some(sig.to_string())
    }
}

fn extract_leading_doc_comment(lines: &[&str], start_line: u32, lang: LanguageId) -> Option<String> {
    if start_line <= 1 {
        return None;
    }
    let mut idx = (start_line - 2) as isize;
    let mut collected: Vec<String> = Vec::new();
    let mut in_block = false;

    while idx >= 0 && collected.len() < 8 {
        let trimmed = lines[idx as usize].trim();
        if trimmed.is_empty() {
            break;
        }
        // Skip annotations / decorators / attributes right above a declaration
        if !in_block
            && (trimmed.starts_with('@')
                || trimmed.starts_with("#[")
                || (lang == LanguageId::CSharp && trimmed.starts_with('[')))
        {
            idx -= 1;
            continue;
        }
        if trimmed.ends_with("*/") {
            in_block = true;
            let cleaned = trimmed
                .trim_start_matches("/**")
                .trim_start_matches("/*")
                .trim_end_matches("*/")
                .trim_start_matches('*')
                .trim();
            if !cleaned.is_empty() {
                collected.push(cleaned.to_string());
            }
            if trimmed.starts_with("/*") {
                break;
            }
            idx -= 1;
            continue;
        }
        if in_block {
            let cleaned = trimmed
                .trim_start_matches("/**")
                .trim_start_matches("/*")
                .trim_start_matches('*')
                .trim();
            if !cleaned.is_empty() {
                collected.push(cleaned.to_string());
            }
            if trimmed.starts_with("/*") {
                break;
            }
            idx -= 1;
            continue;
        }
        if trimmed.starts_with("///") || trimmed.starts_with("//!") || trimmed.starts_with("//") {
            let cleaned = trimmed
                .trim_start_matches("///")
                .trim_start_matches("//!")
                .trim_start_matches("//")
                .trim();
            if !cleaned.is_empty() {
                collected.push(cleaned.to_string());
            }
            idx -= 1;
            continue;
        }
        if matches!(lang, LanguageId::Python | LanguageId::Ruby) && trimmed.starts_with('#') {
            let cleaned = trimmed.trim_start_matches('#').trim();
            if !cleaned.is_empty() {
                collected.push(cleaned.to_string());
            }
            idx -= 1;
            continue;
        }
        break;
    }

    if collected.is_empty() {
        // Python docstring inside function/class body (`def foo(): \n """Doc..."""`)
        if lang == LanguageId::Python {
            if let Some(next_line) = lines.get(start_line as usize) {
                let t = next_line.trim();
                if t.starts_with("\"\"\"") || t.starts_with("'''") {
                    let cleaned = t.trim_matches('"').trim_matches('\'').trim();
                    if !cleaned.is_empty() {
                        return Some(cleaned.to_string());
                    }
                }
            }
        }
        None
    } else {
        collected.reverse();
        Some(collected.join(" "))
    }
}

fn infer_visibility_and_export<'a>(
    sig: &'a str,
    name: &str,
    lang: LanguageId,
) -> (&'static str, bool) {
    match lang {
        LanguageId::Rust => {
            if sig.contains("pub(crate)") || sig.contains("pub(super)") {
                ("internal", false)
            } else if sig.starts_with("pub ") || sig.contains(" pub ") {
                ("public", true)
            } else {
                ("private", false)
            }
        }
        LanguageId::Go => {
            let exported = name.chars().next().is_some_and(|c| c.is_ascii_uppercase());
            if exported {
                ("public", true)
            } else {
                ("package", false)
            }
        }
        LanguageId::Python => {
            if name.starts_with("__") && !name.ends_with("__") {
                ("private", false)
            } else if name.starts_with('_') {
                ("protected", false)
            } else {
                ("public", true)
            }
        }
        LanguageId::TypeScript | LanguageId::JavaScript => {
            if sig.contains("private ") || name.starts_with('#') {
                ("private", false)
            } else if sig.contains("protected ") {
                ("protected", false)
            } else if sig.starts_with("export ") || !sig.starts_with("function ") && !sig.starts_with("const ") {
                ("public", sig.starts_with("export ") || !sig.starts_with("let "))
            } else {
                ("module", false)
            }
        }
        _ => {
            if sig.contains("private ") {
                ("private", false)
            } else if sig.contains("protected ") {
                ("protected", false)
            } else if sig.contains("internal ") {
                ("internal", false)
            } else if sig.contains("public ")
                || matches!(lang, LanguageId::C | LanguageId::Cpp | LanguageId::Ruby | LanguageId::Kotlin | LanguageId::Swift)
            {
                ("public", !sig.starts_with("static ") || lang != LanguageId::C)
            } else {
                ("package", false)
            }
        }
    }
}

struct EnrichmentRegexes {
    extends_re: Regex,
    implements_re: Regex,
    rust_impl_for_re: Regex,
    spring_route_re: Regex,
    spring_method_re: Regex,
    spring_path_val_re: Regex,
    first_quoted_re: Regex,
    type_decl_re: Regex,
    express_route_re: Regex,
    axum_chain_route_re: Regex,
    c_mount_route_re: Regex,
    php_attr_route_re: Regex,
    php_require_re: Regex,
    decorator_route_re: Regex,
    aspnet_route_re: Regex,
    rust_attr_route_re: Regex,
    di_field_re: Regex,
    throws_re: Regex,
}

fn enrichment_regexes() -> &'static EnrichmentRegexes {
    static RE: OnceLock<EnrichmentRegexes> = OnceLock::new();
    RE.get_or_init(|| EnrichmentRegexes {
        extends_re: Regex::new(
            r"(?:class|interface|trait)\s+[A-Za-z0-9_<>]+\s+(?:extends|<)\s+([A-Za-z0-9_.:\\]+)",
        )
        .expect("valid regex"),
        implements_re: Regex::new(r"\bimplements\s+([A-Za-z0-9_.,\s<>\\]+)").expect("valid regex"),
        rust_impl_for_re: Regex::new(
            r"\bimpl(?:\s*<[^>]*>)?\s+([A-Za-z0-9_:]+)\s+for\s+([A-Za-z0-9_:]+)",
        )
        .expect("valid regex"),
        spring_route_re: Regex::new(
            r#"@(Get|Post|Put|Delete|Patch|Request)Mapping\b"#,
        )
        .expect("valid regex"),
        spring_method_re: Regex::new(
            r"\bRequestMethod\.(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)\b",
        )
        .expect("valid regex"),
        spring_path_val_re: Regex::new(
            r#"\b(?:value|path)\s*=\s*(?:\{\s*)?["']([^"']*)["']"#,
        )
        .expect("valid regex"),
        first_quoted_re: Regex::new(r#"["']([^"']*)["']"#).expect("valid regex"),
        type_decl_re: Regex::new(r"\b(?:class|interface|record|enum)\s+[A-Za-z_]")
            .expect("valid regex"),
        express_route_re: Regex::new(
            r#"\b(?:app|router|server|r|route|Route|dsl|mux)\s*(?:\.|::)\s*(get|post|put|delete|patch|Get|Post|Put|Delete|Patch|GET|POST|PUT|DELETE|PATCH|HandleFunc|MapGet|MapPost|MapDelete|MapPut)\s*\(\s*["'`]([^"'`]+)["'`]"#,
        )
        .expect("valid regex"),
        axum_chain_route_re: Regex::new(
            r#"\.route\s*\(\s*["']([^"']+)["']\s*,\s*(?:["']?(GET|POST|PUT|DELETE|PATCH|get|post|put|delete|patch)["']?)(?:\s*\(\s*([A-Za-z0-9_]+)\s*\)|\s*,\s*["']?([A-Za-z0-9_]+)["']?)?"#,
        )
        .expect("valid regex"),
        c_mount_route_re: Regex::new(
            r#"\b(?:mount|register_route|http_route)\s*\(\s*["'](GET|POST|PUT|DELETE|PATCH)["']\s*,\s*["']([^"']+)["'](?:\s*,\s*([A-Za-z0-9_]+))?"#,
        )
        .expect("valid regex"),
        php_attr_route_re: Regex::new(
            r#"#\[Route\s*\(\s*['"]([^'"]+)['"](?:[^]]*methods:\s*\[\s*['"]([A-Za-z]+)['"])?"#,
        )
        .expect("valid regex"),
        php_require_re: Regex::new(
            r#"\b(?:require|require_once|include|include_once)\b[^;'"]*['"]([^'"]+\.php)['"]"#,
        )
        .expect("valid regex"),
        decorator_route_re: Regex::new(
            r#"@(?:app|router|bp|api|Controller)?\.?(get|post|put|delete|patch|route|Get|Post|Put|Delete|Patch|Controller)\s*\(\s*["']([^"']+)["']"#,
        )
        .expect("valid regex"),
        aspnet_route_re: Regex::new(
            r#"\[(HttpGet|HttpPost|HttpPut|HttpDelete|HttpPatch|Route)\s*(?:\(\s*["']([^"']*)["']\s*\))?\]"#,
        )
        .expect("valid regex"),
        rust_attr_route_re: Regex::new(
            r#"#\[(get|post|put|delete|patch|route)\s*\(\s*["']([^"']+)["']"#,
        )
        .expect("valid regex"),
        di_field_re: Regex::new(
            r"(?:private|protected|public|readonly|final|val|var)\s+(?:final\s+|readonly\s+)?([A-Z][A-Za-z0-9_]*(?:Repository|Service|Client|Gateway|Manager|Store|Provider|Adapter))\b",
        )
        .expect("valid regex"),
        throws_re: Regex::new(r"\bthrows\s+([A-Za-z0-9_,\s]+)").expect("valid regex"),
    })
}

#[allow(clippy::too_many_arguments)]
fn enrich_heritage_di_and_routes(
    repo_id: &str,
    normalized_path: &str,
    lang: LanguageId,
    root: Node,
    bytes: &[u8],
    lines: &[&str],
    file_id: &str,
    type_spans: &[ActiveScope],
    callable_spans: &[ActiveScope],
    nodes: &mut Vec<SymbolNode>,
    edges: &mut Vec<RelationEdge>,
    raw_refs: &mut Vec<UnresolvedRef>,
    used_ids: &mut FxHashSet<String>,
) {
    let re = enrichment_regexes();
    let mut seen_sig_refs: FxHashSet<(String, String, RelationKind)> = FxHashSet::default();

    // Walk AST for:
    // - Python `class Sub(Base):`, C#/Kotlin/Swift/C++ `: BaseType`, and `catch`/`except` clauses
    // - Java `method_reference` (`Foo::bar`, `OrderDto::new`)
    // - Callable signatures (`ParameterType` & `Returns` edges to custom types)
    let mut stack = vec![root];
    while let Some(node) = stack.pop() {
        let nk = node.kind();
        if lang == LanguageId::Java && nk == "method_reference" {
            let line = node.start_position().row as u32 + 1;
            if let Ok(txt) = node.utf8_text(bytes) {
                if let Some((lhs, rhs_raw)) = txt.split_once("::") {
                    let caller_id = find_innermost_scope(callable_spans, node.start_byte())
                        .or_else(|| find_innermost_scope(type_spans, node.start_byte()))
                        .unwrap_or_else(|| file_id.to_string());
                    let rhs = rhs_raw
                        .rsplit('>')
                        .next()
                        .unwrap_or(rhs_raw)
                        .trim();
                    let qual_clean = clean_type_token(lhs);
                    let qualifier = if qual_clean.is_empty()
                        || matches!(qual_clean.as_str(), "this" | "super")
                    {
                        None
                    } else {
                        Some(qual_clean.clone())
                    };
                    if rhs == "new" {
                        if let Some(target) = qualifier {
                            raw_refs.push(UnresolvedRef {
                                from_symbol_id: caller_id,
                                target_name: target,
                                kind: RelationKind::Instantiates,
                                line,
                                qualifier: None,
                                confidence: 0.94,
                            });
                        }
                    } else if !rhs.is_empty() && !is_noise_call_keyword(rhs) {
                        raw_refs.push(UnresolvedRef {
                            from_symbol_id: caller_id,
                            target_name: rhs.to_string(),
                            kind: RelationKind::Calls,
                            line,
                            qualifier,
                            confidence: 0.92,
                        });
                    }
                }
            }
        } else if matches!(
            nk,
            "method_declaration"
                | "constructor_declaration"
                | "function_declaration"
                | "method_definition"
                | "method_signature"
                | "abstract_method_signature"
                | "function_item"
                | "function_signature_item"
                | "function_definition"
        ) {
            extract_callable_type_refs(
                node,
                lang,
                bytes,
                callable_spans,
                raw_refs,
                &mut seen_sig_refs,
            );
        }

        if lang == LanguageId::Python && nk == "class_definition" {
            if let Some(superclasses) = node.child_by_field_name("superclasses") {
                let line = node.start_position().row as u32 + 1;
                if let Some(owner_id) = find_innermost_scope(type_spans, node.start_byte()) {
                    let mut cur = superclasses.walk();
                    for arg in superclasses.named_children(&mut cur) {
                        if let Ok(txt) = arg.utf8_text(bytes) {
                            let base = clean_type_token(txt);
                            if !base.is_empty() && base != "object" {
                                raw_refs.push(UnresolvedRef {
                                    from_symbol_id: owner_id.clone(),
                                    target_name: base,
                                    kind: RelationKind::Extends,
                                    line,
                                    qualifier: None,
                                    confidence: 0.95,
                                });
                            }
                        }
                    }
                }
            }
        } else if matches!(
            nk,
            "base_list" | "base_class_clause" | "delegation_specifiers" | "inheritance_specifier"
        ) {
            let line = node.start_position().row as u32 + 1;
            if let Some(owner_id) = find_innermost_scope(type_spans, node.start_byte()) {
                if let Ok(txt) = node.utf8_text(bytes) {
                    let body = txt.trim_start_matches(':').trim();
                    for part in body.split(',') {
                        let base_tok = part
                            .split('(')
                            .next()
                            .unwrap_or(part)
                            .split_whitespace()
                            .last()
                            .unwrap_or("");
                        let clean = clean_type_token(base_tok);
                        if !clean.is_empty()
                            && !matches!(clean.as_str(), "public" | "private" | "protected" | "virtual")
                        {
                            let kind = if clean.starts_with('I')
                                && clean.chars().nth(1).is_some_and(|c| c.is_ascii_uppercase())
                            {
                                RelationKind::Implements
                            } else {
                                RelationKind::Extends
                            };
                            raw_refs.push(UnresolvedRef {
                                from_symbol_id: owner_id.clone(),
                                target_name: clean,
                                kind,
                                line,
                                qualifier: None,
                                confidence: 0.92,
                            });
                        }
                    }
                }
            }
        } else if matches!(nk, "catch_clause" | "except_clause" | "rescue") {
            let line = node.start_position().row as u32 + 1;
            if let Some(caller_id) = find_innermost_scope(callable_spans, node.start_byte()) {
                if let Ok(txt) = node.utf8_text(bytes) {
                    let header = txt.lines().next().unwrap_or("");
                    for token in header.split(|c: char| !c.is_alphanumeric() && c != '_') {
                        if token.ends_with("Exception") || token.ends_with("Error") {
                            raw_refs.push(UnresolvedRef {
                                from_symbol_id: caller_id.clone(),
                                target_name: token.to_string(),
                                kind: RelationKind::Catches,
                                line,
                                qualifier: None,
                                confidence: 0.9,
                            });
                        }
                    }
                }
            }
        }

        let mut cursor = node.walk();
        for child in node.named_children(&mut cursor) {
            stack.push(child);
        }
    }

    // Annotate type nodes with framework/ORM metadata (`springLayer`, `db_model`)
    annotate_type_metadata(lang, lines, nodes);

    // Line-level pass for Spring/Express/FastAPI/ASP.NET/Axum routes, Java/TS/PHP `extends`/`implements`, Rust `impl Trait for Type`, and DI injections
    let mut class_route_prefix = String::new();
    let mut pending_route: Option<(String, String, u32)> = None;
    let mut pending_di_annotation = false;

    for (idx, raw_line) in lines.iter().enumerate() {
        let line_no = (idx + 1) as u32;
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with("//") || trimmed.starts_with('*') {
            continue;
        }

        // Heritage: `extends X` / `implements A, B` / `impl Trait for Struct`
        if let Some(caps) = re.rust_impl_for_re.captures(trimmed) {
            let trait_name = clean_type_token(caps.get(1).map_or("", |m| m.as_str()));
            let struct_name = clean_type_token(caps.get(2).map_or("", |m| m.as_str()));
            if let Some(owner) = type_spans
                .iter()
                .find(|t| t.qualified_name.ends_with(&struct_name))
            {
                if !trait_name.is_empty() {
                    raw_refs.push(UnresolvedRef {
                        from_symbol_id: owner.id.clone(),
                        target_name: trait_name,
                        kind: RelationKind::Implements,
                        line: line_no,
                        qualifier: None,
                        confidence: 0.98,
                    });
                }
            }
        } else {
            if let Some(caps) = re.extends_re.captures(trimmed) {
                let sup = clean_type_token(caps.get(1).map_or("", |m| m.as_str()));
                if !sup.is_empty() {
                    if let Some(owner) = type_spans.iter().find(|t| {
                        let start_l = line_of_scope(nodes, &t.id);
                        start_l.abs_diff(line_no) <= 2
                    }) {
                        raw_refs.push(UnresolvedRef {
                            from_symbol_id: owner.id.clone(),
                            target_name: sup,
                            kind: RelationKind::Extends,
                            line: line_no,
                            qualifier: None,
                            confidence: 0.96,
                        });
                    }
                }
            }
            if let Some(caps) = re.implements_re.captures(trimmed) {
                if let Some(owner) = type_spans.iter().find(|t| {
                    let start_l = line_of_scope(nodes, &t.id);
                    start_l.abs_diff(line_no) <= 2
                }) {
                    for iface in caps.get(1).map_or("", |m| m.as_str()).split(',') {
                        let clean = clean_type_token(iface);
                        if !clean.is_empty() {
                            raw_refs.push(UnresolvedRef {
                                from_symbol_id: owner.id.clone(),
                                target_name: clean,
                                kind: RelationKind::Implements,
                                line: line_no,
                                qualifier: None,
                                confidence: 0.96,
                            });
                        }
                    }
                }
            }
        }

        // DI annotations & service/repository field/constructor injection
        if trimmed.contains("@Autowired")
            || trimmed.contains("@Inject")
            || trimmed.contains("#[inject")
        {
            pending_di_annotation = true;
        }
        if let Some(caps) = re.di_field_re.captures(trimmed) {
            let dep_type = caps.get(1).map_or("", |m| m.as_str()).to_string();
            if let Some(owner) = type_spans.iter().find(|t| {
                nodes.iter().any(|n| {
                    n.id == t.id && n.start_line <= line_no && line_no <= n.end_line
                })
            }) {
                raw_refs.push(UnresolvedRef {
                    from_symbol_id: owner.id.clone(),
                    target_name: dep_type.clone(),
                    kind: RelationKind::Injects,
                    line: line_no,
                    qualifier: None,
                    confidence: if pending_di_annotation { 0.98 } else { 0.90 },
                });
                raw_refs.push(UnresolvedRef {
                    from_symbol_id: owner.id.clone(),
                    target_name: dep_type,
                    kind: RelationKind::TypeOf,
                    line: line_no,
                    qualifier: None,
                    confidence: 0.95,
                });
            }
            pending_di_annotation = false;
        }

        // Java `throws FooException`
        if let Some(caps) = re.throws_re.captures(trimmed) {
            if let Some(callable) = nodes
                .iter()
                .find(|n| n.kind.is_callable() && n.start_line.abs_diff(line_no) <= 1)
            {
                for exc in caps.get(1).map_or("", |m| m.as_str()).split(',') {
                    let clean = clean_type_token(exc);
                    if !clean.is_empty() && clean != "{" {
                        raw_refs.push(UnresolvedRef {
                            from_symbol_id: callable.id.clone(),
                            target_name: clean,
                            kind: RelationKind::Throws,
                            line: line_no,
                            qualifier: None,
                            confidence: 0.95,
                        });
                    }
                }
            }
        }

        // PHP `require_once __DIR__ . '/FraudScanner.php'`
        if lang == LanguageId::Php {
            if let Some(caps) = re.php_require_re.captures(trimmed) {
                let req_path = caps
                    .get(1)
                    .map_or("", |m| m.as_str())
                    .trim_start_matches('/')
                    .to_string();
                if !req_path.is_empty() {
                    raw_refs.push(UnresolvedRef {
                        from_symbol_id: file_id.to_string(),
                        target_name: req_path,
                        kind: RelationKind::Imports,
                        line: line_no,
                        qualifier: None,
                        confidence: 0.96,
                    });
                }
            }
        }

        // HTTP Route detection (Spring, NestJS/FastAPI/Flask decorators, ASP.NET attributes, PHP 8 #[Route], Rust attributes/Axum, C mount, Express/Gin/Laravel/Sinatra/Vapor calls)
        if let Some(caps) = re.php_attr_route_re.captures(trimmed) {
            let rpath = caps.get(1).map_or("/", |m| m.as_str()).to_string();
            let verb = caps
                .get(2)
                .map_or("ANY", |m| m.as_str())
                .to_ascii_uppercase();
            pending_route = Some((verb, join_route_paths(&class_route_prefix, &rpath), line_no));
        } else if let Some(caps) = re.axum_chain_route_re.captures(trimmed) {
            let rpath = caps.get(1).map_or("/", |m| m.as_str()).to_string();
            let verb = caps
                .get(2)
                .map_or("GET", |m| m.as_str())
                .to_ascii_uppercase();
            let named_handler = caps
                .get(3)
                .or_else(|| caps.get(4))
                .map(|m| m.as_str().to_string());
            let handler_id = named_handler
                .and_then(|hn| {
                    nodes
                        .iter()
                        .find(|n| n.name == hn && n.kind.is_callable())
                        .map(|n| n.id.clone())
                })
                .or_else(|| {
                    nodes
                        .iter()
                        .filter(|n| {
                            n.kind.is_callable() && n.start_line <= line_no && line_no <= n.end_line
                        })
                        .min_by_key(|n| n.end_line.saturating_sub(n.start_line))
                        .map(|n| n.id.clone())
                })
                .unwrap_or_else(|| file_id.to_string());
            emit_route_node(
                repo_id,
                normalized_path,
                lang,
                &verb,
                &rpath,
                line_no,
                &handler_id,
                file_id,
                nodes,
                edges,
                used_ids,
            );
        } else if let Some(caps) = re.c_mount_route_re.captures(trimmed) {
            let verb = caps
                .get(1)
                .map_or("POST", |m| m.as_str())
                .to_ascii_uppercase();
            let rpath = caps.get(2).map_or("/", |m| m.as_str()).to_string();
            let named_handler = caps.get(3).map(|m| m.as_str().to_string());
            let handler_id = named_handler
                .and_then(|hn| {
                    nodes
                        .iter()
                        .find(|n| n.name == hn && n.kind.is_callable())
                        .map(|n| n.id.clone())
                })
                .or_else(|| {
                    nodes
                        .iter()
                        .filter(|n| {
                            n.kind.is_callable() && n.start_line <= line_no && line_no <= n.end_line
                        })
                        .min_by_key(|n| n.end_line.saturating_sub(n.start_line))
                        .map(|n| n.id.clone())
                })
                .unwrap_or_else(|| file_id.to_string());
            emit_route_node(
                repo_id,
                normalized_path,
                lang,
                &verb,
                &rpath,
                line_no,
                &handler_id,
                file_id,
                nodes,
                edges,
                used_ids,
            );
        } else if let Some(caps) = re.spring_route_re.captures(trimmed) {
            let kind_str = caps.get(1).map_or("Request", |m| m.as_str());
            // Join multi-line annotation arguments (`@RequestMapping(\n value = "...",\n method = RequestMethod.POST\n)`)
            let mut joined_ann = trimmed.to_string();
            let mut ann_end_idx = idx;
            let mut paren_depth: i32 =
                trimmed.matches('(').count() as i32 - trimmed.matches(')').count() as i32;
            while paren_depth > 0 && ann_end_idx + 1 < lines.len() && ann_end_idx < idx + 6 {
                ann_end_idx += 1;
                let cont = lines[ann_end_idx].trim();
                joined_ann.push(' ');
                joined_ann.push_str(cont);
                paren_depth += cont.matches('(').count() as i32 - cont.matches(')').count() as i32;
            }

            let sub_path = re
                .spring_path_val_re
                .captures(&joined_ann)
                .and_then(|c| c.get(1))
                .or_else(|| {
                    joined_ann
                        .find('(')
                        .and_then(|pos| re.first_quoted_re.captures(&joined_ann[pos..]))
                        .and_then(|c| c.get(1))
                })
                .map_or("", |m| m.as_str());

            // Scan forward past blank lines, comments, and sibling annotations (e.g. `@RequiredArgsConstructor`, `@Slf4j`)
            // to detect whether this `@RequestMapping` annotates a class/interface/record/enum prefix.
            let is_class_prefix =
                is_followed_by_type_declaration(lines, ann_end_idx + 1, &re.type_decl_re);

            if kind_str == "Request" && is_class_prefix {
                class_route_prefix = sub_path.trim_end_matches('/').to_string();
            } else {
                let verb = if kind_str == "Request" {
                    re.spring_method_re
                        .captures(&joined_ann)
                        .and_then(|c| c.get(1))
                        .map_or_else(|| "ANY".to_string(), |m| m.as_str().to_ascii_uppercase())
                } else {
                    kind_str.to_ascii_uppercase()
                };
                let full_route = join_route_paths(&class_route_prefix, sub_path);
                pending_route = Some((verb, full_route, line_no));
            }
        } else if let Some(caps) = re.decorator_route_re.captures(trimmed) {
            let verb_raw = caps.get(1).map_or("GET", |m| m.as_str());
            let sub_path = caps.get(2).map_or("/", |m| m.as_str());
            if verb_raw.eq_ignore_ascii_case("controller") {
                class_route_prefix = sub_path.trim_end_matches('/').to_string();
            } else {
                let verb = if verb_raw.eq_ignore_ascii_case("route") {
                    "ANY".to_string()
                } else {
                    verb_raw.to_ascii_uppercase()
                };
                pending_route = Some((verb, join_route_paths(&class_route_prefix, sub_path), line_no));
            }
        } else if let Some(caps) = re.aspnet_route_re.captures(trimmed) {
            let attr = caps.get(1).map_or("Route", |m| m.as_str());
            let sub_path = caps.get(2).map_or("", |m| m.as_str());
            if attr == "Route" {
                class_route_prefix = sub_path.trim_end_matches('/').to_string();
            } else {
                let verb = attr.trim_start_matches("Http").to_ascii_uppercase();
                pending_route = Some((verb, join_route_paths(&class_route_prefix, sub_path), line_no));
            }
        } else if let Some(caps) = re.rust_attr_route_re.captures(trimmed) {
            let verb = caps.get(1).map_or("GET", |m| m.as_str()).to_ascii_uppercase();
            let rpath = caps.get(2).map_or("/", |m| m.as_str()).to_string();
            pending_route = Some((verb, rpath, line_no));
        } else if let Some(caps) = re.express_route_re.captures(trimmed) {
            let raw_verb = caps.get(1).map_or("GET", |m| m.as_str());
            let verb = match raw_verb {
                "HandleFunc" => "ANY".to_string(),
                "MapGet" => "GET".to_string(),
                "MapPost" => "POST".to_string(),
                other => other.to_ascii_uppercase(),
            };
            let rpath = caps.get(2).map_or("/", |m| m.as_str()).to_string();
            let handler_id = nodes
                .iter()
                .filter(|n| n.kind.is_callable() && n.start_line <= line_no && line_no <= n.end_line)
                .min_by_key(|n| n.end_line.saturating_sub(n.start_line))
                .map(|n| n.id.clone())
                .unwrap_or_else(|| file_id.to_string());
            emit_route_node(
                repo_id,
                normalized_path,
                lang,
                &verb,
                &rpath,
                line_no,
                &handler_id,
                file_id,
                nodes,
                edges,
                used_ids,
            );
        }

        // Bind `pending_route` to the annotated handler method/function on the current or immediately following lines.
        // Also handles Java/TS/C# cases where other annotations (`@Operation`, `@PreAuthorize`) precede `@GetMapping`
        // so the Tree-sitter callable's `start_line` is earlier than `rline`.
        if let Some((ref verb, ref rpath, rline)) = pending_route {
            if line_no > rline + 15 {
                pending_route = None;
            } else {
                let matched_idx = nodes
                    .iter()
                    .position(|n| n.kind.is_callable() && n.start_line == line_no)
                    .or_else(|| {
                        nodes.iter().position(|n| {
                            n.kind.is_callable()
                                && n.start_line <= rline
                                && rline <= n.end_line
                                && rline.saturating_sub(n.start_line) <= 15
                                && !n.metadata.contains_key("route_path")
                                && !has_opening_brace_between(lines, n.start_line, rline)
                        })
                    });
                if let Some(m_idx) = matched_idx {
                    let handler = &mut nodes[m_idx];
                    handler
                        .metadata
                        .insert("http_method".to_string(), verb.clone());
                    handler
                        .metadata
                        .insert("route_path".to_string(), rpath.clone());
                    let handler_id = handler.id.clone();
                    let v = verb.clone();
                    let rp = rpath.clone();
                    pending_route = None;
                    emit_route_node(
                        repo_id,
                        normalized_path,
                        lang,
                        &v,
                        &rp,
                        rline,
                        &handler_id,
                        file_id,
                        nodes,
                        edges,
                        used_ids,
                    );
                }
            }
        }
    }
}

fn is_followed_by_type_declaration(lines: &[&str], start_idx: usize, type_decl_re: &Regex) -> bool {
    let limit = (start_idx + 12).min(lines.len());
    let mut paren_depth: i32 = 0;
    for raw in &lines[start_idx..limit] {
        let t = raw.trim();
        if t.is_empty() || t.starts_with("//") || t.starts_with("/*") || t.starts_with('*') {
            continue;
        }
        if paren_depth > 0 {
            paren_depth += t.matches('(').count() as i32 - t.matches(')').count() as i32;
            continue;
        }
        if t.starts_with('@') || t.starts_with("#[") || (t.starts_with('[') && t.ends_with(']')) {
            paren_depth += t.matches('(').count() as i32 - t.matches(')').count() as i32;
            continue;
        }
        return type_decl_re.is_match(t);
    }
    false
}

fn has_opening_brace_between(lines: &[&str], start_line: u32, end_line: u32) -> bool {
    if end_line <= start_line {
        return false;
    }
    let from = start_line.saturating_sub(1) as usize;
    let to = end_line.saturating_sub(1).min(lines.len() as u32) as usize;
    lines[from..to].iter().any(|l| {
        let t = l.trim();
        !t.starts_with('@') && !t.starts_with("//") && t.contains('{')
    })
}

fn extract_callable_type_refs(
    node: Node,
    lang: LanguageId,
    bytes: &[u8],
    callable_spans: &[ActiveScope],
    raw_refs: &mut Vec<UnresolvedRef>,
    seen: &mut FxHashSet<(String, String, RelationKind)>,
) {
    let Some(caller_id) = find_innermost_scope(callable_spans, node.start_byte()) else {
        return;
    };
    let line = node.start_position().row as u32 + 1;

    // 1. Return type (`RelationKind::Returns`)
    let ret_node = match lang {
        LanguageId::Java => node.child_by_field_name("type"),
        LanguageId::CSharp => node
            .child_by_field_name("returns")
            .or_else(|| node.child_by_field_name("type")),
        LanguageId::Go => node.child_by_field_name("result"),
        _ => node.child_by_field_name("return_type"),
    };
    if let Some(rn) = ret_node {
        if let Ok(txt) = rn.utf8_text(bytes) {
            for ty in extract_custom_type_names(txt) {
                if seen.insert((caller_id.clone(), ty.clone(), RelationKind::Returns)) {
                    raw_refs.push(UnresolvedRef {
                        from_symbol_id: caller_id.clone(),
                        target_name: ty,
                        kind: RelationKind::Returns,
                        line,
                        qualifier: None,
                        confidence: 0.90,
                    });
                }
            }
        }
    }

    // 2. Parameter types (`RelationKind::ParameterType`)
    if let Some(params) = node.child_by_field_name("parameters") {
        let mut pcur = params.walk();
        for param in params.named_children(&mut pcur) {
            let param_type_node = param
                .child_by_field_name("type")
                .or_else(|| {
                    let mut c = param.walk();
                    let found = param
                        .named_children(&mut c)
                        .find(|ch| ch.kind() == "type_annotation");
                    found
                });
            if let Some(pt) = param_type_node {
                if let Ok(txt) = pt.utf8_text(bytes) {
                    for ty in extract_custom_type_names(txt) {
                        if seen.insert((
                            caller_id.clone(),
                            ty.clone(),
                            RelationKind::ParameterType,
                        )) {
                            raw_refs.push(UnresolvedRef {
                                from_symbol_id: caller_id.clone(),
                                target_name: ty,
                                kind: RelationKind::ParameterType,
                                line,
                                qualifier: None,
                                confidence: 0.90,
                            });
                        }
                    }
                }
            }
        }
    }
}

fn extract_custom_type_names(type_expr: &str) -> Vec<String> {
    let mut out = Vec::new();
    for tok in type_expr.split(|c: char| !c.is_alphanumeric() && c != '_') {
        if tok.len() < 2 {
            continue;
        }
        let first = tok.chars().next().unwrap_or('a');
        if !first.is_ascii_uppercase() {
            continue;
        }
        // Skip ALL_CAPS constants or 1-2 char generic params like `T`, `ID`, `DTO`? Allow 3+ or mixed case
        if tok.len() <= 2 && tok.chars().all(|c| c.is_ascii_uppercase()) {
            continue;
        }
        if is_builtin_or_wrapper_type(tok) {
            continue;
        }
        if !out.iter().any(|existing| existing == tok) {
            out.push(tok.to_string());
        }
    }
    out
}

fn is_builtin_or_wrapper_type(name: &str) -> bool {
    matches!(
        name,
        "String"
            | "Object"
            | "Void"
            | "Boolean"
            | "Byte"
            | "Short"
            | "Integer"
            | "Long"
            | "Float"
            | "Double"
            | "Character"
            | "Number"
            | "CharSequence"
            | "Comparable"
            | "Serializable"
            | "Throwable"
            | "Exception"
            | "RuntimeException"
            | "Error"
            | "Class"
            | "List"
            | "ArrayList"
            | "LinkedList"
            | "Set"
            | "HashSet"
            | "LinkedHashSet"
            | "TreeSet"
            | "Map"
            | "HashMap"
            | "LinkedHashMap"
            | "TreeMap"
            | "ConcurrentHashMap"
            | "Collection"
            | "Collections"
            | "Iterable"
            | "Iterator"
            | "Stream"
            | "Optional"
            | "CompletableFuture"
            | "Future"
            | "Callable"
            | "Runnable"
            | "Consumer"
            | "Supplier"
            | "Function"
            | "Predicate"
            | "BiFunction"
            | "ResponseEntity"
            | "HttpEntity"
            | "HttpHeaders"
            | "HttpStatus"
            | "Page"
            | "Pageable"
            | "Slice"
            | "Sort"
            | "Flux"
            | "Mono"
            | "Publisher"
            | "MultipartFile"
            | "HttpServletRequest"
            | "HttpServletResponse"
            | "Principal"
            | "Authentication"
            | "Model"
            | "ModelMap"
            | "BindingResult"
            | "UUID"
            | "Date"
            | "Instant"
            | "LocalDate"
            | "LocalTime"
            | "LocalDateTime"
            | "OffsetDateTime"
            | "ZonedDateTime"
            | "Duration"
            | "Period"
            | "BigDecimal"
            | "BigInteger"
            | "Path"
            | "PathBuf"
            | "File"
            | "URI"
            | "URL"
            | "InputStream"
            | "OutputStream"
            | "ByteBuffer"
            | "Promise"
            | "Array"
            | "ReadonlyArray"
            | "Record"
            | "Partial"
            | "Required"
            | "Readonly"
            | "Pick"
            | "Omit"
            | "Exclude"
            | "Extract"
            | "NonNullable"
            | "ReturnType"
            | "Unknown"
            | "Any"
            | "Never"
            | "Option"
            | "Result"
            | "Vec"
            | "Box"
            | "Arc"
            | "Rc"
            | "Cow"
            | "Mutex"
            | "RwLock"
            | "BTreeMap"
            | "BTreeSet"
            | "Self"
            | "Context"
            | "Task"
            | "ValueTask"
            | "IEnumerable"
            | "IList"
            | "ICollection"
            | "IDictionary"
            | "IActionResult"
            | "ActionResult"
            | "CancellationToken"
            | "Dict"
            | "Tuple"
            | "Union"
            | "Sequence"
            | "Mapping"
    )
}

fn annotate_type_metadata(lang: LanguageId, lines: &[&str], nodes: &mut [SymbolNode]) {
    for node in nodes.iter_mut() {
        if !node.kind.is_type_container() {
            continue;
        }
        // Inspect lines immediately above AND at the start of the type declaration (Java puts annotations inside `class_declaration`).
        let from = node.start_line.saturating_sub(7) as usize;
        let to = ((node.start_line + 10).min(node.end_line) as usize).min(lines.len());
        if from >= to {
            continue;
        }
        let mut header_buf = String::new();
        for (i, line) in lines[from..to].iter().enumerate() {
            let line_no = (from + i + 1) as u32;
            let trimmed = line.trim();
            header_buf.push_str(trimmed);
            header_buf.push('\n');
            // Stop after the type declaration's opening `{`
            if line_no >= node.start_line && trimmed.contains('{') && !trimmed.starts_with('@') {
                break;
            }
        }

        let mut is_db_model = false;
        let mut spring_layer: Option<&'static str> = None;

        if matches!(lang, LanguageId::Java | LanguageId::Kotlin | LanguageId::Groovy) {
            if header_buf.contains("@RestController")
                || header_buf.contains("@Controller")
                || header_buf.contains("@ControllerAdvice")
                || header_buf.contains("@RestControllerAdvice")
                || header_buf.contains("@GraphQlController")
            {
                spring_layer = Some("CONTROLLER");
            } else if header_buf.contains("@Service") {
                spring_layer = Some("SERVICE");
            } else if header_buf.contains("@Repository")
                || header_buf.contains("JpaRepository")
                || header_buf.contains("CrudRepository")
                || header_buf.contains("PagingAndSortingRepository")
                || header_buf.contains("Neo4jRepository")
                || header_buf.contains("MongoRepository")
                || header_buf.contains("ReactiveCrudRepository")
            {
                spring_layer = Some("REPOSITORY");
            } else if header_buf.contains("@Configuration")
                || header_buf.contains("@SpringBootApplication")
            {
                spring_layer = Some("CONFIG");
            } else if header_buf.contains("@Component") {
                spring_layer = Some("COMPONENT");
            }

            if header_buf.contains("@Entity")
                || header_buf.contains("@Table")
                || header_buf.contains("@Document")
                || header_buf.contains("@Embeddable")
                || header_buf.contains("@MappedSuperclass")
                || header_buf.contains("@Node")
            {
                is_db_model = true;
                if spring_layer.is_none() {
                    spring_layer = Some("ENTITY");
                }
            }
        } else {
            // Non-JVM ORM / DB model markers (TypeORM/Prisma/Django/SQLAlchemy/Diesel/GORM)
            if header_buf.contains("@Entity(")
                || header_buf.contains("@Table(")
                || header_buf.contains("@Schema(")
                || header_buf.contains("models.Model")
                || header_buf.contains("BaseModel")
                || header_buf.contains("Queryable")
                || header_buf.contains("DeriveEntityModel")
                || header_buf.contains("gorm.Model")
            {
                is_db_model = true;
            }
        }

        if let Some(layer) = spring_layer {
            node.metadata
                .insert("springLayer".to_string(), layer.to_string());
        }
        if is_db_model {
            node.metadata
                .insert("db_model".to_string(), "true".to_string());
        }
    }
}

fn line_of_scope(nodes: &[SymbolNode], id: &str) -> u32 {
    nodes
        .iter()
        .find(|n| n.id == id)
        .map_or(0, |n| n.start_line)
}

fn join_route_paths(prefix: &str, sub: &str) -> String {
    let p = prefix.trim().trim_end_matches('/');
    let s = sub.trim();
    if p.is_empty() && s.is_empty() {
        "/".to_string()
    } else if p.is_empty() {
        if s.starts_with('/') {
            s.to_string()
        } else {
            format!("/{s}")
        }
    } else if s.is_empty() {
        if p.starts_with('/') {
            p.to_string()
        } else {
            format!("/{p}")
        }
    } else {
        let p_norm = if p.starts_with('/') {
            p.to_string()
        } else {
            format!("/{p}")
        };
        let s_norm = s.trim_start_matches('/');
        format!("{p_norm}/{s_norm}")
    }
}

#[allow(clippy::too_many_arguments)]
fn emit_route_node(
    repo_id: &str,
    normalized_path: &str,
    lang: LanguageId,
    verb: &str,
    route_path: &str,
    line_no: u32,
    handler_id: &str,
    file_id: &str,
    nodes: &mut Vec<SymbolNode>,
    edges: &mut Vec<RelationEdge>,
    used_ids: &mut FxHashSet<String>,
) {
    let route_qname = format!("{verb} {route_path}");
    let mut route_node = SymbolNode::new(
        repo_id,
        normalized_path.to_string(),
        SymbolKind::Route,
        lang,
        route_qname.clone(),
        route_qname,
        line_no,
        line_no,
    );
    route_node.is_exported = true;
    route_node.visibility = Some("public".to_string());
    route_node
        .metadata
        .insert("http_method".to_string(), verb.to_string());
    route_node
        .metadata
        .insert("route_path".to_string(), route_path.to_string());

    if used_ids.insert(route_node.id.clone()) {
        let rid = route_node.id.clone();
        nodes.push(route_node);
        edges.push(RelationEdge::new(
            file_id.to_string(),
            rid.clone(),
            RelationKind::Defines,
            1.0,
        ));
        // Emit `handler --HandlesRoute--> Route` AND `Route --Calls--> handler`?
        // Canonical contract (`neo4j-schema.md` & `#11`): `Method --HandlesRoute--> Route`!
        edges.push(
            RelationEdge::new(
                handler_id.to_string(),
                rid,
                RelationKind::HandlesRoute,
                1.0,
            )
            .with_site(Some(line_no), Some(format!("{verb} {route_path}"))),
        );
    }
}
