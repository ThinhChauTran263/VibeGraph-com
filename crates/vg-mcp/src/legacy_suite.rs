//! Polyglot Rust implementations of all 18 Senior VibeGraph v1 MCP Analyzers:
//! - `list_projects`
//! - `get_project_architecture` (+ As-Built OMG UML 2.5.1 `umlUseCase` model)
//! - `get_layer_pattern`
//! - `get_project_conventions`
//! - `get_class_context`
//! - `get_method_source`
//! - `get_method_cpg_context`
//! - `get_source_file`
//! - `search_source`
//! - `find_references`
//! - `get_impact_analysis`
//! - `trace_endpoint`
//! - `find_related_tests`
//! - `suggest_test_plan`
//! - `plan_code_change`
//! - `verify_change`
//! - `explain_failure_path`
//! - `explain_compile_error`

use crate::engine::{
    is_blocked_source_path, read_safe_redacted_snippet, redact_line_secrets, VibeGraphEngine,
};
use anyhow::{anyhow, bail, Result};
use regex::Regex;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::fs;
use std::path::{Component, Path};
use std::sync::OnceLock;
use vg_core::pdg::PdgQueryMode;
use vg_core::{
    ImpactDirection, ImpactProfile, RelationEdge, RelationKind, SymbolKind, SymbolNode,
};
use vg_index::SearchMode;

fn str_arg<'a>(args: &'a Value, keys: &[&str]) -> Option<&'a str> {
    for k in keys {
        if let Some(s) = args.get(*k).and_then(|v| v.as_str()) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed);
            }
        }
    }
    None
}

fn usize_arg(args: &Value, keys: &[&str], default: usize) -> usize {
    for k in keys {
        if let Some(n) = args.get(*k).and_then(|v| v.as_u64()) {
            if n > 0 {
                return n as usize;
            }
        }
    }
    default
}

fn bool_arg(args: &Value, keys: &[&str], default: bool) -> bool {
    for k in keys {
        if let Some(b) = args.get(*k).and_then(|v| v.as_bool()) {
            return b;
        }
    }
    default
}

fn string_vec_arg(args: &Value, keys: &[&str]) -> Vec<String> {
    for k in keys {
        if let Some(arr) = args.get(*k).and_then(|v| v.as_array()) {
            return arr
                .iter()
                .filter_map(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
        }
        if let Some(csv) = args.get(*k).and_then(|v| v.as_str()) {
            return csv
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
        }
    }
    Vec::new()
}

/// Polyglot layer classifier inspired by v1 `ArchitectureAnalyzerImpl` + `LayerPatternAnalyzerImpl`.
pub fn classify_layer(node: &SymbolNode) -> &'static str {
    if node.kind == SymbolKind::Route {
        return "ROUTE";
    }
    if let Some(spring_layer) = node.metadata.get("springLayer") {
        let up = spring_layer.to_ascii_uppercase();
        if up.contains("CONTROLLER") {
            return "CONTROLLER";
        }
        if up.contains("SERVICE") {
            return "SERVICE";
        }
        if up.contains("REPOSITORY") {
            return "REPOSITORY";
        }
    }

    let fp = node.file_path.to_ascii_lowercase();
    let nm = node.name.to_ascii_lowercase();
    let qn = node.qualified_name.to_ascii_lowercase();

    if fp.contains("/test/")
        || fp.contains("/tests/")
        || fp.contains("__tests__")
        || nm.ends_with("test")
        || nm.ends_with("tests")
        || nm.starts_with("test_")
    {
        return "TEST";
    }
    if nm.ends_with("controller")
        || nm.ends_with("handler")
        || nm.ends_with("router")
        || nm.ends_with("routes")
        || fp.contains("/controller")
        || fp.contains("/routes")
        || fp.contains("/api/")
        || qn.contains("controller")
    {
        return "CONTROLLER";
    }
    if nm.ends_with("service")
        || nm.ends_with("serviceimpl")
        || nm.ends_with("engine")
        || nm.ends_with("manager")
        || nm.ends_with("analyzer")
        || fp.contains("/service")
        || fp.contains("/engine")
    {
        return "SERVICE";
    }
    if nm.ends_with("repository")
        || nm.ends_with("store")
        || nm.ends_with("dao")
        || nm.ends_with("ledger")
        || nm.ends_with("snapshot")
        || fp.contains("/repository")
        || fp.contains("/storage")
        || fp.contains("/db/")
    {
        return "REPOSITORY";
    }
    if fp.contains("web/")
        || fp.ends_with(".vue")
        || fp.ends_with(".svelte")
        || fp.ends_with(".tsx")
        || fp.ends_with(".jsx")
        || fp.contains("/components/")
    {
        return "UI";
    }
    if matches!(
        node.language,
        vg_core::LanguageId::Json
            | vg_core::LanguageId::Yaml
            | vg_core::LanguageId::Toml
            | vg_core::LanguageId::Hcl
            | vg_core::LanguageId::Dockerfile
            | vg_core::LanguageId::Make
            | vg_core::LanguageId::CMake
    ) || nm.contains("config")
        || fp.contains("/config")
    {
        return "CONFIG";
    }
    if node.kind.is_type_container() {
        return "DOMAIN";
    }
    "CORE"
}

fn node_ref_json(n: &SymbolNode) -> Value {
    json!({
        "id": n.id,
        "type": n.kind.as_str(),
        "name": n.name,
        "fullName": n.qualified_name,
        "language": n.language.as_str(),
        "relativePath": n.file_path,
        "lineNumber": n.start_line,
        "endLine": n.end_line,
        "layer": classify_layer(n),
    })
}

fn format_route_title(raw: &str) -> String {
    let cleaned = raw
        .replace(['/', '-', '_', '{', '}', ':'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if cleaned.is_empty() {
        raw.to_string()
    } else {
        cleaned
    }
}

fn sanitize_mermaid_id(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            out.push(ch);
        } else {
            out.push('_');
        }
    }
    if out.is_empty() {
        "node".to_string()
    } else {
        out
    }
}

fn infer_route_domain(route_name: &str, handler: Option<&SymbolNode>) -> String {
    if let Some(h) = handler {
        if let Some((prefix, _)) = h.qualified_name.rsplit_once('.') {
            let short = prefix.rsplit('.').next().unwrap_or(prefix);
            let stripped = short
                .trim_end_matches("RestController")
                .trim_end_matches("Controller")
                .trim_end_matches("Resource")
                .trim_end_matches("Handler")
                .trim_end_matches("Endpoint")
                .trim_end_matches("Router");
            if stripped.len() >= 2 {
                return stripped.to_string();
            }
        }
    }
    let path_part = route_name
        .split_once(' ')
        .map(|(_, p)| p)
        .unwrap_or(route_name);
    for seg in path_part.split('/') {
        let s = seg.trim();
        if s.is_empty()
            || s.starts_with('{')
            || s.starts_with(':')
            || matches!(
                s.to_ascii_lowercase().as_str(),
                "api" | "v1" | "v2" | "v3" | "rest" | "internal" | "public"
            )
        {
            continue;
        }
        let mut chars = s.chars();
        if let Some(first) = chars.next() {
            return format!("{}{}", first.to_ascii_uppercase(), chars.as_str());
        }
    }
    "Core".to_string()
}

fn classify_route_actor(route_name: &str, handler: Option<&SymbolNode>) -> (&'static str, &'static str) {
    let lower = route_name.to_ascii_lowercase();
    let h_lower = handler
        .map(|h| h.qualified_name.to_ascii_lowercase())
        .unwrap_or_default();
    if lower.contains("admin") || lower.contains("/internal/") || h_lower.contains("admin") {
        ("actor_admin", "Administrator")
    } else if lower.contains("webhook") || lower.contains("callback") || h_lower.contains("webhook") {
        ("actor_webhook", "External Webhook System")
    } else if lower.contains("mcp") || lower.contains("agent") || h_lower.contains("mcp") {
        ("actor_ai_agent", "AI Coding Agent")
    } else if lower.contains("auth")
        || lower.contains("login")
        || lower.contains("account")
        || lower.contains("profile")
        || lower.contains("user")
    {
        ("actor_auth_user", "Authenticated User")
    } else {
        ("actor_developer", "API Consumer")
    }
}

/// Build an As-Built OMG UML 2.5.1 Use Case JSON model (detailed mode) from raw node/edge slices.
pub fn build_asbuilt_uml_model(
    repo_id: &str,
    nodes: &[SymbolNode],
    edges: &[RelationEdge],
) -> Value {
    let node_refs: Vec<&SymbolNode> = nodes.iter().collect();
    let edge_refs: Vec<&RelationEdge> = edges.iter().collect();
    build_asbuilt_uml_model_inner(repo_id, &node_refs, &edge_refs, "detailed")
}

/// Zero-clone As-Built OMG UML 2.5.1 Use Case generator supporting `detailed` and `grouped` modes,
/// PlantUML + Mermaid syntax, domain tags, and per-actor / per-domain view projections.
pub fn build_asbuilt_uml_model_with_mode(
    repo_id: &str,
    graph: &vg_graph::CodeGraph,
    mode: &str,
) -> Value {
    let node_refs: Vec<&SymbolNode> = graph.node_weights().collect();
    let edge_refs: Vec<&RelationEdge> = graph.edge_weights().collect();
    build_asbuilt_uml_model_inner(repo_id, &node_refs, &edge_refs, mode)
}

/// REST/MCP handler for `GET /api/v1/diagrams/usecase?repo_id=...&mode=detailed|grouped`.
pub fn tool_get_usecase_diagram(
    engine: &VibeGraphEngine,
    repo_id: Option<&str>,
    mode: Option<&str>,
) -> Result<Value> {
    let resolved_mode = match mode
        .unwrap_or("detailed")
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "grouped" | "summary" => "grouped",
        _ => "detailed",
    };
    engine.with_repo(repo_id, |repo| {
        Ok(build_asbuilt_uml_model_with_mode(
            &repo.repo_id,
            &repo.graph,
            resolved_mode,
        ))
    })
}

