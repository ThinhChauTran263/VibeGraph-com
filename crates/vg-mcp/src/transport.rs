use crate::engine::VibeGraphEngine;
use crate::protocol::{
    JsonRpcRequest, JsonRpcResponse, MCP_FALLBACK_VERSION, MCP_PROTOCOL_VERSION,
};
use crate::resources::{list_concrete_resources, read_resource, resource_templates};
use crate::tools::{execute_tool, tool_definitions_for_profile};
use anyhow::Result;
use axum::extract::State;
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::convert::Infallible;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::StreamExt;
use uuid::Uuid;

#[derive(Clone)]
pub struct McpHttpState {
    pub engine: Arc<VibeGraphEngine>,
    pub sessions: Arc<Mutex<HashSet<String>>>,
}

impl McpHttpState {
    pub fn new(engine: Arc<VibeGraphEngine>) -> Self {
        Self {
            engine,
            sessions: Arc::new(Mutex::new(HashSet::new())),
        }
    }
}

/// Core stateless JSON-RPC 2.0 MCP request dispatcher shared between Stdio and Streamable HTTP.
/// Returns `None` for JSON-RPC notifications (messages without an `id`).
pub fn handle_jsonrpc_request(
    engine: &VibeGraphEngine,
    req: JsonRpcRequest,
) -> Option<JsonRpcResponse> {
    // JSON-RPC notifications carry no `id` and expect no response object
    let id = req.id?;

    if req.jsonrpc != "2.0" {
        return Some(JsonRpcResponse::error(
            id,
            -32600,
            "Invalid Request: jsonrpc must be '2.0'",
        ));
    }

    let params = req.params.unwrap_or_else(|| json!({}));

    match req.method.as_str() {
        "initialize" => {
            let client_ver = params
                .get("protocolVersion")
                .and_then(|v| v.as_str())
                .unwrap_or(MCP_PROTOCOL_VERSION);
            let negotiated = if client_ver == MCP_FALLBACK_VERSION {
                MCP_FALLBACK_VERSION
            } else {
                MCP_PROTOCOL_VERSION
            };
            Some(JsonRpcResponse::success(
                id,
                json!({
                    "protocolVersion": negotiated,
                    "capabilities": {
                        "tools": { "listChanged": true },
                        "resources": { "subscribe": false, "listChanged": true }
                    },
                    "serverInfo": {
                        "name": "vibegraph-mcp",
                        "version": env!("CARGO_PKG_VERSION")
                    },
                    "instructions": "VibeGraph Next-Gen Multi-Language Code Property Graph & Hybrid Search MCP Server. Use vibegraph_list_repos or vibegraph://repos to inspect indexed repositories, vibegraph_query for hybrid search, vibegraph_context for symbol callers/callees/source, and vibegraph_impact before editing shared symbols."
                }),
            ))
        }

        "ping" => Some(JsonRpcResponse::success(id, json!({}))),

        "tools/list" => {
            let tools = tool_definitions_for_profile(engine.mcp_profile());
            Some(JsonRpcResponse::success(id, json!({ "tools": tools })))
        }

        "tools/call" => {
            let Some(tool_name) = params.get("name").and_then(|v| v.as_str()) else {
                return Some(JsonRpcResponse::error(
                    id,
                    -32602,
                    "Missing required 'name' in tools/call params",
                ));
            };
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));

            match execute_tool(engine, tool_name, &args) {
                Ok(structured) => {
                    let pretty =
                        serde_json::to_string_pretty(&structured).unwrap_or_else(|_| "{}".into());
                    Some(JsonRpcResponse::success(
                        id,
                        json!({
                            "content": [{
                                "type": "text",
                                "text": pretty
                            }],
                            "structuredContent": structured,
                            "isError": false
                        }),
                    ))
                }
                Err(err) => Some(JsonRpcResponse::success(
                    id,
                    json!({
                        "content": [{
                            "type": "text",
                            "text": format!("Error executing {}: {}", tool_name, err)
                        }],
                        "isError": true
                    }),
                )),
            }
        }

        "resources/list" => {
            let resources = list_concrete_resources(engine);
            Some(JsonRpcResponse::success(
                id,
                json!({ "resources": resources }),
            ))
        }

        "resources/templates/list" => {
            let templates = resource_templates();
            Some(JsonRpcResponse::success(
                id,
                json!({ "resourceTemplates": templates }),
            ))
        }

        "resources/read" => {
            let Some(uri) = params.get("uri").and_then(|v| v.as_str()) else {
                return Some(JsonRpcResponse::error(
                    id,
                    -32602,
                    "Missing required 'uri' in resources/read params",
                ));
            };
            match read_resource(engine, uri) {
                Ok(res) => Some(JsonRpcResponse::success(id, res)),
                Err(err) => Some(JsonRpcResponse::error(
                    id,
                    -32002,
                    format!("Resource read failed: {}", err),
                )),
            }
        }

        "prompts/list" => Some(JsonRpcResponse::success(id, json!({ "prompts": [] }))),

        other => Some(JsonRpcResponse::error(
            id,
            -32601,
            format!("Method not found: {}", other),
        )),
    }
}

