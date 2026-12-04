//! Unified AST-to-CFG builder and statement def/use/call-site harvester for `--pdg`.
//!
//! Converts any Tree-sitter AST parse tree into serializable `vg_core::pdg::FunctionCfg`
//! structures (with zero retained AST pointers) supporting:
//! - BasicBlock coalescing (`Entry`, `Normal`, `Branch`, `LoopHeader`, `Catch`, `Finally`, `Exit`)
//! - Control-flow hazards: `if/else`, `elif`, `while`/`for`/`do-while`/`loop`, `break`/`continue`,
//!   `switch`/`match` fallthrough, `try/catch/finally` early-exit threading
//! - Lexical binding resolution & shadowing (`BindingEntry`)
//! - Statement def/use/may_def & `SiteRecord` call/new/member-read harvesting with
//!   interposed sanitizer `ViaSite` and `result_defs` tracking for taint analysis.

use rustc_hash::{FxHashMap, FxHashSet};
use tree_sitter::Node;
use vg_core::pdg::{
    BasicBlockData, BasicBlockKind, BindingEntry, BindingKind, CfgEdgeData, CfgEdgeKind,
    FunctionCfg, SiteArgOccurrence, SiteKind, SiteRecord, StatementFacts,
};
use vg_core::LanguageId;

const MAX_NESTING_DEPTH: usize = 500;
const MAX_BLOCK_TEXT_CHARS: usize = 320;
const MAX_CALLEES_PER_BLOCK: usize = 48;

#[derive(Debug, Clone)]
struct MutableBlock {
    start_line: u32,
    end_line: u32,
    text_parts: Vec<String>,
    callee_names: Vec<String>,
    kind: BasicBlockKind,
    statements: Vec<StatementFacts>,
    is_early_exit: bool,
}

struct CfgBuilder {
    file_path: String,
    start_line: u32,
    end_line: u32,
    start_col: u32,
    entry_index: usize,
    exit_index: usize,
    blocks: Vec<MutableBlock>,
    edges: Vec<CfgEdgeData>,
    edge_keys: FxHashSet<(usize, usize, CfgEdgeKind)>,
    bindings: Vec<BindingEntry>,
    scopes: Vec<FxHashMap<String, usize>>,
    nesting: usize,
}

impl CfgBuilder {
    fn new(file_path: String, start_line: u32, end_line: u32, start_col: u32) -> Self {
        let mut this = Self {
            file_path,
            start_line,
            end_line,
            start_col,
            entry_index: 0,
            exit_index: 1,
            blocks: Vec::new(),
            edges: Vec::new(),
            edge_keys: FxHashSet::default(),
            bindings: Vec::new(),
            scopes: vec![FxHashMap::default()],
            nesting: 0,
        };
        this.entry_index = this.new_block(start_line, start_line, "", BasicBlockKind::Entry);
        this.exit_index = this.new_block(end_line, end_line, "", BasicBlockKind::Exit);
        this
    }

    fn push_scope(&mut self) {
        self.scopes.push(FxHashMap::default());
    }

    fn pop_scope(&mut self) {
        if self.scopes.len() > 1 {
            self.scopes.pop();
        }
    }

    fn declare_binding(
        &mut self,
        name: &str,
        line: u32,
        col: u32,
        kind: BindingKind,
        formal_index: Option<usize>,
    ) -> usize {
        if name.is_empty() {
            return usize::MAX;
        }
        // `var` or duplicate in current scope updates existing binding if already declared in same frame
        if let Some(&existing) = self.scopes.last().and_then(|s| s.get(name)) {
            return existing;
        }
        let idx = self.bindings.len();
        self.bindings.push(BindingEntry {
            name: name.to_string(),
            decl_line: line,
            decl_col: col,
            kind,
            synthetic: false,
            formal_index,
        });
        if let Some(top) = self.scopes.last_mut() {
            top.insert(name.to_string(), idx);
        }
        idx
    }

    fn resolve_or_synth_binding(&mut self, name: &str) -> usize {
        for frame in self.scopes.iter().rev() {
            if let Some(&idx) = frame.get(name) {
                return idx;
            }
        }
        let idx = self.bindings.len();
        self.bindings.push(BindingEntry {
            name: name.to_string(),
            decl_line: 0,
            decl_col: 0,
            kind: BindingKind::Module,
            synthetic: true,
            formal_index: None,
        });
        if let Some(root) = self.scopes.first_mut() {
            root.insert(name.to_string(), idx);
        }
        idx
    }

    fn new_block(&mut self, start_line: u32, end_line: u32, text: &str, kind: BasicBlockKind) -> usize {
        let idx = self.blocks.len();
        let mut text_parts = Vec::new();
        if !text.trim().is_empty() {
            text_parts.push(truncate_chars(text.trim(), MAX_BLOCK_TEXT_CHARS));
        }
        self.blocks.push(MutableBlock {
            start_line: start_line.max(1),
            end_line: end_line.max(start_line.max(1)),
            text_parts,
            callee_names: Vec::new(),
            kind,
            statements: Vec::new(),
            is_early_exit: false,
        });
        idx
    }

    fn append_statement(
        &mut self,
        block_idx: usize,
        start_line: u32,
        end_line: u32,
        text: &str,
        facts: StatementFacts,
    ) {
        if let Some(blk) = self.blocks.get_mut(block_idx) {
            blk.start_line = blk.start_line.min(start_line.max(1));
            blk.end_line = blk.end_line.max(end_line.max(1));
            let trimmed = text.trim();
            if !trimmed.is_empty() && blk.text_parts.len() < 8 {
                blk.text_parts.push(truncate_chars(trimmed, 160));
            }
            for site in &facts.sites {
                if matches!(site.kind, SiteKind::Call | SiteKind::New) {
                    if let Some(ref c) = site.callee {
                        if blk.callee_names.len() < MAX_CALLEES_PER_BLOCK
                            && !blk.callee_names.contains(c)
                        {
                            blk.callee_names.push(c.clone());
                        }
                    }
                }
            }
            blk.statements.push(facts);
        }
    }

    fn connect(&mut self, from: usize, to: usize, kind: CfgEdgeKind) {
        if from >= self.blocks.len() || to >= self.blocks.len() {
            return;
        }
        if self.edge_keys.insert((from, to, kind)) {
            self.edges.push(CfgEdgeData { from, to, kind });
        }
    }

    fn connect_all(&mut self, exits: &[usize], to: usize, kind: CfgEdgeKind) {
        for &from in exits {
            self.connect(from, to, kind);
        }
    }

    fn finish(self, language: LanguageId, function_name: String) -> FunctionCfg {
        let blocks = self
            .blocks
            .into_iter()
            .enumerate()
            .map(|(index, b)| {
                let text = truncate_chars(&b.text_parts.join("\n"), MAX_BLOCK_TEXT_CHARS);
                let id = format!(
                    "BasicBlock:{}:{}:{}:{}",
                    self.file_path, self.start_line, self.start_col, index
                );
                BasicBlockData {
                    id,
                    index,
                    kind: b.kind,
                    start_line: b.start_line,
                    end_line: b.end_line,
                    text,
                    callee_names: b.callee_names,
                    statements: b.statements,
                    is_early_exit: b.is_early_exit,
                }
            })
            .collect();
        FunctionCfg {
            file_path: self.file_path,
            language,
            function_name,
            start_line: self.start_line,
            end_line: self.end_line,
            start_col: self.start_col,
            entry_index: self.entry_index,
            exit_index: self.exit_index,
            bindings: self.bindings,
            blocks,
            edges: self.edges,
        }
    }
}

#[derive(Debug, Clone)]
struct LoopFrame {
    label: Option<String>,
    continue_target: usize,
    break_target: usize,
}