fn build_asbuilt_uml_model_inner(
    repo_id: &str,
    nodes: &[&SymbolNode],
    edges: &[&RelationEdge],
    mode: &str,
) -> Value {
    let is_grouped = mode.eq_ignore_ascii_case("grouped") || mode.eq_ignore_ascii_case("summary");
    let by_id: HashMap<&str, &SymbolNode> = nodes.iter().map(|&n| (n.id.as_str(), n)).collect();

    // Index `HandlesRoute` (`route_id -> handler`) and outgoing `Calls` (`caller_id -> Vec<callee_id>`)
    let mut route_handlers: HashMap<&str, &SymbolNode> = HashMap::new();
    let mut calls_by_src: HashMap<&str, Vec<&SymbolNode>> = HashMap::new();
    for &e in edges {
        if e.kind == RelationKind::HandlesRoute {
            if let Some(&handler) = by_id.get(e.source_id.as_str()) {
                route_handlers.insert(e.target_id.as_str(), handler);
            }
        } else if e.kind == RelationKind::Calls {
            if let Some(&callee) = by_id.get(e.target_id.as_str()) {
                calls_by_src.entry(e.source_id.as_str()).or_default().push(callee);
            }
        }
    }

    let mut route_nodes: Vec<&SymbolNode> = nodes
        .iter()
        .copied()
        .filter(|n| n.kind == SymbolKind::Route)
        .collect();
    route_nodes.sort_by(|a, b| a.name.cmp(&b.name));
    route_nodes.truncate(120);

    let mut actors: Vec<Value> = Vec::new();
    let mut actor_ids = BTreeSet::new();
    let mut use_cases: Vec<Value> = Vec::new();
    let mut relations: Vec<Value> = Vec::new();
    let mut seen_relations: BTreeSet<(String, String, String)> = BTreeSet::new();
    let mut warnings: Vec<String> = Vec::new();

    // Track per-actor & per-domain use case IDs for real `views` projections
    let mut actor_to_ucs: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut domain_to_ucs: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut domain_to_actors: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();

    if !route_nodes.is_empty() {
        if is_grouped {
            // Group routes by `(actor_id, actor_name, domain)`
            let mut groups: BTreeMap<(String, String, String), Vec<&SymbolNode>> = BTreeMap::new();
            for rnode in &route_nodes {
                let handler = route_handlers.get(rnode.id.as_str()).copied();
                let (aid, aname) = classify_route_actor(&rnode.name, handler);
                let domain = infer_route_domain(&rnode.name, handler);
                groups
                    .entry((aid.to_string(), aname.to_string(), domain))
                    .or_default()
                    .push(rnode);
            }

            for ((aid, aname, domain), group_routes) in groups {
                if actor_ids.insert(aid.clone()) {
                    actors.push(json!({ "id": aid, "name": aname }));
                }
                let uc_id = format!(
                    "uc_grp_{}_{}",
                    sanitize_mermaid_id(&aid),
                    sanitize_mermaid_id(&domain)
                );
                let endpoints: Vec<String> = group_routes.iter().map(|r| r.name.clone()).collect();
                let ep_word = if endpoints.len() == 1 { "endpoint" } else { "endpoints" };
                let route_word = if endpoints.len() == 1 { "route" } else { "routes" };
                let uc_name = format!("Manage {domain} ({} {ep_word})", endpoints.len());
                use_cases.push(json!({
                    "id": uc_id,
                    "name": uc_name,
                    "domain": domain,
                    "level": "summary",
                    "source": format!("{domain} ({} {route_word})", endpoints.len()),
                    "sourceEndpoint": endpoints.first().cloned(),
                    "endpoints": endpoints,
                    "count": group_routes.len(),
                    "confidence": 0.94,
                }));
                actor_to_ucs.entry(aid.clone()).or_default().insert(uc_id.clone());
                domain_to_ucs.entry(domain.clone()).or_default().insert(uc_id.clone());
                domain_to_actors.entry(domain.clone()).or_default().insert(aid.clone());

                if seen_relations.insert((aid.clone(), uc_id.clone(), "association".to_string())) {
                    relations.push(json!({
                        "from": aid,
                        "to": uc_id,
                        "type": "association",
                        "confidence": 0.94,
                    }));
                }

                // Include shared downstream services called by any route in this domain group
                let mut added_includes = 0usize;
                for rnode in &group_routes {
                    if added_includes >= 3 {
                        break;
                    }
                    if let Some(handler) = route_handlers.get(rnode.id.as_str()) {
                        if let Some(callees) = calls_by_src.get(handler.id.as_str()) {
                            for callee in callees.iter().take(2) {
                                let svc_uc_id = format!("uc_svc_{}", sanitize_mermaid_id(&callee.name));
                                if !use_cases.iter().any(|u| u["id"] == svc_uc_id) && use_cases.len() < 80 {
                                    use_cases.push(json!({
                                        "id": svc_uc_id,
                                        "name": callee.name,
                                        "domain": domain,
                                        "level": "service",
                                        "source": callee.qualified_name,
                                        "filePath": callee.file_path,
                                        "lineNumber": callee.start_line,
                                        "confidence": 0.65,
                                    }));
                                }
                                if use_cases.iter().any(|u| u["id"] == svc_uc_id)
                                    && seen_relations.insert((
                                        uc_id.clone(),
                                        svc_uc_id.clone(),
                                        "include".to_string(),
                                    ))
                                {
                                    relations.push(json!({
                                        "from": uc_id,
                                        "to": svc_uc_id,
                                        "type": "include",
                                        "confidence": 0.65,
                                    }));
                                    domain_to_ucs.entry(domain.clone()).or_default().insert(svc_uc_id);
                                    added_includes += 1;
                                }
                            }
                        }
                    }
                }
            }
        } else {
            for (idx, rnode) in route_nodes.iter().enumerate() {
                let uc_id = format!("uc_{idx}");
                let handler = route_handlers.get(rnode.id.as_str()).copied();
                let (aid, aname) = classify_route_actor(&rnode.name, handler);
                let domain = infer_route_domain(&rnode.name, handler);
                if actor_ids.insert(aid.to_string()) {
                    actors.push(json!({ "id": aid, "name": aname }));
                }
                use_cases.push(json!({
                    "id": uc_id,
                    "name": format_route_title(&rnode.name),
                    "domain": domain,
                    "level": "detail",
                    "source": handler.map_or(rnode.qualified_name.as_str(), |h| h.qualified_name.as_str()),
                    "sourceEndpoint": rnode.name,
                    "filePath": rnode.file_path,
                    "lineNumber": rnode.start_line,
                    "confidence": 0.94,
                }));
                actor_to_ucs.entry(aid.to_string()).or_default().insert(uc_id.clone());
                domain_to_ucs.entry(domain.clone()).or_default().insert(uc_id.clone());
                domain_to_actors.entry(domain.clone()).or_default().insert(aid.to_string());

                if seen_relations.insert((aid.to_string(), uc_id.clone(), "association".to_string())) {
                    relations.push(json!({
                        "from": aid,
                        "to": uc_id,
                        "type": "association",
                        "confidence": 0.92,
                    }));
                }

                // Check downstream CALLS from handler for <<include>> shared service use-cases
                if let Some(h) = handler {
                    if let Some(callees) = calls_by_src.get(h.id.as_str()) {
                        for callee in callees.iter().take(2) {
                            let svc_uc_id = format!("uc_svc_{}", sanitize_mermaid_id(&callee.name));
                            if !use_cases.iter().any(|u| u["id"] == svc_uc_id) && use_cases.len() < 150 {
                                use_cases.push(json!({
                                    "id": svc_uc_id,
                                    "name": callee.name,
                                    "domain": domain,
                                    "level": "service",
                                    "source": callee.qualified_name,
                                    "filePath": callee.file_path,
                                    "lineNumber": callee.start_line,
                                    "confidence": 0.58,
                                }));
                            }
                            if use_cases.iter().any(|u| u["id"] == svc_uc_id)
                                && seen_relations.insert((
                                    uc_id.clone(),
                                    svc_uc_id.clone(),
                                    "include".to_string(),
                                ))
                            {
                                relations.push(json!({
                                    "from": uc_id,
                                    "to": svc_uc_id,
                                    "type": "include",
                                    "confidence": 0.58,
                                }));
                                domain_to_ucs.entry(domain.clone()).or_default().insert(svc_uc_id);
                            }
                        }
                    }
                }
            }
        }
    } else {
        warnings.push("No HTTP endpoints were detected; As-Built Use Case was synthesized from exported Controller/Service/Function entrypoints.".to_string());
        actors.push(json!({ "id": "actor_client", "name": "System Operator" }));
        for (idx, n) in nodes
            .iter()
            .copied()
            .filter(|n| {
                n.is_exported
                    && !matches!(classify_layer(n), "TEST" | "CONFIG")
                    && (n.kind.is_callable() || matches!(classify_layer(n), "CONTROLLER" | "SERVICE"))
            })
            .take(36)
            .enumerate()
        {
            let uc_id = format!("uc_entry_{idx}");
            let domain = infer_route_domain(&n.name, Some(n));
            use_cases.push(json!({
                "id": uc_id,
                "name": n.name,
                "domain": domain,
                "level": if is_grouped { "summary" } else { "detail" },
                "source": n.qualified_name,
                "filePath": n.file_path,
                "lineNumber": n.start_line,
                "confidence": 0.72,
            }));
            actor_to_ucs
                .entry("actor_client".to_string())
                .or_default()
                .insert(uc_id.clone());
            domain_to_ucs.entry(domain.clone()).or_default().insert(uc_id.clone());
            domain_to_actors
                .entry(domain)
                .or_default()
                .insert("actor_client".to_string());
            relations.push(json!({
                "from": "actor_client",
                "to": uc_id,
                "type": "association",
                "confidence": 0.72,
            }));
        }
    }

    // Build real view projections (Overview + per-Actor + per-Domain)
    let mut views: Vec<Value> = Vec::new();
    let all_actor_ids: Vec<String> = actors
        .iter()
        .filter_map(|a| a["id"].as_str().map(str::to_string))
        .collect();
    let all_uc_ids: Vec<String> = use_cases
        .iter()
        .filter_map(|u| u["id"].as_str().map(str::to_string))
        .collect();
    views.push(json!({
        "id": "view_overview",
        "name": "All Use Cases",
        "kind": "overview",
        "actorIds": all_actor_ids,
        "useCaseIds": all_uc_ids,
        "relationCount": relations.len(),
    }));
    for a in &actors {
        let Some(aid) = a["id"].as_str() else { continue };
        let aname = a["name"].as_str().unwrap_or(aid);
        let ucs: Vec<String> = actor_to_ucs
            .get(aid)
            .map(|s| s.iter().cloned().collect())
            .unwrap_or_default();
        if !ucs.is_empty() {
            views.push(json!({
                "id": format!("view_{aid}"),
                "name": format!("Actor: {aname}"),
                "kind": "actor",
                "actorIds": [aid],
                "useCaseIds": ucs,
                "relationCount": ucs.len(),
            }));
        }
    }
    for (domain, ucs) in &domain_to_ucs {
        if ucs.is_empty() {
            continue;
        }
        let d_actors: Vec<String> = domain_to_actors
            .get(domain)
            .map(|s| s.iter().cloned().collect())
            .unwrap_or_default();
        views.push(json!({
            "id": format!("view_domain_{}", sanitize_mermaid_id(domain)),
            "name": format!("Domain: {domain}"),
            "kind": "domain",
            "domain": domain,
            "actorIds": d_actors,
            "useCaseIds": ucs.iter().cloned().collect::<Vec<_>>(),
            "relationCount": ucs.len(),
        }));
    }

    let mermaid = {
        let mut buf = String::from("flowchart LR\n");
        for a in &actors {
            let aid = a["id"].as_str().unwrap_or("actor");
            let anm = a["name"].as_str().unwrap_or("Actor");
            buf.push_str(&format!("  {aid}([{anm}])\n"));
        }
        let sub_id = sanitize_mermaid_id(repo_id);
        let safe_repo_title = repo_id.replace('"', "'");
        buf.push_str(&format!("  subgraph {sub_id}[\"{safe_repo_title}\"]\n"));
        for u in &use_cases {
            let uid = u["id"].as_str().unwrap_or("uc");
            let unm = u["name"].as_str().unwrap_or("Use Case").replace('"', "'");
            buf.push_str(&format!("    {uid}((\"{unm}\"))\n"));
        }
        buf.push_str("  end\n");
        for r in &relations {
            let f = r["from"].as_str().unwrap_or("");
            let t = r["to"].as_str().unwrap_or("");
            let kind = r["type"].as_str().unwrap_or("association");
            if kind == "include" {
                buf.push_str(&format!("  {f} -. <<include>> .-> {t}\n"));
            } else {
                buf.push_str(&format!("  {f} --- {t}\n"));
            }
        }
        buf
    };

    let plantuml = {
        let mut buf = String::from("@startuml\nleft to right direction\nskinparam packageStyle rectangle\n");
        for a in &actors {
            let aid = a["id"].as_str().unwrap_or("actor");
            let anm = a["name"].as_str().unwrap_or("Actor").replace('"', "'");
            buf.push_str(&format!("actor \"{anm}\" as {aid}\n"));
        }
        let safe_repo_title = repo_id.replace('"', "'");
        buf.push_str(&format!("rectangle \"{safe_repo_title}\" {{\n"));
        for u in &use_cases {
            let uid = u["id"].as_str().unwrap_or("uc");
            let unm = u["name"].as_str().unwrap_or("Use Case").replace('"', "'");
            buf.push_str(&format!("  usecase \"{unm}\" as {uid}\n"));
        }
        buf.push_str("}\n");
        for r in &relations {
            let f = r["from"].as_str().unwrap_or("");
            let t = r["to"].as_str().unwrap_or("");
            let kind = r["type"].as_str().unwrap_or("association");
            if kind == "include" {
                buf.push_str(&format!("{f} ..> {t} : <<include>>\n"));
            } else {
                buf.push_str(&format!("{f} --> {t}\n"));
            }
        }
        buf.push_str("@enduml\n");
        buf
    };

    json!({
        "systemName": repo_id,
        "mode": if is_grouped { "grouped" } else { "detailed" },
        "actors": actors,
        "useCases": use_cases,
        "relations": relations,
        "views": views,
        "warnings": warnings,
        "mermaidSyntax": mermaid,
        "plantUmlSyntax": plantuml,
    })
}

