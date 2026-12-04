//! Program Dependence Graph (PDG) analytics:
//! - Cooper-Harvey-Kennedy iterative Post-Dominators (`compute_post_dominators`)
//! - Exit-reachability soundness precondition (`is_exit_reachable_from_all_blocks`)
//! - Ferrante / Cytron Reverse-DF Control Dependence Graph (`compute_control_dependence`)
//! - Throw-aware iterative + intra-block Reaching Definitions (`compute_reaching_defs`)
//! - Kind-aware Intra-procedural & Inter-procedural Taint Tracking + Sanitizer Kills
//! - Forward & Inter-procedural PDG Statement Impact Slicing (`pdg_query`, `compute_pdg_impact`, `explain_taint`)

use petgraph::Direction;
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};

use vg_core::pdg::{
    BasicBlockKind, BindingKind, CdgLabel, CfgEdgeKind, ControlDepEdge, FunctionCfg,
    FunctionPdgFunctionMeta, FunctionPdgSummary, PdgImpactReport, PdgIndexData, PdgQueryMode,
    PdgQueryReport, PdgStatementImpact, PdgStats, ReachingDefEdge, SanitizerKill, SinkKind,
    SiteArgOccurrence, SiteKind, SiteRecord, StatementFacts, TaintExplainReport, TaintFinding,
    TaintHop,
};
use vg_core::{ExtractedFile, LanguageId, RelationKind, RiskLevel};

use crate::CodeGraph;

pub const NO_IPDOM: isize = -1;
pub const TAINT_MODEL_VERSION: &str = "vg-pdg-taint-v3";
const INTERPROC_DEPTH_BUDGET: usize = 3;
const INTERPROC_NODE_BUDGET: usize = 5000;

/// Precondition for sound post-dominance: every block forward-reachable from ENTRY
/// must be able to reach EXIT in the CFG.
pub fn is_exit_reachable_from_all_blocks(cfg: &FunctionCfg) -> bool {
    let n = cfg.blocks.len();
    if n == 0 {
        return true;
    }
    if cfg.entry_index >= n || cfg.exit_index >= n {
        return false;
    }

    let mut succ = vec![Vec::new(); n];
    let mut pred = vec![Vec::new(); n];
    for e in &cfg.edges {
        if e.from < n && e.to < n {
            succ[e.from].push(e.to);
            pred[e.to].push(e.from);
        }
    }

    let reach = |start: usize, adj: &[Vec<usize>]| -> Vec<bool> {
        let mut seen = vec![false; n];
        let mut stack = vec![start];
        seen[start] = true;
        while let Some(b) = stack.pop() {
            for &next in &adj[b] {
                if !seen[next] {
                    seen[next] = true;
                    stack.push(next);
                }
            }
        }
        seen
    };

    let from_entry = reach(cfg.entry_index, &succ);
    let can_reach_exit = reach(cfg.exit_index, &pred);
    for i in 0..n {
        if from_entry[i] && !can_reach_exit[i] {
            return false;
        }
    }
    true
}

/// Cooper-Harvey-Kennedy iterative immediate post-dominators over the reverse CFG rooted at EXIT.
pub fn compute_post_dominators(cfg: &FunctionCfg) -> Vec<isize> {
    let n = cfg.blocks.len();
    let exit = cfg.exit_index;
    if n == 0 || exit >= n {
        return vec![NO_IPDOM; n];
    }

    let mut cfg_preds = vec![Vec::new(); n];
    let mut cfg_succs = vec![Vec::new(); n];
    for e in &cfg.edges {
        if e.from < n && e.to < n {
            cfg_succs[e.from].push(e.to);
            cfg_preds[e.to].push(e.from);
        }
    }
    for l in &mut cfg_preds {
        l.sort_unstable();
        l.dedup();
    }
    for l in &mut cfg_succs {
        l.sort_unstable();
        l.dedup();
    }

    // Iterative DFS postorder of reverse CFG rooted at EXIT (follows `cfg_preds`)
    let mut post_num = vec![-1isize; n];
    let mut postorder = Vec::with_capacity(n);
    let mut visited = vec![false; n];
    let mut stack: Vec<(usize, usize)> = vec![(exit, 0)];
    visited[exit] = true;

    while let Some((node, child_idx)) = stack.last_mut() {
        let cur = *node;
        let rev_succs = &cfg_preds[cur];
        if *child_idx < rev_succs.len() {
            let next = rev_succs[*child_idx];
            *child_idx += 1;
            if !visited[next] {
                visited[next] = true;
                stack.push((next, 0));
            }
        } else {
            post_num[cur] = postorder.len() as isize;
            postorder.push(cur);
            stack.pop();
        }
    }

    let rpo: Vec<usize> = postorder.into_iter().rev().collect();
    let mut ipdom = vec![NO_IPDOM; n];
    ipdom[exit] = exit as isize;

    let intersect = |ipdom: &[isize], a: usize, b: usize| -> usize {
        let mut f1 = a;
        let mut f2 = b;
        let mut steps = 0usize;
        let limit = n * 4 + 16;
        while f1 != f2 && steps < limit {
            steps += 1;
            while post_num[f1] < post_num[f2] {
                let p = ipdom[f1];
                if p < 0 {
                    return exit;
                }
                f1 = p as usize;
            }
            while post_num[f2] < post_num[f1] {
                let p = ipdom[f2];
                if p < 0 {
                    return exit;
                }
                f2 = p as usize;
            }
        }
        f1
    };

    let mut changed = true;
    let mut iters = 0usize;
    while changed && iters < n * 4 + 16 {
        changed = false;
        iters += 1;
        for &b in &rpo {
            if b == exit {
                continue;
            }
            let mut new_ipdom = NO_IPDOM;
            for &s in &cfg_succs[b] {
                if ipdom[s] != NO_IPDOM {
                    new_ipdom = if new_ipdom == NO_IPDOM {
                        s as isize
                    } else {
                        intersect(&ipdom, s, new_ipdom as usize) as isize
                    };
                }
            }
            if new_ipdom != NO_IPDOM && ipdom[b] != new_ipdom {
                ipdom[b] = new_ipdom;
                changed = true;
            }
        }
    }

    ipdom[exit] = NO_IPDOM;
    ipdom
}

#[derive(Default, Clone, Copy)]
struct ArmSenses {
    has_true_arm: bool,
    has_false_arm: bool,
}

fn build_arm_senses(cfg: &FunctionCfg) -> Vec<ArmSenses> {
    let n = cfg.blocks.len();
    let mut senses = vec![ArmSenses::default(); n];
    for e in &cfg.edges {
        if e.from >= n {
            continue;
        }
        match e.kind {
            CfgEdgeKind::CondTrue | CfgEdgeKind::SwitchCase => senses[e.from].has_true_arm = true,
            CfgEdgeKind::CondFalse => senses[e.from].has_false_arm = true,
            _ => {}
        }
    }
    senses
}

fn label_for(kind: CfgEdgeKind, controller: ArmSenses) -> CdgLabel {
    match kind {
        CfgEdgeKind::CondTrue | CfgEdgeKind::SwitchCase => CdgLabel::True,
        CfgEdgeKind::CondFalse => CdgLabel::False,
        _ => {
            if controller.has_true_arm {
                CdgLabel::False
            } else if controller.has_false_arm {
                CdgLabel::True
            } else {
                CdgLabel::False
            }
        }
    }
}