#[derive(Debug, Clone)]
struct SwitchFrame {
    label: Option<String>,
    break_target: usize,
}

#[derive(Debug, Clone)]
struct CatchFrame {
    handler_entry: usize,
}

#[derive(Debug, Clone)]
struct FinallyFrame {
    entry: usize,
    normal_exits: Vec<usize>,
    pending_jumps: Vec<(usize, CfgEdgeKind)>,
}

#[derive(Default)]
struct ControlFlowContext {
    loops: Vec<LoopFrame>,
    switches: Vec<SwitchFrame>,
    catches: Vec<CatchFrame>,
    finallies: Vec<FinallyFrame>,
    protected_depth: usize,
    protected_blocks: Vec<usize>,
}

struct Subgraph {
    entry: usize,
    normal_exits: Vec<usize>,
}

/// Extract per-function CFGs + statement def/use/site facts from a parsed Tree-sitter AST.
pub fn extract_function_cfgs(
    rel_path: &str,
    lang: LanguageId,
    root: Node,
    bytes: &[u8],
) -> Vec<FunctionCfg> {
    let mut out = Vec::new();
    let mut stack = vec![root];
    let normalized = rel_path.replace('\\', "/");

    while let Some(node) = stack.pop() {
        if is_function_node(node.kind()) {
            if let Some(cfg) = build_single_function_cfg(&normalized, lang, node, bytes) {
                out.push(cfg);
            }
        }
        for i in (0..node.named_child_count()).rev() {
            if let Some(ch) = node.named_child(i) {
                stack.push(ch);
            }
        }
    }
    out
}

fn is_function_node(kind: &str) -> bool {
    matches!(
        kind,
        "function_declaration"
            | "function_definition"
            | "function_item"
            | "function_expression"
            | "arrow_function"
            | "method_definition"
            | "method_declaration"
            | "constructor_declaration"
            | "generator_function_declaration"
            | "generator_function"
            | "closure_expression"
    )
}

fn build_single_function_cfg(
    file_path: &str,
    lang: LanguageId,
    fn_node: Node,
    bytes: &[u8],
) -> Option<FunctionCfg> {
    let body = fn_node.child_by_field_name("body").or_else(|| {
        for i in 0..fn_node.named_child_count() {
            if let Some(ch) = fn_node.named_child(i) {
                if matches!(
                    ch.kind(),
                    "block" | "statement_block" | "compound_statement" | "function_body"
                ) {
                    return Some(ch);
                }
            }
        }
        None
    })?;

    let start_line = fn_node.start_position().row as u32 + 1;
    let end_line = fn_node.end_position().row as u32 + 1;
    let start_col = fn_node.start_position().column as u32;
    let fn_name = extract_function_name(fn_node, bytes);

    let mut b = CfgBuilder::new(file_path.to_string(), start_line, end_line, start_col);
    let mut ctx = ControlFlowContext::default();

    // Register formal parameters on ENTRY block
    let param_facts = harvest_params(&mut b, fn_node, bytes);
    if !param_facts.defs.is_empty() {
        b.append_statement(
            b.entry_index,
            start_line,
            start_line,
            &format!("fn {fn_name}(...)"),
            param_facts,
        );
    }

    if let Some(sub) = visit_body(&mut b, &mut ctx, body, bytes, None) {
        b.connect(b.entry_index, sub.entry, CfgEdgeKind::Seq);
        b.connect_all(&sub.normal_exits, b.exit_index, CfgEdgeKind::Seq);
    } else {
        b.connect(b.entry_index, b.exit_index, CfgEdgeKind::Seq);
    }

    Some(b.finish(lang, fn_name))
}

fn extract_function_name(fn_node: Node, bytes: &[u8]) -> String {
    if let Some(n) = fn_node.child_by_field_name("name") {
        if let Ok(t) = n.utf8_text(bytes) {
            let s = t.trim();
            if !s.is_empty() {
                return s.to_string();
            }
        }
    }
    if let Some(decl) = fn_node.child_by_field_name("declarator") {
        if let Some(inner) = decl.child_by_field_name("declarator") {
            if let Ok(t) = inner.utf8_text(bytes) {
                if !t.trim().is_empty() {
                    return t.trim().to_string();
                }
            }
        }
        if let Ok(t) = decl.utf8_text(bytes) {
            if !t.trim().is_empty() {
                return t.trim().split('(').next().unwrap_or("<fn>").to_string();
            }
        }
    }
    if let Some(parent) = fn_node.parent() {
        if parent.kind() == "variable_declarator" || parent.kind() == "assignment_expression" {
            if let Some(lhs) = parent
                .child_by_field_name("name")
                .or_else(|| parent.child_by_field_name("left"))
            {
                if let Ok(t) = lhs.utf8_text(bytes) {
                    if !t.trim().is_empty() {
                        return t.trim().to_string();
                    }
                }
            }
        }
    }
    format!("anonymous@L{}", fn_node.start_position().row + 1)
}

fn harvest_params(b: &mut CfgBuilder, fn_node: Node, bytes: &[u8]) -> StatementFacts {
    let mut facts = StatementFacts {
        line: fn_node.start_position().row as u32 + 1,
        ..Default::default()
    };
    let params_node = fn_node
        .child_by_field_name("parameters")
        .or_else(|| fn_node.child_by_field_name("params"))
        .or_else(|| {
            fn_node
                .child_by_field_name("declarator")
                .and_then(|d| d.child_by_field_name("parameters"))
        });

    if let Some(params) = params_node {
        let mut formal_idx = 0usize;
        for i in 0..params.named_child_count() {
            if let Some(p) = params.named_child(i) {
                let names = collect_declared_pattern_names(p, bytes);
                for (name, line, col) in names {
                    let idx = b.declare_binding(
                        &name,
                        line,
                        col,
                        BindingKind::Param,
                        Some(formal_idx),
                    );
                    if idx != usize::MAX && !facts.defs.contains(&idx) {
                        facts.defs.push(idx);
                    }
                }
                formal_idx += 1;
            }
        }
    } else if let Some(single_param) = fn_node.child_by_field_name("parameter") {
        for (name, line, col) in collect_declared_pattern_names(single_param, bytes) {
            let idx = b.declare_binding(&name, line, col, BindingKind::Param, Some(0));
            if idx != usize::MAX {
                facts.defs.push(idx);
            }
        }
    }
    facts
}

fn visit_body(
    b: &mut CfgBuilder,
    ctx: &mut ControlFlowContext,
    body: Node,
    bytes: &[u8],
    pending_label: Option<String>,
) -> Option<Subgraph> {
    if b.nesting >= MAX_NESTING_DEPTH {
        return None;
    }
    b.nesting += 1;
    let res = match body.kind() {
        "block" | "statement_block" | "compound_statement" | "function_body" => {
            b.push_scope();
            let mut stmts = Vec::new();
            for i in 0..body.named_child_count() {
                if let Some(ch) = body.named_child(i) {
                    stmts.push(ch);
                }
            }
            let r = visit_seq(b, ctx, &stmts, bytes);
            b.pop_scope();
            r
        }
        _ => visit_statement(b, ctx, body, bytes, pending_label),
    };
    b.nesting -= 1;
    res
}

fn is_control_flow_stmt(kind: &str) -> bool {
    matches!(
        kind,
        "if_statement"
            | "if_expression"
            | "while_statement"
            | "while_expression"
            | "do_statement"
            | "for_statement"
            | "for_in_statement"
            | "for_expression"
            | "enhanced_for_statement"
            | "loop_expression"
            | "switch_statement"
            | "switch_expression"
            | "match_statement"
            | "match_expression"
            | "try_statement"
            | "try_with_resources_statement"
            | "try_expression"
            | "with_statement"
            | "return_statement"
            | "return_expression"
            | "throw_statement"
            | "raise_statement"
            | "break_statement"
            | "break_expression"
            | "continue_statement"
            | "continue_expression"
            | "labeled_statement"
            | "block"
            | "statement_block"
            | "compound_statement"
    )
}