/// 1. `list_projects`
pub fn tool_list_projects(engine: &VibeGraphEngine) -> Value {
    let repos = engine.list_repos();
    let projects: Vec<Value> = repos
        .iter()
        .map(|r| {
            json!({
                "projectId": r.repo_id,
                "repo_id": r.repo_id,
                "name": r.repo_id,
                "rootPath": r.root_path,
                "analyzedAt": r.indexed_at,
                "gitHead": r.git_head,
                "gitBranch": r.git_branch,
                "staleness": r.staleness,
                "nodeCount": r.nodes,
                "edgeCount": r.edges,
                "clusterCount": r.clusters,
                "processCount": r.processes,
                "languageBreakdown": r.language_breakdown,
                "pdgEnabled": r.pdg_enabled,
                "pdgStats": r.pdg_stats,
            })
        })
        .collect();
    json!({
        "projects": projects,
        "repos": repos,
        "total": projects.len(),
    })
}

/// 2. `get_project_architecture`
pub fn tool_get_project_architecture(engine: &VibeGraphEngine, repo_id: Option<&str>) -> Result<Value> {
    engine.with_repo(repo_id, |repo| {
        let by_id: HashMap<&str, &SymbolNode> = repo
            .graph
            .node_weights()
            .map(|n| (n.id.as_str(), n))
            .collect();

        let mut summary_counts: BTreeMap<String, usize> = BTreeMap::new();
        let mut layer_counts: BTreeMap<&'static str, usize> = BTreeMap::new();
        let mut layer_samples: BTreeMap<&'static str, Vec<String>> = BTreeMap::new();

        for n in repo.graph.node_weights() {
            *summary_counts.entry(n.kind.as_str().to_string()).or_insert(0) += 1;
            if n.kind == SymbolKind::File {
                continue;
            }
            let layer = classify_layer(n);
            *layer_counts.entry(layer).or_insert(0) += 1;
            let samples = layer_samples.entry(layer).or_default();
            if samples.len() < 6 {
                samples.push(n.name.clone());
            }
        }

        let mut layer_matrix: BTreeMap<String, usize> = BTreeMap::new();
        for e in repo.graph.edge_weights() {
            if matches!(e.kind, RelationKind::Defines | RelationKind::Contains) {
                continue;
            }
            if let (Some(s), Some(t)) = (by_id.get(e.source_id.as_str()), by_id.get(e.target_id.as_str())) {
                let ls = classify_layer(s);
                let lt = classify_layer(t);
                if ls != lt {
                    *layer_matrix.entry(format!("{ls} -> {lt}")).or_insert(0) += 1;
                }
            }
        }

        let layers: Vec<Value> = layer_counts
            .iter()
            .map(|(&name, &count)| {
                json!({
                    "name": name,
                    "count": count,
                    "examples": layer_samples.get(name).cloned().unwrap_or_default(),
                })
            })
            .collect();

        let mut patterns: BTreeMap<String, String> = BTreeMap::new();
        if layer_counts.contains_key("CONTROLLER") && layer_counts.contains_key("SERVICE") {
            patterns.insert(
                "layeredArchitecture".to_string(),
                "ROUTE -> CONTROLLER -> SERVICE -> REPOSITORY/CORE".to_string(),
            );
        }
        let routes = layer_counts.get("ROUTE").copied().unwrap_or(0);
        if routes > 0 {
            patterns.insert("apiEndpoints".to_string(), format!("{routes} API route node(s)"));
        }
        patterns.insert(
            "languages".to_string(),
            format!("{} language(s) active", repo.graph.language_breakdown().len()),
        );

        let mut naming = BTreeMap::new();
        if layer_counts.contains_key("CONTROLLER") {
            naming.insert("CONTROLLER", "*Controller / *Handler / routes/*");
        }
        if layer_counts.contains_key("SERVICE") {
            naming.insert("SERVICE", "*Service / *Engine / *Analyzer");
        }
        if layer_counts.contains_key("REPOSITORY") {
            naming.insert("REPOSITORY", "*Repository / *Store / *Snapshot");
        }

        let mut warnings = Vec::new();
        if repo.graph.node_count() == 0 {
            warnings.push("Graph is empty. Run vibegraph_analyze first.".to_string());
        }
        if layer_matrix.get("CONTROLLER -> REPOSITORY").copied().unwrap_or(0) > 0 {
            warnings.push("Direct CONTROLLER -> REPOSITORY edges detected bypassing SERVICE layer.".to_string());
        }

        let uml_use_case = build_asbuilt_uml_model_with_mode(&repo.repo_id, &repo.graph, "detailed");

        Ok(json!({
            "projectId": repo.repo_id,
            "repo_id": repo.repo_id,
            "summaryCounts": summary_counts,
            "layers": layers,
            "layerFlows": layer_matrix,
            "patterns": patterns,
            "namingConventions": naming,
            "clusters": repo.graph.clusters(),
            "processes": repo.graph.processes(),
            "languageBreakdown": repo.graph.language_breakdown(),
            "umlUseCase": uml_use_case,
            "warnings": warnings,
        }))
    })
}