/// Ferrante / Cytron reverse-CFG post-dominance frontier control dependence (`O(N + E + output)`).
pub fn compute_control_dependence(
    function_id: &str,
    function_name: &str,
    cfg: &FunctionCfg,
    ipdom: &[isize],
    max_edges: usize,
) -> Vec<ControlDepEdge> {
    let n = cfg.blocks.len();
    if n == 0 || !is_exit_reachable_from_all_blocks(cfg) {
        return Vec::new();
    }

    let arm_senses = build_arm_senses(cfg);
    let mut children = vec![Vec::new(); n];
    let mut in_edges: Vec<Vec<(usize, CfgEdgeKind)>> = vec![Vec::new(); n];

    for b in 0..n {
        let ip = ipdom[b];
        if ip >= 0 && (ip as usize) < n {
            children[ip as usize].push(b);
        }
    }
    for e in &cfg.edges {
        if e.from < n && e.to < n {
            in_edges[e.to].push((e.from, e.kind));
        }
    }

    // Bottom-up postorder over the post-dom tree
    let mut dfs = Vec::new();
    for (r, &ip) in ipdom.iter().enumerate() {
        if ip == NO_IPDOM {
            dfs.push(r);
        }
    }
    let mut preorder = Vec::with_capacity(n);
    while let Some(x) = dfs.pop() {
        preorder.push(x);
        for &c in &children[x] {
            dfs.push(c);
        }
    }
    let order: Vec<usize> = preorder.into_iter().rev().collect();

    let mut pdf: Vec<BTreeMap<usize, BTreeSet<CdgLabel>>> = vec![BTreeMap::new(); n];
    for &x in &order {
        for &(a, kind) in &in_edges[x] {
            if a != x && ipdom[a] != x as isize {
                pdf[x]
                    .entry(a)
                    .or_default()
                    .insert(label_for(kind, arm_senses[a]));
            }
        }
        let child_list = children[x].clone();
        for z in child_list {
            let z_entries: Vec<(usize, BTreeSet<CdgLabel>)> =
                pdf[z].iter().map(|(&a, ls)| (a, ls.clone())).collect();
            for (a, labels) in z_entries {
                if ipdom[a] != x as isize {
                    let set = pdf[x].entry(a).or_default();
                    for l in labels {
                        set.insert(l);
                    }
                }
            }
        }
    }

    // Detect guard controllers: controllers that have a sibling early-exit block
    let mut early_exit_controllers = FxHashSet::default();
    for e in &cfg.edges {
        if e.from < n && e.to < n && cfg.blocks[e.to].is_early_exit {
            early_exit_controllers.insert(e.from);
        }
    }

    let mut raw: Vec<(usize, usize, CdgLabel)> = Vec::new();
    for (x, map) in pdf.iter().enumerate() {
        for (&a, labels) in map {
            for &label in labels {
                raw.push((a, x, label));
            }
        }
    }
    raw.sort_unstable();
    raw.dedup();
    if max_edges > 0 && raw.len() > max_edges {
        raw.truncate(max_edges);
    }

    raw.into_iter()
        .filter_map(|(ctrl, dep, label)| {
            let cb = cfg.blocks.get(ctrl)?;
            let db = cfg.blocks.get(dep)?;
            if cb.kind == BasicBlockKind::Entry || db.kind == BasicBlockKind::Exit {
                return None;
            }
            Some(ControlDepEdge {
                function_id: function_id.to_string(),
                function_name: function_name.to_string(),
                file_path: cfg.file_path.clone(),
                controller_block: ctrl,
                controller_line: cb.start_line,
                controller_text: cb.text.clone(),
                dependent_block: dep,
                dependent_line: db.start_line,
                dependent_text: db.text.clone(),
                label,
                guard: early_exit_controllers.contains(&ctrl),
            })
        })
        .collect()
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
struct DefPoint {
    block: usize,
    line: u32,
    reason: &'static str,
}

/// Forward iterative + intra-block throw-aware Reaching Definitions.
pub fn compute_reaching_defs(
    function_id: &str,
    function_name: &str,
    cfg: &FunctionCfg,
    max_edges: usize,
) -> Vec<ReachingDefEdge> {
    let n = cfg.blocks.len();
    let num_vars = cfg.bindings.len();
    if n == 0 || num_vars == 0 {
        return Vec::new();
    }

    let mut cfg_succs: Vec<Vec<(usize, CfgEdgeKind)>> = vec![Vec::new(); n];
    for e in &cfg.edges {
        if e.from < n && e.to < n {
            cfg_succs[e.from].push((e.to, e.kind));
        }
    }

    let mut out_edges: Vec<ReachingDefEdge> = Vec::new();
    let mut dedup: FxHashSet<(usize, usize, usize, u32, u32)> = FxHashSet::default();

    let push_edge = |out: &mut Vec<ReachingDefEdge>,
                     dedup: &mut FxHashSet<(usize, usize, usize, u32, u32)>,
                     bidx: usize,
                     from_blk: usize,
                     to_blk: usize,
                     def_line: u32,
                     use_line: u32,
                     reason: &str| {
        if max_edges > 0 && out.len() >= max_edges {
            return;
        }
        if dedup.insert((bidx, from_blk, to_blk, def_line, use_line)) {
            if let Some(binding) = cfg.bindings.get(bidx) {
                out.push(ReachingDefEdge {
                    function_id: function_id.to_string(),
                    function_name: function_name.to_string(),
                    file_path: cfg.file_path.clone(),
                    variable: binding.name.clone(),
                    binding_idx: bidx,
                    from_block: from_blk,
                    to_block: to_blk,
                    def_line,
                    use_line,
                    reason: reason.to_string(),
                });
            }
        }
    };

    // Per-block reaching def sets: var -> set of DefPoint
    type BlockDefs = Vec<BTreeSet<DefPoint>>;
    let mut in_defs: Vec<BlockDefs> = vec![vec![BTreeSet::new(); num_vars]; n];
    let mut out_norm: Vec<BlockDefs> = vec![vec![BTreeSet::new(); num_vars]; n];
    let mut out_throw: Vec<BlockDefs> = vec![vec![BTreeSet::new(); num_vars]; n];

    // Seed entry params/functions/module bindings at ENTRY block
    if cfg.entry_index < n {
        for (idx, b) in cfg.bindings.iter().enumerate() {
            if matches!(
                b.kind,
                BindingKind::Param | BindingKind::Function | BindingKind::Class | BindingKind::Module
            ) && !b.synthetic
            {
                out_norm[cfg.entry_index][idx].insert(DefPoint {
                    block: cfg.entry_index,
                    line: b.decl_line,
                    reason: "param",
                });
                out_throw[cfg.entry_index][idx].insert(DefPoint {
                    block: cfg.entry_index,
                    line: b.decl_line,
                    reason: "param",
                });
            }
        }
    }

    let mut preds_with_kind: Vec<Vec<(usize, CfgEdgeKind)>> = vec![Vec::new(); n];
    for e in &cfg.edges {
        if e.from < n && e.to < n {
            preds_with_kind[e.to].push((e.from, e.kind));
        }
    }

    // Fixpoint worklist over blocks
    let mut changed = true;
    let mut rounds = 0usize;
    let max_rounds = (n * 8).max(32);
    while changed && rounds < max_rounds {
        changed = false;
        rounds += 1;

        for b in 0..n {
            if b != cfg.entry_index {
                let mut merged = vec![BTreeSet::new(); num_vars];
                for &(p, kind) in &preds_with_kind[b] {
                    let src_set = if kind == CfgEdgeKind::Throw {
                        &out_throw[p]
                    } else {
                        &out_norm[p]
                    };
                    for v in 0..num_vars {
                        for dp in &src_set[v] {
                            merged[v].insert(dp.clone());
                        }
                    }
                }
                if merged != in_defs[b] {
                    in_defs[b] = merged;
                    changed = true;
                }
            }

            if b == cfg.entry_index {
                continue;
            }

            let mut cur_norm = in_defs[b].clone();
            let mut cur_throw = in_defs[b].clone();

            for stmt in &cfg.blocks[b].statements {
                // Throw path preserves pre-throw definitions along with may_defs
                for &d in &stmt.defs {
                    if d < num_vars {
                        let dp = DefPoint {
                            block: b,
                            line: stmt.line,
                            reason: "flow",
                        };
                        cur_norm[d].clear();
                        cur_norm[d].insert(dp.clone());
                        cur_throw[d].insert(dp);
                    }
                }
                for &md in &stmt.may_defs {
                    if md < num_vars {
                        let dp = DefPoint {
                            block: b,
                            line: stmt.line,
                            reason: "may-def",
                        };
                        cur_norm[md].insert(dp.clone());
                        cur_throw[md].insert(dp);
                    }
                }
            }

            if cur_norm != out_norm[b] || cur_throw != out_throw[b] {
                out_norm[b] = cur_norm;
                out_throw[b] = cur_throw;
                changed = true;
            }
        }
    }

    // Emit def -> use edges (both cross-block and intra-block sequential)
    let is_backedge = |from_b: usize, to_b: usize| -> bool {
        cfg.edges
            .iter()
            .any(|e| e.from == from_b && e.to == to_b && e.kind == CfgEdgeKind::LoopBack)
    };

    for (b_idx, block) in cfg.blocks.iter().enumerate() {
        let mut active = in_defs[b_idx].clone();
        for stmt in &block.statements {
            for &u in &stmt.uses {
                if u >= num_vars {
                    continue;
                }
                for dp in &active[u] {
                    let reason = if dp.block == b_idx {
                        "intra-block"
                    } else if dp.block == cfg.entry_index && dp.reason == "param" {
                        "param"
                    } else if is_backedge(dp.block, b_idx) || dp.line > stmt.line {
                        "loop"
                    } else {
                        dp.reason
                    };
                    push_edge(
                        &mut out_edges,
                        &mut dedup,
                        u,
                        dp.block,
                        b_idx,
                        dp.line,
                        stmt.line,
                        reason,
                    );
                }
            }
            for &d in &stmt.defs {
                if d < num_vars {
                    active[d].clear();
                    active[d].insert(DefPoint {
                        block: b_idx,
                        line: stmt.line,
                        reason: "intra-block",
                    });
                }
            }
            for &md in &stmt.may_defs {
                if md < num_vars {
                    active[md].insert(DefPoint {
                        block: b_idx,
                        line: stmt.line,
                        reason: "may-def",
                    });
                }
            }
        }
    }

    out_edges.sort_by(|a, b| {
        a.def_line
            .cmp(&b.def_line)
            .then_with(|| a.use_line.cmp(&b.use_line))
            .then_with(|| a.variable.cmp(&b.variable))
            .then_with(|| a.from_block.cmp(&b.from_block))
            .then_with(|| a.to_block.cmp(&b.to_block))
    });
    out_edges
}

#[derive(Clone, Debug)]
struct TaintOrigin {
    source_kind: String,
    source_name: String,
    source_line: u32,
    origin_param: Option<usize>,
    hops: Vec<TaintHop>,
}

#[derive(Clone, Debug)]
struct VarTaintState {
    origin: TaintOrigin,
    /// SinkKinds neutralized across ALL paths reaching the current program point.
    neutralized: BTreeSet<SinkKind>,
}

#[derive(Clone, Debug)]
struct ParamToSinkRule {
    param_idx: usize,
    sink_kind: SinkKind,
    sink_name: String,
    sink_line: u32,
    callee_hops: Vec<TaintHop>,
}

#[derive(Clone, Debug, Default)]
struct FunctionTaintSummary {
    function_id: String,
    function_name: String,
    file_path: String,
    language: LanguageId,
    param_to_return: BTreeSet<usize>,
    param_to_sinks: Vec<ParamToSinkRule>,
    returns_source: Option<TaintOrigin>,
}

fn match_member_source(cfg: &FunctionCfg, site: &SiteRecord) -> Option<(String, String)> {
    if site.kind != SiteKind::MemberRead {
        return None;
    }
    let obj_name = site
        .object
        .and_then(|idx| cfg.bindings.get(idx))
        .map(|b| b.name.as_str())?;
    let prop = site.property.as_deref()?;

    let req_obj = matches!(
        obj_name,
        "req" | "request" | "httpRequest" | "ctx" | "context" | "r" | "c" | "event" | "$_GET"
            | "$_POST" | "$_REQUEST" | "Request" | "params"
    ) || obj_name.ends_with("Request")
        || obj_name.ends_with("Req");

    let user_prop = matches!(
        prop,
        "body"
            | "query"
            | "params"
            | "headers"
            | "cookies"
            | "url"
            | "path"
            | "rawBody"
            | "files"
            | "args"
            | "form"
            | "json"
            | "data"
            | "values"
            | "GET"
            | "POST"
            | "query_params"
            | "path_params"
            | "RawQuery"
            | "Body"
            | "Query"
            | "Form"
            | "Headers"
            | "argv"
    );

    if req_obj && user_prop {
        Some((
            "remote-input".to_string(),
            format!("{obj_name}.{prop}"),
        ))
    } else if matches!(obj_name, "process") && prop == "argv" {
        Some(("cli-input".to_string(), "process.argv".to_string()))
    } else if matches!(obj_name, "window" | "document") && matches!(prop, "location" | "search" | "hash") {
        Some(("dom-input".to_string(), format!("{obj_name}.{prop}")))
    } else {
        None
    }
}

fn match_call_source(site: &SiteRecord) -> Option<(String, String)> {
    if site.kind != SiteKind::Call {
        return None;
    }
    let callee = site.callee.as_deref()?;
    let lower = callee.to_ascii_lowercase();
    if lower.starts_with("req.")
        || lower.starts_with("request.")
        || lower.starts_with("ctx.request.")
        || lower.starts_with("httprequest.")
        || lower.starts_with("r.url.query")
        || lower.starts_with("r.formvalue")
        || lower.starts_with("r.postformvalue")
        || lower.starts_with("c.query")
        || lower.starts_with("c.param")
        || lower.starts_with("c.shouldbind")
    {
        let method = callee.rsplit('.').next().unwrap_or(callee);
        if matches!(
            method,
            "get"
                | "json"
                | "text"
                | "formData"
                | "get_json"
                | "getParameter"
                | "getHeader"
                | "getQueryString"
                | "FormValue"
                | "PostFormValue"
                | "Query"
                | "Param"
                | "Get"
                | "header"
                | "param"
                | "query"
                | "body"
                | "into_inner"
                | "query_string"
        ) || lower.contains(".args.get")
            || lower.contains(".form.get")
        {
            return Some(("remote-input".to_string(), callee.to_string()));
        }
    }
    if matches!(callee, "input" | "raw_input" | "io.ReadAll") {
        return Some(("external-input".to_string(), callee.to_string()));
    }
    None
}

fn match_sanitizer(site: &SiteRecord) -> Option<(String, Vec<SinkKind>)> {
    if site.kind != SiteKind::Call {
        return None;
    }
    let callee = site.callee.as_deref()?;
    let short = callee.rsplit(&['.', ':'][..]).next().unwrap_or(callee);

    if matches!(
        callee,
        "DOMPurify.sanitize" | "he.encode" | "html.escape" | "markupsafe.escape" | "validator.escape"
    ) || matches!(
        short,
        "escapeHtml" | "escapeHTML" | "sanitizeHtml" | "sanitizeHTML" | "encodeURIComponent" | "xss"
    ) {
        return Some((callee.to_string(), vec![SinkKind::Xss]));
    }
    if matches!(
        callee,
        "path.basename" | "filepath.Base" | "os.path.basename" | "Path.basename"
    ) || matches!(short, "basename" | "Base" | "sanitizeFilename")
    {
        return Some((callee.to_string(), vec![SinkKind::PathTraversal]));
    }
    if matches!(callee, "shlex.quote" | "shellEscape" | "shellQuote")
        || matches!(short, "shellQuote" | "escapeShellArg" | "escapeshellarg" | "escapeshellcmd")
    {
        return Some((callee.to_string(), vec![SinkKind::CommandInjection]));
    }
    if matches!(
        callee,
        "sqlstring.escape" | "mysql.escape" | "pg.escapeLiteral" | "pg.escapeIdentifier"
    ) || matches!(short, "escapeLiteral" | "escapeIdentifier" | "escapeSql")
    {
        return Some((callee.to_string(), vec![SinkKind::SqlInjection]));
    }
    if matches!(
        short,
        "Number" | "parseInt" | "parseFloat" | "int" | "float" | "Boolean" | "bool"
    ) {
        return Some((
            callee.to_string(),
            vec![
                SinkKind::CommandInjection,
                SinkKind::CodeInjection,
                SinkKind::PathTraversal,
                SinkKind::SqlInjection,
                SinkKind::Xss,
            ],
        ));
    }
    None
}

fn match_sink(site: &SiteRecord, file_imports: &[String]) -> Option<(SinkKind, String)> {
    let callee = site.callee.as_deref()?;
    let short = callee.rsplit(&['.', ':'][..]).next().unwrap_or(callee);
    let imports_lower: Vec<String> = file_imports.iter().map(|s| s.to_ascii_lowercase()).collect();
    let has_import = |pkg: &str| imports_lower.iter().any(|i| i.contains(pkg));

    // Command Injection
    if matches!(
        callee,
        "execSync"
            | "execFile"
            | "execFileSync"
            | "child_process.exec"
            | "child_process.execSync"
            | "child_process.spawn"
            | "child_process.spawnSync"
            | "os.system"
            | "os.popen"
            | "subprocess.run"
            | "subprocess.call"
            | "subprocess.Popen"
            | "exec.Command"
            | "Command::new"
            | "shell_exec"
            | "passthru"
    ) || (matches!(short, "exec" | "execSync" | "spawn" | "spawnSync")
        && (has_import("child_process")
            || callee.starts_with("cp.")
            || callee.starts_with("child")
            || callee.starts_with("Runtime")))
        || (callee == "system" && !file_imports.is_empty())
    {
        return Some((SinkKind::CommandInjection, callee.to_string()));
    }

    // Code Injection
    if matches!(
        callee,
        "eval" | "Function" | "vm.runInNewContext" | "vm.runInThisContext" | "vm.runInContext"
    ) {
        if callee == "Function" && site.kind != SiteKind::New {
            // Bare `Function()` vs `new Function(...)`
        } else {
            return Some((SinkKind::CodeInjection, callee.to_string()));
        }
    }

    // Path Traversal
    if matches!(
        callee,
        "fs.readFile"
            | "fs.readFileSync"
            | "fs.writeFile"
            | "fs.writeFileSync"
            | "fs.createReadStream"
            | "fs.unlink"
            | "fs.unlinkSync"
            | "fs.rm"
            | "fs.promises.readFile"
            | "os.Open"
            | "os.ReadFile"
            | "os.WriteFile"
            | "Files.readString"
            | "Files.write"
            | "std::fs::read_to_string"
            | "std::fs::write"
            | "File::open"
            | "File.ReadAllText"
            | "res.sendFile"
            | "res.download"
            | "response.sendFile"
    ) || (matches!(short, "readFile" | "readFileSync" | "writeFile" | "writeFileSync")
        && (has_import("fs") || callee.starts_with("fs.")))
        || callee == "open" && site.kind == SiteKind::Call
    {
        return Some((SinkKind::PathTraversal, callee.to_string()));
    }

    // SQL Injection
    if matches!(
        short,
        "query" | "queryRaw" | "rawQuery" | "execute" | "executeQuery" | "executeUpdate" | "Exec" | "raw"
    ) || (callee.contains("cursor.") && short == "execute")
        || callee.contains("sequelize.query")
        || callee.contains("knex.raw")
    {
        if callee != "res.query" && callee != "request.query" {
            return Some((SinkKind::SqlInjection, callee.to_string()));
        }
    }

    // XSS
    if matches!(
        callee,
        "res.send"
            | "res.write"
            | "res.end"
            | "res.html"
            | "response.send"
            | "response.write"
            | "document.write"
            | "document.writeln"
            | "Markup"
            | "render_template_string"
            | "template.HTML"
    ) || (matches!(short, "send" | "html" | "write")
        && (callee.starts_with("res.") || callee.starts_with("reply.") || callee.starts_with("w.")))
    {
        return Some((SinkKind::Xss, callee.to_string()));
    }

    None
}

fn join_states(
    a: &FxHashMap<usize, VarTaintState>,
    b: &FxHashMap<usize, VarTaintState>,
) -> FxHashMap<usize, VarTaintState> {
    let mut out = a.clone();
    for (&k, vb) in b {
        match out.get_mut(&k) {
            None => {
                out.insert(k, vb.clone());
            }
            Some(va) => {
                // Monotone intersection of neutralized sink kinds: if EITHER path failed to neutralize, it's NOT neutralized!
                let inter: BTreeSet<SinkKind> = va
                    .neutralized
                    .intersection(&vb.neutralized)
                    .copied()
                    .collect();
                va.neutralized = inter;
            }
        }
    }
    out
}

fn states_equal(
    a: &FxHashMap<usize, VarTaintState>,
    b: &FxHashMap<usize, VarTaintState>,
) -> bool {
    if a.len() != b.len() {
        return false;
    }
    for (k, va) in a {
        let Some(vb) = b.get(k) else {
            return false;
        };
        if va.neutralized != vb.neutralized || va.origin.source_name != vb.origin.source_name {
            return false;
        }
    }
    true
}

fn is_return_block_text(text: &str) -> bool {
    let t = text.trim();
    t.starts_with("return ") || t == "return" || t.starts_with("return;")
}

fn analyze_function_taint(
    function_id: &str,
    function_name: &str,
    cfg: &FunctionCfg,
    file_imports: &[String],
    seed_params: bool,
) -> (
    Vec<TaintFinding>,
    Vec<SanitizerKill>,
    FunctionTaintSummary,
) {
    let n = cfg.blocks.len();
    let mut summary = FunctionTaintSummary {
        function_id: function_id.to_string(),
        function_name: function_name.to_string(),
        file_path: cfg.file_path.clone(),
        language: cfg.language,
        ..Default::default()
    };
    if n == 0 {
        return (Vec::new(), Vec::new(), summary);
    }

    let mut preds = vec![Vec::new(); n];
    for e in &cfg.edges {
        if e.from < n && e.to < n {
            preds[e.to].push(e.from);
        }
    }

    let mut in_states: Vec<FxHashMap<usize, VarTaintState>> = vec![FxHashMap::default(); n];
    let mut out_states: Vec<FxHashMap<usize, VarTaintState>> = vec![FxHashMap::default(); n];

    if seed_params && cfg.entry_index < n {
        for (idx, b) in cfg.bindings.iter().enumerate() {
            if b.kind == BindingKind::Param {
                out_states[cfg.entry_index].insert(
                    idx,
                    VarTaintState {
                        origin: TaintOrigin {
                            source_kind: "formal-param".to_string(),
                            source_name: format!("param:{}", b.name),
                            source_line: b.decl_line,
                            origin_param: b.formal_index.or(Some(idx)),
                            hops: vec![TaintHop {
                                line: b.decl_line,
                                variable: b.name.clone(),
                                block_index: cfg.entry_index,
                                via_call: false,
                                note: format!("formal parameter `{}`", b.name),
                            }],
                        },
                        neutralized: BTreeSet::new(),
                    },
                );
            }
        }
    }

    // Iterate to fixpoint propagating taint & intersection of neutralized sets
    let mut changed = true;
    let mut rounds = 0usize;
    let max_rounds = (n * 8).max(32);

    while changed && rounds < max_rounds {
        changed = false;
        rounds += 1;

        for b_idx in 0..n {
            if b_idx == cfg.entry_index {
                continue;
            }
            let mut joined = FxHashMap::default();
            for &p in &preds[b_idx] {
                if joined.is_empty() {
                    joined = out_states[p].clone();
                } else {
                    joined = join_states(&joined, &out_states[p]);
                }
            }
            in_states[b_idx] = joined.clone();

            let mut cur = joined;
            for stmt in &cfg.blocks[b_idx].statements {
                step_statement(
                    b_idx,
                    cfg,
                    stmt,
                    file_imports,
                    &mut cur,
                    &mut Vec::new(),
                    &mut Vec::new(),
                    function_id,
                    function_name,
                    false,
                );
            }
            if !states_equal(&cur, &out_states[b_idx]) {
                out_states[b_idx] = cur;
                changed = true;
            }
        }
    }

    // Final emission pass over stabilized states
    let mut findings = Vec::new();
    let mut kills = Vec::new();
    let mut seen_findings = FxHashSet::default();

    for b_idx in 0..n {
        if b_idx == cfg.entry_index {
            continue;
        }
        let mut cur = in_states[b_idx].clone();
        let block_is_return = is_return_block_text(&cfg.blocks[b_idx].text);

        for stmt in &cfg.blocks[b_idx].statements {
            let mut stmt_findings = Vec::new();
            let mut stmt_kills = Vec::new();
            step_statement(
                b_idx,
                cfg,
                stmt,
                file_imports,
                &mut cur,
                &mut stmt_findings,
                &mut stmt_kills,
                function_id,
                function_name,
                true,
            );

            for k in stmt_kills {
                if !kills.iter().any(|ex: &SanitizerKill| {
                    ex.line == k.line && ex.variable == k.variable && ex.sanitizer == k.sanitizer
                }) {
                    kills.push(k);
                }
            }
            for f in stmt_findings {
                if seed_params {
                    if let Some(pidx) = f.1 {
                        summary.param_to_sinks.push(ParamToSinkRule {
                            param_idx: pidx,
                            sink_kind: f.0.sink_kind,
                            sink_name: f.0.sink_name.clone(),
                            sink_line: f.0.sink_line,
                            callee_hops: f.0.hops.clone(),
                        });
                    }
                } else if seen_findings.insert((
                    f.0.sink_kind,
                    f.0.sink_line,
                    f.0.source_name.clone(),
                )) {
                    findings.push(f.0);
                }
            }

            if block_is_return {
                for &u in &stmt.uses {
                    if let Some(vst) = cur.get(&u) {
                        if seed_params {
                            if let Some(pidx) = vst.origin.origin_param {
                                summary.param_to_return.insert(pidx);
                            }
                        } else if summary.returns_source.is_none() {
                            summary.returns_source = Some(vst.origin.clone());
                        }
                    }
                }
                if !seed_params && summary.returns_source.is_none() {
                    for site in &stmt.sites {
                        if let Some((src_kind, src_name)) =
                            match_member_source(cfg, site).or_else(|| match_call_source(site))
                        {
                            summary.returns_source = Some(TaintOrigin {
                                source_kind: src_kind,
                                source_name: src_name.clone(),
                                source_line: stmt.line,
                                origin_param: None,
                                hops: vec![TaintHop {
                                    line: stmt.line,
                                    variable: src_name.clone(),
                                    block_index: b_idx,
                                    via_call: false,
                                    note: format!("source `{src_name}` returned"),
                                }],
                            });
                            break;
                        }
                    }
                }
            }
        }
    }

    (findings, kills, summary)
}

#[allow(clippy::too_many_arguments)]
fn step_statement(
    b_idx: usize,
    cfg: &FunctionCfg,
    stmt: &StatementFacts,
    file_imports: &[String],
    state: &mut FxHashMap<usize, VarTaintState>,
    findings: &mut Vec<(TaintFinding, Option<usize>)>,
    kills: &mut Vec<SanitizerKill>,
    function_id: &str,
    function_name: &str,
    emit: bool,
) {
    let mut site_outcomes: FxHashMap<usize, (Option<VarTaintState>, Vec<SinkKind>)> =
        FxHashMap::default();

    for (s_idx, site) in stmt.sites.iter().enumerate() {
        // 1. Check direct taint source sites (`req.body`, `request.getParameter(...)`, etc.)
        if let Some((src_kind, src_name)) =
            match_member_source(cfg, site).or_else(|| match_call_source(site))
        {
            let origin = TaintOrigin {
                source_kind: src_kind,
                source_name: src_name.clone(),
                source_line: stmt.line,
                origin_param: None,
                hops: vec![TaintHop {
                    line: stmt.line,
                    variable: src_name.clone(),
                    block_index: b_idx,
                    via_call: false,
                    note: format!("source `{src_name}`"),
                }],
            };
            let vst = VarTaintState {
                origin,
                neutralized: BTreeSet::new(),
            };
            site_outcomes.insert(s_idx, (Some(vst.clone()), Vec::new()));

            for &d in &site.result_defs {
                if let Some(b) = cfg.bindings.get(d) {
                    let mut nv = vst.clone();
                    nv.origin.hops.push(TaintHop {
                        line: stmt.line,
                        variable: b.name.clone(),
                        block_index: b_idx,
                        via_call: false,
                        note: format!("assigned to `{}`", b.name),
                    });
                    state.insert(d, nv);
                }
            }
            if site.parent.is_none() && site.result_defs.is_empty() {
                for &d in stmt.defs.iter().chain(stmt.may_defs.iter()) {
                    if let Some(b) = cfg.bindings.get(d) {
                        let mut nv = vst.clone();
                        nv.origin.hops.push(TaintHop {
                            line: stmt.line,
                            variable: b.name.clone(),
                            block_index: b_idx,
                            via_call: false,
                            note: format!("assigned to `{}`", b.name),
                        });
                        state.insert(d, nv);
                    }
                }
            }
        }

        // 2. Check sanitizers (`escapeHtml`, `path.basename`, `shlex.quote`, `parseInt`, ...)
        if let Some((san_name, neutralizes)) = match_sanitizer(site) {
            let mut incoming: Option<VarTaintState> = None;
            let mut arg_var_name = String::new();
            for arg_occs in &site.args {
                for occ in arg_occs {
                    let b_i = match occ {
                        SiteArgOccurrence::Direct { binding_idx } => *binding_idx,
                        SiteArgOccurrence::ViaSite { binding_idx, .. } => *binding_idx,
                    };
                    if let Some(st) = state.get(&b_i) {
                        incoming = Some(st.clone());
                        if let Some(b) = cfg.bindings.get(b_i) {
                            arg_var_name = b.name.clone();
                        }
                    }
                }
            }
            if let Some(mut st) = incoming {
                for &sk in &neutralizes {
                    st.neutralized.insert(sk);
                }
                site_outcomes.insert(s_idx, (Some(st.clone()), neutralizes.clone()));

                let targets = if !site.result_defs.is_empty() {
                    site.result_defs.clone()
                } else if site.parent.is_none() {
                    stmt.defs.clone()
                } else {
                    Vec::new()
                };
                for &d in &targets {
                    if let Some(b) = cfg.bindings.get(d) {
                        let mut nv = st.clone();
                        nv.origin.hops.push(TaintHop {
                            line: stmt.line,
                            variable: b.name.clone(),
                            block_index: b_idx,
                            via_call: true,
                            note: format!("sanitized via `{san_name}`"),
                        });
                        state.insert(d, nv);
                        if emit {
                            kills.push(SanitizerKill {
                                function_id: function_id.to_string(),
                                function_name: function_name.to_string(),
                                file_path: cfg.file_path.clone(),
                                variable: b.name.clone(),
                                sanitizer: san_name.clone(),
                                line: stmt.line,
                                neutralizes: neutralizes.clone(),
                            });
                        }
                    }
                }
                if targets.is_empty() && emit && !arg_var_name.is_empty() {
                    kills.push(SanitizerKill {
                        function_id: function_id.to_string(),
                        function_name: function_name.to_string(),
                        file_path: cfg.file_path.clone(),
                        variable: arg_var_name,
                        sanitizer: san_name,
                        line: stmt.line,
                        neutralizes,
                    });
                }
            }
        }
    }

    // 3. Check sinks using argument taint & ViaSite sanitizer protection
    if emit {
        for (s_idx, site) in stmt.sites.iter().enumerate() {
            let Some((sink_kind, sink_name)) = match_sink(site, file_imports) else {
                continue;
            };
            let mut matched_taint: Option<(VarTaintState, String)> = None;

            for (pos, arg_occs) in site.args.iter().enumerate() {
                for occ in arg_occs {
                    match occ {
                        SiteArgOccurrence::Direct { binding_idx } => {
                            if let Some(vst) = state.get(binding_idx) {
                                if !vst.neutralized.contains(&sink_kind) {
                                    let var_name = cfg
                                        .bindings
                                        .get(*binding_idx)
                                        .map(|b| b.name.clone())
                                        .unwrap_or_default();
                                    matched_taint = Some((vst.clone(), var_name));
                                }
                            }
                        }
                        SiteArgOccurrence::ViaSite {
                            binding_idx,
                            via_site_idx,
                        } => {
                            if let Some((Some(nested_st), extra_neut)) =
                                site_outcomes.get(via_site_idx)
                            {
                                let all_neut = nested_st.neutralized.contains(&sink_kind)
                                    || extra_neut.contains(&sink_kind);
                                if !all_neut {
                                    let var_name = cfg
                                        .bindings
                                        .get(*binding_idx)
                                        .map(|b| b.name.clone())
                                        .unwrap_or_default();
                                    matched_taint = Some((nested_st.clone(), var_name));
                                }
                            } else if let Some(vst) = state.get(binding_idx) {
                                if !vst.neutralized.contains(&sink_kind) {
                                    let var_name = cfg
                                        .bindings
                                        .get(*binding_idx)
                                        .map(|b| b.name.clone())
                                        .unwrap_or_default();
                                    matched_taint = Some((vst.clone(), var_name));
                                }
                            }
                        }
                    }
                }
                // Check direct nested member-read taint in argument `pos` (e.g. `db.query(req.body)`)
                if matched_taint.is_none() {
                    for (child_sidx, child_site) in stmt.sites.iter().enumerate() {
                        if child_site.parent == Some((s_idx, pos)) {
                            if let Some((Some(child_vst), extra_neut)) = site_outcomes.get(&child_sidx)
                            {
                                if !child_vst.neutralized.contains(&sink_kind)
                                    && !extra_neut.contains(&sink_kind)
                                {
                                    matched_taint = Some((
                                        child_vst.clone(),
                                        child_vst.origin.source_name.clone(),
                                    ));
                                }
                            }
                        }
                    }
                }
            }

            if let Some((vst, arg_var)) = matched_taint {
                let mut hops = vst.origin.hops.clone();
                hops.push(TaintHop {
                    line: stmt.line,
                    variable: arg_var,
                    block_index: b_idx,
                    via_call: true,
                    note: format!("reaches sink `{sink_name}` ({})", sink_kind.as_str()),
                });
                let origin_param = vst.origin.origin_param;
                let fid = format!(
                    "taint:{}:{}:{}:{}",
                    function_id,
                    sink_kind.as_str(),
                    vst.origin.source_line,
                    stmt.line
                );
                let conf = if site.template { 0.96 } else { 0.91 };
                findings.push((
                    TaintFinding {
                        id: fid,
                        function_id: function_id.to_string(),
                        function_name: function_name.to_string(),
                        file_path: cfg.file_path.clone(),
                        language: cfg.language,
                        sink_kind,
                        sink_name,
                        sink_line: stmt.line,
                        source_kind: vst.origin.source_kind,
                        source_name: vst.origin.source_name,
                        source_line: vst.origin.source_line,
                        hops,
                        interprocedural: false,
                        cross_function_chain: Vec::new(),
                        confidence: conf,
                    },
                    origin_param,
                ));
            }
        }
    }

    // 4. Propagate taint across simple assignments / uses (`let alias = raw`)
    // Skip assignments handled by sanitizers or direct source result_defs
    let handled_by_site = stmt
        .sites
        .iter()
        .any(|s| match_sanitizer(s).is_some() || match_member_source(cfg, s).is_some() || match_call_source(s).is_some());
    if !handled_by_site {
        let used_taint: Option<VarTaintState> = stmt.uses.iter().find_map(|u| state.get(u).cloned());
        for &d in &stmt.defs {
            if let Some(ref vst) = used_taint {
                if let Some(b) = cfg.bindings.get(d) {
                    let mut nv = vst.clone();
                    nv.origin.hops.push(TaintHop {
                        line: stmt.line,
                        variable: b.name.clone(),
                        block_index: b_idx,
                        via_call: false,
                        note: format!("propagated to `{}`", b.name),
                    });
                    state.insert(d, nv);
                }
            } else {
                // Reassigned from clean literal/expression: clear taint
                state.remove(&d);
            }
        }
    }
}

fn resolve_function_symbol<'a>(
    cg: &'a CodeGraph,
    cfg: &FunctionCfg,
) -> Option<(String, String, String)> {
    // 1. Exact (file_path, name, start_line proximity)
    let mut best: Option<(u32, String, String, String)> = None;
    for node in cg.graph.node_weights() {
        if node.file_path != cfg.file_path || !node.kind.is_callable() {
            continue;
        }
        if node.name == cfg.function_name
            || (cfg.function_name == "<anonymous>" && node.start_line == cfg.start_line)
        {
            let dist = node.start_line.abs_diff(cfg.start_line);
            if dist <= 3 {
                match &best {
                    Some((bd, ..)) if dist >= *bd => {}
                    _ => {
                        best = Some((
                            dist,
                            node.id.clone(),
                            node.name.clone(),
                            node.qualified_name.clone(),
                        ));
                    }
                }
            }
        }
    }
    if let Some((_, id, name, qname)) = best {
        return Some((id, name, qname));
    }

    // 2. Fallback synthetic ID scoped to file/function/line
    Some((
        format!("fn:{}:{}:{}", cfg.file_path, cfg.function_name, cfg.start_line),
        cfg.function_name.clone(),
        cfg.function_name.clone(),
    ))
}

