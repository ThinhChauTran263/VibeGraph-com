//! Hybrid & structured extractors for languages without standalone Tree-sitter crates or
//! multi-language document containers (Vue SFC, Svelte/Astro, Jupyter .ipynb, COBOL/JCL,
//! Markdown, Dockerfile, Perl, VB.NET, Apex, Razor, Blade, SLN/MSBuild, Robot, DreamMaker).

use regex::Regex;
use rustc_hash::{FxHashMap, FxHashSet};
use serde_json::Value;
use std::sync::OnceLock;
use vg_core::{
    ExtractedFile, FileDigest, LanguageId, RelationEdge, RelationKind, SymbolKind, SymbolNode,
    UnresolvedRef,
};

struct Builder<'a> {
    repo_id: &'a str,
    rel_path: String,
    lang: LanguageId,
    file_id: String,
    file_node: SymbolNode,
    nodes: Vec<SymbolNode>,
    raw_refs: Vec<UnresolvedRef>,
    edges: Vec<RelationEdge>,
    used_ids: FxHashMap<String, usize>,
}

impl<'a> Builder<'a> {
    fn new(repo_id: &'a str, rel_path: &str, lang: LanguageId, total_lines: u32) -> Self {
        let normalized = rel_path.replace('\\', "/");
        let file_name = normalized
            .rsplit('/')
            .next()
            .unwrap_or(&normalized)
            .to_string();
        let mut file_node = SymbolNode::new(
            repo_id,
            &normalized,
            SymbolKind::File,
            lang,
            file_name,
            &normalized,
            1,
            total_lines.max(1),
        );
        file_node.is_exported = true;
        let file_id = file_node.id.clone();
        Self {
            repo_id,
            rel_path: normalized,
            lang,
            file_id,
            file_node,
            nodes: Vec::new(),
            raw_refs: Vec::new(),
            edges: Vec::new(),
            used_ids: FxHashMap::default(),
        }
    }

    fn alloc_id(&mut self, kind: SymbolKind, qualified_name: &str) -> String {
        let base = SymbolNode::make_id(self.repo_id, &self.rel_path, kind, qualified_name);
        let c = self.used_ids.entry(base.clone()).or_insert(0);
        *c += 1;
        if *c == 1 {
            base
        } else {
            format!("{base}#{c}")
        }
    }

    fn add_symbol(
        &mut self,
        parent_id: Option<&str>,
        kind: SymbolKind,
        name: &str,
        qualified_name: &str,
        start_line: u32,
        end_line: u32,
        sig: Option<&str>,
    ) -> String {
        let mut node = SymbolNode::new(
            self.repo_id,
            &self.rel_path,
            kind,
            self.lang,
            name.to_string(),
            qualified_name.to_string(),
            start_line.max(1),
            end_line.max(start_line.max(1)),
        );
        node.id = self.alloc_id(kind, qualified_name);
        node.signature = sig.map(|s| s.to_string());
        node.is_exported = true;
        let id = node.id.clone();
        self.nodes.push(node);

        let container = parent_id.unwrap_or(&self.file_id).to_string();
        self.edges
            .push(RelationEdge::new(container, id.clone(), RelationKind::Contains, 1.0));
        id
    }

    fn add_ref(
        &mut self,
        from_id: &str,
        target: &str,
        kind: RelationKind,
        line: u32,
        qualifier: Option<&str>,
        confidence: f32,
    ) {
        let t = target.trim();
        if t.is_empty() {
            return;
        }
        self.raw_refs.push(UnresolvedRef {
            from_symbol_id: from_id.to_string(),
            target_name: t.to_string(),
            kind,
            line: line.max(1),
            qualifier: qualifier.map(|q| q.to_string()),
            confidence,
        });
    }

    fn finish(mut self, digest: FileDigest) -> ExtractedFile {
        self.nodes.insert(0, self.file_node);
        ExtractedFile {
            digest,
            nodes: self.nodes,
            raw_refs: self.raw_refs,
            edges: self.edges,
            pdg_cfgs: vec![],
        }
    }
}

/// Preprocess `<script>` / `<script setup>` inside `.vue` files while keeping line numbers 1:1.
/// Returns `(masked_script_source, detected_script_lang)` (`TypeScript` or `JavaScript`).
pub fn preprocess_vue_sfc_with_lang(source: &str) -> Option<(String, LanguageId)> {
    static SCRIPT_RE: OnceLock<Regex> = OnceLock::new();
    let re = SCRIPT_RE.get_or_init(|| {
        Regex::new(r"(?is)<script(\s[^>]*)?>(.*?)</script[^>]*>").expect("vue script regex")
    });
    let mut masked: Vec<u8> = source
        .bytes()
        .map(|b| if b == b'\n' || b == b'\r' { b } else { b' ' })
        .collect();
    let mut found = false;
    let mut detected_lang = LanguageId::JavaScript;
    for caps in re.captures_iter(source) {
        if let Some(attrs) = caps.get(1) {
            let a = attrs.as_str().to_ascii_lowercase();
            if a.contains("ts") || a.contains("typescript") {
                detected_lang = LanguageId::TypeScript;
            }
        }
        if let Some(body) = caps.get(2) {
            found = true;
            masked[body.start()..body.end()].copy_from_slice(body.as_str().as_bytes());
        }
    }
    if found {
        String::from_utf8(masked).ok().map(|s| (s, detected_lang))
    } else {
        None
    }
}