/// 3. `get_layer_pattern`
pub fn tool_get_layer_pattern(
    engine: &VibeGraphEngine,
    repo_id: Option<&str>,
    requested_layer: &str,
) -> Result<Value> {
    let normalized = requested_layer
        .trim()
        .replace(['-', ' '], "_")
        .to_ascii_uppercase();

    engine.with_repo(repo_id, |repo| {
        let mut layer_nodes: Vec<&SymbolNode> = repo
            .graph
            .node_weights()
            .filter(|n| n.kind != SymbolKind::File && classify_layer(n) == normalized)
            .collect();
        layer_nodes.sort_by(|a, b| a.qualified_name.cmp(&b.qualified_name));

        let layer_ids: HashSet<&str> = layer_nodes.iter().map(|n| n.id.as_str()).collect();
        let examples: Vec<Value> = layer_nodes.iter().take(12).map(|n| node_ref_json(n)).collect();

        let mut dep_counts: BTreeMap<String, usize> = BTreeMap::new();
        for e in repo.graph.edge_weights() {
            if matches!(e.kind, RelationKind::Defines | RelationKind::Contains) {
                continue;
            }
            if layer_ids.contains(e.source_id.as_str()) {
                if let Some(target) = repo.graph.node_by_id(&e.target_id) {
                    let key = format!("{}|{}", e.kind.as_str().to_ascii_uppercase(), classify_layer(target));
                    *dep_counts.entry(key).or_insert(0) += 1;
                }
            }
        }
        let mut common_deps: Vec<(String, String, usize)> = dep_counts
            .into_iter()
            .map(|(k, c)| {
                let (rel, tgt) = k.split_once('|').unwrap_or(("CALLS", "UNKNOWN"));
                (rel.to_string(), tgt.to_string(), c)
            })
            .collect();
        common_deps.sort_by(|a, b| b.2.cmp(&a.2));
        let common_dependencies: Vec<Value> = common_deps
            .into_iter()
            .take(10)
            .map(|(rel, tgt, count)| {
                json!({
                    "relationType": rel,
                    "targetLayer": tgt,
                    "count": count,
                })
            })
            .collect();

        let (description, do_rules, dont_rules) = match normalized.as_str() {
            "CONTROLLER" => (
                "HTTP/API entry layer that validates transport input and delegates domain orchestration to services.",
                vec!["Validate request schemas & auth boundaries", "Delegate business logic to SERVICE/CORE symbols"],
                vec!["Do not embed raw SQL or storage mutation in controllers", "Do not leak unredacted internal errors"],
            ),
            "SERVICE" => (
                "Domain & engine orchestration layer coordinating policies, algorithms, and persistence abstractions.",
                vec!["Keep cohesive business logic and deterministic state transitions here", "Use explicit error handling"],
                vec!["Do not couple core logic to HTTP transport types", "Do not silently swallow failures"],
            ),
            "REPOSITORY" => (
                "Persistence & snapshot boundary layer encapsulating storage access and parameterized queries.",
                vec!["Parameterize all queries and isolate storage serialization", "Enforce repo-relative path validation"],
                vec!["Do not concatenate user input into SQL/Cypher strings", "Do not bypass ownership checks"],
            ),
            "ROUTE" => (
                "Exposed HTTP/RPC/Webhook entrypoint nodes discovered across frameworks.",
                vec!["Bind every Route node via HANDLES_ROUTE to an explicit handler", "Document request/response contracts"],
                vec!["Do not treat route declarations as business logic containers"],
            ),
            "UI" => (
                "Frontend components, stores, and WebGL/ELK visualization layers.",
                vec!["Keep network DTOs strictly typed and handle degraded/offline modes cleanly", "Respect reduced-motion and theme tokens"],
                vec!["Do not hardcode backend secrets or bypass API client sanitization"],
            ),
            _ => (
                "Project architectural layer grouped from code property graph semantics.",
                vec!["Follow existing module boundaries and naming conventions shown in examples"],
                vec!["Avoid cross-layer shortcuts that increase fan-in coupling"],
            ),
        };

        let mut warnings = Vec::new();
        if layer_nodes.is_empty() {
            warnings.push(format!("No examples found for layer '{normalized}'."));
        }

        Ok(json!({
            "projectId": repo.repo_id,
            "requestedLayer": requested_layer,
            "normalizedLayer": normalized,
            "description": description,
            "totalInLayer": layer_nodes.len(),
            "examples": examples,
            "commonDependencies": common_dependencies,
            "doRules": do_rules,
            "dontRules": dont_rules,
            "warnings": warnings,
        }))
    })
}

/// 4. `get_project_conventions`
pub fn tool_get_project_conventions(engine: &VibeGraphEngine, repo_id: Option<&str>) -> Result<Value> {
    engine.with_repo(repo_id, |repo| {
        let candidates = [
            "RULES.md",
            "AGENTS.md",
            "CLAUDE.md",
            "GEMINI.md",
            "VibeGraph-specs-2month/ai-memory.md",
            "ARCHITECTURE_AND_MASTER_PLAN.md",
            "README.md",
        ];

        let mut loaded_sources = Vec::new();
        let mut sections: Vec<Value> = Vec::new();

        for rel in candidates {
            let full = repo.root_path.join(rel);
            if !full.is_file() {
                continue;
            }
            let Ok(meta) = fs::metadata(&full) else {
                continue;
            };
            if meta.len() > 256 * 1024 {
                continue;
            }
            let Ok(text) = fs::read_to_string(&full) else {
                continue;
            };
            loaded_sources.push(rel.to_string());

            let mut cur_title: Option<String> = None;
            let mut cur_items: Vec<String> = Vec::new();
            let mut in_fence = false;

            for raw in text.lines() {
                let line = raw.trim();
                if line.starts_with("```") {
                    in_fence = !in_fence;
                    continue;
                }
                if in_fence {
                    continue;
                }
                if let Some(h) = line.strip_prefix("## ") {
                    if let Some(title) = cur_title.take() {
                        if !cur_items.is_empty() && sections.len() < 40 {
                            sections.push(json!({ "source": rel, "title": title, "items": cur_items }));
                        }
                    }
                    cur_title = Some(h.trim().to_string());
                    cur_items = Vec::new();
                    continue;
                }
                if line.starts_with("# ") || line.is_empty() || cur_title.is_none() {
                    continue;
                }
                let item = line
                    .strip_prefix("- ")
                    .or_else(|| line.strip_prefix("* "))
                    .unwrap_or(line)
                    .trim();
                if !item.is_empty() && cur_items.len() < 25 {
                    let bounded: String = item.chars().take(400).collect();
                    cur_items.push(bounded);
                }
            }
            if let Some(title) = cur_title {
                if !cur_items.is_empty() && sections.len() < 40 {
                    sections.push(json!({ "source": rel, "title": title, "items": cur_items }));
                }
            }
        }

        let manifests: Vec<&str> = ["Cargo.toml", "package.json", "pom.xml", "build.gradle", "pyproject.toml", "go.mod"]
            .into_iter()
            .filter(|m| repo.root_path.join(m).is_file())
            .collect();

        Ok(json!({
            "projectId": repo.repo_id,
            "available": !sections.is_empty(),
            "sources": loaded_sources,
            "manifests": manifests,
            "sections": sections,
            "warnings": if sections.is_empty() { vec!["No markdown convention files (RULES.md, AGENTS.md, CLAUDE.md) found in repo root."] } else { vec![] },
        }))
    })
}

/// 5. `get_class_context`
pub fn tool_get_class_context(
    engine: &VibeGraphEngine,
    repo_id: Option<&str>,
    args: &Value,
) -> Result<Value> {
    let query = str_arg(
        args,
        &["classQuery", "symbol", "query", "name", "nodeId", "target"],
    )
    .ok_or_else(|| anyhow!("missing required parameter 'classQuery' (or 'symbol')"))?;
    let file_path = str_arg(args, &["filePath", "file_path"]);
    let include_source = bool_arg(args, &["includeSource", "include_source"], true);

    engine.with_repo(repo_id, |repo| {
        let indices = repo.graph.resolve_symbols(query, file_path);
        let matched: Vec<&SymbolNode> = indices
            .iter()
            .filter_map(|&idx| repo.graph.node_by_index(idx))
            .collect();

        let type_matches: Vec<&SymbolNode> = matched
            .iter()
            .copied()
            .filter(|n| n.kind.is_type_container() || n.kind == SymbolKind::Module)
            .collect();
        let primary = type_matches
            .first()
            .copied()
            .or_else(|| matched.first().copied())
            .ok_or_else(|| anyhow!("class/type '{}' not found in repo '{}'", query, repo.repo_id))?;

        let candidates: Vec<Value> = if matched.len() > 1 {
            matched.iter().take(12).map(|n| node_ref_json(n)).collect()
        } else {
            Vec::new()
        };

        let mut methods = Vec::new();
        let mut fields = Vec::new();
        let mut supertypes = Vec::new();
        let mut subtypes = Vec::new();
        let mut incoming = Vec::new();
        let mut outgoing = Vec::new();

        for e in repo.graph.edge_weights() {
            if e.source_id == primary.id {
                if let Some(tgt) = repo.graph.node_by_id(&e.target_id) {
                    if e.kind == RelationKind::Contains {
                        if tgt.kind.is_callable() {
                            methods.push(node_ref_json(tgt));
                        } else if matches!(tgt.kind, SymbolKind::Field | SymbolKind::Property) {
                            fields.push(node_ref_json(tgt));
                        }
                    } else if matches!(e.kind, RelationKind::Extends | RelationKind::Implements) {
                        supertypes.push(node_ref_json(tgt));
                    } else if outgoing.len() < 40 {
                        outgoing.push(json!({ "relation": e.kind.as_str(), "target": node_ref_json(tgt) }));
                    }
                }
            } else if e.target_id == primary.id {
                if let Some(src) = repo.graph.node_by_id(&e.source_id) {
                    if matches!(e.kind, RelationKind::Extends | RelationKind::Implements) {
                        subtypes.push(node_ref_json(src));
                    } else if !matches!(e.kind, RelationKind::Defines | RelationKind::Contains)
                        && incoming.len() < 40
                    {
                        incoming.push(json!({ "relation": e.kind.as_str(), "source": node_ref_json(src) }));
                    }
                }
            }
        }

        let source = if include_source {
            read_safe_redacted_snippet(
                &repo.root_path,
                &primary.file_path,
                primary.start_line,
                primary.end_line.min(primary.start_line + 120),
            )
            .ok()
        } else {
            None
        };

        Ok(json!({
            "projectId": repo.repo_id,
            "query": query,
            "resolvedClass": node_ref_json(primary),
            "methods": methods,
            "fields": fields,
            "supertypes": supertypes,
            "subtypes": subtypes,
            "incomingRelations": incoming,
            "outgoingRelations": outgoing,
            "sourceSnippet": source,
            "candidates": candidates,
        }))
    })
}

/// 6. `get_method_source`
pub fn tool_get_method_source(
    engine: &VibeGraphEngine,
    repo_id: Option<&str>,
    args: &Value,
) -> Result<Value> {
    let method_id = str_arg(args, &["methodId", "nodeId", "id"]);
    let class_name = str_arg(args, &["className", "class"]);
    let method_name = str_arg(args, &["methodName", "functionName"]);
    let explicit_query = str_arg(args, &["methodQuery", "symbol", "query", "target"]);
    let file_path = str_arg(args, &["filePath", "file_path"]);

    let query = if let Some(mid) = method_id {
        mid.to_string()
    } else if let (Some(cls), Some(m)) = (class_name, method_name) {
        format!("{cls}.{m}")
    } else if let Some(m) = method_name {
        m.to_string()
    } else if let Some(q) = explicit_query {
        q.to_string()
    } else {
        bail!("provide one of: methodId, className+methodName, or query");
    };

    engine.with_repo(repo_id, |repo| {
        let indices = repo.graph.resolve_symbols(&query, file_path);
        let matches: Vec<&SymbolNode> = indices
            .iter()
            .filter_map(|&i| repo.graph.node_by_index(i))
            .filter(|n| n.kind.is_callable() || n.kind != SymbolKind::File)
            .collect();

        let method = matches
            .iter()
            .find(|n| n.kind.is_callable())
            .copied()
            .or_else(|| matches.first().copied())
            .ok_or_else(|| anyhow!("method '{}' not found in repo '{}'", query, repo.repo_id))?;

        let content = read_safe_redacted_snippet(
            &repo.root_path,
            &method.file_path,
            method.start_line,
            method.end_line.max(method.start_line + 1),
        )?;

        Ok(json!({
            "projectId": repo.repo_id,
            "query": query,
            "resolvedMethod": node_ref_json(method),
            "signature": method.signature,
            "docComment": method.doc_comment,
            "relativePath": method.file_path,
            "startLine": method.start_line,
            "endLine": method.end_line,
            "content": content,
            "candidates": if matches.len() > 1 {
                matches.iter().take(12).map(|n| node_ref_json(n)).collect::<Vec<_>>()
            } else {
                vec![]
            },
        }))
    })
}