/// Build the full PDG + Taint index from all extracted `FunctionCfg`s and resolved `CodeGraph` call edges.
pub fn build_pdg_index(
    cg: &CodeGraph,
    files: &HashMap<String, ExtractedFile>,
    explicitly_enabled: bool,
) -> PdgIndexData {
    let mut cfgs: Vec<&FunctionCfg> = files
        .values()
        .flat_map(|ef| ef.pdg_cfgs.iter())
        .collect();
    let has_cfgs = !cfgs.is_empty();
    let enabled = explicitly_enabled || has_cfgs;

    if !enabled {
        return PdgIndexData {
            enabled: false,
            taint_model_version: TAINT_MODEL_VERSION.to_string(),
            ..Default::default()
        };
    }

    cfgs.sort_by(|a, b| {
        a.file_path
            .cmp(&b.file_path)
            .then_with(|| a.start_line.cmp(&b.start_line))
            .then_with(|| a.start_col.cmp(&b.start_col))
    });

    // Collect per-file import lists for import-aware sink/sanitizer checks
    let mut imports_by_file: FxHashMap<String, Vec<String>> = FxHashMap::default();
    for (path, ef) in files {
        let mut imps = Vec::new();
        for uref in &ef.raw_refs {
            if uref.kind == RelationKind::Imports {
                imps.push(uref.target_name.clone());
            }
        }
        imports_by_file.insert(path.clone(), imps);
    }

    let mut functions = Vec::with_capacity(cfgs.len());
    let mut taint_findings = Vec::new();
    let mut sanitizer_kills = Vec::new();
    let mut stats = PdgStats::default();

    let mut summaries_by_id: FxHashMap<String, FunctionTaintSummary> = FxHashMap::default();
    let mut summaries_by_name: FxHashMap<String, Vec<String>> = FxHashMap::default();
    let mut cfg_by_fn_id: FxHashMap<String, (String, &FunctionCfg)> = FxHashMap::default();

    for cfg in &cfgs {
        let (fn_id, fn_name, fn_qname) = resolve_function_symbol(cg, cfg).unwrap();
        let ipdom = compute_post_dominators(cfg);
        let cdg_edges = compute_control_dependence(&fn_id, &fn_name, cfg, &ipdom, 0);
        let reaching_defs = compute_reaching_defs(&fn_id, &fn_name, cfg, 0);

        let file_imports = imports_by_file
            .get(&cfg.file_path)
            .map(Vec::as_slice)
            .unwrap_or(&[]);

        // Intra-procedural taint (concrete HTTP/CLI/DOM sources)
        let (intra_findings, intra_kills, mut intra_summary) =
            analyze_function_taint(&fn_id, &fn_name, cfg, file_imports, false);
        // Parameterized summary (formal params -> return / sinks) for inter-procedural taint
        let (_, _, param_summary) =
            analyze_function_taint(&fn_id, &fn_name, cfg, file_imports, true);
        intra_summary.param_to_return = param_summary.param_to_return;
        intra_summary.param_to_sinks = param_summary.param_to_sinks;

        stats.functions_analyzed += 1;
        stats.basic_blocks += cfg.blocks.len();
        stats.cfg_edges += cfg.edges.len();
        stats.cdg_edges += cdg_edges.len();
        stats.reaching_def_edges += reaching_defs.len();

        taint_findings.extend(intra_findings);
        sanitizer_kills.extend(intra_kills);
        summaries_by_name
            .entry(fn_name.clone())
            .or_default()
            .push(fn_id.clone());
        summaries_by_id.insert(fn_id.clone(), intra_summary);
        cfg_by_fn_id.insert(fn_id.clone(), (fn_name.clone(), cfg));

        functions.push(FunctionPdgSummary {
            function_id: fn_id,
            function_name: fn_name,
            qualified_name: fn_qname,
            file_path: cfg.file_path.clone(),
            language: cfg.language,
            start_line: cfg.start_line,
            end_line: cfg.end_line,
            entry_index: cfg.entry_index,
            exit_index: cfg.exit_index,
            block_count: cfg.blocks.len(),
            cfg_edge_count: cfg.edges.len(),
            blocks: cfg.blocks.clone(),
            cfg_edges: cfg.edges.clone(),
            cdg_edges,
            reaching_defs,
            post_dom_ipdom: ipdom,
        });
    }

    // Build caller_fn_id -> set of resolved callee_fn_ids via CodeGraph Calls edges
    let mut call_targets_by_caller: FxHashMap<String, Vec<String>> = FxHashMap::default();
    for edge in cg.graph.edge_references() {
        let w = edge.weight();
        if w.kind == RelationKind::Calls {
            call_targets_by_caller
                .entry(w.source_id.clone())
                .or_default()
                .push(w.target_id.clone());
        }
    }

    // Pass 2: Inter-procedural CFG-fixpoint source -> call(arg_k) -> callee(param_k -> sink)
    // and callee return taint -> caller sink (fixpoint respects joins & branches without linear clobber).
    let mut seen_inter = FxHashSet::default();
    let resolve_callees = |caller_id: &str, callee_raw: &str| -> Vec<String> {
        let callee_short = callee_raw.rsplit(&['.', ':'][..]).next().unwrap_or(callee_raw);
        let mut cands: Vec<String> = call_targets_by_caller
            .get(caller_id)
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|cid| {
                cid != caller_id
                    && summaries_by_id
                        .get(cid)
                        .is_some_and(|s| s.function_name == callee_short)
            })
            .collect();
        if cands.is_empty() {
            if let Some(by_name) = summaries_by_name.get(callee_short) {
                for cid in by_name {
                    if cid != caller_id {
                        cands.push(cid.clone());
                    }
                }
            }
        }
        cands
    };

    for (caller_id, (caller_name, cfg)) in &cfg_by_fn_id {
        let n = cfg.blocks.len();
        if n == 0 {
            continue;
        }
        let file_imports = imports_by_file
            .get(&cfg.file_path)
            .map(Vec::as_slice)
            .unwrap_or(&[]);

        let mut preds = vec![Vec::new(); n];
        for e in &cfg.edges {
            if e.from < n && e.to < n {
                preds[e.to].push(e.from);
            }
        }

        let step_inter_stmt = |b_idx: usize,
                               stmt: &StatementFacts,
                               cur: &mut FxHashMap<usize, VarTaintState>,
                               emit: bool,
                               findings_out: &mut Vec<TaintFinding>,
                               seen: &mut FxHashSet<(String, String, SinkKind, u32, u32)>| {
            let mut returned_site_taint: FxHashMap<usize, VarTaintState> = FxHashMap::default();
            let mut pending_defs: Vec<(usize, VarTaintState)> = Vec::new();

            // Iterate inner-to-outer so nested calls (`idHelper(getSource())`) propagate first
            for (s_idx, site) in stmt.sites.iter().enumerate().rev() {
                if site.kind != SiteKind::Call {
                    continue;
                }
                let Some(callee_raw) = site.callee.as_deref() else {
                    continue;
                };
                let callee_short = callee_raw.rsplit(&['.', ':'][..]).next().unwrap_or(callee_raw);
                let cands = resolve_callees(caller_id, callee_raw);

                for callee_id in cands {
                    let Some(callee_sum) = summaries_by_id.get(&callee_id) else {
                        continue;
                    };

                    // (a) Source helper returns taint
                    if let Some(ref ret_src) = callee_sum.returns_source {
                        let mut rv = VarTaintState {
                            origin: ret_src.clone(),
                            neutralized: BTreeSet::new(),
                        };
                        rv.origin.hops.push(TaintHop {
                            line: stmt.line,
                            variable: format!("{callee_short}()"),
                            block_index: b_idx,
                            via_call: true,
                            note: format!(
                                "returned taint from `{}` ({})",
                                callee_sum.function_name, callee_sum.file_path
                            ),
                        });
                        returned_site_taint.insert(s_idx, rv.clone());
                        if !site.result_defs.is_empty() {
                            for &d in &site.result_defs {
                                pending_defs.push((d, rv.clone()));
                            }
                        } else if site.parent.is_none() {
                            for &d in &stmt.defs {
                                pending_defs.push((d, rv.clone()));
                            }
                        }
                    }

                    // Resolve argument taint from `cur` OR nested returned call sites
                    for (pos, arg_occs) in site.args.iter().enumerate() {
                        let mut arg_taints: Vec<VarTaintState> = Vec::new();
                        for occ in arg_occs {
                            match occ {
                                SiteArgOccurrence::Direct { binding_idx } => {
                                    if let Some(st) = cur.get(binding_idx) {
                                        arg_taints.push(st.clone());
                                    }
                                }
                                SiteArgOccurrence::ViaSite {
                                    binding_idx,
                                    via_site_idx,
                                } => {
                                    if let Some(st) = returned_site_taint
                                        .get(via_site_idx)
                                        .or_else(|| cur.get(binding_idx))
                                    {
                                        arg_taints.push(st.clone());
                                    }
                                }
                            }
                        }
                        if arg_taints.is_empty() {
                            for (child_sidx, child_site) in stmt.sites.iter().enumerate() {
                                if child_site.parent == Some((s_idx, pos)) {
                                    if let Some(st) = returned_site_taint.get(&child_sidx) {
                                        arg_taints.push(st.clone());
                                    }
                                }
                            }
                        }

                        for arg_taint in arg_taints {
                            // (b) Helper maps param `pos` -> return
                            if callee_sum.param_to_return.contains(&pos) {
                                let mut nv = arg_taint.clone();
                                nv.origin.hops.push(TaintHop {
                                    line: stmt.line,
                                    variable: format!("{callee_short}(arg{pos})"),
                                    block_index: b_idx,
                                    via_call: true,
                                    note: format!(
                                        "passed through `{}` parameter #{pos}",
                                        callee_sum.function_name
                                    ),
                                });
                                returned_site_taint.insert(s_idx, nv.clone());
                                if !site.result_defs.is_empty() {
                                    for &d in &site.result_defs {
                                        pending_defs.push((d, nv.clone()));
                                    }
                                } else if site.parent.is_none() {
                                    for &d in &stmt.defs {
                                        pending_defs.push((d, nv.clone()));
                                    }
                                }
                            }

                            // (c) Param `pos` -> Sink inside callee
                            if emit {
                                for rule in &callee_sum.param_to_sinks {
                                    if rule.param_idx != pos
                                        || arg_taint.neutralized.contains(&rule.sink_kind)
                                    {
                                        continue;
                                    }
                                    let key = (
                                        caller_id.clone(),
                                        callee_id.clone(),
                                        rule.sink_kind,
                                        rule.sink_line,
                                        stmt.line,
                                    );
                                    if !seen.insert(key) {
                                        continue;
                                    }
                                    let mut hops = arg_taint.origin.hops.clone();
                                    hops.push(TaintHop {
                                        line: stmt.line,
                                        variable: callee_sum.function_name.clone(),
                                        block_index: b_idx,
                                        via_call: true,
                                        note: format!(
                                            "calls `{}` in {} with tainted arg #{pos}",
                                            callee_sum.function_name, callee_sum.file_path
                                        ),
                                    });
                                    for ch in &rule.callee_hops {
                                        hops.push(ch.clone());
                                    }
                                    findings_out.push(TaintFinding {
                                        id: format!(
                                            "interproc:{}:{}:{}:{}:{}",
                                            caller_id,
                                            callee_id,
                                            rule.sink_kind.as_str(),
                                            stmt.line,
                                            rule.sink_line
                                        ),
                                        function_id: callee_sum.function_id.clone(),
                                        function_name: format!(
                                            "{} -> {}",
                                            caller_name, callee_sum.function_name
                                        ),
                                        file_path: callee_sum.file_path.clone(),
                                        language: callee_sum.language,
                                        sink_kind: rule.sink_kind,
                                        sink_name: rule.sink_name.clone(),
                                        sink_line: rule.sink_line,
                                        source_kind: arg_taint.origin.source_kind.clone(),
                                        source_name: format!(
                                            "{} (in {})",
                                            arg_taint.origin.source_name, caller_name
                                        ),
                                        source_line: arg_taint.origin.source_line,
                                        hops,
                                        interprocedural: true,
                                        cross_function_chain: vec![
                                            caller_name.clone(),
                                            callee_sum.function_name.clone(),
                                        ],
                                        confidence: 0.89,
                                    });
                                }
                            }
                        }
                    }
                }
            }

            if emit {
                // Direct sink consuming an inline call-returned tainted value (`execSync(getUntrusted())`)
                for (s_idx, site) in stmt.sites.iter().enumerate() {
                    if let Some((sink_kind, sink_name)) = match_sink(site, file_imports) {
                        for (pos, _) in site.args.iter().enumerate() {
                            for (child_sidx, child_site) in stmt.sites.iter().enumerate() {
                                if child_site.parent == Some((s_idx, pos)) {
                                    if let Some(vst) = returned_site_taint.get(&child_sidx) {
                                        if !vst.neutralized.contains(&sink_kind) {
                                            let key = (
                                                caller_id.clone(),
                                                sink_name.clone(),
                                                sink_kind,
                                                stmt.line,
                                                stmt.line,
                                            );
                                            if seen.insert(key) {
                                                let mut hops = vst.origin.hops.clone();
                                                hops.push(TaintHop {
                                                    line: stmt.line,
                                                    variable: child_site
                                                        .callee
                                                        .clone()
                                                        .unwrap_or_else(|| vst.origin.source_name.clone()),
                                                    block_index: b_idx,
                                                    via_call: true,
                                                    note: format!(
                                                        "reaches sink `{sink_name}` ({})",
                                                        sink_kind.as_str()
                                                    ),
                                                });
                                                findings_out.push(TaintFinding {
                                                    id: format!(
                                                        "interproc:{}:{}:{}:{}",
                                                        caller_id,
                                                        sink_kind.as_str(),
                                                        vst.origin.source_line,
                                                        stmt.line
                                                    ),
                                                    function_id: caller_id.clone(),
                                                    function_name: caller_name.clone(),
                                                    file_path: cfg.file_path.clone(),
                                                    language: cfg.language,
                                                    sink_kind,
                                                    sink_name: sink_name.clone(),
                                                    sink_line: stmt.line,
                                                    source_kind: vst.origin.source_kind.clone(),
                                                    source_name: vst.origin.source_name.clone(),
                                                    source_line: vst.origin.source_line,
                                                    hops,
                                                    interprocedural: true,
                                                    cross_function_chain: Vec::new(),
                                                    confidence: 0.91,
                                                });
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            let mut f_out = Vec::new();
            step_statement(
                b_idx,
                cfg,
                stmt,
                file_imports,
                cur,
                &mut f_out,
                &mut Vec::new(),
                caller_id,
                caller_name,
                emit,
            );
            if emit {
                for (mut tf, _) in f_out {
                    if tf.hops.iter().any(|h| {
                        h.via_call
                            && (h.note.starts_with("returned taint from")
                                || h.note.starts_with("passed through"))
                    }) {
                        tf.interprocedural = true;
                        let key = (
                            caller_id.clone(),
                            tf.sink_name.clone(),
                            tf.sink_kind,
                            tf.sink_line,
                            stmt.line,
                        );
                        if seen.insert(key) {
                            findings_out.push(tf);
                        }
                    }
                }
            }

            // Apply inter-procedural return taint after `step_statement` so clean-call fallback doesn't strip it.
            for (d, vst) in pending_defs {
                cur.insert(d, vst);
            }
        };

        let mut in_states: Vec<FxHashMap<usize, VarTaintState>> = vec![FxHashMap::default(); n];
        let mut out_states: Vec<FxHashMap<usize, VarTaintState>> = vec![FxHashMap::default(); n];
        let mut changed = true;
        let mut rounds = 0usize;
        let max_rounds = (n * 8).max(32);

        while changed && rounds < max_rounds {
            changed = false;
            rounds += 1;
            for b_idx in 0..n {
                if b_idx == cfg.entry_index {
                    continue;
                }
                let mut joined = FxHashMap::default();
                for &p in &preds[b_idx] {
                    if joined.is_empty() {
                        joined = out_states[p].clone();
                    } else {
                        joined = join_states(&joined, &out_states[p]);
                    }
                }
                in_states[b_idx] = joined.clone();
                let mut cur = joined;
                for stmt in &cfg.blocks[b_idx].statements {
                    step_inter_stmt(
                        b_idx,
                        stmt,
                        &mut cur,
                        false,
                        &mut taint_findings,
                        &mut seen_inter,
                    );
                }
                if !states_equal(&cur, &out_states[b_idx]) {
                    out_states[b_idx] = cur;
                    changed = true;
                }
            }
        }

        // Final emission pass from stabilized CFG block states
        for b_idx in 0..n {
            if b_idx == cfg.entry_index {
                continue;
            }
            let mut cur = in_states[b_idx].clone();
            for stmt in &cfg.blocks[b_idx].statements {
                step_inter_stmt(
                    b_idx,
                    stmt,
                    &mut cur,
                    true,
                    &mut taint_findings,
                    &mut seen_inter,
                );
            }
        }
    }

    taint_findings.sort_by(|a, b| {
        b.interprocedural
            .cmp(&a.interprocedural)
            .then_with(|| b.confidence.partial_cmp(&a.confidence).unwrap_or(std::cmp::Ordering::Equal))
            .then_with(|| a.file_path.cmp(&b.file_path))
            .then_with(|| a.sink_line.cmp(&b.sink_line))
    });
    sanitizer_kills.sort_by(|a, b| {
        a.file_path
            .cmp(&b.file_path)
            .then_with(|| a.line.cmp(&b.line))
            .then_with(|| a.sanitizer.cmp(&b.sanitizer))
    });

    stats.taint_findings = taint_findings.len();
    stats.sanitizer_kills = sanitizer_kills.len();

    PdgIndexData {
        enabled: true,
        taint_model_version: TAINT_MODEL_VERSION.to_string(),
        functions,
        taint_findings,
        sanitizer_kills,
        stats,
    }
}

fn match_functions<'a>(pdg: &'a PdgIndexData, target: &str) -> Vec<&'a FunctionPdgSummary> {
    let q = target.trim();
    if q.is_empty() {
        return pdg.functions.iter().take(5).collect();
    }
    let ql = q.to_ascii_lowercase();
    let exact: Vec<&FunctionPdgSummary> = pdg
        .functions
        .iter()
        .filter(|f| {
            f.function_id == q
                || f.function_name.eq_ignore_ascii_case(q)
                || f.qualified_name.eq_ignore_ascii_case(q)
                || f.file_path.eq_ignore_ascii_case(q)
        })
        .collect();
    if !exact.is_empty() {
        return exact;
    }
    pdg.functions
        .iter()
        .filter(|f| {
            f.function_name.to_ascii_lowercase().contains(&ql)
                || f.qualified_name.to_ascii_lowercase().contains(&ql)
                || f.file_path.to_ascii_lowercase().contains(&ql)
        })
        .collect()
}

pub fn pdg_query_impl(
    cg: &CodeGraph,
    target: &str,
    mode: PdgQueryMode,
    limit: usize,
) -> PdgQueryReport {
    let pdg = &cg.pdg;
    if !pdg.enabled {
        return PdgQueryReport {
            pdg_enabled: false,
            note: Some(
                "PDG index is not enabled for this repository. Re-run `analyze` with `--pdg` to build Control-Flow, Control-Dependence, Reaching-Definitions, and Taint layers."
                    .to_string(),
            ),
            mode,
            target: target.to_string(),
            matched_functions: 0,
            total_edges: 0,
            truncated: false,
            controls: Vec::new(),
            flows: Vec::new(),
            blocks: Vec::new(),
            cfg_edges: Vec::new(),
            function_summaries: Vec::new(),
        };
    }

    let cap = limit.clamp(1, 500);
    let matched = match_functions(pdg, target);
    let mut controls = Vec::new();
    let mut flows = Vec::new();
    let mut blocks = Vec::new();
    let mut cfg_edges = Vec::new();
    let mut summaries = Vec::new();

    for f in &matched {
        summaries.push(FunctionPdgFunctionMeta {
            function_id: f.function_id.clone(),
            function_name: f.function_name.clone(),
            qualified_name: f.qualified_name.clone(),
            file_path: f.file_path.clone(),
            start_line: f.start_line,
            end_line: f.end_line,
            block_count: f.block_count,
            cfg_edge_count: f.cfg_edge_count,
            cdg_count: f.cdg_edges.len(),
            reaching_def_count: f.reaching_defs.len(),
        });
        match mode {
            PdgQueryMode::Controls => controls.extend(f.cdg_edges.iter().cloned()),
            PdgQueryMode::Flows => flows.extend(f.reaching_defs.iter().cloned()),
            PdgQueryMode::Cfg => {
                blocks.extend(f.blocks.iter().cloned());
                cfg_edges.extend(f.cfg_edges.iter().cloned());
            }
            PdgQueryMode::All => {
                controls.extend(f.cdg_edges.iter().cloned());
                flows.extend(f.reaching_defs.iter().cloned());
                blocks.extend(f.blocks.iter().cloned());
                cfg_edges.extend(f.cfg_edges.iter().cloned());
            }
        }
    }

    let (total_edges, truncated) = match mode {
        PdgQueryMode::Controls => {
            let total = controls.len();
            let trunc = total > cap;
            controls.truncate(cap);
            (total, trunc)
        }
        PdgQueryMode::Flows => {
            let total = flows.len();
            let trunc = total > cap;
            flows.truncate(cap);
            (total, trunc)
        }
        PdgQueryMode::Cfg => {
            let total = cfg_edges.len();
            let trunc = blocks.len() > cap || cfg_edges.len() > cap;
            blocks.truncate(cap);
            cfg_edges.truncate(cap);
            (total, trunc)
        }
        PdgQueryMode::All => {
            let total = controls.len() + flows.len() + cfg_edges.len();
            let trunc = controls.len() > cap
                || flows.len() > cap
                || blocks.len() > cap
                || cfg_edges.len() > cap;
            controls.truncate(cap);
            flows.truncate(cap);
            blocks.truncate(cap);
            cfg_edges.truncate(cap);
            (total, trunc)
        }
    };

    PdgQueryReport {
        pdg_enabled: true,
        note: None,
        mode,
        target: target.to_string(),
        matched_functions: matched.len(),
        total_edges,
        truncated,
        controls,
        flows,
        blocks,
        cfg_edges,
        function_summaries: summaries,
    }
}

pub fn compute_pdg_impact_impl(
    cg: &CodeGraph,
    target: &str,
    line: Option<u32>,
    max_depth: usize,
) -> PdgImpactReport {
    let pdg = &cg.pdg;
    if !pdg.enabled {
        return PdgImpactReport {
            pdg_result_version: 3,
            mode: "pdg".to_string(),
            pdg_enabled: false,
            risk: RiskLevel::Low,
            target_id: None,
            target_name: Some(target.to_string()),
            line,
            affected_statement_count: 0,
            affected_statements: Vec::new(),
            by_depth: BTreeMap::new(),
            interprocedural_callees: Vec::new(),
            taint_findings_in_target: Vec::new(),
            note: Some(
                "PDG layer is disabled for this repository. Re-index with `--pdg` to compute statement-level CDG + Data-Flow blast radius."
                    .to_string(),
            ),
        };
    }

    let matched = match_functions(pdg, target);
    let Some(root_fn) = matched.first().copied() else {
        return PdgImpactReport {
            pdg_result_version: 3,
            mode: "pdg".to_string(),
            pdg_enabled: true,
            risk: RiskLevel::Low,
            target_id: None,
            target_name: Some(target.to_string()),
            line,
            affected_statement_count: 0,
            affected_statements: Vec::new(),
            by_depth: BTreeMap::new(),
            interprocedural_callees: Vec::new(),
            taint_findings_in_target: Vec::new(),
            note: Some(format!("No PDG-indexed function matched target '{target}'")),
        };
    };

    let depth_budget = max_depth.clamp(1, INTERPROC_DEPTH_BUDGET);
    let mut visited_blocks: FxHashSet<(String, usize)> = FxHashSet::default();
    let mut queue: VecDeque<(&FunctionPdgSummary, usize, usize, String)> = VecDeque::new();

    // Determine seed blocks inside `root_fn`
    if let Some(target_line) = line {
        for blk in &root_fn.blocks {
            if blk.kind != BasicBlockKind::Entry
                && blk.kind != BasicBlockKind::Exit
                && blk.start_line <= target_line
                && target_line <= blk.end_line
            {
                visited_blocks.insert((root_fn.function_id.clone(), blk.index));
                queue.push_back((root_fn, blk.index, 0, "seed-line".to_string()));
            }
        }
    }
    if queue.is_empty() {
        for blk in &root_fn.blocks {
            if blk.kind != BasicBlockKind::Entry && blk.kind != BasicBlockKind::Exit {
                visited_blocks.insert((root_fn.function_id.clone(), blk.index));
                queue.push_back((root_fn, blk.index, 0, "seed-block".to_string()));
                if line.is_none() && queue.len() >= 1 {
                    break;
                }
            }
        }
    }

    let fn_by_id: FxHashMap<&str, &FunctionPdgSummary> = pdg
        .functions
        .iter()
        .map(|f| (f.function_id.as_str(), f))
        .collect();
    let fn_by_name: FxHashMap<&str, Vec<&FunctionPdgSummary>> = {
        let mut m: FxHashMap<&str, Vec<&FunctionPdgSummary>> = FxHashMap::default();
        for f in &pdg.functions {
            m.entry(f.function_name.as_str()).or_default().push(f);
        }
        m
    };

    let mut affected_statements = Vec::new();
    let mut by_depth: BTreeMap<usize, Vec<String>> = BTreeMap::new();
    let mut interprocedural_callees = BTreeSet::new();
    let mut visited_count = 0usize;

    while let Some((cur_fn, blk_idx, hop_depth, reason)) = queue.pop_front() {
        if visited_count >= INTERPROC_NODE_BUDGET {
            break;
        }
        visited_count += 1;

        if let Some(blk) = cur_fn.blocks.get(blk_idx) {
            if blk.kind != BasicBlockKind::Entry && blk.kind != BasicBlockKind::Exit {
                let scope = if hop_depth == 0 {
                    "intra".to_string()
                } else {
                    format!("inter-hop-{hop_depth}")
                };
                let label = format!(
                    "{}:{} [{}] {}",
                    cur_fn.file_path, blk.start_line, cur_fn.function_name, blk.text
                );
                by_depth.entry(hop_depth.max(1)).or_default().push(label);
                affected_statements.push(PdgStatementImpact {
                    line: blk.start_line,
                    file_path: cur_fn.file_path.clone(),
                    text: blk.text.clone(),
                    scope,
                    reason,
                    block_index: blk.index,
                });

                // 1. Intra-procedural forward CDG & Reaching-Def expansion
                for cdg in &cur_fn.cdg_edges {
                    if cdg.controller_block == blk_idx {
                        if visited_blocks.insert((cur_fn.function_id.clone(), cdg.dependent_block)) {
                            queue.push_back((
                                cur_fn,
                                cdg.dependent_block,
                                hop_depth,
                                format!("cdg:{}", match cdg.label { CdgLabel::True => "T", CdgLabel::False => "F" }),
                            ));
                        }
                    }
                }
                for rd in &cur_fn.reaching_defs {
                    if rd.from_block == blk_idx {
                        if visited_blocks.insert((cur_fn.function_id.clone(), rd.to_block)) {
                            queue.push_back((
                                cur_fn,
                                rd.to_block,
                                hop_depth,
                                format!("dataflow:{}", rd.variable),
                            ));
                        }
                    }
                }

                // 2. Inter-procedural call descent
                if hop_depth < depth_budget {
                    for cname in &blk.callee_names {
                        let short = cname.rsplit(&['.', ':'][..]).next().unwrap_or(cname);
                        // Prefer resolved Calls targets from CodeGraph
                        let mut targets: Vec<&FunctionPdgSummary> = Vec::new();
                        if let Some(&src_nidx) = cg.id_to_idx.get(&cur_fn.function_id) {
                            for e in cg.graph.edges_directed(src_nidx, Direction::Outgoing) {
                                if e.weight().kind == RelationKind::Calls {
                                    if let Some(&cfn) = fn_by_id.get(e.weight().target_id.as_str()) {
                                        if cfn.function_name == short {
                                            targets.push(cfn);
                                        }
                                    }
                                }
                            }
                        }
                        if targets.is_empty() {
                            if let Some(cands) = fn_by_name.get(short) {
                                targets.extend(cands.iter().copied());
                            }
                        }
                        for cfn in targets {
                            if cfn.function_id == cur_fn.function_id {
                                continue;
                            }
                            interprocedural_callees.insert(cfn.qualified_name.clone());
                            for cblk in &cfn.blocks {
                                if cblk.kind != BasicBlockKind::Entry
                                    && cblk.kind != BasicBlockKind::Exit
                                {
                                    if visited_blocks.insert((cfn.function_id.clone(), cblk.index)) {
                                        queue.push_back((
                                            cfn,
                                            cblk.index,
                                            hop_depth + 1,
                                            format!("call->{}", cfn.function_name),
                                        ));
                                    }
                                    break;
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    let taint_findings_in_target: Vec<TaintFinding> = pdg
        .taint_findings
        .iter()
        .filter(|tf| {
            tf.function_id == root_fn.function_id
                || tf.cross_function_chain.contains(&root_fn.function_name)
                || tf.file_path == root_fn.file_path
        })
        .cloned()
        .collect();

    let stmt_count = affected_statements.len();
    let risk = if !taint_findings_in_target.is_empty() && stmt_count >= 4 {
        RiskLevel::Critical
    } else if !taint_findings_in_target.is_empty() || stmt_count >= 12 || interprocedural_callees.len() >= 3 {
        RiskLevel::High
    } else if stmt_count >= 4 || !interprocedural_callees.is_empty() {
        RiskLevel::Medium
    } else {
        RiskLevel::Low
    };

    PdgImpactReport {
        pdg_result_version: 3,
        mode: "pdg".to_string(),
        pdg_enabled: true,
        risk,
        target_id: Some(root_fn.function_id.clone()),
        target_name: Some(root_fn.qualified_name.clone()),
        line,
        affected_statement_count: stmt_count,
        affected_statements,
        by_depth,
        interprocedural_callees: interprocedural_callees.into_iter().collect(),
        taint_findings_in_target,
        note: None,
    }
}

pub fn explain_taint_impl(
    cg: &CodeGraph,
    target: Option<&str>,
    sink_kind: Option<SinkKind>,
    limit: usize,
) -> TaintExplainReport {
    let pdg = &cg.pdg;
    if !pdg.enabled {
        return TaintExplainReport {
            pdg_enabled: false,
            note: Some(
                "PDG & Taint analysis is disabled for this repository. Re-run `analyze` with `--pdg` to detect sources, sinks, and sanitizer kills."
                    .to_string(),
            ),
            target: target.map(str::to_string),
            total_findings: 0,
            truncated: false,
            findings: Vec::new(),
            sanitizer_kills: Vec::new(),
            stats: pdg.stats.clone(),
        };
    }

    let cap = limit.clamp(1, 200);
    let ql = target.map(|t| t.trim().to_ascii_lowercase()).filter(|s| !s.is_empty());

    let mut findings: Vec<TaintFinding> = pdg
        .taint_findings
        .iter()
        .filter(|tf| {
            if let Some(sk) = sink_kind {
                if tf.sink_kind != sk {
                    return false;
                }
            }
            if let Some(ref q) = ql {
                tf.function_name.to_ascii_lowercase().contains(q)
                    || tf.function_id.to_ascii_lowercase().contains(q)
                    || tf.file_path.to_ascii_lowercase().contains(q)
                    || tf.sink_name.to_ascii_lowercase().contains(q)
                    || tf.source_name.to_ascii_lowercase().contains(q)
            } else {
                true
            }
        })
        .cloned()
        .collect();

    let kills: Vec<SanitizerKill> = pdg
        .sanitizer_kills
        .iter()
        .filter(|sk| {
            if let Some(ref q) = ql {
                sk.function_name.to_ascii_lowercase().contains(q)
                    || sk.file_path.to_ascii_lowercase().contains(q)
                    || sk.sanitizer.to_ascii_lowercase().contains(q)
                    || sk.variable.to_ascii_lowercase().contains(q)
            } else {
                true
            }
        })
        .cloned()
        .collect();

    let total_findings = findings.len();
    let truncated = total_findings > cap;
    findings.truncate(cap);

    TaintExplainReport {
        pdg_enabled: true,
        note: None,
        target: target.map(str::to_string),
        total_findings,
        truncated,
        findings,
        sanitizer_kills: kills,
        stats: pdg.stats.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use vg_core::FileDigest;
    use vg_lang::extract_file_from_str_with_options;
    use vg_lang::ExtractOptions;

    #[test]
    fn detects_chained_interproc_taint_and_branch_join_fixpoint() {
        let ts_code = r#"
import { execSync } from 'child_process';

function getUntrustedCmd(req: any): string {
  return req.body.cmd;
}

export function forwardShellCommand(req: any, flag: boolean) {
  let cmd = req.body.cmd;
  if (flag) {
    cmd = "status";
  }
  runDiagnostic(cmd);
  const direct = getUntrustedCmd(req);
  if (!flag) {
    execSync(direct);
  }
}

export function runDiagnostic(commandArg: string): string {
  return execSync(commandArg).toString();
}
"#;
        let opts = ExtractOptions {
            enable_pdg: true,
            custom_queries: None,
        };
        let digest = FileDigest {
            file_path: "src/handler.ts".to_string(),
            sha256: "test-ts".to_string(),
            size_bytes: ts_code.len() as u64,
            language: LanguageId::TypeScript,
            last_modified_ms: 0,
        };
        let f = extract_file_from_str_with_options(
            "repo",
            "src/handler.ts",
            ts_code,
            LanguageId::TypeScript,
            digest,
            &opts,
        )
        .unwrap();
        let cg = CodeGraph::from_extracted_with_pdg("repo", vec![f], true);
        assert!(cg.pdg.enabled);

        let cmd_findings: Vec<_> = cg
            .pdg
            .taint_findings
            .iter()
            .filter(|t| t.sink_kind == SinkKind::CommandInjection)
            .collect();
        assert!(
            cmd_findings
                .iter()
                .any(|t| t.interprocedural && t.function_name.contains("runDiagnostic")),
            "expected inter-procedural CommandInjection into runDiagnostic (even with sibling `if (flag)` clean branch), got: {cmd_findings:?}"
        );
        assert!(
            cmd_findings
                .iter()
                .any(|t| t.interprocedural && t.source_name.contains("req.body")),
            "expected returned taint from getUntrustedCmd to reach execSync, got: {cmd_findings:?}"
        );

        let q = pdg_query_impl(&cg, "forwardShellCommand", PdgQueryMode::All, 100);
        assert!(q.matched_functions >= 1);
        assert!(!q.blocks.is_empty());
        assert!(!q.cfg_edges.is_empty());
        assert!(!q.flows.is_empty());
        assert!(!q.controls.is_empty());
        assert_eq!(q.total_edges, q.controls.len() + q.flows.len() + q.cfg_edges.len());
    }

    #[test]
    fn detects_java_formal_parameter_interproc_sql_taint() {
        let java_code = r#"
class LedgerController {
  public void handle(HttpRequest request, LedgerDao dao) {
    String acct = request.getParameter("acct");
    dao.findAccount(acct);
  }
}

class LedgerDao {
  public void findAccount(String accountId) {
    stmt.executeQuery("SELECT * FROM ledgers WHERE id = " + accountId);
  }
}
"#;
        let opts = ExtractOptions {
            enable_pdg: true,
            custom_queries: None,
        };
        let digest = FileDigest {
            file_path: "src/Ledger.java".to_string(),
            sha256: "test-java".to_string(),
            size_bytes: java_code.len() as u64,
            language: LanguageId::Java,
            last_modified_ms: 0,
        };
        let f = extract_file_from_str_with_options(
            "repo",
            "src/Ledger.java",
            java_code,
            LanguageId::Java,
            digest,
            &opts,
        )
        .unwrap();
        let cg = CodeGraph::from_extracted_with_pdg("repo", vec![f], true);
        assert!(
            cg.pdg.taint_findings.iter().any(|t| {
                t.sink_kind == SinkKind::SqlInjection
                    && t.interprocedural
                    && t.function_name.contains("findAccount")
            }),
            "expected Java inter-procedural SQLi via formal_parameter, got: {:?}",
            cg.pdg.taint_findings
        );
    }
}