/// Process a raw JSON value (either single JSON-RPC object or JSON-RPC batch array).
pub fn handle_jsonrpc_payload(engine: &VibeGraphEngine, payload: Value) -> Option<Value> {
    match payload {
        Value::Array(items) => {
            let mut responses = Vec::new();
            for item in items {
                match serde_json::from_value::<JsonRpcRequest>(item) {
                    Ok(req) => {
                        if let Some(resp) = handle_jsonrpc_request(engine, req) {
                            responses.push(serde_json::to_value(resp).unwrap_or(Value::Null));
                        }
                    }
                    Err(e) => {
                        let err_resp = JsonRpcResponse::error(
                            Value::Null,
                            -32600,
                            format!("Invalid Request: {}", e),
                        );
                        responses.push(serde_json::to_value(err_resp).unwrap_or(Value::Null));
                    }
                }
            }
            if responses.is_empty() {
                None
            } else {
                Some(Value::Array(responses))
            }
        }
        Value::Object(_) => match serde_json::from_value::<JsonRpcRequest>(payload) {
            Ok(req) => handle_jsonrpc_request(engine, req)
                .and_then(|r| serde_json::to_value(r).ok()),
            Err(e) => {
                let err_resp = JsonRpcResponse::error(
                    Value::Null,
                    -32600,
                    format!("Invalid Request: {}", e),
                );
                serde_json::to_value(err_resp).ok()
            }
        },
        _ => {
            let err_resp =
                JsonRpcResponse::error(Value::Null, -32600, "Invalid JSON-RPC payload");
            serde_json::to_value(err_resp).ok()
        }
    }
}

/// Runs the MCP JSON-RPC 2.0 server over `stdin`/`stdout` (newline-delimited JSON-RPC).
pub async fn run_stdio_server(engine: Arc<VibeGraphEngine>) -> Result<()> {
    let stdin = tokio::io::stdin();
    let mut stdout = tokio::io::stdout();
    let mut reader = BufReader::new(stdin).lines();

    while let Some(line) = reader.next_line().await? {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let resp_val = match serde_json::from_str::<Value>(trimmed) {
            Ok(val) => handle_jsonrpc_payload(&engine, val),
            Err(e) => {
                let err = JsonRpcResponse::error(Value::Null, -32700, format!("Parse error: {}", e));
                serde_json::to_value(err).ok()
            }
        };

        if let Some(out_val) = resp_val {
            let serialized = serde_json::to_string(&out_val)?;
            stdout.write_all(serialized.as_bytes()).await?;
            stdout.write_all(b"\n").await?;
            stdout.flush().await?;
        }
    }

    Ok(())
}