/// 7. `get_method_cpg_context`
pub fn tool_get_method_cpg_context(
    engine: &VibeGraphEngine,
    repo_id: Option<&str>,
    args: &Value,
) -> Result<Value> {
    let class_name = str_arg(args, &["className"]);
    let method_name = str_arg(args, &["methodName"]);
    let query_opt = str_arg(args, &["methodId", "symbol", "query", "methodQuery", "target"]);
    let combined = match (query_opt, class_name, method_name) {
        (Some(q), _, _) => q.to_string(),
        (None, Some(c), Some(m)) => format!("{c}.{m}"),
        (None, _, Some(m)) => m.to_string(),
        _ => bail!("provide one of: methodId, className+methodName, or query"),
    };
    let file_path = str_arg(args, &["filePath", "file_path"]);
    let profile = str_arg(args, &["profile"]).unwrap_or("full").to_ascii_lowercase();
    let include_source = bool_arg(args, &["includeSource", "include_source"], true);
    let cap = usize_arg(args, &["maxRelations", "limit"], 100).min(500);

    let ctx = engine.context(repo_id, &combined, file_path, true, true, include_source)?;
    let pdg_report = engine
        .pdg_query(repo_id, &ctx.symbol.name, PdgQueryMode::All, cap)
        .ok();
    let taint_report = engine
        .explain_taint(repo_id, Some(&ctx.symbol.name), None, 25)
        .ok();

    let (reads, writes, type_links, catches, calls) = engine.with_repo(repo_id, |repo| {
        let mut reads = Vec::new();
        let mut writes = Vec::new();
        let mut type_links = Vec::new();
        let mut catches = Vec::new();
        let mut calls = Vec::new();

        for e in repo.graph.edge_weights().filter(|e| e.source_id == ctx.symbol.id) {
            let target_json = repo
                .graph
                .node_by_id(&e.target_id)
                .map(node_ref_json)
                .unwrap_or_else(|| json!({ "id": e.target_id, "line": e.line }));
            match e.kind {
                RelationKind::Reads if reads.len() < cap => reads.push(target_json),
                RelationKind::Writes if writes.len() < cap => writes.push(target_json),
                RelationKind::ParameterType | RelationKind::Returns | RelationKind::TypeOf
                    if type_links.len() < cap =>
                {
                    type_links.push(target_json)
                }
                RelationKind::Catches | RelationKind::Throws if catches.len() < cap => {
                    catches.push(target_json)
                }
                RelationKind::Calls | RelationKind::Instantiates if calls.len() < cap => {
                    calls.push(target_json)
                }
                _ => {}
            }
        }
        Ok((reads, writes, type_links, catches, calls))
    })?;

    let include_data = matches!(profile.as_str(), "full" | "data-flow");
    let include_ctrl = matches!(profile.as_str(), "full" | "control-flow");

    Ok(json!({
        "methodQuery": combined,
        "profile": profile,
        "resolvedMethod": node_ref_json(&ctx.symbol),
        "signature": ctx.symbol.signature,
        "callers": ctx.callers.iter().map(node_ref_json).collect::<Vec<_>>(),
        "callees": ctx.callees.iter().map(node_ref_json).collect::<Vec<_>>(),
        "dataFlow": if include_data {
            Some(json!({
                "reads": reads,
                "writes": writes,
                "typeLinks": type_links,
                "pdgReachingDefs": pdg_report.as_ref().map(|p| &p.flows),
                "taintFindings": taint_report.as_ref().map(|t| &t.findings),
            }))
        } else { None },
        "controlFlow": if include_ctrl {
            Some(json!({
                "calls": calls,
                "catches": catches,
                "flowSteps": ctx.processes,
                "pdgCdgEdges": pdg_report.as_ref().map(|p| &p.controls),
                "cfgBlocks": pdg_report.as_ref().map(|p| &p.blocks),
            }))
        } else { None },
        "counts": {
            "callers": ctx.callers.len(),
            "callees": ctx.callees.len(),
            "reads": reads.len(),
            "writes": writes.len(),
            "typeLinks": type_links.len(),
            "pdgCdgEdges": pdg_report.as_ref().map_or(0, |p| p.controls.len()),
            "pdgReachingDefs": pdg_report.as_ref().map_or(0, |p| p.flows.len()),
        },
        "source": ctx.source_snippet,
    }))
}

/// 8. `get_source_file`
pub fn tool_get_source_file(
    engine: &VibeGraphEngine,
    repo_id: Option<&str>,
    args: &Value,
) -> Result<Value> {
    let raw_target = str_arg(
        args,
        &["filePathOrNodeId", "file_path", "filePath", "relativePath", "path"],
    )
    .ok_or_else(|| anyhow!("missing required parameter 'filePathOrNodeId' (or 'filePath')"))?;
    let explicit_start = args
        .get("start_line")
        .or_else(|| args.get("startLine"))
        .and_then(|v| v.as_u64())
        .filter(|&n| n > 0)
        .map(|n| n as u32);
    let explicit_end = args
        .get("end_line")
        .or_else(|| args.get("endLine"))
        .and_then(|v| v.as_u64())
        .filter(|&n| n > 0)
        .map(|n| n as u32);

    engine.with_repo(repo_id, |repo| {
        let candidate_path = raw_target.replace('\\', "/");
        let resolved_sym = {
            let direct_ok = !Path::new(&candidate_path).is_absolute()
                && !candidate_path.contains("..")
                && repo.root_path.join(&candidate_path).is_file();
            if direct_ok {
                None
            } else {
                repo.graph
                    .resolve_symbols(raw_target, None)
                    .into_iter()
                    .filter_map(|i| repo.graph.node_by_index(i).cloned())
                    .next()
            }
        };

        let norm = resolved_sym
            .as_ref()
            .map(|s| s.file_path.clone())
            .unwrap_or(candidate_path);
        let start_line = explicit_start.unwrap_or_else(|| {
            resolved_sym
                .as_ref()
                .filter(|s| s.kind != SymbolKind::File)
                .map_or(1, |s| s.start_line)
        });
        let end_line = explicit_end.unwrap_or_else(|| {
            resolved_sym
                .as_ref()
                .filter(|s| s.kind != SymbolKind::File)
                .map_or(200, |s| s.end_line.max(start_line + 1))
        });

        let content = read_safe_redacted_snippet(&repo.root_path, &norm, start_line, end_line)?;
        let file_lang = repo
            .graph
            .node_weights()
            .find(|n| n.file_path == norm)
            .map(|n| n.language.as_str().to_string());
        let symbols_in_file: Vec<Value> = repo
            .graph
            .node_weights()
            .filter(|n| {
                n.kind != SymbolKind::File
                    && (n.file_path == norm || n.file_path.ends_with(&norm))
            })
            .take(40)
            .map(node_ref_json)
            .collect();
        Ok(json!({
            "projectId": repo.repo_id,
            "relativePath": norm,
            "language": file_lang,
            "startLine": start_line,
            "endLine": end_line,
            "content": content,
            "resolvedSymbol": resolved_sym.as_ref().map(node_ref_json),
            "symbolsInFile": symbols_in_file,
        }))
    })
}

/// 9. `search_source`
pub fn tool_search_source(
    engine: &VibeGraphEngine,
    repo_id: Option<&str>,
    args: &Value,
) -> Result<Value> {
    let query = str_arg(args, &["query", "pattern", "search_query"])
        .ok_or_else(|| anyhow!("missing required parameter 'query'"))?;
    let file_filter = str_arg(args, &["fileGlob", "filePattern", "file_path", "relativePath"])
        .map(|s| {
            s.trim()
                .trim_start_matches("**/")
                .trim_start_matches('*')
                .to_ascii_lowercase()
        })
        .filter(|s| !s.is_empty());
    let max_results = usize_arg(args, &["maxResults", "limit"], 25).min(100);
    let q_lower = query.to_ascii_lowercase();

    engine.with_repo(repo_id, |repo| {
        let mut by_file: BTreeMap<&str, Vec<&SymbolNode>> = BTreeMap::new();
        for n in repo.graph.node_weights() {
            if n.kind != SymbolKind::File {
                by_file.entry(n.file_path.as_str()).or_default().push(n);
            }
        }

        let mut file_paths: Vec<&String> = repo.digests.keys().collect();
        file_paths.sort();

        let mut matches = Vec::new();
        for rel in file_paths {
            if is_blocked_source_path(rel) {
                continue;
            }
            if let Some(ref ff) = file_filter {
                if !rel.to_ascii_lowercase().contains(ff) {
                    continue;
                }
            }
            let rel_path = Path::new(rel);
            if rel_path.is_absolute()
                || rel_path
                    .components()
                    .any(|c| matches!(c, Component::ParentDir | Component::Prefix(_)))
            {
                continue;
            }
            let abs = repo.root_path.join(rel);
            let Ok(text) = fs::read_to_string(&abs) else {
                continue;
            };
            let syms = by_file.get(rel.as_str());
            let mut in_pem = false;
            for (idx, line) in text.lines().enumerate() {
                if line.contains("-----BEGIN ") && line.contains("PRIVATE KEY-----") {
                    in_pem = true;
                    continue;
                }
                if in_pem {
                    if line.contains("-----END ") {
                        in_pem = false;
                    }
                    continue;
                }
                if !line.to_ascii_lowercase().contains(&q_lower) {
                    continue;
                }
                let ln = idx as u32 + 1;
                let enclosing = syms.and_then(|list| {
                    list.iter()
                        .filter(|s| ln >= s.start_line && ln <= s.end_line)
                        .min_by_key(|s| s.end_line.saturating_sub(s.start_line))
                        .copied()
                });
                let redacted_line = redact_line_secrets(line.trim());
                matches.push(json!({
                    "relativePath": rel,
                    "lineNumber": ln,
                    "lineText": redacted_line.chars().take(240).collect::<String>(),
                    "nodeId": enclosing.map(|s| &s.id),
                    "symbolName": enclosing.map(|s| &s.name),
                    "symbolKind": enclosing.map(|s| s.kind.as_str()),
                }));
                if matches.len() >= max_results {
                    break;
                }
            }
            if matches.len() >= max_results {
                break;
            }
        }

        // Also run hybrid search for semantic hits if literal match count is low
        let hybrid = repo
            .search_index(engine.low_memory())
            .search(query, 8, SearchMode::Hybrid, true);

        Ok(json!({
            "projectId": repo.repo_id,
            "query": query,
            "totalMatches": matches.len(),
            "matches": matches,
            "semanticHits": hybrid.hits,
            "processes": hybrid.processes,
        }))
    })
}