fn visit_seq(
    b: &mut CfgBuilder,
    ctx: &mut ControlFlowContext,
    stmts: &[Node],
    bytes: &[u8],
) -> Option<Subgraph> {
    if stmts.is_empty() {
        return None;
    }
    let mut entry: Option<usize> = None;
    let mut dangling: Vec<usize> = Vec::new();
    let mut current_coalesced: Option<usize> = None;

    for &stmt in stmts {
        if stmt.kind() == "comment" || stmt.kind() == "line_comment" || stmt.kind() == "block_comment" {
            continue;
        }
        if !is_control_flow_stmt(stmt.kind()) {
            let sl = stmt.start_position().row as u32 + 1;
            let el = stmt.end_position().row as u32 + 1;
            let txt = stmt.utf8_text(bytes).unwrap_or("");
            let facts = harvest_statement_facts(b, stmt, bytes);

            let blk = match current_coalesced {
                Some(idx) => idx,
                None => {
                    let idx = b.new_block(sl, el, "", BasicBlockKind::Normal);
                    if ctx.protected_depth > 0 {
                        ctx.protected_blocks.push(idx);
                    }
                    if entry.is_none() {
                        entry = Some(idx);
                    }
                    if !dangling.is_empty() {
                        b.connect_all(&dangling, idx, CfgEdgeKind::Seq);
                        dangling.clear();
                    }
                    current_coalesced = Some(idx);
                    idx
                }
            };
            b.append_statement(blk, sl, el, txt, facts);
        } else {
            if let Some(coal) = current_coalesced.take() {
                dangling.push(coal);
            }
            if let Some(sub) = visit_statement(b, ctx, stmt, bytes, None) {
                if entry.is_none() {
                    entry = Some(sub.entry);
                }
                if !dangling.is_empty() {
                    b.connect_all(&dangling, sub.entry, CfgEdgeKind::Seq);
                }
                dangling = sub.normal_exits;
            }
        }
    }

    if let Some(coal) = current_coalesced.take() {
        dangling.push(coal);
    }
    entry.map(|e| Subgraph {
        entry: e,
        normal_exits: dangling,
    })
}

