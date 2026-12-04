use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

use crate::{LanguageId, RiskLevel};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CfgEdgeKind {
    Seq,
    CondTrue,
    CondFalse,
    LoopBack,
    Break,
    Continue,
    Return,
    Throw,
    SwitchCase,
    Fallthrough,
    FinallyReturn,
    FinallyBreak,
    FinallyContinue,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BasicBlockKind {
    Entry,
    Normal,
    Exit,
    Branch,
    LoopHeader,
    Catch,
    Finally,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BindingKind {
    Var,
    Let,
    Const,
    Param,
    Catch,
    Function,
    Class,
    Module,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BindingEntry {
    pub name: String,
    pub decl_line: u32,
    pub decl_col: u32,
    pub kind: BindingKind,
    #[serde(default)]
    pub synthetic: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub formal_index: Option<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SiteKind {
    Call,
    New,
    MemberRead,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum SiteArgOccurrence {
    Direct { binding_idx: usize },
    ViaSite { binding_idx: usize, via_site_idx: usize },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SiteRecord {
    pub kind: SiteKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub callee: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub receiver: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub object: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub property: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub args: Vec<Vec<SiteArgOccurrence>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub result_defs: Vec<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<(usize, usize)>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spread: Option<usize>,
    #[serde(default)]
    pub template: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub require_arg: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<(u32, u32)>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct StatementFacts {
    pub line: u32,
    #[serde(default)]
    pub defs: Vec<usize>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub may_defs: Vec<usize>,
    #[serde(default)]
    pub uses: Vec<usize>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sites: Vec<SiteRecord>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BasicBlockData {
    pub id: String,
    pub index: usize,
    pub kind: BasicBlockKind,
    pub start_line: u32,
    pub end_line: u32,
    pub text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub callee_names: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub statements: Vec<StatementFacts>,
    #[serde(default)]
    pub is_early_exit: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CfgEdgeData {
    pub from: usize,
    pub to: usize,
    pub kind: CfgEdgeKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FunctionCfg {
    pub file_path: String,
    pub language: LanguageId,
    pub function_name: String,
    pub start_line: u32,
    pub end_line: u32,
    pub start_col: u32,
    pub entry_index: usize,
    pub exit_index: usize,
    pub bindings: Vec<BindingEntry>,
    pub blocks: Vec<BasicBlockData>,
    pub edges: Vec<CfgEdgeData>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub enum CdgLabel {
    #[serde(rename = "T")]
    True,
    #[serde(rename = "F")]
    False,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ControlDepEdge {
    pub function_id: String,
    pub function_name: String,
    pub file_path: String,
    pub controller_block: usize,
    pub controller_line: u32,
    pub controller_text: String,
    pub dependent_block: usize,
    pub dependent_line: u32,
    pub dependent_text: String,
    pub label: CdgLabel,
    pub guard: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub struct ProgramPoint {
    pub block_index: usize,
    pub stmt_index: usize,
    pub line: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReachingDefEdge {
    pub function_id: String,
    pub function_name: String,
    pub file_path: String,
    pub variable: String,
    pub binding_idx: usize,
    pub from_block: usize,
    pub to_block: usize,
    pub def_line: u32,
    pub use_line: u32,
    pub reason: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SinkKind {
    CommandInjection,
    CodeInjection,
    PathTraversal,
    SqlInjection,
    Xss,
}

impl SinkKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            SinkKind::CommandInjection => "command-injection",
            SinkKind::CodeInjection => "code-injection",
            SinkKind::PathTraversal => "path-traversal",
            SinkKind::SqlInjection => "sql-injection",
            SinkKind::Xss => "xss",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaintHop {
    pub line: u32,
    pub variable: String,
    pub block_index: usize,
    pub via_call: bool,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaintFinding {
    pub id: String,
    pub function_id: String,
    pub function_name: String,
    pub file_path: String,
    pub language: LanguageId,
    pub sink_kind: SinkKind,
    pub sink_name: String,
    pub sink_line: u32,
    pub source_kind: String,
    pub source_name: String,
    pub source_line: u32,
    pub hops: Vec<TaintHop>,
    #[serde(default)]
    pub interprocedural: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cross_function_chain: Vec<String>,
    pub confidence: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SanitizerKill {
    pub function_id: String,
    pub function_name: String,
    pub file_path: String,
    pub variable: String,
    pub sanitizer: String,
    pub line: u32,
    pub neutralizes: Vec<SinkKind>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FunctionPdgSummary {
    pub function_id: String,
    pub function_name: String,
    pub qualified_name: String,
    pub file_path: String,
    pub language: LanguageId,
    pub start_line: u32,
    pub end_line: u32,
    pub entry_index: usize,
    pub exit_index: usize,
    pub block_count: usize,
    pub cfg_edge_count: usize,
    #[serde(default)]
    pub blocks: Vec<BasicBlockData>,
    #[serde(default)]
    pub cfg_edges: Vec<CfgEdgeData>,
    #[serde(default)]
    pub cdg_edges: Vec<ControlDepEdge>,
    #[serde(default)]
    pub reaching_defs: Vec<ReachingDefEdge>,
    #[serde(default)]
    pub post_dom_ipdom: Vec<isize>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PdgStats {
    pub functions_analyzed: usize,
    pub basic_blocks: usize,
    pub cfg_edges: usize,
    pub cdg_edges: usize,
    pub reaching_def_edges: usize,
    pub taint_findings: usize,
    pub sanitizer_kills: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PdgIndexData {
    pub enabled: bool,
    pub taint_model_version: String,
    pub functions: Vec<FunctionPdgSummary>,
    pub taint_findings: Vec<TaintFinding>,
    pub sanitizer_kills: Vec<SanitizerKill>,
    pub stats: PdgStats,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PdgQueryMode {
    Controls,
    Flows,
    Cfg,
    All,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdgQueryReport {
    pub pdg_enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub mode: PdgQueryMode,
    pub target: String,
    pub matched_functions: usize,
    pub total_edges: usize,
    pub truncated: bool,
    #[serde(default)]
    pub controls: Vec<ControlDepEdge>,
    #[serde(default)]
    pub flows: Vec<ReachingDefEdge>,
    #[serde(default)]
    pub blocks: Vec<BasicBlockData>,
    #[serde(default)]
    pub cfg_edges: Vec<CfgEdgeData>,
    #[serde(default)]
    pub function_summaries: Vec<FunctionPdgFunctionMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FunctionPdgFunctionMeta {
    pub function_id: String,
    pub function_name: String,
    pub qualified_name: String,
    pub file_path: String,
    pub start_line: u32,
    pub end_line: u32,
    pub block_count: usize,
    pub cfg_edge_count: usize,
    pub cdg_count: usize,
    pub reaching_def_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdgStatementImpact {
    pub line: u32,
    pub file_path: String,
    pub text: String,
    pub scope: String,
    pub reason: String,
    pub block_index: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdgImpactReport {
    pub pdg_result_version: u32,
    pub mode: String,
    pub pdg_enabled: bool,
    pub risk: RiskLevel,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    pub affected_statement_count: usize,
    pub affected_statements: Vec<PdgStatementImpact>,
    pub by_depth: BTreeMap<usize, Vec<String>>,
    pub interprocedural_callees: Vec<String>,
    pub taint_findings_in_target: Vec<TaintFinding>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaintExplainReport {
    pub pdg_enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    pub total_findings: usize,
    pub truncated: bool,
    pub findings: Vec<TaintFinding>,
    pub sanitizer_kills: Vec<SanitizerKill>,
    pub stats: PdgStats,
}