/// 10. `find_references`
pub fn tool_find_references(
    engine: &VibeGraphEngine,
    repo_id: Option<&str>,
    args: &Value,
) -> Result<Value> {
    let target = str_arg(
        args,
        &["symbolQuery", "symbol", "nodeId", "target", "name", "query"],
    )
    .ok_or_else(|| anyhow!("missing required parameter 'symbolQuery' (or 'symbol')"))?;
    let file_path = str_arg(args, &["filePath", "file_path"]);
    let direction = str_arg(args, &["direction"])
        .unwrap_or("both")
        .to_ascii_lowercase();
    let include_incoming = matches!(direction.as_str(), "incoming" | "upstream" | "both");
    let include_outgoing = matches!(direction.as_str(), "outgoing" | "downstream" | "both");
    let rel_filters: HashSet<String> = string_vec_arg(args, &["relationshipTypes", "relationship_types"])
        .into_iter()
        .map(|r| r.trim().to_ascii_lowercase())
        .collect();
    let max_results = usize_arg(args, &["maxResults", "limit"], 60).min(200);

    engine.with_repo(repo_id, |repo| {
        let resolved: Vec<&SymbolNode> = repo
            .graph
            .resolve_symbols(target, file_path)
            .into_iter()
            .filter_map(|i| repo.graph.node_by_index(i))
            .collect();
        let primary = resolved
            .first()
            .copied()
            .ok_or_else(|| anyhow!("symbol '{}' not found in repo '{}'", target, repo.repo_id))?;

        let mut by_rel: BTreeMap<String, usize> = BTreeMap::new();
        let mut refs = Vec::new();
        for e in repo.graph.edge_weights() {
            let rel_lower = e.kind.as_str().to_ascii_lowercase();
            if !rel_filters.is_empty() && !rel_filters.contains(&rel_lower) {
                continue;
            }
            if include_incoming && e.target_id == primary.id {
                if let Some(src) = repo.graph.node_by_id(&e.source_id) {
                    *by_rel.entry(e.kind.as_str().to_string()).or_insert(0) += 1;
                    if refs.len() < max_results {
                        refs.push(json!({
                            "direction": "incoming",
                            "relationType": e.kind.as_str(),
                            "confidence": e.confidence,
                            "lineNumber": e.line.unwrap_or(src.start_line),
                            "callSite": e.call_site,
                            "source": node_ref_json(src),
                        }));
                    }
                }
            }
            if include_outgoing && e.source_id == primary.id {
                if let Some(dst) = repo.graph.node_by_id(&e.target_id) {
                    *by_rel.entry(e.kind.as_str().to_string()).or_insert(0) += 1;
                    if refs.len() < max_results {
                        refs.push(json!({
                            "direction": "outgoing",
                            "relationType": e.kind.as_str(),
                            "confidence": e.confidence,
                            "lineNumber": e.line.unwrap_or(primary.start_line),
                            "callSite": e.call_site,
                            "target": node_ref_json(dst),
                        }));
                    }
                }
            }
        }

        Ok(json!({
            "projectId": repo.repo_id,
            "query": target,
            "direction": direction,
            "resolvedSymbol": node_ref_json(primary),
            "totalReferences": refs.len(),
            "byRelationType": by_rel,
            "references": refs,
        }))
    })
}

/// 11. `get_impact_analysis`
pub fn tool_get_impact_analysis(
    engine: &VibeGraphEngine,
    repo_id: Option<&str>,
    args: &Value,
) -> Result<Value> {
    let target = str_arg(args, &["target", "symbol", "nodeQuery", "name"])
        .ok_or_else(|| anyhow!("missing required parameter 'target'"))?;
    let direction = str_arg(args, &["direction"])
        .map(ImpactDirection::from_str_loose)
        .unwrap_or(ImpactDirection::Upstream);
    let max_depth = usize_arg(args, &["maxDepth", "max_depth", "depth"], 3);
    let profile = str_arg(args, &["profile"])
        .map(ImpactProfile::from_str_loose)
        .unwrap_or(ImpactProfile::Dependency);
    let include_tests = bool_arg(args, &["includeTests", "include_tests"], true);
    let report = engine.impact(repo_id, target, direction, max_depth, 0.0, profile, include_tests)?;

    let tests = tool_find_related_tests(engine, repo_id, &json!({ "query": target })).ok();
    let direct_dependents = report.by_depth.get(&1).map_or(0, Vec::len);
    let mut val = serde_json::to_value(&report)?;
    if let Some(obj) = val.as_object_mut() {
        obj.insert("directDependents".into(), json!(direct_dependents));
        obj.insert("totalDependents".into(), json!(report.blast_radius_count));
        if let Some(t) = tests {
            obj.insert("relatedTests".into(), t["matches"].clone());
        }
    }
    Ok(val)
}

/// 12. `trace_endpoint`
pub fn tool_trace_endpoint(
    engine: &VibeGraphEngine,
    repo_id: Option<&str>,
    args: &Value,
) -> Result<Value> {
    let raw_method = str_arg(args, &["httpMethod", "method"]);
    let raw_path = str_arg(args, &["routePath", "endpoint", "path", "query"])
        .ok_or_else(|| anyhow!("missing required parameter 'routePath' (or 'endpoint')"))?;

    let (method_filter, path_query) = if let Some(m) = raw_method {
        (Some(m.to_ascii_uppercase()), raw_path.to_string())
    } else if let Some((m, p)) = raw_path.split_once(' ') {
        (Some(m.trim().to_ascii_uppercase()), p.trim().to_string())
    } else {
        (None, raw_path.to_string())
    };

    engine.with_repo(repo_id, |repo| {
        let route_nodes: Vec<&SymbolNode> = repo
            .graph
            .node_weights()
            .filter(|n| n.kind == SymbolKind::Route)
            .filter(|n| {
                let name_lower = n.name.to_ascii_lowercase();
                let pq_lower = path_query.to_ascii_lowercase();
                let path_ok = name_lower.contains(&pq_lower)
                    || n.qualified_name.to_ascii_lowercase().contains(&pq_lower);
                let method_ok = method_filter
                    .as_ref()
                    .map_or(true, |m| name_lower.starts_with(&m.to_ascii_lowercase()));
                path_ok && method_ok
            })
            .collect();

        let endpoint_node = route_nodes
            .first()
            .copied()
            .ok_or_else(|| anyhow!("no endpoint matching '{}' found in repo '{}'", raw_path, repo.repo_id))?;

        let handler = repo
            .graph
            .edge_weights()
            .find(|e| e.target_id == endpoint_node.id && e.kind == RelationKind::HandlesRoute)
            .and_then(|e| repo.graph.node_by_id(&e.source_id));

        let mut flow_steps = Vec::new();
        let mut related_types = Vec::new();
        let mut strategy = "none";

        let max_depth = usize_arg(args, &["maxDepth", "max_depth", "depth"], 6).clamp(1, 10);

        if let Some(h) = handler {
            let has_step = repo
                .graph
                .edge_weights()
                .any(|e| e.source_id == h.id && e.kind == RelationKind::StepInFlow);
            let target_rel = if has_step {
                strategy = "STEP_IN_FLOW";
                RelationKind::StepInFlow
            } else {
                strategy = "CALLS_FALLBACK";
                RelationKind::Calls
            };

            let mut visited = HashSet::new();
            visited.insert(h.id.as_str());
            let mut q = VecDeque::new();
            q.push_back((h.id.as_str(), 0usize));

            while let Some((curr, d)) = q.pop_front() {
                if d >= max_depth || flow_steps.len() >= 60 {
                    continue;
                }
                for e in repo.graph.edge_weights().filter(|e| e.source_id == curr) {
                    if e.kind == target_rel || e.kind == RelationKind::Calls {
                        if let Some(tgt) = repo.graph.node_by_id(&e.target_id) {
                            if visited.insert(tgt.id.as_str()) {
                                flow_steps.push(json!({
                                    "index": flow_steps.len() + 1,
                                    "nodeId": tgt.id,
                                    "type": tgt.kind.as_str(),
                                    "name": tgt.name,
                                    "fullName": tgt.qualified_name,
                                    "relativePath": tgt.file_path,
                                    "lineNumber": tgt.start_line,
                                    "relationshipType": e.kind.as_str(),
                                }));
                                q.push_back((tgt.id.as_str(), d + 1));
                            }
                        }
                    } else if matches!(
                        e.kind,
                        RelationKind::ParameterType | RelationKind::Returns | RelationKind::TypeOf
                    ) {
                        if let Some(tgt) = repo.graph.node_by_id(&e.target_id) {
                            if related_types.len() < 20 {
                                related_types.push(node_ref_json(tgt));
                            }
                        }
                    }
                }
            }
        }

        let taint_hits: Vec<_> = repo
            .graph
            .explain_taint(
                handler.map(|h| h.name.as_str()),
                None,
                15,
            )
            .findings;

        Ok(json!({
            "projectId": repo.repo_id,
            "endpoint": node_ref_json(endpoint_node),
            "handlerMethod": handler.map(node_ref_json),
            "traceStrategy": strategy,
            "flowSteps": flow_steps,
            "relatedTypes": related_types,
            "taintFindings": taint_hits,
            "warnings": if handler.is_none() { vec!["Endpoint has no linked handler method in the graph."] } else { vec![] },
        }))
    })
}

fn is_test_symbol_or_path(n: &SymbolNode) -> bool {
    let fp = n.file_path.to_ascii_lowercase();
    let nm = n.name.to_ascii_lowercase();
    fp.contains("/test/")
        || fp.contains("/tests/")
        || fp.contains("__tests__")
        || fp.ends_with("test.java")
        || fp.ends_with("tests.java")
        || fp.ends_with("_test.rs")
        || fp.ends_with("_test.go")
        || fp.ends_with(".spec.ts")
        || fp.ends_with(".test.ts")
        || fp.ends_with(".spec.js")
        || fp.ends_with(".test.js")
        || fp.starts_with("test_")
        || nm.starts_with("test_")
        || nm.ends_with("test")
        || nm.ends_with("tests")
}