fn visit_statement(
    b: &mut CfgBuilder,
    ctx: &mut ControlFlowContext,
    node: Node,
    bytes: &[u8],
    pending_label: Option<String>,
) -> Option<Subgraph> {
    let sl = node.start_position().row as u32 + 1;
    let el = node.end_position().row as u32 + 1;
    let txt = node.utf8_text(bytes).unwrap_or("");

    match node.kind() {
        "labeled_statement" => {
            let lbl = node
                .child_by_field_name("label")
                .and_then(|l| l.utf8_text(bytes).ok())
                .map(|s| s.to_string());
            let body = node.child_by_field_name("body").or_else(|| node.named_child(1))?;
            if is_loop_or_switch(body.kind()) {
                return visit_statement(b, ctx, body, bytes, lbl);
            }
            let join = b.new_block(el, el, "", BasicBlockKind::Normal);
            ctx.switches.push(SwitchFrame {
                label: lbl,
                break_target: join,
            });
            let inner = visit_body(b, ctx, body, bytes, None);
            ctx.switches.pop();
            if let Some(sub) = inner {
                b.connect_all(&sub.normal_exits, join, CfgEdgeKind::Seq);
                Some(Subgraph {
                    entry: sub.entry,
                    normal_exits: vec![join],
                })
            } else {
                Some(Subgraph {
                    entry: join,
                    normal_exits: vec![join],
                })
            }
        }

        "if_statement" | "if_expression" | "elif_clause" => {
            let cond = node.child_by_field_name("condition");
            let cond_text = cond
                .and_then(|c| c.utf8_text(bytes).ok())
                .unwrap_or(txt);
            let branch = b.new_block(sl, sl, &format!("if {cond_text}"), BasicBlockKind::Branch);
            if ctx.protected_depth > 0 {
                ctx.protected_blocks.push(branch);
            }
            if let Some(c) = cond {
                let facts = harvest_statement_facts(b, c, bytes);
                b.append_statement(branch, sl, sl, "", facts);
            }

            let conseq = node.child_by_field_name("consequence");
            let alt = collect_else_branch(node);

            let mut exits = Vec::new();
            if let Some(c_node) = conseq.and_then(|c| visit_body(b, ctx, c, bytes, None)) {
                b.connect(branch, c_node.entry, CfgEdgeKind::CondTrue);
                exits.extend(c_node.normal_exits);
            } else {
                exits.push(branch);
            }

            if let Some(alt_node) = alt {
                if let Some(a_sub) = visit_if_alternative(b, ctx, alt_node, bytes) {
                    b.connect(branch, a_sub.entry, CfgEdgeKind::CondFalse);
                    exits.extend(a_sub.normal_exits);
                } else {
                    let join = b.new_block(el, el, "", BasicBlockKind::Normal);
                    b.connect(branch, join, CfgEdgeKind::CondFalse);
                    exits.push(join);
                }
            } else {
                let join = b.new_block(el, el, "", BasicBlockKind::Normal);
                b.connect(branch, join, CfgEdgeKind::CondFalse);
                b.connect_all(&exits, join, CfgEdgeKind::Seq);
                return Some(Subgraph {
                    entry: branch,
                    normal_exits: vec![join],
                });
            }

            if exits.is_empty() {
                Some(Subgraph {
                    entry: branch,
                    normal_exits: vec![],
                })
            } else {
                let join = b.new_block(el, el, "", BasicBlockKind::Normal);
                b.connect_all(&exits, join, CfgEdgeKind::Seq);
                Some(Subgraph {
                    entry: branch,
                    normal_exits: vec![join],
                })
            }
        }

        "while_statement" | "while_expression" | "for_statement" | "for_in_statement"
        | "for_expression" | "enhanced_for_statement" | "loop_expression" => {
            let header = b.new_block(sl, sl, txt.lines().next().unwrap_or("loop"), BasicBlockKind::LoopHeader);
            if ctx.protected_depth > 0 {
                ctx.protected_blocks.push(header);
            }
            // Harvest initializer / condition / iterator bindings cleanly into header
            for field in ["initializer", "left", "condition", "right", "value"] {
                if let Some(sub_n) = node.child_by_field_name(field) {
                    let facts = harvest_statement_facts(b, sub_n, bytes);
                    let fl = sub_n.start_position().row as u32 + 1;
                    b.append_statement(header, fl, fl, sub_n.utf8_text(bytes).unwrap_or(""), facts);
                }
            }
            let loop_exit = b.new_block(el, el, "", BasicBlockKind::Normal);
            // Always connect structural exit edge so EXIT remains reverse-reachable even for `while (true)`
            b.connect(header, loop_exit, CfgEdgeKind::CondFalse);

            ctx.loops.push(LoopFrame {
                label: pending_label,
                continue_target: header,
                break_target: loop_exit,
            });
            let body = node.child_by_field_name("body");
            if let Some(body_sub) = body.and_then(|bn| visit_body(b, ctx, bn, bytes, None)) {
                b.connect(header, body_sub.entry, CfgEdgeKind::CondTrue);
                b.connect_all(&body_sub.normal_exits, header, CfgEdgeKind::LoopBack);
            } else {
                b.connect(header, header, CfgEdgeKind::LoopBack);
            }
            ctx.loops.pop();

            // Python `for ... else` / `while ... else` runs on normal exhaustion (not on `break`)
            if let Some(alt_else) = node.child_by_field_name("alternative") {
                if let Some(else_sub) = visit_if_alternative(b, ctx, alt_else, bytes) {
                    let after_else = b.new_block(el, el, "", BasicBlockKind::Normal);
                    b.connect(header, else_sub.entry, CfgEdgeKind::CondFalse);
                    b.connect_all(&else_sub.normal_exits, after_else, CfgEdgeKind::Seq);
                    b.connect(loop_exit, after_else, CfgEdgeKind::Seq);
                    return Some(Subgraph {
                        entry: header,
                        normal_exits: vec![after_else],
                    });
                }
            }

            Some(Subgraph {
                entry: header,
                normal_exits: vec![loop_exit],
            })
        }

        "do_statement" => {
            let cond = node.child_by_field_name("condition");
            let cond_blk = b.new_block(
                el,
                el,
                cond.and_then(|c| c.utf8_text(bytes).ok()).unwrap_or("while"),
                BasicBlockKind::LoopHeader,
            );
            if let Some(c) = cond {
                let facts = harvest_statement_facts(b, c, bytes);
                b.append_statement(cond_blk, el, el, c.utf8_text(bytes).unwrap_or(""), facts);
            }
            let loop_exit = b.new_block(el, el, "", BasicBlockKind::Normal);
            b.connect(cond_blk, loop_exit, CfgEdgeKind::CondFalse);

            ctx.loops.push(LoopFrame {
                label: pending_label,
                continue_target: cond_blk,
                break_target: loop_exit,
            });
            let body = node.child_by_field_name("body");
            let entry = if let Some(body_sub) = body.and_then(|bn| visit_body(b, ctx, bn, bytes, None)) {
                b.connect_all(&body_sub.normal_exits, cond_blk, CfgEdgeKind::Seq);
                b.connect(cond_blk, body_sub.entry, CfgEdgeKind::LoopBack);
                body_sub.entry
            } else {
                b.connect(cond_blk, cond_blk, CfgEdgeKind::LoopBack);
                cond_blk
            };
            ctx.loops.pop();
            Some(Subgraph {
                entry,
                normal_exits: vec![loop_exit],
            })
        }

        "switch_statement" | "switch_expression" | "match_statement" | "match_expression" => {
            let dispatch = b.new_block(sl, sl, txt.lines().next().unwrap_or("switch"), BasicBlockKind::Branch);
            let val = node
                .child_by_field_name("value")
                .or_else(|| node.child_by_field_name("condition"))
                .or_else(|| node.child_by_field_name("subject"));
            if let Some(v) = val {
                let facts = harvest_statement_facts(b, v, bytes);
                b.append_statement(dispatch, sl, sl, v.utf8_text(bytes).unwrap_or(""), facts);
            }
            let switch_exit = b.new_block(el, el, "", BasicBlockKind::Normal);
            let is_fallthrough_switch = matches!(node.kind(), "switch_statement");

            ctx.switches.push(SwitchFrame {
                label: pending_label,
                break_target: switch_exit,
            });
            let body = node.child_by_field_name("body");
            let mut has_default = false;
            let mut prev_fallthrough: Vec<usize> = Vec::new();
            if let Some(body_node) = body {
                for i in 0..body_node.named_child_count() {
                    let Some(arm) = body_node.named_child(i) else { continue; };
                    if !matches!(
                        arm.kind(),
                        "switch_case" | "switch_default" | "case_clause" | "match_arm" | "switch_rule"
                    ) {
                        continue;
                    }
                    if arm.kind() == "switch_default" {
                        has_default = true;
                    }
                    let arm_stmts: Vec<Node> = (0..arm.named_child_count())
                        .filter_map(|j| arm.named_child(j))
                        .filter(|ch| ch.kind() != "case_pattern" && ch.kind() != "switch_label")
                        .collect();
                    if let Some(arm_sub) = visit_seq(b, ctx, &arm_stmts, bytes) {
                        b.connect(dispatch, arm_sub.entry, CfgEdgeKind::SwitchCase);
                        if is_fallthrough_switch && !prev_fallthrough.is_empty() {
                            b.connect_all(&prev_fallthrough, arm_sub.entry, CfgEdgeKind::Fallthrough);
                        }
                        if is_fallthrough_switch {
                            prev_fallthrough = arm_sub.normal_exits;
                        } else {
                            b.connect_all(&arm_sub.normal_exits, switch_exit, CfgEdgeKind::Seq);
                        }
                    }
                }
            }
            if !prev_fallthrough.is_empty() {
                b.connect_all(&prev_fallthrough, switch_exit, CfgEdgeKind::Seq);
            }
            if !has_default {
                b.connect(dispatch, switch_exit, CfgEdgeKind::CondFalse);
            }
            ctx.switches.pop();

            Some(Subgraph {
                entry: dispatch,
                normal_exits: vec![switch_exit],
            })
        }

        "try_statement" | "try_with_resources_statement" | "try_expression" | "with_statement" => {
            let finalizer_node = find_child_by_kinds(node, &["finally_clause"]);
            let catches = find_children_by_kinds(node, &["catch_clause", "except_clause"]);

            let has_finally = finalizer_node.is_some();
            if let Some(fin_node) = finalizer_node {
                let fin_body = fin_node
                    .child_by_field_name("body")
                    .or_else(|| fin_node.named_child(0));
                if let Some(fb) = fin_body {
                    let sub = visit_body(b, ctx, fb, bytes, None).unwrap_or_else(|| {
                        let empty = b.new_block(el, el, "finally", BasicBlockKind::Finally);
                        Subgraph {
                            entry: empty,
                            normal_exits: vec![empty],
                        }
                    });
                    if let Some(blk) = b.blocks.get_mut(sub.entry) {
                        blk.kind = BasicBlockKind::Finally;
                    }
                    ctx.finallies.push(FinallyFrame {
                        entry: sub.entry,
                        normal_exits: sub.normal_exits,
                        pending_jumps: Vec::new(),
                    });
                }
            }

            let saved_protected = std::mem::take(&mut ctx.protected_blocks);
            let mut catch_exits: Vec<usize> = Vec::new();
            if !catches.is_empty() {
                let first_catch_blk = b.new_block(sl, sl, "catch", BasicBlockKind::Catch);
                ctx.catches.push(CatchFrame {
                    handler_entry: first_catch_blk,
                });
                ctx.protected_depth += 1;

                for (ci, cn) in catches.iter().enumerate() {
                    let c_entry = if ci == 0 {
                        first_catch_blk
                    } else {
                        let nb = b.new_block(
                            cn.start_position().row as u32 + 1,
                            cn.end_position().row as u32 + 1,
                            "catch",
                            BasicBlockKind::Catch,
                        );
                        b.connect(first_catch_blk, nb, CfgEdgeKind::Seq);
                        nb
                    };
                    if let Some(cb) = cn.child_by_field_name("body").or_else(|| {
                        (0..cn.named_child_count())
                            .filter_map(|k| cn.named_child(k))
                            .find(|ch| matches!(ch.kind(), "block" | "statement_block"))
                    }) {
                        if let Some(c_sub) = visit_body(b, ctx, cb, bytes, None) {
                            b.connect(c_entry, c_sub.entry, CfgEdgeKind::Seq);
                            catch_exits.extend(c_sub.normal_exits);
                        } else {
                            catch_exits.push(c_entry);
                        }
                    }
                }
            }

            let try_body = node.child_by_field_name("body").or_else(|| node.named_child(0));
            let try_sub = try_body.and_then(|tb| visit_body(b, ctx, tb, bytes, None));

            if !catches.is_empty() {
                ctx.protected_depth = ctx.protected_depth.saturating_sub(1);
                if let Some(cf) = ctx.catches.pop() {
                    let protected = std::mem::replace(&mut ctx.protected_blocks, saved_protected);
                    for pb in protected {
                        b.connect(pb, cf.handler_entry, CfgEdgeKind::Throw);
                    }
                }
            } else {
                ctx.protected_blocks = saved_protected;
            }

            let mut all_exits = Vec::new();
            if let Some(ts) = &try_sub {
                all_exits.extend(ts.normal_exits.iter().copied());
            }
            all_exits.extend(catch_exits);

            let entry = try_sub.map(|t| t.entry).unwrap_or_else(|| {
                let n = b.new_block(sl, sl, "try", BasicBlockKind::Normal);
                all_exits.push(n);
                n
            });

            if has_finally {
                if let Some(fin) = ctx.finallies.pop() {
                    let can_fall_through = !all_exits.is_empty();
                    b.connect_all(&all_exits, fin.entry, CfgEdgeKind::Seq);
                    for (target, jump_kind) in fin.pending_jumps {
                        let completion = match jump_kind {
                            CfgEdgeKind::Return => CfgEdgeKind::FinallyReturn,
                            CfgEdgeKind::Break => CfgEdgeKind::FinallyBreak,
                            CfgEdgeKind::Continue => CfgEdgeKind::FinallyContinue,
                            other => other,
                        };
                        b.connect_all(&fin.normal_exits, target, completion);
                    }
                    return Some(Subgraph {
                        entry,
                        normal_exits: if can_fall_through {
                            fin.normal_exits
                        } else {
                            Vec::new()
                        },
                    });
                }
            }

            Some(Subgraph {
                entry,
                normal_exits: all_exits,
            })
        }

        "return_statement" | "return_expression" => {
            let blk = b.new_block(sl, el, txt, BasicBlockKind::Normal);
            if let Some(bm) = b.blocks.get_mut(blk) {
                bm.is_early_exit = true;
            }
            let facts = harvest_statement_facts(b, node, bytes);
            b.append_statement(blk, sl, el, txt, facts);
            route_jump_through_finallies(b, ctx, blk, b.exit_index, CfgEdgeKind::Return);
            Some(Subgraph {
                entry: blk,
                normal_exits: vec![],
            })
        }

        "throw_statement" | "raise_statement" => {
            let blk = b.new_block(sl, el, txt, BasicBlockKind::Normal);
            if let Some(bm) = b.blocks.get_mut(blk) {
                bm.is_early_exit = true;
            }
            let facts = harvest_statement_facts(b, node, bytes);
            b.append_statement(blk, sl, el, txt, facts);
            let target = ctx
                .catches
                .last()
                .map(|c| c.handler_entry)
                .unwrap_or(b.exit_index);
            route_jump_through_finallies(b, ctx, blk, target, CfgEdgeKind::Throw);
            Some(Subgraph {
                entry: blk,
                normal_exits: vec![],
            })
        }

        "break_statement" | "break_expression" => {
            let blk = b.new_block(sl, el, txt, BasicBlockKind::Normal);
            let label = node
                .named_child(0)
                .and_then(|n| n.utf8_text(bytes).ok())
                .map(|s| s.to_string());
            let target = resolve_break_target(ctx, label.as_deref()).unwrap_or(b.exit_index);
            route_jump_through_finallies(b, ctx, blk, target, CfgEdgeKind::Break);
            Some(Subgraph {
                entry: blk,
                normal_exits: vec![],
            })
        }

        "continue_statement" | "continue_expression" => {
            let blk = b.new_block(sl, el, txt, BasicBlockKind::Normal);
            let label = node
                .named_child(0)
                .and_then(|n| n.utf8_text(bytes).ok())
                .map(|s| s.to_string());
            let target = resolve_continue_target(ctx, label.as_deref()).unwrap_or(b.exit_index);
            route_jump_through_finallies(b, ctx, blk, target, CfgEdgeKind::Continue);
            Some(Subgraph {
                entry: blk,
                normal_exits: vec![],
            })
        }

        "block" | "statement_block" | "compound_statement" => visit_body(b, ctx, node, bytes, None),

        _ => {
            let blk = b.new_block(sl, el, "", BasicBlockKind::Normal);
            let facts = harvest_statement_facts(b, node, bytes);
            b.append_statement(blk, sl, el, txt, facts);
            Some(Subgraph {
                entry: blk,
                normal_exits: vec![blk],
            })
        }
    }
}