/// Builds an Axum router implementing MCP Streamable HTTP (`POST /mcp`, `GET /mcp` SSE, `DELETE /mcp`).
pub fn mcp_router(engine: Arc<VibeGraphEngine>) -> Router {
    let state = McpHttpState::new(engine);
    Router::new()
        .route(
            "/mcp",
            get(mcp_sse_get_handler)
                .post(mcp_http_post_handler)
                .delete(mcp_http_delete_handler),
        )
        .with_state(state)
}

async fn mcp_http_post_handler(
    State(state): State<McpHttpState>,
    headers: HeaderMap,
    body: String,
) -> Response {
    let incoming_session = headers
        .get("mcp-session-id")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    let parsed: Value = match serde_json::from_str(&body) {
        Ok(v) => v,
        Err(e) => {
            let err = JsonRpcResponse::error(Value::Null, -32700, format!("Parse error: {}", e));
            return (StatusCode::OK, Json(err)).into_response();
        }
    };

    let is_init = parsed
        .get("method")
        .and_then(|m| m.as_str())
        .map(|m| m == "initialize")
        .unwrap_or(false);

    let session_id = match incoming_session {
        Some(sid) => sid,
        None if is_init => {
            let sid = Uuid::new_v4().to_string();
            if let Ok(mut guard) = state.sessions.lock() {
                if guard.len() >= 1024 {
                    guard.clear();
                }
                guard.insert(sid.clone());
            }
            sid
        }
        None => Uuid::new_v4().to_string(),
    };

    let Some(resp_value) = handle_jsonrpc_payload(&state.engine, parsed) else {
        let mut resp = StatusCode::ACCEPTED.into_response();
        if let Ok(hv) = HeaderValue::from_str(&session_id) {
            resp.headers_mut().insert("mcp-session-id", hv);
        }
        return resp;
    };

    let accept = headers
        .get("accept")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/json");

    // Streamable HTTP spec: if client strictly prefers SSE without JSON, frame as SSE `message`
    let prefers_sse_only =
        accept.contains("text/event-stream") && !accept.contains("application/json");

    let mut response = if prefers_sse_only {
        let data = serde_json::to_string(&resp_value).unwrap_or_else(|_| "{}".to_string());
        let stream = futures::stream::once(async move {
            Ok::<Event, Infallible>(Event::default().event("message").data(data))
        });
        Sse::new(stream).into_response()
    } else {
        (StatusCode::OK, Json(resp_value)).into_response()
    };

    if let Ok(hv) = HeaderValue::from_str(&session_id) {
        response.headers_mut().insert("mcp-session-id", hv);
    }
    response
}

async fn mcp_sse_get_handler(State(state): State<McpHttpState>) -> Response {
    let rx = state.engine.subscribe_events();
    let stream = BroadcastStream::new(rx).filter_map(|msg| match msg {
        Ok(ev) => {
            let notification = json!({
                "jsonrpc": "2.0",
                "method": "notifications/resources/list_changed",
                "params": {
                    "event_type": ev.event_type,
                    "repo_id": ev.repo_id,
                    "risk_level": ev.risk_level,
                    "summary": ev.summary
                }
            });
            Some(Ok::<Event, Infallible>(
                Event::default()
                    .event("message")
                    .data(notification.to_string()),
            ))
        }
        Err(_) => None,
    });

    Sse::new(stream)
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(15)).text("ping"))
        .into_response()
}

async fn mcp_http_delete_handler(
    State(state): State<McpHttpState>,
    headers: HeaderMap,
) -> StatusCode {
    if let Some(sid) = headers.get("mcp-session-id").and_then(|v| v.to_str().ok()) {
        if let Ok(mut guard) = state.sessions.lock() {
            guard.remove(sid);
        }
    }
    StatusCode::OK
}

pub async fn run_http_server(engine: Arc<VibeGraphEngine>, addr: SocketAddr) -> Result<()> {
    let app = mcp_router(engine).layer(tower_http::cors::CorsLayer::permissive());
    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(listener, app).await?;
    Ok(())
}