fn detect_test_commands(root: &Path, selector: &str, is_frontend: bool) -> Value {
    let win: String;
    let unix: String;
    if root.join("Cargo.toml").is_file() && !is_frontend {
        win = format!("cargo test {selector}");
        unix = win.clone();
    } else if root.join("pom.xml").is_file() && !is_frontend {
        if root.join("mvnw.cmd").is_file() || root.join("mvnw").is_file() {
            win = format!(".\\mvnw.cmd -q \"-Dtest={selector}\" test");
            unix = format!("./mvnw -q -Dtest={selector} test");
        } else {
            win = format!("mvn -q \"-Dtest={selector}\" test");
            unix = format!("mvn -q -Dtest={selector} test");
        }
    } else if root.join("go.mod").is_file() && !is_frontend {
        win = format!("go test ./... -run {selector}");
        unix = win.clone();
    } else if is_frontend || root.join("web/package.json").is_file() || root.join("package.json").is_file() {
        let prefix = if root.join("web/package.json").is_file() { "web" } else { "." };
        win = if prefix == "." {
            format!("npm test -- {selector}")
        } else {
            format!("npm --prefix {prefix} test -- {selector}")
        };
        unix = win.clone();
    } else {
        win = format!("pytest -k {selector}");
        unix = win.clone();
    }
    json!({
        "windows": win,
        "unix": unix,
    })
}

/// 13. `find_related_tests`
pub fn tool_find_related_tests(
    engine: &VibeGraphEngine,
    repo_id: Option<&str>,
    args: &Value,
) -> Result<Value> {
    let query = str_arg(
        args,
        &["className", "nodeId", "methodId", "relativePath", "query", "target", "symbol"],
    )
    .ok_or_else(|| anyhow!("provide one of: nodeId, className, methodId, relativePath, query"))?;
    let max_results = usize_arg(args, &["maxResults", "limit"], 30).min(100);

    engine.with_repo(repo_id, |repo| {
        let resolved: Vec<&SymbolNode> = repo
            .graph
            .resolve_symbols(query, None)
            .into_iter()
            .filter_map(|i| repo.graph.node_by_index(i))
            .collect();
        let primary = resolved.first().copied();
        let simple_name = primary
            .map(|n| n.name.clone())
            .unwrap_or_else(|| {
                query
                    .rsplit(['/', '.'])
                    .next()
                    .unwrap_or(query)
                    .split('.')
                    .next()
                    .unwrap_or(query)
                    .to_string()
            });
        let simple_lower = simple_name.to_ascii_lowercase();

        let target_ids: HashSet<&str> = resolved.iter().map(|n| n.id.as_str()).collect();
        let mut seen = HashSet::new();
        let mut matches = Vec::new();

        // 1) Graph reference tests
        for e in repo.graph.edge_weights() {
            if target_ids.contains(e.target_id.as_str()) {
                if let Some(src) = repo.graph.node_by_id(&e.source_id) {
                    if is_test_symbol_or_path(src) && seen.insert(src.id.clone()) {
                        matches.push(json!({
                            "id": src.id,
                            "type": src.kind.as_str(),
                            "name": src.name,
                            "fullName": src.qualified_name,
                            "relativePath": src.file_path,
                            "matchType": "GRAPH_REFERENCE",
                            "confidence": "HIGH",
                            "evidence": format!("{} edge to target", e.kind.as_str()),
                        }));
                    }
                }
            }
        }

        // 2) Naming convention tests across 57 languages
        for n in repo.graph.node_weights() {
            if matches.len() >= max_results {
                break;
            }
            if is_test_symbol_or_path(n)
                && (n.name.to_ascii_lowercase().contains(&simple_lower)
                    || n.file_path.to_ascii_lowercase().contains(&simple_lower))
                && seen.insert(n.id.clone())
            {
                matches.push(json!({
                    "id": n.id,
                    "type": n.kind.as_str(),
                    "name": n.name,
                    "fullName": n.qualified_name,
                    "relativePath": n.file_path,
                    "matchType": "NAMING_CONVENTION",
                    "confidence": "MEDIUM",
                    "evidence": format!("Matches test naming pattern for '{simple_name}'"),
                }));
            }
        }

        let is_fe = primary.is_some_and(|p| classify_layer(p) == "UI");
        Ok(json!({
            "projectId": repo.repo_id,
            "query": query,
            "resolvedTarget": primary.map(node_ref_json),
            "matches": matches,
            "totalMatches": matches.len(),
            "suggestedCommands": detect_test_commands(&repo.root_path, &simple_name, is_fe),
            "gaps": if matches.is_empty() {
                vec![format!("No direct or naming-convention tests found for '{}'.", simple_name)]
            } else { vec![] },
        }))
    })
}

/// 14. `suggest_test_plan`
pub fn tool_suggest_test_plan(
    engine: &VibeGraphEngine,
    repo_id: Option<&str>,
    args: &Value,
) -> Result<Value> {
    let change = str_arg(args, &["changeDescription", "changeRequest", "query", "description"])
        .ok_or_else(|| anyhow!("missing required parameter 'changeDescription'"))?;
    let files = string_vec_arg(args, &["files", "changedFiles", "changed_files"]);
    let risk_tolerance = str_arg(args, &["riskTolerance", "risk_tolerance"]).unwrap_or("medium");

    engine.with_repo(repo_id, |repo| {
        let lower = change.to_ascii_lowercase();
        let has_fe = files.iter().any(|f| f.ends_with(".vue") || f.ends_with(".ts") || f.ends_with(".tsx"))
            || lower.contains("vue")
            || lower.contains("frontend")
            || lower.contains("ui");
        let has_api = lower.contains("endpoint")
            || lower.contains("route")
            || lower.contains("mcp")
            || lower.contains("api");
        let has_sec = lower.contains("auth")
            || lower.contains("sql")
            || lower.contains("taint")
            || lower.contains("sanitize");

        let mut levels = vec![json!({
            "level": "unit",
            "commands": detect_test_commands(&repo.root_path, "<Target>", false),
            "rationale": "Verify modified symbol contracts and edge cases in isolation.",
        })];

        if has_api {
            levels.push(json!({
                "level": "mcp-live / api",
                "command": "POST /mcp tools/list + tools/call or smoke affected REST endpoints",
                "rationale": "Change touches API routing or MCP tool handlers.",
            }));
        }
        if has_fe {
            levels.push(json!({
                "level": "frontend-unit & build",
                "command": "npm --prefix web test && npm --prefix web run build",
                "rationale": "Change touches Vue/TS components, stores, or layout workers.",
            }));
        }
        if has_sec {
            levels.push(json!({
                "level": "pdg-taint-verification",
                "command": "vibegraph analyze . --pdg && vibegraph taint",
                "rationale": "Verify zero unkilled taint paths reach sensitive sinks.",
            }));
        }

        Ok(json!({
            "projectId": repo.repo_id,
            "changeDescription": change,
            "riskTolerance": risk_tolerance,
            "recommendedLevels": levels,
            "notCovered": ["Long-duration stress/soak benchmarks"],
            "notes": ["Replace <Target> using find_related_tests output before running."],
        }))
    })
}

/// 15. `plan_code_change`
pub fn tool_plan_code_change(
    engine: &VibeGraphEngine,
    repo_id: Option<&str>,
    args: &Value,
) -> Result<Value> {
    let request = str_arg(args, &["changeRequest", "query", "description"])
        .ok_or_else(|| anyhow!("missing required parameter 'changeRequest'"))?;
    let include_snippets = bool_arg(args, &["includeSourceSnippets", "include_source"], false);
    let max_files = usize_arg(args, &["maxFiles", "limit"], 15).min(40);

    let search = engine.query(repo_id, request, max_files, SearchMode::Hybrid, include_snippets, true)?;
    let mut file_scores: BTreeMap<String, usize> = BTreeMap::new();
    for hit in &search.hits {
        if let Some(ref fp) = hit.file_path {
            *file_scores.entry(fp.clone()).or_insert(0) += 1;
        }
    }

    let mut candidate_files: Vec<(String, usize)> = file_scores.into_iter().collect();
    candidate_files.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

    let top_symbol = search
        .hits
        .iter()
        .find_map(|h| h.symbol.as_ref().map(|s| s.name.clone()));

    let impact = top_symbol.as_deref().and_then(|sym| {
        engine
            .impact(
                Some(&search.repo_id),
                sym,
                ImpactDirection::Upstream,
                2,
                0.0,
                ImpactProfile::Dependency,
                true,
            )
            .ok()
    });

    let test_plan = tool_suggest_test_plan(
        engine,
        Some(&search.repo_id),
        &json!({
            "changeDescription": request,
            "files": candidate_files.iter().map(|(f, _)| f).collect::<Vec<_>>(),
        }),
    )
    .ok();

    Ok(json!({
        "projectId": search.repo_id,
        "changeRequest": request,
        "confidence": if search.hits.len() >= 3 { "HIGH" } else if !search.hits.is_empty() { "MEDIUM" } else { "LOW" },
        "candidateFiles": candidate_files.iter().take(max_files).map(|(fp, score)| {
            json!({ "relativePath": fp, "score": score })
        }).collect::<Vec<_>>(),
        "candidateSymbols": search.hits.iter().filter_map(|h| h.symbol.as_ref().map(node_ref_json)).collect::<Vec<_>>(),
        "impact": impact,
        "proposedSteps": [
            "Inspect top candidate files and existing conventions (get_project_conventions).",
            "Review find_related_tests and get_impact_analysis on target symbols.",
            "Apply minimal, cohesive changes matching layer rules.",
            "Run verify_change and suggested test commands.",
        ],
        "testPlan": test_plan,
        "warnings": [],
    }))
}