/// Extract template component references (`<UserCard>`, `<user-card>`) and `emit('ev')` calls from `.vue`.
pub fn enrich_vue_template(
    raw_source: &str,
    file_id: &str,
    primary_scope_id: &str,
    raw_refs: &mut Vec<UnresolvedRef>,
) {
    static TPL_TAG_RE: OnceLock<Regex> = OnceLock::new();
    static KEBAB_TAG_RE: OnceLock<Regex> = OnceLock::new();
    static EMIT_RE: OnceLock<Regex> = OnceLock::new();
    let tpl_re = TPL_TAG_RE.get_or_init(|| Regex::new(r"<([A-Z][A-Za-z0-9]+)\b").unwrap());
    let kebab_re =
        KEBAB_TAG_RE.get_or_init(|| Regex::new(r"<([a-z][a-z0-9]*(?:-[a-z0-9]+)+)\b").unwrap());
    let emit_re =
        EMIT_RE.get_or_init(|| Regex::new(r#"\$?emit\(\s*['"]([^'"]+)['"]"#).unwrap());

    let mut seen = FxHashSet::default();
    for (idx, line) in raw_source.lines().enumerate() {
        let ln = idx as u32 + 1;
        for cap in tpl_re.captures_iter(line) {
            let comp = cap[1].to_string();
            if seen.insert((comp.clone(), ln)) {
                raw_refs.push(UnresolvedRef {
                    from_symbol_id: file_id.to_string(),
                    target_name: comp,
                    kind: RelationKind::Instantiates,
                    line: ln,
                    qualifier: Some("vue-template".to_string()),
                    confidence: 0.85,
                });
            }
        }
        for cap in kebab_re.captures_iter(line) {
            let tag = &cap[1];
            if matches!(
                tag,
                "router-view"
                    | "router-link"
                    | "transition"
                    | "transition-group"
                    | "keep-alive"
                    | "teleport"
                    | "suspense"
                    | "component"
            ) {
                continue;
            }
            let pascal: String = tag
                .split('-')
                .filter(|p| !p.is_empty())
                .map(|p| {
                    let mut ch = p.chars();
                    match ch.next() {
                        Some(f) => f.to_ascii_uppercase().to_string() + ch.as_str(),
                        None => String::new(),
                    }
                })
                .collect();
            if !pascal.is_empty() && seen.insert((pascal.clone(), ln)) {
                raw_refs.push(UnresolvedRef {
                    from_symbol_id: file_id.to_string(),
                    target_name: pascal,
                    kind: RelationKind::Instantiates,
                    line: ln,
                    qualifier: Some("vue-template".to_string()),
                    confidence: 0.82,
                });
            }
        }
        for cap in emit_re.captures_iter(line) {
            raw_refs.push(UnresolvedRef {
                from_symbol_id: primary_scope_id.to_string(),
                target_name: format!("emit:{}", &cap[1]),
                kind: RelationKind::Calls,
                line: ln,
                qualifier: Some("vue-emit".to_string()),
                confidence: 0.80,
            });
        }
    }
}

/// Extract `<script>` (Svelte) or `---` frontmatter (Astro) preserving line offsets.
pub fn preprocess_svelte_or_astro(source: &str, rel_path: &str) -> Option<(String, LanguageId)> {
    if rel_path.to_ascii_lowercase().ends_with(".astro") {
        let mut lines: Vec<String> = Vec::new();
        let mut in_fm = false;
        let mut found = false;
        for (i, line) in source.lines().enumerate() {
            if line.trim() == "---" {
                if i == 0 || !in_fm && !found {
                    in_fm = true;
                    lines.push(String::new());
                    continue;
                } else if in_fm {
                    in_fm = false;
                    lines.push(String::new());
                    continue;
                }
            }
            if in_fm {
                found = true;
                lines.push(line.to_string());
            } else {
                lines.push(String::new());
            }
        }
        if found {
            return Some((lines.join("\n"), LanguageId::TypeScript));
        }
    }
    preprocess_vue_sfc_with_lang(source)
}

/// Extract a Jupyter notebook (`.ipynb`), delegating code cells to Python/Julia/R/etc. AST
/// and mapping line coordinates accurately back to cell positions in the notebook.
pub fn extract_jupyter_notebook(
    repo_id: &str,
    rel_path: &str,
    raw_source: &str,
    digest: FileDigest,
    parse_cell_source: impl Fn(&str, &str, LanguageId) -> Result<ExtractedFile, vg_core::VgError>,
) -> ExtractedFile {
    let total_lines = raw_source.lines().count().max(1) as u32;
    let Ok(val) = serde_json::from_str::<Value>(raw_source) else {
        return Builder::new(repo_id, rel_path, LanguageId::Jupyter, total_lines).finish(digest);
    };

    let kernel_lang = val
        .pointer("/metadata/kernelspec/language")
        .or_else(|| val.pointer("/metadata/language_info/name"))
        .and_then(|v| v.as_str())
        .map(LanguageId::from_name)
        .filter(|l| *l != LanguageId::Unknown)
        .unwrap_or(LanguageId::Python);

    let cells = val
        .get("cells")
        .and_then(|c| c.as_array())
        .cloned()
        .unwrap_or_default();

    // Locate approximate line offsets for each `"cell_type"` occurrence in the raw JSON
    let cell_lines: Vec<u32> = raw_source
        .lines()
        .enumerate()
        .filter(|(_, l)| l.contains("\"cell_type\""))
        .map(|(idx, _)| idx as u32 + 1)
        .collect();

    let mut b = Builder::new(repo_id, rel_path, LanguageId::Jupyter, total_lines);
    b.file_node
        .metadata
        .insert("kernel_language".to_string(), kernel_lang.as_str().to_string());
    b.file_node
        .metadata
        .insert("cell_count".to_string(), cells.len().to_string());

    let mut combined_code = String::new();
    let mut line_map: Vec<u32> = Vec::new(); // 1-based combined line index -> 1-based JSON line

    for (idx, cell) in cells.iter().enumerate() {
        let cell_type = cell
            .get("cell_type")
            .and_then(|v| v.as_str())
            .unwrap_or("code");
        let base_json_line = cell_lines.get(idx).copied().unwrap_or(idx as u32 + 1);
        let text = match cell.get("source") {
            Some(Value::Array(arr)) => arr
                .iter()
                .filter_map(|v| v.as_str())
                .collect::<String>(),
            Some(Value::String(s)) => s.clone(),
            _ => String::new(),
        };

        if cell_type == "markdown" {
            for (offset, line) in text.lines().enumerate() {
                let t = line.trim();
                if let Some(heading) = t.strip_prefix('#') {
                    let clean = heading.trim_start_matches('#').trim();
                    if !clean.is_empty() {
                        let ln = base_json_line + offset as u32;
                        let qname = format!("cell_{idx}::{}", clean);
                        b.add_symbol(None, SymbolKind::Module, clean, &qname, ln, ln, Some(t));
                    }
                }
            }
            continue;
        }

        if cell_type != "code" || text.trim().is_empty() {
            continue;
        }

        for (offset, line) in text.lines().enumerate() {
            let trimmed = line.trim_start();
            // Mask IPython line/cell magics and shell escapes so Tree-sitter parses cleanly
            if trimmed.starts_with('%') || trimmed.starts_with('!') {
                combined_code.push_str("# ");
                combined_code.push_str(trimmed);
            } else {
                combined_code.push_str(line);
            }
            combined_code.push('\n');
            line_map.push(base_json_line + offset as u32);
        }
    }

    if !combined_code.trim().is_empty() {
        let synth_ext = match kernel_lang {
            LanguageId::Julia => "cell.jl",
            LanguageId::R => "cell.r",
            LanguageId::Scala => "cell.scala",
            LanguageId::Rust => "cell.rs",
            LanguageId::JavaScript => "cell.js",
            LanguageId::TypeScript => "cell.ts",
            LanguageId::Bash => "cell.sh",
            _ => "cell.py",
        };
        if let Ok(inner) = parse_cell_source(&combined_code, synth_ext, kernel_lang) {
            let map_line = |l: u32| -> u32 {
                let idx = l.saturating_sub(1) as usize;
                line_map.get(idx).copied().unwrap_or(l)
            };

            let mut id_remap: FxHashMap<String, String> = FxHashMap::default();
            for mut node in inner.nodes {
                if node.kind == SymbolKind::File {
                    id_remap.insert(node.id.clone(), b.file_id.clone());
                    if let Some(imps) = node.metadata.get("imports") {
                        b.file_node
                            .metadata
                            .insert("imports".to_string(), imps.clone());
                    }
                    continue;
                }
                let old_id = node.id.clone();
                let sl = map_line(node.start_line);
                let el = map_line(node.end_line).max(sl);
                let new_id = b.alloc_id(node.kind, &node.qualified_name);
                node.id = new_id.clone();
                node.file_path = b.rel_path.clone();
                node.language = LanguageId::Jupyter;
                node.start_line = sl;
                node.end_line = el;
                id_remap.insert(old_id, new_id);
                b.nodes.push(node);
            }
            for mut edge in inner.edges {
                if let (Some(s), Some(t)) =
                    (id_remap.get(&edge.source_id), id_remap.get(&edge.target_id))
                {
                    edge.source_id = s.clone();
                    edge.target_id = t.clone();
                    edge.line = edge.line.map(map_line);
                    b.edges.push(edge);
                }
            }
            for mut r in inner.raw_refs {
                r.from_symbol_id = id_remap
                    .get(&r.from_symbol_id)
                    .cloned()
                    .unwrap_or_else(|| b.file_id.clone());
                r.line = map_line(r.line);
                b.raw_refs.push(r);
            }
        }
    }

    b.finish(digest)
}

/// Dispatch non-Tree-sitter / structured languages (COBOL, Markdown, Dockerfile, Perl, VB.NET,
/// Apex, Razor, Blade, SLN, Robot, DreamMaker). Returns `None` if language uses Tree-sitter.
pub fn extract_structured_language(
    repo_id: &str,
    rel_path: &str,
    raw_source: &str,
    lang: LanguageId,
    digest: FileDigest,
) -> Option<ExtractedFile> {
    let total_lines = raw_source.lines().count().max(1) as u32;
    let ef = match lang {
        LanguageId::Cobol => extract_cobol(repo_id, rel_path, raw_source, total_lines, digest),
        LanguageId::Markdown => extract_markdown(repo_id, rel_path, raw_source, total_lines, digest),
        LanguageId::Dockerfile => {
            extract_dockerfile(repo_id, rel_path, raw_source, total_lines, digest)
        }
        LanguageId::Perl => extract_perl(repo_id, rel_path, raw_source, total_lines, digest),
        LanguageId::VbNet => extract_vbnet(repo_id, rel_path, raw_source, total_lines, digest),
        LanguageId::Apex => extract_apex(repo_id, rel_path, raw_source, total_lines, digest),
        LanguageId::Razor => extract_razor(repo_id, rel_path, raw_source, total_lines, digest),
        LanguageId::Blade => extract_blade(repo_id, rel_path, raw_source, total_lines, digest),
        LanguageId::Sln => extract_sln(repo_id, rel_path, raw_source, total_lines, digest),
        LanguageId::Robot => extract_robot(repo_id, rel_path, raw_source, total_lines, digest),
        LanguageId::Dm => extract_dm(repo_id, rel_path, raw_source, total_lines, digest),
        _ => return None,
    };
    Some(ef)
}

fn extract_cobol(
    repo_id: &str,
    rel_path: &str,
    source: &str,
    total_lines: u32,
    digest: FileDigest,
) -> ExtractedFile {
    let mut b = Builder::new(repo_id, rel_path, LanguageId::Cobol, total_lines);
    let is_jcl = rel_path.to_ascii_lowercase().ends_with(".jcl");

    if is_jcl {
        let job_re = Regex::new(r"^//([A-Z0-9@#$]{1,8})\s+JOB\b").unwrap();
        let exec_re = Regex::new(r"^//([A-Z0-9@#$]{1,8})?\s+EXEC\s+(?:PGM=)?([A-Z0-9@#$]+)").unwrap();
        let mut current_job: Option<String> = None;
        for (idx, line) in source.lines().enumerate() {
            let ln = idx as u32 + 1;
            let u = line.to_ascii_uppercase();
            if u.starts_with("//*") {
                continue;
            }
            if let Some(c) = job_re.captures(&u) {
                let name = c[1].to_string();
                let jid = b.add_symbol(None, SymbolKind::Module, &name, &name, ln, ln, Some(line.trim()));
                current_job = Some(jid);
            } else if let Some(c) = exec_re.captures(&u) {
                let step = c.get(1).map(|m| m.as_str()).unwrap_or("STEP");
                let pgm = c[2].to_string();
                let sid = b.add_symbol(
                    current_job.as_deref(),
                    SymbolKind::Function,
                    step,
                    step,
                    ln,
                    ln,
                    Some(line.trim()),
                );
                b.add_ref(&sid, &pgm, RelationKind::Calls, ln, Some("jcl-exec"), 0.92);
            }
        }
        return b.finish(digest);
    }

    let prog_re = Regex::new(r"(?i)\bPROGRAM-ID\.?\s+([A-Z0-9_-]+)").unwrap();
    let copy_re = Regex::new(r"(?i)\bCOPY\s+['\x22]?([A-Z0-9_-]+)['\x22]?").unwrap();
    let call_re = Regex::new(r"(?i)\bCALL\s+['\x22]?([A-Z0-9_-]+)['\x22]?").unwrap();
    let perform_re = Regex::new(r"(?i)\bPERFORM\s+([A-Z][A-Z0-9-]+)").unwrap();
    let section_re = Regex::new(r"(?i)^\s*([A-Z0-9][A-Z0-9-]+)\s+SECTION\s*\.").unwrap();
    let para_re = Regex::new(r"(?i)^\s{0,7}([A-Z][A-Z0-9-]+)\s*\.\s*$").unwrap();
    let select_re = Regex::new(r"(?i)\bSELECT\s+(?:OPTIONAL\s+)?([A-Z0-9-]+)\s+ASSIGN\s+TO\s+['\x22]?([A-Z0-9_.-]+)['\x22]?").unwrap();
    let data_re = Regex::new(r"(?i)^\s*(01|77|88)\s+([A-Z][A-Z0-9-]+)\b").unwrap();

    let mut current_prog_id: Option<String> = None;
    let mut current_proc_id: Option<String> = None;
    let mut in_procedure_div = false;

    for (idx, raw) in source.lines().enumerate() {
        let ln = idx as u32 + 1;
        // Strip COBOL cols 1-6 sequence if fixed format >= 7 chars and ignore comment indicators `*`/`/`
        let code_slice = if raw.len() >= 7 && matches!(raw.as_bytes()[6], b'*' | b'/') {
            continue;
        } else if let Some(pos) = raw.find("*>") {
            &raw[..pos]
        } else if raw.len() >= 7 && raw[..6].chars().all(|c| c.is_ascii_digit() || c == ' ') {
            &raw[6..raw.len().min(72)]
        } else {
            raw
        };
        let trimmed = code_slice.trim();
        if trimmed.is_empty() {
            continue;
        }
        let upper = trimmed.to_ascii_uppercase();
        if upper.contains("PROCEDURE DIVISION") {
            in_procedure_div = true;
            continue;
        }
        if upper.contains("DATA DIVISION") || upper.contains("ENVIRONMENT DIVISION") {
            in_procedure_div = false;
        }

        if let Some(c) = prog_re.captures(trimmed) {
            let name = c[1].to_ascii_uppercase();
            let pid = b.add_symbol(None, SymbolKind::Module, &name, &name, ln, ln, Some(trimmed));
            current_prog_id = Some(pid);
            continue;
        }
        if let Some(c) = select_re.captures(trimmed) {
            let name = c[1].to_ascii_uppercase();
            b.add_symbol(
                current_prog_id.as_deref(),
                SymbolKind::Struct,
                &name,
                &name,
                ln,
                ln,
                Some(trimmed),
            );
        }
        if let Some(c) = copy_re.captures(trimmed) {
            b.add_ref(
                &b.file_id.clone(),
                &c[1].to_ascii_uppercase(),
                RelationKind::Imports,
                ln,
                Some("cobol-copy"),
                0.95,
            );
        }
        if in_procedure_div {
            if let Some(c) = section_re.captures(trimmed) {
                let sec = c[1].to_ascii_uppercase();
                let sid = b.add_symbol(
                    current_prog_id.as_deref(),
                    SymbolKind::Namespace,
                    &sec,
                    &sec,
                    ln,
                    ln,
                    Some(trimmed),
                );
                current_proc_id = Some(sid);
                continue;
            }
            if let Some(c) = para_re.captures(code_slice) {
                let para = c[1].to_ascii_uppercase();
                if !matches!(
                    para.as_str(),
                    "END-IF" | "END-PERFORM" | "END-READ" | "END-EVALUATE" | "EXIT"
                ) {
                    let pid = b.add_symbol(
                        current_prog_id.as_deref(),
                        SymbolKind::Function,
                        &para,
                        &para,
                        ln,
                        ln,
                        Some(trimmed),
                    );
                    current_proc_id = Some(pid);
                    continue;
                }
            }
        } else if let Some(c) = data_re.captures(trimmed) {
            let item = c[2].to_ascii_uppercase();
            if item != "FILLER" {
                b.add_symbol(
                    current_prog_id.as_deref(),
                    SymbolKind::Field,
                    &item,
                    &item,
                    ln,
                    ln,
                    Some(trimmed),
                );
            }
        }
        let caller = current_proc_id
            .as_deref()
            .or(current_prog_id.as_deref())
            .unwrap_or(&b.file_id)
            .to_string();
        for c in call_re.captures_iter(trimmed) {
            b.add_ref(
                &caller,
                &c[1].to_ascii_uppercase(),
                RelationKind::Calls,
                ln,
                Some("cobol-call"),
                0.92,
            );
        }
        for c in perform_re.captures_iter(trimmed) {
            let target = c[1].to_ascii_uppercase();
            if !matches!(target.as_str(), "UNTIL" | "VARYING" | "TIMES") {
                b.add_ref(&caller, &target, RelationKind::Calls, ln, Some("cobol-perform"), 0.9);
            }
        }
    }
    b.finish(digest)
}

fn extract_markdown(
    repo_id: &str,
    rel_path: &str,
    source: &str,
    total_lines: u32,
    digest: FileDigest,
) -> ExtractedFile {
    let mut b = Builder::new(repo_id, rel_path, LanguageId::Markdown, total_lines);
    let link_re = Regex::new(r"\[[^\]]*\]\(([^)\s]+)\)").unwrap();
    let wiki_re = Regex::new(r"\[\[([^\]|#]+)").unwrap();
    let code_re = Regex::new(r"`([A-Za-z_][A-Za-z0-9_:.]{2,64})(?:\(\))?`").unwrap();

    let mut in_fence = false;
    let mut section_stack: Vec<(usize, String)> = Vec::new();
    let mut imports = Vec::new();
    let mut md_symbol_count: usize = 0;

    for (idx, raw) in source.lines().enumerate() {
        let ln = idx as u32 + 1;
        let t = raw.trim();
        if t.starts_with("```") || t.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        if t.starts_with('#') {
            let level = t.chars().take_while(|c| *c == '#').count();
            let title = t[level..].trim().trim_end_matches('#').trim();
            if !title.is_empty() && level <= 3 && md_symbol_count < 48 {
                while section_stack.last().is_some_and(|(l, _)| *l >= level) {
                    section_stack.pop();
                }
                let parent = section_stack.last().map(|(_, id)| id.clone());
                let kind = if level == 1 {
                    SymbolKind::Module
                } else {
                    SymbolKind::Function
                };
                let sid = b.add_symbol(parent.as_deref(), kind, title, title, ln, ln, Some(t));
                section_stack.push((level, sid));
                md_symbol_count += 1;
                continue;
            }
        }
        let caller = section_stack
            .last()
            .map(|(_, id)| id.clone())
            .unwrap_or_else(|| b.file_id.clone());
        for c in link_re.captures_iter(raw) {
            let target = c[1].trim();
            if !target.starts_with("http://")
                && !target.starts_with("https://")
                && !target.starts_with('#')
            {
                b.add_ref(&caller, target, RelationKind::Imports, ln, Some("md-link"), 0.88);
                imports.push(target.to_string());
            }
        }
        for c in wiki_re.captures_iter(raw) {
            let target = c[1].trim();
            b.add_ref(&caller, target, RelationKind::Imports, ln, Some("wikilink"), 0.85);
            imports.push(target.to_string());
        }
        for c in code_re.captures_iter(raw) {
            let sym = c[1].rsplit("::").next().unwrap_or(&c[1]);
            b.add_ref(&caller, sym, RelationKind::Calls, ln, Some("md-mention"), 0.72);
        }
    }
    if !imports.is_empty() {
        b.file_node
            .metadata
            .insert("imports".to_string(), imports.join(","));
    }
    b.finish(digest)
}

fn extract_dockerfile(
    repo_id: &str,
    rel_path: &str,
    source: &str,
    total_lines: u32,
    digest: FileDigest,
) -> ExtractedFile {
    let mut b = Builder::new(repo_id, rel_path, LanguageId::Dockerfile, total_lines);
    let mut stage_id: Option<String> = None;
    for (idx, raw) in source.lines().enumerate() {
        let ln = idx as u32 + 1;
        let t = raw.trim();
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        let parts: Vec<&str> = t.split_whitespace().collect();
        if parts.is_empty() {
            continue;
        }
        match parts[0].to_ascii_uppercase().as_str() {
            "FROM" => {
                if let Some(img) = parts.get(1) {
                    let stage = parts
                        .windows(2)
                        .find(|w| w[0].eq_ignore_ascii_case("AS"))
                        .map(|w| w[1].to_string())
                        .unwrap_or_else(|| img.to_string());
                    let id = b.add_symbol(None, SymbolKind::Module, &stage, &stage, ln, ln, Some(t));
                    b.add_ref(&id, img, RelationKind::Imports, ln, Some("docker-from"), 0.9);
                    stage_id = Some(id);
                }
            }
            "ARG" | "ENV" => {
                if let Some(rest) = parts.get(1) {
                    let name = rest.split('=').next().unwrap_or(rest);
                    b.add_symbol(
                        stage_id.as_deref(),
                        SymbolKind::Constant,
                        name,
                        name,
                        ln,
                        ln,
                        Some(t),
                    );
                }
            }
            "COPY" | "ADD" => {
                if let Some(src) = parts.get(1) {
                    let owner = stage_id.clone().unwrap_or_else(|| b.file_id.clone());
                    b.add_ref(&owner, src, RelationKind::Imports, ln, Some("docker-copy"), 0.85);
                }
            }
            "ENTRYPOINT" | "CMD" => {
                let owner = stage_id.as_deref();
                b.add_symbol(
                    owner,
                    SymbolKind::Function,
                    parts[0],
                    &format!("{}:L{ln}", parts[0]),
                    ln,
                    ln,
                    Some(t),
                );
            }
            _ => {}
        }
    }
    b.finish(digest)
}

fn extract_perl(
    repo_id: &str,
    rel_path: &str,
    source: &str,
    total_lines: u32,
    digest: FileDigest,
) -> ExtractedFile {
    let mut b = Builder::new(repo_id, rel_path, LanguageId::Perl, total_lines);
    let pkg_re = Regex::new(r"^\s*package\s+([A-Za-z0-9_:]+)\s*;").unwrap();
    let sub_re = Regex::new(r"^\s*sub\s+([A-Za-z_][A-Za-z0-9_]*)").unwrap();
    let use_re = Regex::new(r"^\s*(?:use|require)\s+([A-Za-z0-9_:]+)").unwrap();
    let call_re = Regex::new(r"\b([A-Za-z_][A-Za-z0-9_]*)\s*\(").unwrap();

    let mut cur_pkg: Option<String> = None;
    let mut cur_sub: Option<String> = None;

    for (idx, raw) in source.lines().enumerate() {
        let ln = idx as u32 + 1;
        let t = raw.trim();
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        if let Some(c) = pkg_re.captures(t) {
            let name = c[1].to_string();
            cur_pkg = Some(b.add_symbol(None, SymbolKind::Module, &name, &name, ln, ln, Some(t)));
            continue;
        }
        if let Some(c) = use_re.captures(t) {
            let target = &c[1];
            if !matches!(target, "strict" | "warnings" | "utf8" | "v5") {
                b.add_ref(&b.file_id.clone(), target, RelationKind::Imports, ln, None, 0.9);
            }
            continue;
        }
        if let Some(c) = sub_re.captures(t) {
            let name = c[1].to_string();
            cur_sub = Some(b.add_symbol(
                cur_pkg.as_deref(),
                SymbolKind::Function,
                &name,
                &name,
                ln,
                ln,
                Some(t),
            ));
            continue;
        }
        let caller = cur_sub
            .as_deref()
            .or(cur_pkg.as_deref())
            .unwrap_or(&b.file_id)
            .to_string();
        for c in call_re.captures_iter(t) {
            let target = &c[1];
            if !matches!(target, "if" | "unless" | "while" | "for" | "foreach" | "sub" | "my") {
                b.add_ref(&caller, target, RelationKind::Calls, ln, None, 0.82);
            }
        }
    }
    b.finish(digest)
}

fn extract_vbnet(
    repo_id: &str,
    rel_path: &str,
    source: &str,
    total_lines: u32,
    digest: FileDigest,
) -> ExtractedFile {
    let mut b = Builder::new(repo_id, rel_path, LanguageId::VbNet, total_lines);
    let imp_re = Regex::new(r"(?i)^\s*Imports\s+([A-Za-z0-9_.]+)").unwrap();
    let type_re = Regex::new(
        r"(?i)^\s*(?:Public|Private|Friend|Protected|Partial|MustInherit|NotInheritable|\s)*\b(Namespace|Module|Class|Interface|Structure|Enum)\s+([A-Za-z_][A-Za-z0-9_]*)",
    )
    .unwrap();
    let proc_re = Regex::new(
        r"(?i)^\s*(?:Public|Private|Friend|Protected|Shared|Overrides|Overridable|MustOverride|Async|\s)*\b(Sub|Function|Property)\s+([A-Za-z_][A-Za-z0-9_]*)",
    )
    .unwrap();
    let inh_re = Regex::new(r"(?i)^\s*(Inherits|Implements)\s+([A-Za-z0-9_.,\s]+)").unwrap();

    let mut cur_type: Option<String> = None;
    for (idx, raw) in source.lines().enumerate() {
        let ln = idx as u32 + 1;
        let t = raw.trim();
        if t.is_empty() || t.starts_with('\'') {
            continue;
        }
        if let Some(c) = imp_re.captures(t) {
            b.add_ref(&b.file_id.clone(), &c[1], RelationKind::Imports, ln, None, 0.92);
        } else if let Some(c) = type_re.captures(t) {
            let kw = c[1].to_ascii_lowercase();
            let kind = match kw.as_str() {
                "namespace" => SymbolKind::Namespace,
                "module" => SymbolKind::Module,
                "interface" => SymbolKind::Interface,
                "structure" => SymbolKind::Struct,
                "enum" => SymbolKind::Enum,
                _ => SymbolKind::Class,
            };
            cur_type = Some(b.add_symbol(None, kind, &c[2], &c[2], ln, ln, Some(t)));
        } else if let Some(c) = proc_re.captures(t) {
            let kind = if c[1].eq_ignore_ascii_case("property") {
                SymbolKind::Property
            } else if cur_type.is_some() {
                SymbolKind::Method
            } else {
                SymbolKind::Function
            };
            b.add_symbol(cur_type.as_deref(), kind, &c[2], &c[2], ln, ln, Some(t));
        } else if let Some(c) = inh_re.captures(t) {
            if let Some(tid) = cur_type.clone() {
                let rel = if c[1].eq_ignore_ascii_case("inherits") {
                    RelationKind::Extends
                } else {
                    RelationKind::Implements
                };
                for base in c[2].split(',') {
                    b.add_ref(&tid, base.trim(), rel, ln, None, 0.92);
                }
            }
        }
    }
    b.finish(digest)
}

fn extract_apex(
    repo_id: &str,
    rel_path: &str,
    source: &str,
    total_lines: u32,
    digest: FileDigest,
) -> ExtractedFile {
    let mut b = Builder::new(repo_id, rel_path, LanguageId::Apex, total_lines);
    let cls_re = Regex::new(
        r"(?i)\b(class|interface|enum)\s+([A-Za-z_]\w*)(?:\s+extends\s+([A-Za-z_]\w*))?(?:\s+implements\s+([\w,\s]+))?",
    )
    .unwrap();
    let trig_re = Regex::new(r"(?i)\btrigger\s+([A-Za-z_]\w*)\s+on\s+([A-Za-z_]\w*)").unwrap();
    let meth_re = Regex::new(
        r"(?i)(?:^|\{|;)\s*(?:public|private|protected|global|static|virtual|override|testMethod|\s)+[\w<>\[\],.\s]+\s+([A-Za-z_]\w*)\s*\(",
    )
    .unwrap();

    let mut cur_cls: Option<String> = None;
    for (idx, raw) in source.lines().enumerate() {
        let ln = idx as u32 + 1;
        let t = raw.trim();
        if t.is_empty() || t.starts_with("//") {
            continue;
        }
        if let Some(c) = trig_re.captures(t) {
            let tid = b.add_symbol(None, SymbolKind::Function, &c[1], &c[1], ln, ln, Some(t));
            b.add_ref(&tid, &c[2], RelationKind::TypeOf, ln, Some("sobject-trigger"), 0.9);
            cur_cls = Some(tid);
        } else if let Some(c) = cls_re.captures(t) {
            let kind = match c[1].to_ascii_lowercase().as_str() {
                "interface" => SymbolKind::Interface,
                "enum" => SymbolKind::Enum,
                _ => SymbolKind::Class,
            };
            let cid = b.add_symbol(None, kind, &c[2], &c[2], ln, ln, Some(t));
            if let Some(ext) = c.get(3) {
                b.add_ref(&cid, ext.as_str(), RelationKind::Extends, ln, None, 0.94);
            }
            if let Some(imps) = c.get(4) {
                for imp in imps.as_str().split(',') {
                    b.add_ref(&cid, imp.trim(), RelationKind::Implements, ln, None, 0.92);
                }
            }
            cur_cls = Some(cid);
        }
        for c in meth_re.captures_iter(t) {
            let m = &c[1];
            if !matches!(m, "if" | "for" | "while" | "catch" | "switch" | "class" | "interface" | "enum") {
                b.add_symbol(
                    cur_cls.as_deref(),
                    SymbolKind::Method,
                    m,
                    m,
                    ln,
                    ln,
                    Some(t),
                );
            }
        }
    }
    b.finish(digest)
}

fn extract_razor(
    repo_id: &str,
    rel_path: &str,
    source: &str,
    total_lines: u32,
    digest: FileDigest,
) -> ExtractedFile {
    let mut b = Builder::new(repo_id, rel_path, LanguageId::Razor, total_lines);
    let using_re = Regex::new(r"^\s*@using\s+([A-Za-z0-9_.]+)").unwrap();
    let inject_re = Regex::new(r"^\s*@inject\s+([A-Za-z0-9_.<>]+)\s+([A-Za-z_]\w*)").unwrap();
    let page_re = Regex::new(r#"^\s*@page\s+"([^"]+)""#).unwrap();
    let comp_re = Regex::new(r"<([A-Z][A-Za-z0-9]+)\b").unwrap();

    for (idx, raw) in source.lines().enumerate() {
        let ln = idx as u32 + 1;
        let t = raw.trim();
        if let Some(c) = using_re.captures(t) {
            b.add_ref(&b.file_id.clone(), &c[1], RelationKind::Imports, ln, None, 0.9);
        } else if let Some(c) = inject_re.captures(t) {
            let pid = b.add_symbol(None, SymbolKind::Property, &c[2], &c[2], ln, ln, Some(t));
            b.add_ref(&pid, &c[1], RelationKind::Injects, ln, Some("razor-inject"), 0.9);
        } else if let Some(c) = page_re.captures(t) {
            let rid = b.add_symbol(None, SymbolKind::Route, &c[1], &c[1], ln, ln, Some(t));
            b.edges.push(RelationEdge::new(
                b.file_id.clone(),
                rid,
                RelationKind::HandlesRoute,
                0.95,
            ));
        }
        for c in comp_re.captures_iter(raw) {
            b.add_ref(&b.file_id.clone(), &c[1], RelationKind::Instantiates, ln, Some("razor-component"), 0.85);
        }
    }
    b.finish(digest)
}

fn extract_blade(
    repo_id: &str,
    rel_path: &str,
    source: &str,
    total_lines: u32,
    digest: FileDigest,
) -> ExtractedFile {
    let mut b = Builder::new(repo_id, rel_path, LanguageId::Blade, total_lines);
    let dir_re = Regex::new(r#"@(extends|include|section)\(\s*['"]([^'"]+)['"]"#).unwrap();
    let comp_re = Regex::new(r"<x-([a-zA-Z0-9_.:-]+)").unwrap();
    for (idx, raw) in source.lines().enumerate() {
        let ln = idx as u32 + 1;
        for c in dir_re.captures_iter(raw) {
            if c[1].eq_ignore_ascii_case("section") {
                b.add_symbol(None, SymbolKind::Function, &c[2], &c[2], ln, ln, Some(raw.trim()));
            } else {
                b.add_ref(&b.file_id.clone(), &c[2], RelationKind::Imports, ln, Some(&c[1]), 0.9);
            }
        }
        for c in comp_re.captures_iter(raw) {
            b.add_ref(&b.file_id.clone(), &c[1], RelationKind::Instantiates, ln, Some("blade-component"), 0.85);
        }
    }
    b.finish(digest)
}

fn extract_sln(
    repo_id: &str,
    rel_path: &str,
    source: &str,
    total_lines: u32,
    digest: FileDigest,
) -> ExtractedFile {
    let mut b = Builder::new(repo_id, rel_path, LanguageId::Sln, total_lines);
    let proj_re = Regex::new(r#"Project\("[^"]*"\)\s*=\s*"([^"]+)"\s*,\s*"([^"]+)""#).unwrap();
    let pref_re = Regex::new(r#"<(?:ProjectReference|PackageReference)\s+Include="([^"]+)""#).unwrap();
    let asm_re = Regex::new(r"<(?:AssemblyName|RootNamespace)>([^<]+)</").unwrap();
    let xaml_cls_re = Regex::new(r#"x:Class="([A-Za-z0-9_.]+)""#).unwrap();

    for (idx, raw) in source.lines().enumerate() {
        let ln = idx as u32 + 1;
        if let Some(c) = proj_re.captures(raw) {
            let pid = b.add_symbol(None, SymbolKind::Package, &c[1], &c[1], ln, ln, Some(raw.trim()));
            b.add_ref(&pid, &c[2].replace('\\', "/"), RelationKind::Imports, ln, None, 0.95);
        }
        if let Some(c) = asm_re.captures(raw) {
            b.add_symbol(None, SymbolKind::Module, &c[1], &c[1], ln, ln, Some(raw.trim()));
        }
        if let Some(c) = xaml_cls_re.captures(raw) {
            let qname = &c[1];
            let leaf = qname.rsplit('.').next().unwrap_or(qname);
            b.add_symbol(None, SymbolKind::Class, leaf, qname, ln, ln, Some(raw.trim()));
        }
        for c in pref_re.captures_iter(raw) {
            b.add_ref(&b.file_id.clone(), &c[1].replace('\\', "/"), RelationKind::Imports, ln, None, 0.92);
        }
    }
    b.finish(digest)
}

fn extract_robot(
    repo_id: &str,
    rel_path: &str,
    source: &str,
    total_lines: u32,
    digest: FileDigest,
) -> ExtractedFile {
    let mut b = Builder::new(repo_id, rel_path, LanguageId::Robot, total_lines);
    let mut section = String::new();
    let mut cur_kw: Option<String> = None;
    for (idx, raw) in source.lines().enumerate() {
        let ln = idx as u32 + 1;
        let t = raw.trim();
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        if t.starts_with("***") {
            section = t.trim_matches('*').trim().to_ascii_lowercase();
            continue;
        }
        if section.contains("settings") {
            let parts: Vec<&str> = t.split("  ").filter(|s| !s.trim().is_empty()).collect();
            if parts.len() >= 2 && matches!(parts[0].trim(), "Library" | "Resource" | "Variables") {
                b.add_ref(&b.file_id.clone(), parts[1].trim(), RelationKind::Imports, ln, None, 0.9);
            }
        } else if section.contains("keywords") || section.contains("test cases") {
            if !raw.starts_with(' ') && !raw.starts_with('\t') {
                cur_kw = Some(b.add_symbol(None, SymbolKind::Function, t, t, ln, ln, Some(t)));
            } else if let Some(ref kid) = cur_kw {
                if let Some(step) = t.split("  ").find(|s| !s.trim().is_empty()) {
                    b.add_ref(kid, step.trim(), RelationKind::Calls, ln, None, 0.8);
                }
            }
        }
    }
    b.finish(digest)
}

fn extract_dm(
    repo_id: &str,
    rel_path: &str,
    source: &str,
    total_lines: u32,
    digest: FileDigest,
) -> ExtractedFile {
    let mut b = Builder::new(repo_id, rel_path, LanguageId::Dm, total_lines);
    let inc_re = Regex::new(r#"^\s*#include\s+"([^"]+)""#).unwrap();
    let proc_re = Regex::new(r"^\s*([/A-Za-z0-9_]+)?/proc/([A-Za-z_]\w*)\s*\(").unwrap();
    let path_re = Regex::new(r"^/(datum|mob|obj|turf|area|client)(/[A-Za-z0-9_]+)*\s*$").unwrap();

    for (idx, raw) in source.lines().enumerate() {
        let ln = idx as u32 + 1;
        if let Some(c) = inc_re.captures(raw) {
            b.add_ref(&b.file_id.clone(), &c[1], RelationKind::Imports, ln, None, 0.95);
        } else if let Some(c) = proc_re.captures(raw) {
            b.add_symbol(None, SymbolKind::Function, &c[2], &c[0], ln, ln, Some(raw.trim()));
        } else if let Some(c) = path_re.captures(raw.trim()) {
            let full = c[0].trim();
            let leaf = full.rsplit('/').next().unwrap_or(full);
            let cid = b.add_symbol(None, SymbolKind::Class, leaf, full, ln, ln, Some(full));
            if let Some((parent, _)) = full.rsplit_once('/') {
                if !parent.is_empty() {
                    let parent_leaf = parent.rsplit('/').next().unwrap_or(parent);
                    b.add_ref(&cid, parent_leaf, RelationKind::Extends, ln, None, 0.9);
                }
            }
        }
    }
    b.finish(digest)
}
