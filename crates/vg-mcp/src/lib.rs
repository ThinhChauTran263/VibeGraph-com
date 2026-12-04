pub mod engine;
pub mod legacy_suite;
pub mod protocol;
pub mod resources;
pub mod task_dag;
pub mod tools;
pub mod transport;

pub use task_dag::{AgentTask, TaskDagEvent, TaskDagManager, TaskStatus};

pub use engine::{
    clean_path_display, current_process_rss_bytes, is_blocked_source_path,
    parse_files_from_diff_text, read_safe_redacted_snippet, read_safe_source_file,
    redact_line_secrets, AnalyzeSummary, EngineConfig, GraphViewPayload, IndexedRepo, RepoInfo,
    SyncFilesSummary, VibeGraphEngine, VibeGraphEvent,
};
pub use protocol::{
    JsonRpcError, JsonRpcRequest, JsonRpcResponse, McpResourceDefinition, McpResourceTemplate,
    McpToolDefinition, ToolAnnotations, MCP_PROTOCOL_VERSION,
};
pub use resources::{list_concrete_resources, read_resource, resource_templates};
pub use tools::{
    execute_task_dag_action, execute_tool, parse_sink_kind, summarize_tasks, tool_definitions,
    tool_definitions_for_profile, McpProfile,
};
pub use transport::{
    handle_jsonrpc_payload, handle_jsonrpc_request, mcp_router, run_http_server, run_stdio_server,
    McpHttpState,
};

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use serde_json::{json, Value};
    use std::fs;
    use tempfile::tempdir;
    use tower::ServiceExt;

    fn create_sample_repo() -> (tempfile::TempDir, std::sync::Arc<VibeGraphEngine>) {
        let dir = tempdir().expect("tempdir");
        let repo_dir = dir.path().join("sample_app");
        let data_dir = dir.path().join(".vibegraph");
        fs::create_dir_all(repo_dir.join("src")).expect("mkdir");

        fs::write(
            repo_dir.join("src/auth.rs"),
            r#"/// Validates user bearer token and returns claims
pub fn verify_token(token: &str) -> bool {
    let api_key = "sk-1234567890abcdefghijklmnop";
    !token.is_empty()
}
"#,
        )
        .expect("write auth.rs");

        fs::write(
            repo_dir.join("src/routes.rs"),
            r#"use crate::auth::verify_token;

pub fn handle_login(req_token: &str) -> bool {
    verify_token(req_token)
}
"#,
        )
        .expect("write routes.rs");

        let engine = VibeGraphEngine::new(EngineConfig {
            data_dir,
            low_memory: false,
            max_threads: Some(2),
            ..Default::default()
        })
        .expect("engine");

        engine
            .analyze(Some("sample_app"), &repo_dir, false)
            .expect("analyze");
        (dir, engine)
    }

    #[test]
    fn test_mcp_all_tools_and_resources_jsonrpc() {
        let (_tmp, engine) = create_sample_repo();

        // 1. initialize
        let init_resp = handle_jsonrpc_request(
            &engine,
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(1)),
                method: "initialize".into(),
                params: Some(json!({ "protocolVersion": "2025-03-26" })),
            },
        )
        .expect("response");
        assert!(init_resp.error.is_none());

        // 2. tools/list verifies all 6 core VibeGraph 2.0 tools are registered
        let list_resp = handle_jsonrpc_request(
            &engine,
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(2)),
                method: "tools/list".into(),
                params: None,
            },
        )
        .expect("response");
        let tool_names: Vec<String> = list_resp.result.unwrap()["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap().to_string())
            .collect();

        for expected in [
            "vibegraph_impact",
            "vibegraph_query",
            "vibegraph_context",
            "vibegraph_detect_changes",
            "vibegraph_rename_plan",
            "vibegraph_explain_failure_path",
            "vibegraph_pdg_query",
            "vibegraph_taint_explain",
        ] {
            assert!(
                tool_names.contains(&expected.to_string()),
                "missing tool {}",
                expected
            );
        }

        // 3. vibegraph_impact
        let impact_res = execute_tool(
            &engine,
            "vibegraph_impact",
            &json!({ "target": "verify_token", "direction": "upstream" }),
        )
        .expect("impact");
        assert!(impact_res["blast_radius_count"].as_u64().unwrap() >= 1);

        // 4. vibegraph_context + secret redaction verification
        let ctx_res = execute_tool(
            &engine,
            "vibegraph_context",
            &json!({ "symbol": "verify_token", "include_source": true }),
        )
        .expect("context");
        let snippet = ctx_res["source_snippet"].as_str().unwrap_or("");
        assert!(snippet.contains("[REDACTED_SECRET]"));
        assert!(!snippet.contains("sk-1234567890abcdefghijklmnop"));

        // 5. vibegraph_query
        let query_res = execute_tool(
            &engine,
            "vibegraph_query",
            &json!({ "query": "verify token", "limit": 5 }),
        )
        .expect("query");
        assert!(!query_res["hits"].as_array().unwrap().is_empty());

        // 6. vibegraph_detect_changes via unified diff_text
        let diff = "diff --git a/src/auth.rs b/src/auth.rs\n--- a/src/auth.rs\n+++ b/src/auth.rs\n@@ -1,3 +1,3 @@\n";
        let chg_res = execute_tool(
            &engine,
            "vibegraph_detect_changes",
            &json!({ "diff_text": diff }),
        )
        .expect("changes");
        assert_eq!(chg_res["changed_files"][0], "src/auth.rs");

        // 7. vibegraph_rename_plan
        let ren_res = execute_tool(
            &engine,
            "vibegraph_rename_plan",
            &json!({ "symbol": "verify_token", "new_name": "validate_jwt" }),
        )
        .expect("rename");
        assert!(ren_res["edits"].as_array().unwrap().len() >= 2);

        // 8. vibegraph_explain_failure_path (Rust panic stacktrace)
        let trace = "thread 'main' panicked at 'invalid token':\n  0: sample_app::auth::verify_token\n             at src/auth.rs:3:5\n  1: sample_app::routes::handle_login\n             at src/routes.rs:4:5";
        let fail_res = execute_tool(
            &engine,
            "vibegraph_explain_failure_path",
            &json!({ "stacktrace": trace, "error_message": "invalid token" }),
        )
        .expect("failure_path");
        assert!(!fail_res["root_cause_candidates"].as_array().unwrap().is_empty());

        // 9. MCP Resources (`context`, `clusters`, `processes`)
        for section in ["context", "clusters", "processes"] {
            let uri = format!("vibegraph://repo/sample_app/{}", section);
            let r = read_resource(&engine, &uri).expect("resource");
            assert_eq!(r["contents"][0]["uri"], uri);
        }
    }

    #[tokio::test]
    async fn test_streamable_http_mcp_endpoint() {
        let (_tmp, engine) = create_sample_repo();
        let app = mcp_router(engine);

        let req_body = serde_json::to_string(&json!({
            "jsonrpc": "2.0",
            "id": 42,
            "method": "initialize",
            "params": { "protocolVersion": "2025-03-26" }
        }))
        .unwrap();

        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/mcp")
                    .header("content-type", "application/json")
                    .body(Body::from(req_body))
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(resp.status(), StatusCode::OK);
        assert!(resp.headers().contains_key("mcp-session-id"));
        let bytes = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
            .await
            .unwrap();
        let val: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["id"], 42);
        assert_eq!(val["result"]["serverInfo"]["name"], "vibegraph-mcp");
    }

    #[test]
    fn test_cold_restart_incremental_preserves_unchanged_files() {
        let dir = tempdir().expect("tempdir");
        let repo_dir = dir.path().join("sample_app");
        let data_dir = dir.path().join(".vibegraph");
        fs::create_dir_all(repo_dir.join("src")).expect("mkdir");

        fs::write(
            repo_dir.join("src/auth.rs"),
            "pub fn verify_token(token: &str) -> bool { !token.is_empty() }\n",
        )
        .expect("write auth.rs");
        fs::write(
            repo_dir.join("src/routes.rs"),
            "use crate::auth::verify_token;\npub fn handle_login(t: &str) -> bool { verify_token(t) }\n",
        )
        .expect("write routes.rs");

        // 1. Cold run populates snapshot + digests
        let engine1 = VibeGraphEngine::new(EngineConfig {
            data_dir: data_dir.clone(),
            low_memory: true,
            max_threads: Some(1),
            ..Default::default()
        })
        .expect("engine1");
        let first = engine1
            .analyze(Some("sample_app"), &repo_dir, true)
            .expect("first analyze");
        assert_eq!(first.files_indexed, 2);
        assert!(first.nodes >= 4);
        assert!(first.edges >= 3);
        drop(engine1);

        // 2. Cold restart with no edits: unchanged graph must remain intact
        let engine2 = VibeGraphEngine::new(EngineConfig {
            data_dir: data_dir.clone(),
            low_memory: true,
            max_threads: Some(1),
            ..Default::default()
        })
        .expect("engine2");
        let noop = engine2
            .analyze(Some("sample_app"), &repo_dir, true)
            .expect("noop analyze");
        assert_eq!(noop.files_indexed, 0);
        assert_eq!(noop.files_skipped, 2);
        assert_eq!(noop.nodes, first.nodes);
        assert_eq!(noop.edges, first.edges);
        drop(engine2);

        // 3. Cold restart + edit ONLY 1 file: unchanged file (`routes.rs`) and cross-file edges MUST NOT vanish
        fs::write(
            repo_dir.join("src/auth.rs"),
            "pub fn verify_token(token: &str) -> bool { token.len() > 3 }\n",
        )
        .expect("modify auth.rs");
        let engine3 = VibeGraphEngine::new(EngineConfig {
            data_dir,
            low_memory: true,
            max_threads: Some(1),
            ..Default::default()
        })
        .expect("engine3");
        let after_edit = engine3
            .analyze(Some("sample_app"), &repo_dir, true)
            .expect("incremental after restart");
        assert_eq!(after_edit.files_indexed, 1);
        assert_eq!(after_edit.files_skipped, 1);
        assert_eq!(after_edit.nodes, first.nodes);
        assert_eq!(after_edit.edges, first.edges);

        // Cross-file impact from verify_token -> handle_login still resolves
        let impact = engine3
            .impact(
                Some("sample_app"),
                "verify_token",
                vg_core::ImpactDirection::Upstream,
                3,
                0.3,
                vg_core::ImpactProfile::Dependency,
                true,
            )
            .expect("impact");
        assert!(
            impact.blast_radius_count >= 1,
            "expected handle_login to remain in blast radius after cold-restart incremental edit"
        );
    }

    #[test]
    fn test_mcp_pdg_and_taint_tools_and_snapshot_recovery() {
        let dir = tempdir().expect("tempdir");
        let repo_dir = dir.path().join("taint_app");
        let data_dir = dir.path().join(".vibegraph");
        fs::create_dir_all(repo_dir.join("src")).expect("mkdir");

        fs::write(
            repo_dir.join("src/controller.ts"),
            r#"
export function runSearch(req, res) {
  const q = req.query;
  if (!q) {
    return res.status(400);
  }
  const safeHtml = escapeHtml(q);
  res.send(safeHtml);
  return db.query(q);
}
"#,
        )
        .unwrap();

        let engine1 = VibeGraphEngine::new(EngineConfig {
            data_dir: data_dir.clone(),
            low_memory: false,
            max_threads: Some(1),
            enable_pdg: false,
            custom_queries_dir: None,
            ..Default::default()
        })
        .unwrap();

        // Explicit `pdg: true` parameter on `vibegraph_analyze` overrides default `false`
        let an = execute_tool(
            &engine1,
            "vibegraph_analyze",
            &json!({
                "repo_id": "taint_app",
                "path": repo_dir.to_string_lossy(),
                "pdg": true
            }),
        )
        .expect("analyze pdg");
        assert_eq!(an["pdg_enabled"], true);
        drop(engine1);

        // Cold restart restores persisted `pdg` from gzip snapshot!
        let engine2 = VibeGraphEngine::new(EngineConfig {
            data_dir,
            low_memory: false,
            max_threads: Some(1),
            ..Default::default()
        })
        .unwrap();

        let pdg_q = execute_tool(
            &engine2,
            "vibegraph_pdg_query",
            &json!({ "repo_id": "taint_app", "target": "runSearch", "mode": "controls" }),
        )
        .expect("pdg_query");
        assert_eq!(pdg_q["pdg_enabled"], true);
        assert!(!pdg_q["controls"].as_array().unwrap().is_empty());

        let taint = execute_tool(
            &engine2,
            "vibegraph_taint_explain",
            &json!({ "repo_id": "taint_app" }),
        )
        .expect("taint_explain");
        assert_eq!(taint["pdg_enabled"], true);
        assert!(taint["total_findings"].as_u64().unwrap() >= 1);
        assert!(!taint["sanitizer_kills"].as_array().unwrap().is_empty());

        let imp = execute_tool(
            &engine2,
            "vibegraph_impact",
            &json!({ "repo_id": "taint_app", "target": "runSearch", "mode": "pdg", "line": 3 }),
        )
        .expect("pdg_impact");
        assert_eq!(imp["pdg_enabled"], true);
        assert!(imp["affected_statement_count"].as_u64().unwrap() >= 2);

        let res = read_resource(&engine2, "vibegraph://repo/taint_app/pdg").expect("pdg resource");
        assert!(res["contents"][0]["text"].as_str().unwrap().contains("sql-injection"));
    }

    #[test]
    fn test_mcp_29_first_class_tools_and_all_18_legacy_tools() {
        let dir = tempdir().expect("tempdir");
        let repo_dir = dir.path().join("legacy_polyglot");
        let data_dir = dir.path().join(".vibegraph");
        fs::create_dir_all(repo_dir.join("src/controller")).unwrap();
        fs::create_dir_all(repo_dir.join("src/service")).unwrap();
        fs::create_dir_all(repo_dir.join("src/test")).unwrap();

        fs::write(
            repo_dir.join("RULES.md"),
            "# Rules\n\n## Architecture\n- Always route controllers through service layer.\n",
        )
        .unwrap();
        fs::write(
            repo_dir.join("Cargo.toml"),
            "[package]\nname = \"legacy_polyglot\"\nversion = \"0.1.0\"\n",
        )
        .unwrap();
        fs::write(
            repo_dir.join("src/service/OrderService.java"),
            r#"package com.demo.service;
public class OrderService {
    private int ledgerCount;
    public String processOrder(String id) {
        this.ledgerCount = 1;
        return validateId(id);
    }
    private String validateId(String id) {
        return id;
    }
}
"#,
        )
        .unwrap();
        fs::write(
            repo_dir.join("src/controller/OrderController.java"),
            r#"package com.demo.controller;
import com.demo.service.OrderService;
@RestController
@RequestMapping("/api/orders")
public class OrderController {
    private final OrderService orderService;
    @PostMapping("/submit")
    public String submitOrder(String id) {
        return orderService.processOrder(id);
    }
}
"#,
        )
        .unwrap();
        fs::write(
            repo_dir.join("src/test/OrderServiceTest.java"),
            r#"package com.demo.test;
import com.demo.service.OrderService;
public class OrderServiceTest {
    public void testProcessOrder() {
        new OrderService().processOrder("ord-1");
    }
}
"#,
        )
        .unwrap();

        let engine = VibeGraphEngine::new(EngineConfig {
            data_dir,
            low_memory: false,
            max_threads: Some(2),
            enable_pdg: true,
            ..Default::default()
        })
        .unwrap();
        engine
            .analyze(Some("legacy_polyglot"), &repo_dir, false)
            .unwrap();

        // Verify all 29 first-class tools exist in tools/list and context resource
        let defs = tool_definitions();
        assert_eq!(defs.len(), 29, "expected exactly 29 first-class MCP tools");
        let unique: std::collections::HashSet<&str> = defs.iter().map(|d| d.name.as_str()).collect();
        assert_eq!(unique.len(), 29, "tool names must be unique");

        let expected_29 = [
            "vibegraph_impact",
            "vibegraph_query",
            "vibegraph_context",
            "vibegraph_detect_changes",
            "vibegraph_rename_plan",
            "vibegraph_explain_failure_path",
            "vibegraph_list_repos",
            "vibegraph_analyze",
            "vibegraph_pdg_query",
            "vibegraph_taint_explain",
            "vibegraph_task_dag",
            "list_projects",
            "get_project_architecture",
            "get_layer_pattern",
            "get_project_conventions",
            "get_class_context",
            "get_method_source",
            "get_method_cpg_context",
            "get_source_file",
            "search_source",
            "find_references",
            "get_impact_analysis",
            "trace_endpoint",
            "find_related_tests",
            "suggest_test_plan",
            "plan_code_change",
            "verify_change",
            "explain_failure_path",
            "explain_compile_error",
        ];
        for name in expected_29 {
            assert!(unique.contains(name), "missing tool '{name}' in tool_definitions");
        }

        let ctx_res = read_resource(&engine, "vibegraph://repo/legacy_polyglot/context").unwrap();
        let ctx_json: Value = serde_json::from_str(ctx_res["contents"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(ctx_json["available_tools"].as_array().unwrap().len(), 29);

        // Execute all 18 legacy tools cleanly
        let lp = execute_tool(&engine, "list_projects", &json!({})).unwrap();
        assert_eq!(lp["total"], 1);

        let arch = execute_tool(
            &engine,
            "get_project_architecture",
            &json!({ "projectId": "legacy_polyglot" }),
        )
        .unwrap();
        assert!(arch["umlUseCase"]["mermaidSyntax"].as_str().unwrap().contains("flowchart LR"));
        assert!(!arch["layers"].as_array().unwrap().is_empty());

        let layer = execute_tool(
            &engine,
            "get_layer_pattern",
            &json!({ "projectId": "legacy_polyglot", "layer": "CONTROLLER" }),
        )
        .unwrap();
        assert_eq!(layer["normalizedLayer"], "CONTROLLER");
        assert!(layer["totalInLayer"].as_u64().unwrap() >= 1);

        let conv = execute_tool(
            &engine,
            "get_project_conventions",
            &json!({ "projectId": "legacy_polyglot" }),
        )
        .unwrap();
        assert_eq!(conv["available"], true);
        assert!(conv["manifests"].as_array().unwrap().iter().any(|m| m == "Cargo.toml"));

        let cls = execute_tool(
            &engine,
            "get_class_context",
            &json!({ "projectId": "legacy_polyglot", "classQuery": "OrderService" }),
        )
        .unwrap();
        assert_eq!(cls["resolvedClass"]["name"], "OrderService");
        assert!(!cls["methods"].as_array().unwrap().is_empty());

        let msrc = execute_tool(
            &engine,
            "get_method_source",
            &json!({ "projectId": "legacy_polyglot", "className": "OrderService", "methodName": "processOrder" }),
        )
        .unwrap();
        assert!(msrc["content"].as_str().unwrap().contains("validateId"));

        let mcpg = execute_tool(
            &engine,
            "get_method_cpg_context",
            &json!({ "projectId": "legacy_polyglot", "query": "processOrder" }),
        )
        .unwrap();
        assert_eq!(mcpg["resolvedMethod"]["name"], "processOrder");
        assert!(mcpg["controlFlow"].is_object());
        assert!(mcpg["dataFlow"].is_object());

        let sf = execute_tool(
            &engine,
            "get_source_file",
            &json!({ "projectId": "legacy_polyglot", "filePathOrNodeId": "OrderService", "startLine": 1, "endLine": 20 }),
        )
        .unwrap();
        assert!(sf["content"].as_str().unwrap().contains("class OrderService"));

        let ss = execute_tool(
            &engine,
            "search_source",
            &json!({ "projectId": "legacy_polyglot", "query": "processOrder", "fileGlob": "**/*.java" }),
        )
        .unwrap();
        assert!(ss["totalMatches"].as_u64().unwrap() >= 1);

        let refs = execute_tool(
            &engine,
            "find_references",
            &json!({ "projectId": "legacy_polyglot", "symbolQuery": "processOrder", "direction": "both" }),
        )
        .unwrap();
        assert!(refs["totalReferences"].as_u64().unwrap() >= 1);

        let imp = execute_tool(
            &engine,
            "get_impact_analysis",
            &json!({ "projectId": "legacy_polyglot", "nodeQuery": "processOrder", "depth": 3 }),
        )
        .unwrap();
        assert!(imp["totalDependents"].as_u64().unwrap() >= 1);

        let ep = execute_tool(
            &engine,
            "trace_endpoint",
            &json!({ "projectId": "legacy_polyglot", "httpMethod": "POST", "routePath": "/api/orders/submit" }),
        )
        .unwrap();
        assert_eq!(ep["handlerMethod"]["name"], "submitOrder");

        let rt = execute_tool(
            &engine,
            "find_related_tests",
            &json!({ "projectId": "legacy_polyglot", "query": "OrderService" }),
        )
        .unwrap();
        assert!(rt["totalMatches"].as_u64().unwrap() >= 1);

        let tp = execute_tool(
            &engine,
            "suggest_test_plan",
            &json!({ "projectId": "legacy_polyglot", "changeDescription": "Update API route auth and SQL query" }),
        )
        .unwrap();
        assert!(tp["recommendedLevels"].as_array().unwrap().len() >= 2);

        let pcc = execute_tool(
            &engine,
            "plan_code_change",
            &json!({ "projectId": "legacy_polyglot", "changeRequest": "Validate order id in processOrder" }),
        )
        .unwrap();
        assert!(!pcc["candidateFiles"].as_array().unwrap().is_empty());

        let vc = execute_tool(
            &engine,
            "verify_change",
            &json!({ "projectId": "legacy_polyglot", "changedFiles": ["src/controller/OrderController.java"] }),
        )
        .unwrap();
        assert!(!vc["changedSymbols"].as_array().unwrap().is_empty());

        let fp = execute_tool(
            &engine,
            "explain_failure_path",
            &json!({
                "projectId": "legacy_polyglot",
                "stackTrace": "java.lang.IllegalArgumentException: bad id\n\tat com.demo.service.OrderService.processOrder(OrderService.java:6)",
                "includeSource": true
            }),
        )
        .unwrap();
        assert_eq!(fp["root_cause_candidates"][0]["name"], "processOrder");
        assert!(!fp["frameSnippets"].as_array().unwrap().is_empty());

        let ce = execute_tool(
            &engine,
            "explain_compile_error",
            &json!({
                "projectId": "legacy_polyglot",
                "compilerOutput": "src/service/OrderService.java:6: error: cannot find symbol validateId"
            }),
        )
        .unwrap();
        assert_eq!(ce["parsedErrors"], 1);
        assert_eq!(ce["errors"][0]["enclosingSymbol"]["name"], "processOrder");
    }

    #[test]
    fn test_task_dag_manager_retry_cycle_escalation_rescue_and_mcp_tool() {
        let (_tmp, engine) = create_sample_repo();

        // Register upstream (max_retries=1), mid (max_retries=0), downstream
        let r1 = execute_tool(
            &engine,
            "vibegraph_task_dag",
            &json!({ "action": "register", "task_id": "t_up", "title": "Build Core", "owner_agent": "be", "max_retries": 1 }),
        )
        .unwrap();
        assert_eq!(r1["task"]["status"], "PENDING");

        let r2 = execute_tool(
            &engine,
            "vibegraph_task_dag",
            &json!({ "action": "register", "task_id": "t_mid", "title": "API", "owner_agent": "be", "max_retries": 0 }),
        )
        .unwrap();
        assert_eq!(r2["task"]["max_retries"], 0);

        execute_tool(
            &engine,
            "vibegraph_task_dag",
            &json!({ "action": "register", "task_id": "t_down", "title": "E2E", "owner_agent": "qa", "max_retries": 0 }),
        )
        .unwrap();

        // Link t_up -> t_mid -> t_down, reject cycle t_down -> t_up
        execute_tool(
            &engine,
            "vibegraph_task_dag",
            &json!({ "action": "link", "upstream_task_id": "t_up", "downstream_task_id": "t_mid" }),
        )
        .unwrap();
        execute_tool(
            &engine,
            "vibegraph_task_dag",
            &json!({ "action": "link", "upstream_task_id": "t_mid", "downstream_task_id": "t_down" }),
        )
        .unwrap();
        let cycle_err = execute_tool(
            &engine,
            "vibegraph_task_dag",
            &json!({ "action": "link", "upstream_task_id": "t_down", "downstream_task_id": "t_up" }),
        );
        assert!(cycle_err.is_err());
        assert!(cycle_err.unwrap_err().to_string().contains("cycle"));

        // Fail t_up once (budget=1) -> Superseded + replacement `t_up:retry:1` with t_mid re-pointed
        let retry_res = execute_tool(
            &engine,
            "vibegraph_task_dag",
            &json!({ "action": "fail", "task_id": "t_up", "reason": "transient flake" }),
        )
        .unwrap();
        assert_eq!(retry_res["task"]["id"], "t_up:retry:1");
        assert_eq!(retry_res["task"]["retry_count"], 1);
        let orig = engine.task_dag.get_task("t_up").unwrap();
        assert_eq!(orig.status, TaskStatus::Superseded);
        assert_eq!(orig.replacement_task_id.as_deref(), Some("t_up:retry:1"));
        assert_eq!(
            engine.task_dag.get_task("t_mid").unwrap().depends_on,
            vec!["t_up:retry:1".to_string()]
        );

        // Fail replacement (budget exhausted) -> BlockedEscalated, downstream cascades to BlockedUpstreamEscalation
        let esc = execute_tool(
            &engine,
            "vibegraph_task_dag",
            &json!({ "action": "fail", "task_id": "t_up:retry:1", "reason": "hard compile fail" }),
        )
        .unwrap();
        assert_eq!(esc["task"]["status"], "BLOCKED_ESCALATED");
        assert_eq!(
            engine.task_dag.get_task("t_mid").unwrap().status,
            TaskStatus::BlockedUpstreamEscalation
        );
        assert_eq!(
            engine.task_dag.get_task("t_down").unwrap().status,
            TaskStatus::BlockedUpstreamEscalation
        );

        // Rescue t_up:retry:1 -> t_mid returns to PENDING; t_down stays BlockedUpstreamEscalation until t_mid completes
        execute_tool(
            &engine,
            "vibegraph_task_dag",
            &json!({ "action": "rescue", "task_id": "t_up:retry:1" }),
        )
        .unwrap();
        assert_eq!(
            engine.task_dag.get_task("t_mid").unwrap().status,
            TaskStatus::Pending
        );
        assert_eq!(
            engine.task_dag.get_task("t_down").unwrap().status,
            TaskStatus::BlockedUpstreamEscalation
        );

        // Complete t_mid -> t_down unblocks to PENDING
        execute_tool(
            &engine,
            "vibegraph_task_dag",
            &json!({ "action": "complete", "task_id": "t_mid" }),
        )
        .unwrap();
        assert_eq!(
            engine.task_dag.get_task("t_down").unwrap().status,
            TaskStatus::Pending
        );

        // Test merge gate (`BLOCKED_ON_MERGE` -> `merge_success` -> `COMPLETED`)
        execute_tool(
            &engine,
            "vibegraph_task_dag",
            &json!({ "action": "set_status", "task_id": "t_down", "status": "BLOCKED_ON_MERGE" }),
        )
        .unwrap();
        assert_eq!(
            engine.task_dag.get_task("t_down").unwrap().status,
            TaskStatus::BlockedOnMerge
        );
        let merged = execute_tool(
            &engine,
            "vibegraph_task_dag",
            &json!({ "action": "merge_success", "task_id": "t_down" }),
        )
        .unwrap();
        assert_eq!(merged["task"]["status"], "COMPLETED");

        // Status snapshot
        let st = execute_tool(&engine, "vibegraph_task_dag", &json!({ "action": "status" })).unwrap();
        assert_eq!(st["summary"]["completed"], 3);
        assert_eq!(st["summary"]["superseded"], 1);
    }

    #[test]
    fn test_phase4_lazy_hydration_search_and_low_memory_lru() {
        let dir = tempdir().expect("tempdir");
        let data_dir = dir.path().join(".vibegraph");

        for (name, fn_name) in [
            ("repo_a", "alpha_handler"),
            ("repo_b", "beta_handler"),
            ("repo_c", "gamma_handler"),
        ] {
            let repo_dir = dir.path().join(name);
            fs::create_dir_all(repo_dir.join("src")).unwrap();
            fs::write(
                repo_dir.join("src/main.rs"),
                format!("pub fn {fn_name}(x: i32) -> i32 {{ x + 1 }}\n"),
            )
            .unwrap();
        }

        // 1. Seed 3 repos in normal engine and verify lazy HybridSearchIndex
        let seed_engine = VibeGraphEngine::new(EngineConfig {
            data_dir: data_dir.clone(),
            low_memory: false,
            max_threads: Some(2),
            ..Default::default()
        })
        .unwrap();

        for name in ["repo_a", "repo_b", "repo_c"] {
            seed_engine
                .analyze(Some(name), &dir.path().join(name), false)
                .unwrap();
            assert!(
                !seed_engine.is_repo_search_index_loaded(name),
                "search_index should stay lazy until first query for {name}"
            );
        }
        // First search builds ONLY repo_a's search index
        let hits = seed_engine
            .query(
                Some("repo_a"),
                "alpha_handler",
                5,
                vg_index::SearchMode::Hybrid,
                false,
                false,
            )
            .unwrap();
        assert!(!hits.hits.is_empty());
        assert!(seed_engine.is_repo_search_index_loaded("repo_a"));
        assert!(!seed_engine.is_repo_search_index_loaded("repo_b"));
        drop(seed_engine);

        // 2. Cold restart in `--low-memory` mode: 0 snapshots hydrated at boot!
        let cold = VibeGraphEngine::new(EngineConfig {
            data_dir: data_dir.clone(),
            low_memory: true,
            max_threads: Some(2),
            ..Default::default()
        })
        .unwrap();

        assert_eq!(cold.hydrated_repo_count(), 0);
        assert_eq!(cold.lazy_repo_count(), 3);
        assert_eq!(cold.repo_ids(), vec!["repo_a", "repo_b", "repo_c"]);

        // Metadata endpoints MUST NOT hydrate snapshots
        let listed = cold.list_repos();
        assert_eq!(listed.len(), 3);
        assert!(listed.iter().all(|r| r.nodes > 0 && r.files >= 1));
        let (total_n, _total_e, idx_bytes) = cold.total_graph_counts();
        assert!(total_n >= 6);
        assert_eq!(idx_bytes, 0);
        assert_eq!(cold.hydrated_repo_count(), 0);
        assert_eq!(cold.lazy_repo_count(), 3);

        // 3. On-demand hydration + LRU cap of 2 in `--low-memory` mode
        let ctx_a = cold
            .context(Some("repo_a"), "alpha_handler", None, false, false, false)
            .unwrap();
        assert_eq!(ctx_a.symbol.name, "alpha_handler");
        assert_eq!(cold.hydrated_repo_count(), 1);
        assert_eq!(cold.lazy_repo_count(), 2);
        assert!(!cold.is_repo_search_index_loaded("repo_a"));

        cold.context(Some("repo_b"), "beta_handler", None, false, false, false)
            .unwrap();
        assert_eq!(cold.hydrated_repo_count(), 2);
        assert_eq!(cold.lazy_repo_count(), 1);

        // Hydrating repo_c evicts LRU repo_a back to lazy_repos
        cold.context(Some("repo_c"), "gamma_handler", None, false, false, false)
            .unwrap();
        assert_eq!(cold.hydrated_repo_count(), 2);
        assert_eq!(cold.lazy_repo_count(), 1);
        assert!(!cold.is_repo_hydrated("repo_a"));
        assert!(cold.is_repo_hydrated("repo_b"));
        assert!(cold.is_repo_hydrated("repo_c"));

        // Re-accessing evicted repo_a transparently re-hydrates it
        let ctx_a2 = cold
            .context(Some("repo_a"), "alpha_handler", None, false, false, false)
            .unwrap();
        assert_eq!(ctx_a2.symbol.name, "alpha_handler");
        assert!(cold.is_repo_hydrated("repo_a"));
        assert_eq!(cold.hydrated_repo_count(), 2);

        // 4. Fresh analyze in `--low-memory` mode drops raw ExtractedFile cache after save
        let repo_d = dir.path().join("repo_d");
        fs::create_dir_all(repo_d.join("src")).unwrap();
        fs::write(repo_d.join("src/lib.rs"), "pub fn delta() -> u32 { 42 }\n").unwrap();
        cold.analyze(Some("repo_d"), &repo_d, false).unwrap();
        assert_eq!(cold.hydrated_repo_count(), 2);
        cold.with_repo(Some("repo_d"), |r| {
            assert!(
                !r.graph.has_extracted_files(),
                "low_memory mode must drop ExtractedFile cache after snapshot save"
            );
            Ok(())
        })
        .unwrap();
    }
}