/// 16. `verify_change`
pub fn tool_verify_change(
    engine: &VibeGraphEngine,
    repo_id: Option<&str>,
    args: &Value,
) -> Result<Value> {
    let files = string_vec_arg(args, &["changedFiles", "changed_files", "files"]);
    let chg = engine.detect_changes(
        repo_id,
        None,
        None,
        None,
        None,
        None,
        if files.is_empty() { None } else { Some(&files) },
        4,
    )?;

    let routes = engine.with_repo(Some(&chg.repo_id), |repo| {
        let seed_ids: HashSet<String> = chg.changed_symbols.iter().map(|s| s.id.clone()).collect();
        let mut reachable_routes = Vec::new();
        for e in repo.graph.edge_weights() {
            if e.kind == RelationKind::HandlesRoute && seed_ids.contains(&e.source_id) {
                if let Some(r) = repo.graph.node_by_id(&e.target_id) {
                    reachable_routes.push(node_ref_json(r));
                }
            }
        }
        Ok(reachable_routes)
    })?;

    Ok(json!({
        "projectId": chg.repo_id,
        "changedFiles": chg.changed_files,
        "changedSymbols": chg.changed_symbols.iter().map(node_ref_json).collect::<Vec<_>>(),
        "affectedRoutes": routes,
        "affectedTests": chg.affected_tests,
        "impact": chg.impact,
        "risks": if chg.affected_tests.is_empty() && !chg.changed_symbols.is_empty() {
            vec!["No automated tests matched changed files; verify test coverage before merging."]
        } else { vec![] },
    }))
}

/// 17. `explain_failure_path` — polyglot stacktrace + failing test/file triage with optional bounded source slices.
pub fn tool_explain_failure_path(
    engine: &VibeGraphEngine,
    repo_id: Option<&str>,
    args: &Value,
) -> Result<Value> {
    let stacktrace = str_arg(args, &["stackTrace", "stacktrace", "stack_trace"]);
    let test_name = str_arg(args, &["testName", "test_name"]);
    let failing_file = str_arg(args, &["failingFile", "failing_file"]);
    let error_message = str_arg(args, &["errorMessage", "error_message"]);
    let include_source = bool_arg(args, &["includeSource", "include_source"], false);
    let max_frames = usize_arg(args, &["maxFrames", "max_frames", "limit"], 20).min(100);

    if let Some(trace) = stacktrace {
        let mut report = engine.explain_failure_path(repo_id, trace, error_message)?;
        if report.frames.len() > max_frames {
            report.frames.truncate(max_frames);
        }
        let mut val = serde_json::to_value(&report)?;
        if include_source {
            let snippets: Vec<Value> = engine.with_repo(repo_id, |repo| {
                let mut out = Vec::new();
                for f in report.frames.iter().take(6) {
                    if let (Some(fp), Some(ln)) = (&f.file_path, f.line) {
                        if let Ok(snip) = read_safe_redacted_snippet(
                            &repo.root_path,
                            fp,
                            ln.saturating_sub(4).max(1),
                            ln + 5,
                        ) {
                            out.push(json!({
                                "filePath": fp,
                                "line": ln,
                                "snippet": snip,
                            }));
                        }
                    }
                }
                Ok(out)
            })?;
            if let Some(obj) = val.as_object_mut() {
                obj.insert("frameSnippets".to_string(), json!(snippets));
            }
        }
        return Ok(val);
    }

    let seed_query = test_name
        .or(failing_file)
        .or(error_message)
        .ok_or_else(|| anyhow!("provide at least one of: stackTrace, testName, failingFile, or errorMessage"))?;

    engine.with_repo(repo_id, |repo| {
        let resolved: Vec<&SymbolNode> = repo
            .graph
            .resolve_symbols(seed_query, failing_file)
            .into_iter()
            .filter_map(|i| repo.graph.node_by_index(i))
            .take(max_frames)
            .collect();

        let mut production_targets: Vec<Value> = Vec::new();
        for sym in &resolved {
            for e in repo
                .graph
                .edge_weights()
                .filter(|e| e.source_id == sym.id && e.kind == RelationKind::Calls)
            {
                if let Some(tgt) = repo.graph.node_by_id(&e.target_id) {
                    if !is_test_symbol_or_path(tgt) && production_targets.len() < 12 {
                        production_targets.push(node_ref_json(tgt));
                    }
                }
            }
        }

        let frames: Vec<Value> = resolved
            .iter()
            .map(|s| {
                json!({
                    "raw_frame": format!("{} ({}:{})", s.qualified_name, s.file_path, s.start_line),
                    "file_path": s.file_path,
                    "line": s.start_line,
                    "function_name": s.qualified_name,
                    "is_in_project": true,
                    "resolved_symbol": s,
                })
            })
            .collect();
        let root_causes: Vec<&SymbolNode> = resolved.iter().copied().take(5).collect();
        let root_ids: HashSet<&str> = root_causes.iter().map(|s| s.id.as_str()).collect();
        let flows: Vec<_> = repo
            .graph
            .processes()
            .iter()
            .filter(|p| p.steps.iter().any(|st| root_ids.contains(st.symbol_id.as_str())))
            .cloned()
            .collect();

        let frame_snippets = if include_source {
            resolved
                .iter()
                .take(4)
                .filter_map(|s| {
                    read_safe_redacted_snippet(&repo.root_path, &s.file_path, s.start_line, s.end_line)
                        .ok()
                        .map(|snip| json!({ "filePath": s.file_path, "line": s.start_line, "snippet": snip }))
                })
                .collect::<Vec<_>>()
        } else {
            Vec::new()
        };

        Ok(json!({
            "projectId": repo.repo_id,
            "frames": frames,
            "root_cause_candidates": root_causes,
            "productionTargets": production_targets,
            "execution_flows": flows,
            "frameSnippets": frame_snippets,
            "summary": format!(
                "Resolved {} project symbol(s) for '{}' ({} downstream production targets).",
                resolved.len(),
                seed_query,
                production_targets.len()
            ),
        }))
    })
}

/// 18. `explain_compile_error` — supports `rustc`/Cargo, `tsc`/`vue-tsc`, `javac`/Maven, `go`, `gcc`/`clang`, & Python typecheckers!
pub fn tool_explain_compile_error(
    engine: &VibeGraphEngine,
    repo_id: Option<&str>,
    args: &Value,
) -> Result<Value> {
    let output = str_arg(
        args,
        &["compilerOutput", "stacktrace", "errorOutput", "error_message"],
    )
    .ok_or_else(|| anyhow!("missing required parameter 'compilerOutput'"))?;
    let cap = usize_arg(args, &["maxErrors", "limit"], 20).min(50);

    static RUSTC_LOC: OnceLock<Regex> = OnceLock::new();
    static TSC_PAREN: OnceLock<Regex> = OnceLock::new();
    static GENERIC_COLON: OnceLock<Regex> = OnceLock::new();

    let rustc_re = RUSTC_LOC.get_or_init(|| Regex::new(r"^\s*-->\s+(.+?):(\d+):(\d+)\s*$").unwrap());
    let tsc_re = TSC_PAREN.get_or_init(|| {
        Regex::new(r"^\s*([^\s].+?)\((\d+),(\d+)\):\s*(?:error|warning)\s+([A-Z]+\d+)?\s*:?\s*(.+)$").unwrap()
    });
    let colon_re = GENERIC_COLON.get_or_init(|| {
        Regex::new(r"^\s*(?:\[ERROR\]\s+)?([^\s:]+\.[A-Za-z0-9_]+):\[?(\d+)(?:,\d+|:\d+)?\]?:\s*(?:error:\s*)?(.+)$").unwrap()
    });

    let mut parsed: Vec<(String, u32, String)> = Vec::new();
    let lines: Vec<&str> = output.lines().collect();
    for (idx, &raw) in lines.iter().enumerate() {
        if parsed.len() >= cap {
            break;
        }
        if let Some(c) = rustc_re.captures(raw) {
            let msg = lines[..idx]
                .iter()
                .rev()
                .take(4)
                .find(|l| l.contains("error[") || l.starts_with("error:") || l.contains("warning:"))
                .map(|l| l.trim().to_string())
                .unwrap_or_else(|| "rustc diagnostic".to_string());
            if let Ok(ln) = c[2].parse::<u32>() {
                parsed.push((c[1].replace('\\', "/"), ln, msg));
            }
        } else if let Some(c) = tsc_re.captures(raw) {
            if let Ok(ln) = c[2].parse::<u32>() {
                let code = c.get(4).map(|m| format!("{}: ", m.as_str())).unwrap_or_default();
                parsed.push((c[1].replace('\\', "/"), ln, format!("{code}{}", c[5].trim())));
            }
        } else if let Some(c) = colon_re.captures(raw) {
            if let Ok(ln) = c[2].parse::<u32>() {
                parsed.push((c[1].replace('\\', "/"), ln, c[3].trim().to_string()));
            }
        }
    }

    engine.with_repo(repo_id, |repo| {
        let errors: Vec<Value> = parsed
            .iter()
            .map(|(path, ln, msg)| {
                let norm = path.trim_start_matches("./");
                let enclosing = repo
                    .graph
                    .node_weights()
                    .filter(|n| {
                        n.kind != SymbolKind::File
                            && (n.file_path == norm || norm.ends_with(&n.file_path))
                            && *ln >= n.start_line
                            && *ln <= n.end_line
                    })
                    .min_by_key(|n| n.end_line.saturating_sub(n.start_line));

                let callers_count = enclosing.map(|s| {
                    repo.graph
                        .edge_weights()
                        .filter(|e| e.target_id == s.id && e.kind == RelationKind::Calls)
                        .count()
                });

                let mut hints = Vec::new();
                let lower = msg.to_ascii_lowercase();
                if lower.contains("cannot find") || lower.contains("unresolved import") || lower.contains("e0432") || lower.contains("e0425") {
                    hints.push("Use search_source or get_class_context to check symbol export & import path.");
                }
                if lower.contains("mismatched types") || lower.contains("type") || lower.contains("e0308") || lower.contains("ts23") {
                    hints.push("Use get_method_cpg_context to inspect parameter & return type contracts.");
                }
                if callers_count.is_some_and(|c| c > 0) {
                    hints.push("Signature changes here affect upstream callers — verify with get_impact_analysis.");
                }
                if hints.is_empty() {
                    hints.push("Inspect enclosing source lines using get_source_file.");
                }

                json!({
                    "relativePath": enclosing.map_or(norm, |s| s.file_path.as_str()),
                    "lineNumber": ln,
                    "message": msg,
                    "enclosingSymbol": enclosing.map(node_ref_json),
                    "callersCount": callers_count,
                    "hints": hints,
                })
            })
            .collect();

        Ok(json!({
            "projectId": repo.repo_id,
            "parsedErrors": errors.len(),
            "errors": errors,
            "notes": ["Fix top-down: later compiler errors frequently cascade from the first error."],
        }))
    })
}