fn route_jump_through_finallies(
    b: &mut CfgBuilder,
    ctx: &mut ControlFlowContext,
    from_blk: usize,
    target: usize,
    kind: CfgEdgeKind,
) {
    if let Some(top_fin) = ctx.finallies.last_mut() {
        let fin_entry = top_fin.entry;
        top_fin.pending_jumps.push((target, kind));
        b.connect(from_blk, fin_entry, kind);
    } else {
        b.connect(from_blk, target, kind);
    }
}

fn is_loop_or_switch(kind: &str) -> bool {
    matches!(
        kind,
        "while_statement"
            | "do_statement"
            | "for_statement"
            | "for_in_statement"
            | "for_expression"
            | "loop_expression"
            | "switch_statement"
            | "match_expression"
    )
}

fn resolve_break_target(ctx: &ControlFlowContext, label: Option<&str>) -> Option<usize> {
    if let Some(lbl) = label {
        if let Some(l) = ctx.loops.iter().rev().find(|f| f.label.as_deref() == Some(lbl)) {
            return Some(l.break_target);
        }
        if let Some(s) = ctx.switches.iter().rev().find(|f| f.label.as_deref() == Some(lbl)) {
            return Some(s.break_target);
        }
    }
    ctx.loops
        .last()
        .map(|l| l.break_target)
        .or_else(|| ctx.switches.last().map(|s| s.break_target))
}

fn resolve_continue_target(ctx: &ControlFlowContext, label: Option<&str>) -> Option<usize> {
    if let Some(lbl) = label {
        if let Some(l) = ctx.loops.iter().rev().find(|f| f.label.as_deref() == Some(lbl)) {
            return Some(l.continue_target);
        }
    }
    ctx.loops.last().map(|l| l.continue_target)
}

fn collect_else_branch(if_node: Node) -> Option<Node> {
    if let Some(alt) = if_node.child_by_field_name("alternative") {
        return Some(alt);
    }
    for i in 0..if_node.named_child_count() {
        if let Some(ch) = if_node.named_child(i) {
            if matches!(ch.kind(), "else_clause" | "elif_clause") {
                return Some(ch);
            }
        }
    }
    None
}

fn visit_if_alternative(
    b: &mut CfgBuilder,
    ctx: &mut ControlFlowContext,
    alt_node: Node,
    bytes: &[u8],
) -> Option<Subgraph> {
    match alt_node.kind() {
        "else_clause" => {
            let body = alt_node
                .child_by_field_name("body")
                .or_else(|| alt_node.named_child(0))?;
            visit_body(b, ctx, body, bytes, None)
        }
        "elif_clause" => visit_statement(b, ctx, alt_node, bytes, None),
        _ => visit_body(b, ctx, alt_node, bytes, None),
    }
}

fn find_child_by_kinds<'a>(node: Node<'a>, kinds: &[&str]) -> Option<Node<'a>> {
    for i in 0..node.named_child_count() {
        if let Some(ch) = node.named_child(i) {
            if kinds.contains(&ch.kind()) {
                return Some(ch);
            }
        }
    }
    None
}

fn find_children_by_kinds<'a>(node: Node<'a>, kinds: &[&str]) -> Vec<Node<'a>> {
    (0..node.named_child_count())
        .filter_map(|i| node.named_child(i))
        .filter(|ch| kinds.contains(&ch.kind()))
        .collect()
}

// ============================================================================
// Def / Use / Call-Site / Member-Read Harvester (Taint Substrate)
// ============================================================================

fn harvest_statement_facts(b: &mut CfgBuilder, stmt: Node, bytes: &[u8]) -> StatementFacts {
    let mut facts = StatementFacts {
        line: stmt.start_position().row as u32 + 1,
        ..Default::default()
    };
    harvest_node(b, stmt, bytes, &mut facts, false, None);
    facts
}

fn harvest_node(
    b: &mut CfgBuilder,
    node: Node,
    bytes: &[u8],
    facts: &mut StatementFacts,
    in_conditional: bool,
    enclosing_site: Option<(usize, usize)>,
) {
    // Do NOT descend into nested functions/closures
    if is_function_node(node.kind()) {
        return;
    }

    match node.kind() {
        "variable_declarator" | "init_declarator" | "lexical_declaration" | "variable_declaration"
        | "let_declaration" | "var_spec" => {
            if node.kind() == "lexical_declaration" || node.kind() == "variable_declaration" {
                for i in 0..node.named_child_count() {
                    if let Some(ch) = node.named_child(i) {
                        harvest_node(b, ch, bytes, facts, in_conditional, enclosing_site);
                    }
                }
                return;
            }
            let decl_kind = match node.parent().map(|p| p.kind()) {
                Some("lexical_declaration") => BindingKind::Const,
                Some("variable_declaration") => BindingKind::Var,
                _ if node.kind() == "let_declaration" => BindingKind::Let,
                _ if node.kind() == "var_spec" => BindingKind::Var,
                _ => BindingKind::Let,
            };
            let mut def_idxs = Vec::new();
            if let Some(lhs) = node
                .child_by_field_name("name")
                .or_else(|| node.child_by_field_name("declarator"))
                .or_else(|| node.child_by_field_name("pattern"))
            {
                for (name, line, col) in collect_declared_pattern_names(lhs, bytes) {
                    let idx = b.declare_binding(&name, line, col, decl_kind, None);
                    if idx != usize::MAX {
                        def_idxs.push(idx);
                        push_def(facts, idx, in_conditional);
                    }
                }
            }
            if let Some(rhs) = node.child_by_field_name("value") {
                let site_before = facts.sites.len();
                harvest_node(b, rhs, bytes, facts, in_conditional, None);
                if is_direct_call_or_new(rhs) && facts.sites.len() > site_before && !def_idxs.is_empty() {
                    // Attach direct result_defs to outermost call site from RHS
                    facts.sites[site_before].result_defs.extend(def_idxs);
                }
            }
            return;
        }

        "assignment_expression" | "assignment" | "short_var_declaration" => {
            let mut def_idxs = Vec::new();
            if let Some(lhs) = node.child_by_field_name("left") {
                for (name, line, col) in collect_declared_pattern_names(lhs, bytes) {
                    let idx = if node.kind() == "short_var_declaration" {
                        b.declare_binding(&name, line, col, BindingKind::Let, None)
                    } else {
                        b.resolve_or_synth_binding(&name)
                    };
                    if idx != usize::MAX {
                        def_idxs.push(idx);
                        push_def(facts, idx, in_conditional);
                    }
                }
            }
            if let Some(rhs) = node.child_by_field_name("right") {
                let site_before = facts.sites.len();
                harvest_node(b, rhs, bytes, facts, in_conditional, None);
                if is_direct_call_or_new(rhs) && facts.sites.len() > site_before && !def_idxs.is_empty() {
                    facts.sites[site_before].result_defs.extend(def_idxs);
                }
            }
            return;
        }

        "augmented_assignment_expression" | "augmented_assignment" | "update_expression" => {
            if let Some(lhs) = node
                .child_by_field_name("left")
                .or_else(|| node.child_by_field_name("argument"))
            {
                if lhs.kind() == "identifier" {
                    if let Ok(name) = lhs.utf8_text(bytes) {
                        let idx = b.resolve_or_synth_binding(name);
                        push_use(facts, idx);
                        push_def(facts, idx, in_conditional);
                    }
                }
            }
            if let Some(rhs) = node.child_by_field_name("right") {
                harvest_node(b, rhs, bytes, facts, in_conditional, enclosing_site);
            }
            return;
        }

        "ternary_expression" | "conditional_expression" => {
            if let Some(cond) = node.child_by_field_name("condition") {
                harvest_node(b, cond, bytes, facts, in_conditional, enclosing_site);
            }
            if let Some(c) = node.child_by_field_name("consequence") {
                harvest_node(b, c, bytes, facts, true, enclosing_site);
            }
            if let Some(a) = node.child_by_field_name("alternative") {
                harvest_node(b, a, bytes, facts, true, enclosing_site);
            }
            return;
        }

        "binary_expression" | "boolean_operator" => {
            let cond_right = matches!(
                node.child_by_field_name("operator")
                    .and_then(|op| op.utf8_text(bytes).ok()),
                Some("&&" | "||" | "??" | "and" | "or")
            );
            if let Some(left) = node.child_by_field_name("left") {
                harvest_node(b, left, bytes, facts, in_conditional, enclosing_site);
            }
            if let Some(right) = node.child_by_field_name("right") {
                harvest_node(b, right, bytes, facts, in_conditional || cond_right, enclosing_site);
            }
            return;
        }

        "call_expression" | "call" | "method_invocation" | "new_expression" | "object_creation_expression" => {
            let is_new = matches!(node.kind(), "new_expression" | "object_creation_expression");
            let kind = if is_new { SiteKind::New } else { SiteKind::Call };
            let (callee_str, root_binding) = extract_callee_info(b, node, bytes);
            let require_arg = if callee_str.as_deref() == Some("require") {
                extract_first_string_arg(node, bytes)
            } else {
                None
            };
            let site_idx = facts.sites.len();
            facts.sites.push(SiteRecord {
                kind,
                callee: callee_str,
                receiver: root_binding,
                object: None,
                property: None,
                args: Vec::new(),
                result_defs: Vec::new(),
                parent: enclosing_site,
                spread: None,
                template: false,
                require_arg,
                at: Some((
                    node.start_position().row as u32 + 1,
                    node.start_position().column as u32,
                )),
            });

            if let Some(recv_idx) = root_binding {
                push_use(facts, recv_idx);
            }

            let args_node = node
                .child_by_field_name("arguments")
                .or_else(|| node.child_by_field_name("constructor_arguments"));
            if let Some(args) = args_node {
                let mut pos = 0usize;
                for i in 0..args.named_child_count() {
                    let Some(arg) = args.named_child(i) else { continue; };
                    if arg.kind() == "spread_element" {
                        if facts.sites[site_idx].spread.is_none() {
                            facts.sites[site_idx].spread = Some(pos);
                        }
                    }
                    if arg.kind() == "template_string" {
                        facts.sites[site_idx].template = true;
                    }
                    let sites_before = facts.sites.len();
                    let uses_before = facts.uses.len();
                    harvest_node(b, arg, bytes, facts, in_conditional, Some((site_idx, pos)));

                    let mut occs = Vec::new();
                    // Check if any nested site occurred cleanly inside this argument position
                    let nested_direct_site = (sites_before..facts.sites.len())
                        .find(|&si| facts.sites[si].parent == Some((site_idx, pos)));
                    for &u in &facts.uses[uses_before..] {
                        if let Some(ns) = nested_direct_site {
                            if facts.sites[ns].kind == SiteKind::Call {
                                occs.push(SiteArgOccurrence::ViaSite {
                                    binding_idx: u,
                                    via_site_idx: ns,
                                });
                            } else {
                                occs.push(SiteArgOccurrence::Direct { binding_idx: u });
                            }
                        } else {
                            occs.push(SiteArgOccurrence::Direct { binding_idx: u });
                        }
                    }
                    facts.sites[site_idx].args.push(occs);
                    pos += 1;
                }
            }

            // Recurse into chained receiver / callee sub-expressions (e.g. `execSync(cmd).toString()`, `req.body.trim()`, `Runtime.getRuntime().exec(cmd)`).
            if node.kind() == "method_invocation" {
                if let Some(obj) = node.child_by_field_name("object") {
                    if !is_simple_receiver_node(obj.kind()) {
                        harvest_node(b, obj, bytes, facts, in_conditional, enclosing_site);
                    }
                }
            } else if let Some(target) = node
                .child_by_field_name("function")
                .or_else(|| node.child_by_field_name("constructor"))
                .or_else(|| node.child_by_field_name("object"))
            {
                if is_member_like_node(target.kind()) {
                    if let Some(obj) = member_object_child(target) {
                        if !is_simple_receiver_node(obj.kind()) {
                            harvest_node(b, obj, bytes, facts, in_conditional, enclosing_site);
                        }
                    }
                } else if !matches!(
                    target.kind(),
                    "identifier" | "type_identifier" | "scoped_identifier" | "simple_identifier"
                ) {
                    harvest_node(b, target, bytes, facts, in_conditional, enclosing_site);
                }
            }
            return;
        }

        "member_expression"
        | "attribute"
        | "field_access"
        | "field_expression"
        | "selector_expression"
        | "member_access_expression" => {
            let obj_node = member_object_child(node);
            if let Some((obj_idx, prop)) = extract_member_read(b, node, bytes) {
                facts.sites.push(SiteRecord {
                    kind: SiteKind::MemberRead,
                    callee: None,
                    receiver: None,
                    object: Some(obj_idx),
                    property: Some(prop),
                    args: Vec::new(),
                    result_defs: Vec::new(),
                    parent: enclosing_site,
                    spread: None,
                    template: false,
                    require_arg: None,
                    at: Some((
                        node.start_position().row as u32 + 1,
                        node.start_position().column as u32,
                    )),
                });
                push_use(facts, obj_idx);
                if let Some(obj) = obj_node {
                    if !is_simple_receiver_node(obj.kind()) {
                        harvest_node(b, obj, bytes, facts, in_conditional, enclosing_site);
                    }
                }
                return;
            }
        }

        "identifier" | "shorthand_property_identifier" | "variable_name" | "simple_identifier" => {
            if let Ok(name) = node.utf8_text(bytes) {
                if !matches!(name, "true" | "false" | "null" | "undefined" | "None" | "True" | "False" | "this" | "self") {
                    let idx = b.resolve_or_synth_binding(name);
                    push_use(facts, idx);
                }
            }
            return;
        }

        _ => {}
    }

    for i in 0..node.named_child_count() {
        if let Some(ch) = node.named_child(i) {
            harvest_node(b, ch, bytes, facts, in_conditional, enclosing_site);
        }
    }
}

fn is_direct_call_or_new(mut node: Node) -> bool {
    while matches!(node.kind(), "parenthesized_expression" | "await_expression" | "as_expression" | "non_null_expression") {
        if let Some(ch) = node.named_child(0) {
            node = ch;
        } else {
            break;
        }
    }
    matches!(
        node.kind(),
        "call_expression" | "call" | "method_invocation" | "new_expression" | "object_creation_expression"
    )
}

fn is_member_like_node(kind: &str) -> bool {
    matches!(
        kind,
        "member_expression"
            | "attribute"
            | "field_access"
            | "field_expression"
            | "selector_expression"
            | "member_access_expression"
    )
}

fn is_simple_receiver_node(kind: &str) -> bool {
    matches!(
        kind,
        "identifier"
            | "this"
            | "super"
            | "self"
            | "shorthand_property_identifier"
            | "variable_name"
            | "simple_identifier"
    )
}

fn member_object_child<'a>(node: Node<'a>) -> Option<Node<'a>> {
    node.child_by_field_name("object")
        .or_else(|| node.child_by_field_name("value"))
        .or_else(|| node.child_by_field_name("operand"))
        .or_else(|| node.child_by_field_name("expression"))
}

fn is_valid_ident_root(s: &str) -> bool {
    !s.is_empty()
        && !s.contains(['(', ')', '[', ']', '{', '}', ' ', '\t', '\n', '\r'])
        && !matches!(s, "this" | "self" | "super" | "true" | "false" | "null" | "undefined" | "None")
}

fn extract_callee_info(b: &mut CfgBuilder, call_node: Node, bytes: &[u8]) -> (Option<String>, Option<usize>) {
    let target = call_node
        .child_by_field_name("function")
        .or_else(|| call_node.child_by_field_name("constructor"))
        .or_else(|| call_node.child_by_field_name("object"));

    // Java `method_invocation` has `object` + `name` separately
    if call_node.kind() == "method_invocation" {
        let name = call_node
            .child_by_field_name("name")
            .and_then(|n| n.utf8_text(bytes).ok())
            .map(|s| s.to_string());
        if let Some(obj) = call_node.child_by_field_name("object") {
            let obj_txt = obj.utf8_text(bytes).unwrap_or("").trim();
            let root = obj_txt.split('.').next().unwrap_or(obj_txt).trim();
            let recv = is_valid_ident_root(root).then(|| b.resolve_or_synth_binding(root));
            let dotted = name.map(|m| format!("{obj_txt}.{m}"));
            return (dotted, recv);
        }
        return (name, None);
    }

    let Some(t) = target else {
        return (None, None);
    };
    let raw = t.utf8_text(bytes).unwrap_or("").trim().replace("?.", ".");
    if raw.is_empty() {
        return (None, None);
    }
    let root_name = raw.split('.').next().unwrap_or("").trim();
    let recv = if raw.contains('.') && is_valid_ident_root(root_name) {
        Some(b.resolve_or_synth_binding(root_name))
    } else {
        None
    };
    (Some(raw), recv)
}

fn extract_member_read(b: &mut CfgBuilder, node: Node, bytes: &[u8]) -> Option<(usize, String)> {
    let obj = member_object_child(node)?;
    let prop = node
        .child_by_field_name("property")
        .or_else(|| node.child_by_field_name("attribute"))
        .or_else(|| node.child_by_field_name("field"))
        .or_else(|| node.child_by_field_name("name"))?;

    let root_txt = obj.utf8_text(bytes).ok()?.trim();
    let root_ident = root_txt.split('.').next().unwrap_or(root_txt).trim();
    if !is_valid_ident_root(root_ident) {
        return None;
    }
    let prop_txt = prop.utf8_text(bytes).ok()?.trim().to_string();
    let obj_idx = b.resolve_or_synth_binding(root_ident);
    Some((obj_idx, prop_txt))
}

fn extract_first_string_arg(call_node: Node, bytes: &[u8]) -> Option<String> {
    let args = call_node.child_by_field_name("arguments")?;
    let first = args.named_child(0)?;
    if matches!(first.kind(), "string" | "string_literal") {
        let s = first.utf8_text(bytes).ok()?.trim();
        return Some(s.trim_matches(&['"', '\'', '`'][..]).to_string());
    }
    None
}

fn collect_declared_pattern_names(node: Node, bytes: &[u8]) -> Vec<(String, u32, u32)> {
    let mut out = Vec::new();
    let mut stack = vec![node];
    while let Some(n) = stack.pop() {
        match n.kind() {
            "identifier" | "shorthand_property_identifier_pattern" | "variable_name" | "simple_identifier" => {
                if let Ok(t) = n.utf8_text(bytes) {
                    let s = t.trim();
                    if !s.is_empty() && !matches!(s, "self" | "cls" | "_") {
                        out.push((
                            s.to_string(),
                            n.start_position().row as u32 + 1,
                            n.start_position().column as u32,
                        ));
                    }
                }
            }
            "typed_parameter"
            | "default_parameter"
            | "typed_default_parameter"
            | "required_parameter"
            | "optional_parameter"
            | "parameter"
            | "formal_parameter"
            | "spread_parameter"
            | "parameter_declaration"
            | "variadic_parameter_declaration"
            | "simple_parameter"
            | "keyword_parameter"
            | "pointer_declarator"
            | "reference_declarator"
            | "variable_declarator" => {
                let mut pushed = false;
                if let Some(pat) = n.child_by_field_name("pattern") {
                    stack.push(pat);
                    pushed = true;
                } else {
                    let mut cursor = n.walk();
                    let names: Vec<_> = n.children_by_field_name("name", &mut cursor).collect();
                    if !names.is_empty() {
                        for nm in names.into_iter().rev() {
                            stack.push(nm);
                        }
                        pushed = true;
                    } else if let Some(decl) = n.child_by_field_name("declarator") {
                        stack.push(decl);
                        pushed = true;
                    }
                }
                if !pushed {
                    // Fallback for spread/pointer/variadic wrappers: skip explicit type subtrees.
                    for i in (0..n.named_child_count()).rev() {
                        if let Some(ch) = n.named_child(i) {
                            let k = ch.kind();
                            if !k.ends_with("type")
                                && !k.contains("type_")
                                && !matches!(k, "modifiers" | "annotation" | "marker_annotation")
                            {
                                stack.push(ch);
                            }
                        }
                    }
                }
            }
            "object_pattern" | "array_pattern" | "tuple_pattern" | "rest_pattern"
            | "list_splat_pattern" | "expression_list" | "identifier_list" => {
                for i in (0..n.named_child_count()).rev() {
                    if let Some(ch) = n.named_child(i) {
                        stack.push(ch);
                    }
                }
            }
            _ => {}
        }
    }
    out
}

fn push_def(facts: &mut StatementFacts, idx: usize, in_conditional: bool) {
    if idx == usize::MAX {
        return;
    }
    if in_conditional {
        if !facts.may_defs.contains(&idx) {
            facts.may_defs.push(idx);
        }
    } else if !facts.defs.contains(&idx) {
        facts.defs.push(idx);
    }
}

fn push_use(facts: &mut StatementFacts, idx: usize) {
    if idx != usize::MAX && !facts.uses.contains(&idx) {
        facts.uses.push(idx);
    }
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    let mut out = String::new();
    for (i, ch) in s.chars().enumerate() {
        if i >= max_chars {
            out.push_str("...");
            break;
        }
        out.push(ch);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use tree_sitter::Parser;

    #[test]
    fn builds_ts_cfg_with_branch_loop_finally_and_sites() {
        let src = r#"
function process(req, db) {
  let raw = req.body;
  if (!raw) {
    return null;
  }
  let safe = escapeHtml(raw);
  try {
    db.query(raw);
    if (raw.length > 0) {
      return res.send(escapeHtml(raw));
    }
  } finally {
    cleanup();
  }
  return safe;
}
"#;
        let mut p = Parser::new();
        p.set_language(&tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into())
            .unwrap();
        let tree = p.parse(src, None).unwrap();
        let cfgs = extract_function_cfgs("src/handler.ts", LanguageId::TypeScript, tree.root_node(), src.as_bytes());
        assert_eq!(cfgs.len(), 1);
        let cfg = &cfgs[0];
        assert_eq!(cfg.function_name, "process");
        assert!(cfg.blocks.len() >= 4);
        assert!(cfg.edges.iter().any(|e| e.kind == CfgEdgeKind::CondTrue));
        assert!(cfg.edges.iter().any(|e| e.kind == CfgEdgeKind::CondFalse));
        assert!(cfg.edges.iter().any(|e| e.kind == CfgEdgeKind::Return));
        assert!(cfg.edges.iter().any(|e| e.kind == CfgEdgeKind::FinallyReturn));
        assert!(cfg.bindings.iter().any(|b| b.name == "raw"));
        assert!(cfg.bindings.iter().any(|b| b.name == "safe"));
        let all_sites: Vec<_> = cfg
            .blocks
            .iter()
            .flat_map(|b| b.statements.iter().flat_map(|s| s.sites.iter()))
            .collect();
        assert!(all_sites.iter().any(|s| s.kind == SiteKind::MemberRead && s.property.as_deref() == Some("body")));
        assert!(all_sites.iter().any(|s| s.callee.as_deref() == Some("db.query")));
    }

    #[test]
    fn harvests_chained_calls_nested_members_and_cross_lang_params() {
        // 1. TypeScript chained receiver call + nested req.body.cmd
        let ts_src = r#"
function forwardShellCommand(req) {
  const cmd = req.body.cmd;
  return execSync(cmd).toString();
}
"#;
        let mut p = Parser::new();
        p.set_language(&tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into()).unwrap();
        let tree = p.parse(ts_src, None).unwrap();
        let cfgs = extract_function_cfgs("src/handler.ts", LanguageId::TypeScript, tree.root_node(), ts_src.as_bytes());
        assert_eq!(cfgs.len(), 1);
        let all_sites: Vec<_> = cfgs[0]
            .blocks
            .iter()
            .flat_map(|b| b.statements.iter().flat_map(|s| s.sites.iter()))
            .collect();
        assert!(
            all_sites.iter().any(|s| s.kind == SiteKind::MemberRead && s.property.as_deref() == Some("body")),
            "expected nested MemberRead(req, body), got {all_sites:?}"
        );
        assert!(
            all_sites.iter().any(|s| s.kind == SiteKind::Call && s.callee.as_deref() == Some("execSync")),
            "expected chained inner Call(execSync), got {all_sites:?}"
        );
        assert!(
            !cfgs[0].bindings.iter().any(|b| b.name.contains("execSync(")),
            "should not create bogus binding containing parens: {:?}",
            cfgs[0].bindings
        );

        // 2. Java formal_parameter
        let java_src = r#"
class LedgerService {
  void run(String sql, int limit) {
    stmt.execute(sql);
  }
}
"#;
        p.set_language(&tree_sitter_java::LANGUAGE.into()).unwrap();
        let jtree = p.parse(java_src, None).unwrap();
        let jcfgs = extract_function_cfgs("LedgerService.java", LanguageId::Java, jtree.root_node(), java_src.as_bytes());
        assert_eq!(jcfgs.len(), 1);
        assert!(jcfgs[0].bindings.iter().any(|b| b.name == "sql" && b.kind == BindingKind::Param && b.formal_index == Some(0)));
        assert!(jcfgs[0].bindings.iter().any(|b| b.name == "limit" && b.kind == BindingKind::Param && b.formal_index == Some(1)));

        // 3. Go parameter_declaration (`a, b string`)
        let go_src = r#"
package main
func runQuery(a, b string) string {
  return a + b
}
"#;
        p.set_language(&tree_sitter_go::LANGUAGE.into()).unwrap();
        let gtree = p.parse(go_src, None).unwrap();
        let gcfgs = extract_function_cfgs("main.go", LanguageId::Go, gtree.root_node(), go_src.as_bytes());
        assert_eq!(gcfgs.len(), 1);
        assert!(gcfgs[0].bindings.iter().any(|b| b.name == "a" && b.kind == BindingKind::Param));
        assert!(gcfgs[0].bindings.iter().any(|b| b.name == "b" && b.kind == BindingKind::Param));
    }
}
