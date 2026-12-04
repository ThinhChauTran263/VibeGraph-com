pub mod auth;
pub mod dto;
pub mod routes;
pub mod webhooks;

pub use dto::*;
pub use routes::AppState;
pub use webhooks::{compute_hmac_sha256_header, verify_hmac_sha256_header, WebhookRegistry};

use anyhow::Result;
use axum::extract::OriginalUri;
use axum::http::HeaderValue;
use axum::middleware;
use axum::response::{IntoResponse, Redirect};
use axum::routing::{get, post};
use axum::Router;
use chrono::Utc;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tower_http::compression::{CompressionLayer, CompressionLevel};
use tower_http::cors::{AllowHeaders, AllowMethods, AllowOrigin, CorsLayer};
use tower_http::services::{ServeDir, ServeFile};
use tower_http::trace::TraceLayer;
use vg_mcp::{mcp_router, VibeGraphEngine};

/// CSP3-valid loopback `frame-ancestors` default (no bracketed IPv6 which Chromium rejects).
pub const DEFAULT_FRAME_ANCESTORS: &str = "'self' http://127.0.0.1:* http://localhost:*";

#[derive(Debug, Clone)]
pub struct ServerConfig {
    pub host: String,
    pub port: u16,
    pub data_dir: PathBuf,
    pub static_dir: Option<PathBuf>,
    pub api_key: Option<String>,
    pub webhook_secret: Option<String>,
    /// Optional URL subpath prefix for reverse-proxy embedding (e.g. `"/vibegraph"`).
    pub base_path: Option<String>,
    /// CSP `frame-ancestors` policy value (defaults to loopback origins for safe same-origin/iframe embed).
    pub frame_ancestors: Option<String>,
    /// Optional explicit CORS allowed origins (defaults to `None` -> permissive).
    pub cors_origins: Option<Vec<String>>,
    /// Optional atomic JSON discovery file written after bind (`{host, port, pid, base_path, started_at}`).
    pub port_file: Option<PathBuf>,
    /// Optional idle auto-shutdown timeout in seconds (0 or `None` disables idle reap).
    pub idle_shutdown_secs: Option<u64>,
}

impl Default for ServerConfig {
    fn default() -> Self {
        let port = std::env::var("VIBEGRAPH_PORT")
            .ok()
            .and_then(|p| p.parse::<u16>().ok())
            .unwrap_or(8585);
        let host = std::env::var("VIBEGRAPH_HOST").unwrap_or_else(|_| "127.0.0.1".to_string());
        let api_key = std::env::var("VIBEGRAPH_API_KEY")
            .ok()
            .filter(|s| !s.trim().is_empty());
        let webhook_secret = std::env::var("VIBEGRAPH_WEBHOOK_SECRET")
            .ok()
            .filter(|s| !s.trim().is_empty());
        let base_path = std::env::var("VIBEGRAPH_BASE_PATH")
            .ok()
            .and_then(|s| normalize_base_path(Some(&s)));
        let frame_ancestors = match std::env::var("VIBEGRAPH_FRAME_ANCESTORS") {
            Ok(v) => {
                let t = v.trim().to_string();
                if t.is_empty() {
                    None
                } else {
                    Some(t)
                }
            }
            Err(_) => Some(DEFAULT_FRAME_ANCESTORS.to_string()),
        };
        let cors_origins = std::env::var("VIBEGRAPH_CORS_ORIGINS")
            .ok()
            .map(|csv| {
                csv.split(',')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
            })
            .filter(|v| !v.is_empty());
        let port_file = std::env::var("VIBEGRAPH_PORT_FILE")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from);
        let idle_shutdown_secs = std::env::var("VIBEGRAPH_IDLE_SHUTDOWN_SECS")
            .ok()
            .and_then(|s| s.trim().parse::<u64>().ok())
            .filter(|&n| n > 0);

        Self {
            host,
            port,
            data_dir: PathBuf::from(".vibegraph"),
            static_dir: discover_default_static_dir(),
            api_key,
            webhook_secret,
            base_path,
            frame_ancestors,
            cors_origins,
            port_file,
            idle_shutdown_secs,
        }
    }
}

/// Normalize `--base-path` (`"vibegraph/"` -> `Some("/vibegraph")`, `"/"` or `""` -> `None`).
pub fn normalize_base_path(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() || trimmed == "/" {
        return None;
    }
    let clean = trimmed.trim_matches('/');
    if clean.is_empty() {
        None
    } else {
        Some(format!("/{clean}"))
    }
}

pub fn discover_default_static_dir() -> Option<PathBuf> {
    if let Ok(env_dir) = std::env::var("VIBEGRAPH_WEB_DIST") {
        let p = PathBuf::from(env_dir.trim());
        if p.join("index.html").exists() {
            return Some(p);
        }
    }
    for candidate in ["web/dist", "../web/dist"] {
        let p = Path::new(candidate);
        if p.join("index.html").exists() {
            return Some(p.to_path_buf());
        }
    }
    None
}

/// Builds the unified `vg-server` Axum Router combining `/api/v1/*`, SSE `/api/v1/events/stream`,
/// Streamable HTTP `/mcp`, optional single-binary static Obsidian Web Studio (`web/dist`),
/// optional `--base-path` nesting (`B1`), CSP `frame-ancestors` + CORS (`B2`), and gzip/brotli compression.
pub fn build_router(engine: Arc<VibeGraphEngine>, config: &ServerConfig) -> Router {
    let last_activity = Arc::new(AtomicU64::new(auth::now_epoch_secs()));
    build_router_with_activity(engine, config, last_activity)
}

fn build_cors_layer(origins: Option<&[String]>) -> CorsLayer {
    if let Some(list) = origins {
        let parsed: Vec<HeaderValue> = list
            .iter()
            .filter_map(|o| HeaderValue::from_str(o.trim()).ok())
            .collect();
        if !parsed.is_empty() {
            return CorsLayer::new()
                .allow_origin(AllowOrigin::list(parsed))
                .allow_methods(AllowMethods::any())
                .allow_headers(AllowHeaders::any());
        }
    }
    CorsLayer::permissive()
}

pub fn build_router_with_activity(
    engine: Arc<VibeGraphEngine>,
    config: &ServerConfig,
    last_activity_secs: Arc<AtomicU64>,
) -> Router {
    let webhooks = WebhookRegistry::new(config.data_dir.clone());
    webhooks.spawn_dispatcher(engine.clone());

    let app_state = AppState {
        engine: engine.clone(),
        webhooks,
        webhook_secret: config.webhook_secret.clone(),
        sse_seq: Arc::new(AtomicU64::new(0)),
        response_cache: Arc::new(std::sync::RwLock::new(routes::ResponseByteCache::new())),
    };
    let root_health_state = app_state.clone();

    let expected_key = config
        .api_key
        .as_ref()
        .filter(|s| !s.trim().is_empty())
        .map(|s| Arc::new(s.clone()));

    let api_and_mcp = Router::new()
        .route("/health", get(routes::health_handler))
        .route("/api/v1/health", get(routes::health_handler))
        .route("/api/v1/repos", get(routes::list_repos_handler))
        .route(
            "/api/v1/repos/{id}",
            get(routes::repo_get_handler).delete(routes::repo_delete_handler),
        )
        .route(
            "/api/v1/repos/{id}/analyze",
            post(routes::repo_reanalyze_post_handler),
        )
        .route(
            "/api/v1/repos/{id}/sync-files",
            post(routes::repo_sync_files_post_handler),
        )
        .route("/api/v1/analyze", post(routes::analyze_post_handler))
        .route(
            "/api/v1/graph",
            get(routes::graph_get_handler).post(routes::graph_post_handler),
        )
        .route("/api/v1/source", get(routes::source_get_handler))
        .route("/api/v1/explorer", get(routes::explorer_get_handler))
        .route("/api/v1/flows", get(routes::flows_get_handler))
        .route("/api/v1/neighbors", get(routes::neighbors_get_handler))
        .route(
            "/api/v1/neighbors/{node_id}",
            get(routes::neighbors_path_get_handler),
        )
        .route(
            "/api/v1/diagrams/usecase",
            get(routes::usecase_diagram_get_handler),
        )
        .route(
            "/api/v1/impact",
            get(routes::impact_get_handler).post(routes::impact_post_handler),
        )
        .route(
            "/api/v1/query",
            get(routes::query_get_handler).post(routes::query_post_handler),
        )
        .route(
            "/api/v1/context",
            get(routes::context_get_handler).post(routes::context_post_handler),
        )
        .route(
            "/api/v1/changes",
            get(routes::changes_get_handler).post(routes::changes_post_handler),
        )
        .route(
            "/api/v1/explain-failure",
            post(routes::explain_failure_post_handler),
        )
        .route(
            "/api/v1/failure-path",
            post(routes::explain_failure_post_handler),
        )
        .route("/api/v1/rename-plan", post(routes::rename_plan_post_handler))
        .route("/api/v1/pdg", get(routes::pdg_overview_handler))
        .route(
            "/api/v1/pdg/query",
            get(routes::pdg_query_get_handler).post(routes::pdg_query_post_handler),
        )
        .route(
            "/api/v1/pdg/impact",
            get(routes::pdg_impact_get_handler).post(routes::pdg_impact_post_handler),
        )
        .route(
            "/api/v1/taint",
            get(routes::taint_get_handler).post(routes::taint_post_handler),
        )
        .route(
            "/api/v1/pdg/taint",
            get(routes::taint_get_handler).post(routes::taint_post_handler),
        )
        .route("/api/v1/architecture", get(routes::architecture_get_handler))
        .route(
            "/api/v1/tasks",
            get(routes::tasks_get_handler).post(routes::tasks_post_handler),
        )
        .route("/api/v1/webhooks/git", post(routes::git_webhook_post_handler))
        .route(
            "/api/v1/webhooks/subscribe",
            post(routes::webhook_subscribe_post_handler),
        )
        .route(
            "/api/v1/webhooks/subscriptions",
            get(routes::webhook_subscriptions_list_handler),
        )
        .route(
            "/api/v1/webhooks/subscribe/{id}",
            get(routes::webhook_subscription_get_handler)
                .delete(routes::webhook_unsubscribe_delete_handler),
        )
        .route("/api/v1/events/stream", get(routes::sse_events_stream_handler))
        .with_state(app_state)
        .merge(mcp_router(engine))
        .layer(middleware::from_fn_with_state(
            expected_key,
            auth::api_key_auth_middleware,
        ));

    let norm_base = normalize_base_path(config.base_path.as_deref());
    let static_index_file = config
        .static_dir
        .as_ref()
        .map(|d| d.join("index.html"))
        .filter(|p| p.exists());

    let make_index_handler = |idx_path: PathBuf| {
        move || {
            let p = idx_path.clone();
            async move {
                match tokio::fs::read(&p).await {
                    Ok(bytes) => (
                        axum::http::StatusCode::OK,
                        [(
                            axum::http::header::CONTENT_TYPE,
                            HeaderValue::from_static("text/html; charset=utf-8"),
                        )],
                        bytes,
                    )
                        .into_response(),
                    Err(err) => (
                        axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                        format!("failed to read index.html: {err}"),
                    )
                        .into_response(),
                }
            }
        }
    };

    let inner_router = if let (Some(ref static_dir), Some(ref index_file)) =
        (&config.static_dir, &static_index_file)
    {
        let spa_service =
            ServeDir::new(static_dir).not_found_service(ServeFile::new(index_file.clone()));
        if let Some(ref bp) = norm_base {
            let bp_for_root = bp.clone();
            let idx_for_root = index_file.clone();
            let bare_or_root = move |OriginalUri(orig): OriginalUri| {
                let bp_owned = bp_for_root.clone();
                let idx_path = idx_for_root.clone();
                async move {
                    if orig.path() == bp_owned.as_str() {
                        let target = match orig.query() {
                            Some(q) if !q.is_empty() => format!("{bp_owned}/?{q}"),
                            _ => format!("{bp_owned}/"),
                        };
                        return Redirect::permanent(&target).into_response();
                    }
                    match tokio::fs::read(&idx_path).await {
                        Ok(bytes) => (
                            axum::http::StatusCode::OK,
                            [(
                                axum::http::header::CONTENT_TYPE,
                                HeaderValue::from_static("text/html; charset=utf-8"),
                            )],
                            bytes,
                        )
                            .into_response(),
                        Err(err) => (
                            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                            format!("failed to read index.html: {err}"),
                        )
                            .into_response(),
                    }
                }
            };
            api_and_mcp
                .route("/", get(bare_or_root))
                .fallback_service(spa_service)
        } else {
            api_and_mcp
                .route("/", get(make_index_handler(index_file.clone())))
                .fallback_service(spa_service)
        }
    } else {
        api_and_mcp
    };

    let router = if let Some(ref bp) = norm_base {
        let mut outer = Router::new()
            .route(
                "/health",
                get(routes::health_handler).with_state(root_health_state),
            )
            .nest(bp, inner_router);
        if let Some(ref index_file) = static_index_file {
            outer = outer.route(
                &format!("{bp}/"),
                get(make_index_handler(index_file.clone())),
            );
        }
        outer
    } else {
        inner_router
    };

    let frame_ancestors_csp = config
        .frame_ancestors
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|val| HeaderValue::from_str(&format!("frame-ancestors {val}")).ok());

    let sec_state = auth::SecurityAndCacheState {
        frame_ancestors_csp,
        last_activity_secs,
    };

    let cors = build_cors_layer(config.cors_origins.as_deref());

    router
        .layer(middleware::from_fn_with_state(
            sec_state,
            auth::embed_security_and_cache_middleware,
        ))
        .layer(CompressionLayer::new().quality(CompressionLevel::Precise(2)))
        .layer(cors)
        .layer(TraceLayer::new_for_http())
}

fn write_port_file_atomic(
    path: &Path,
    local_addr: SocketAddr,
    base_path: Option<&str>,
) -> Result<()> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }
    let payload = serde_json::json!({
        "host": local_addr.ip().to_string(),
        "port": local_addr.port(),
        "pid": std::process::id(),
        "base_path": base_path.unwrap_or(""),
        "started_at": Utc::now().to_rfc3339(),
    });
    let tmp = path.with_extension(format!("tmp.{}", std::process::id()));
    std::fs::write(&tmp, serde_json::to_vec_pretty(&payload)?)?;
    if path.exists() {
        let _ = std::fs::remove_file(path);
    }
    std::fs::rename(&tmp, path)?;
    Ok(())
}

async fn shutdown_signal(last_activity: Arc<AtomicU64>, idle_shutdown_secs: Option<u64>) {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        } else {
            std::future::pending::<()>().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    let idle_watchdog = async move {
        let Some(limit) = idle_shutdown_secs.filter(|&n| n > 0) else {
            std::future::pending::<()>().await;
            return;
        };
        let mut ticker = tokio::time::interval(Duration::from_secs(1));
        loop {
            ticker.tick().await;
            let now = auth::now_epoch_secs();
            let last = last_activity.load(Ordering::Relaxed);
            if now.saturating_sub(last) >= limit {
                tracing::info!("Idle timeout ({}s) reached; shutting down VibeGraph server", limit);
                break;
            }
        }
    };

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
        _ = idle_watchdog => {},
    }
}

pub async fn run_server(engine: Arc<VibeGraphEngine>, config: ServerConfig) -> Result<()> {
    let addr: SocketAddr = format!("{}:{}", config.host, config.port).parse()?;
    let last_activity = Arc::new(AtomicU64::new(auth::now_epoch_secs()));
    let app = build_router_with_activity(engine, &config, last_activity.clone());
    let listener = tokio::net::TcpListener::bind(addr).await?;
    let local_addr = listener.local_addr()?;
    let norm_base = normalize_base_path(config.base_path.as_deref());

    if let Some(ref pf) = config.port_file {
        write_port_file_atomic(pf, local_addr, norm_base.as_deref())?;
    }

    tracing::info!(
        "VibeGraph Next-Gen Server listening on http://{}{}",
        local_addr,
        norm_base.as_deref().unwrap_or("")
    );

    let res = axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal(last_activity, config.idle_shutdown_secs))
        .await;

    if let Some(ref pf) = config.port_file {
        let _ = std::fs::remove_file(pf);
    }

    res?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use serde_json::{json, Value};
    use std::fs;
    use tempfile::tempdir;
    use tower::ServiceExt;
    use vg_mcp::EngineConfig;

    async fn json_request(app: &Router, method: &str, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
        let mut builder = Request::builder().method(method).uri(uri);
        let req = if let Some(b) = body {
            builder = builder.header("content-type", "application/json");
            builder.body(Body::from(serde_json::to_vec(&b).unwrap())).unwrap()
        } else {
            builder.body(Body::empty()).unwrap()
        };
        let resp = app.clone().oneshot(req).await.unwrap();
        let status = resp.status();
        let bytes = axum::body::to_bytes(resp.into_body(), 4 * 1024 * 1024)
            .await
            .unwrap();
        let val = serde_json::from_slice(&bytes).unwrap_or_else(|_| json!({}));
        (status, val)
    }

    #[tokio::test]
    async fn test_rest_api_n8n_aliases_webhooks_and_mcp_e2e() {
        let tmp = tempdir().expect("tempdir");
        let repo_dir = tmp.path().join("checkout_svc");
        let data_dir = tmp.path().join(".vibegraph");
        fs::create_dir_all(repo_dir.join("src")).unwrap();

        fs::write(
            repo_dir.join("src/payment.py"),
            r#"def charge_card(amount):
    return amount > 0
"#,
        )
        .unwrap();

        fs::write(
            repo_dir.join("src/order_api.py"),
            r#"from payment import charge_card

@app.post("/api/orders")
def handle_create_order(total):
    return charge_card(total)
"#,
        )
        .unwrap();

        let engine = VibeGraphEngine::new(EngineConfig {
            data_dir: data_dir.clone(),
            low_memory: false,
            max_threads: Some(2),
            ..Default::default()
        })
        .unwrap();

        let cfg = ServerConfig {
            host: "127.0.0.1".into(),
            port: 0,
            data_dir,
            static_dir: None,
            api_key: None,
            webhook_secret: None,
            ..Default::default()
        };
        let app = build_router(engine.clone(), &cfg);

        // 1. Health check reports live RSS & local_first
        let (st, health) = json_request(&app, "GET", "/api/v1/health", None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(health["status"], "ok");
        assert_eq!(health["local_first"], true);

        // 2. Analyze using n8n `repo_path` alias (#12)
        let (st, an) = json_request(
            &app,
            "POST",
            "/api/v1/analyze",
            Some(json!({
                "repo_id": "checkout_svc",
                "repo_path": repo_dir.to_string_lossy()
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(an["repo_id"], "checkout_svc");
        assert!(an["nodes"].as_u64().unwrap() >= 3);

        // 3. Graph endpoint with viewport budget `?max_nodes=2` (#17)
        let (st, gr) = json_request(&app, "GET", "/api/v1/graph?max_nodes=2", None).await;
        assert_eq!(st, StatusCode::OK);
        assert!(gr["nodes"].as_array().unwrap().len() <= 2);
        assert_eq!(gr["truncated"], true);

        // 4. Impact using n8n `symbol` + `depth` aliases (#12)
        let (st, imp) = json_request(
            &app,
            "POST",
            "/api/v1/impact",
            Some(json!({
                "symbol": "charge_card",
                "depth": 3,
                "direction": "upstream"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert!(imp["blast_radius_count"].as_u64().unwrap() >= 1);

        // 5. Query endpoint
        let (st, qr) = json_request(
            &app,
            "POST",
            "/api/v1/query",
            Some(json!({ "query": "charge card", "limit": 5 })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert!(!qr["hits"].as_array().unwrap().is_empty());

        // 6. Context endpoint
        let (st, ctx) = json_request(
            &app,
            "POST",
            "/api/v1/context",
            Some(json!({ "symbol": "charge_card", "include_source": true })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(ctx["symbol"]["name"], "charge_card");

        // 7. Changes endpoint
        let (st, chg) = json_request(
            &app,
            "POST",
            "/api/v1/changes",
            Some(json!({ "changed_files": ["src/payment.py"] })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert!(chg["risk_level"].is_string());

        // 8. Both `/api/v1/explain-failure` and `/api/v1/failure-path` aliases (#10, #11)
        let py_trace = "Traceback (most recent call last):\n  File \"src/order_api.py\", line 5, in handle_create_order\n  File \"src/payment.py\", line 2, in charge_card\nValueError: negative amount";
        for path in ["/api/v1/explain-failure", "/api/v1/failure-path"] {
            let (st, fp) = json_request(
                &app,
                "POST",
                path,
                Some(json!({ "stacktrace": py_trace, "error_message": "ValueError" })),
            )
            .await;
            assert_eq!(st, StatusCode::OK);
            assert!(!fp["root_cause_candidates"].as_array().unwrap().is_empty());
        }

        // 9. Rename plan
        let (st, rp) = json_request(
            &app,
            "POST",
            "/api/v1/rename-plan",
            Some(json!({ "symbol": "charge_card", "new_name": "capture_payment" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert!(rp["edits"].as_array().unwrap().len() >= 2);

        // 10. Webhook subscribe / get / delete lifecycle + Git webhook push
        let (st, sub) = json_request(
            &app,
            "POST",
            "/api/v1/webhooks/subscribe",
            Some(json!({
                "callback_url": "http://127.0.0.1:5678/webhook/vibegraph-events",
                "events": ["blast_radius_alert", "index_completed"]
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        let sub_id = sub["subscription_id"].as_str().unwrap().to_string();

        let (st, gw) = json_request(
            &app,
            "POST",
            "/api/v1/webhooks/git",
            Some(json!({
                "repository": { "name": "checkout_svc" },
                "commits": [{ "added": [], "modified": ["src/payment.py"], "removed": [] }]
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(gw["accepted"], true);

        let (st, del) =
            json_request(&app, "DELETE", &format!("/api/v1/webhooks/subscribe/{}", sub_id), None)
                .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(del["deleted"], true);

        // 11. Mounted `/mcp` JSON-RPC 2.0 Streamable HTTP endpoint on same server
        let (st, mcp_res) = json_request(
            &app,
            "POST",
            "/mcp",
            Some(json!({
                "jsonrpc": "2.0",
                "id": 99,
                "method": "tools/call",
                "params": {
                    "name": "vibegraph_impact",
                    "arguments": { "target": "charge_card" }
                }
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(mcp_res["result"]["isError"], false);
    }

    #[tokio::test]
    async fn test_api_key_authentication_headers() {
        let tmp = tempdir().unwrap();
        let engine = VibeGraphEngine::new(EngineConfig {
            data_dir: tmp.path().join(".vg"),
            low_memory: true,
            max_threads: Some(1),
            ..Default::default()
        })
        .unwrap();
        let cfg = ServerConfig {
            host: "127.0.0.1".into(),
            port: 0,
            data_dir: tmp.path().join(".vg"),
            static_dir: None,
            api_key: Some("secret-token-123".into()),
            webhook_secret: None,
            ..Default::default()
        };
        let app = build_router(engine, &cfg);

        // Missing header -> 401
        let (st, _) = json_request(&app, "GET", "/api/v1/health", None).await;
        assert_eq!(st, StatusCode::UNAUTHORIZED);

        // X-API-Key -> 200
        let resp1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/health")
                    .header("X-API-Key", "secret-token-123")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp1.status(), StatusCode::OK);

        // Authorization: Bearer -> 200
        let resp2 = app
            .oneshot(
                Request::builder()
                    .uri("/api/v1/health")
                    .header("Authorization", "Bearer secret-token-123")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp2.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn test_duplicate_aliased_request_fields_accepted() {
        let tmp = tempdir().unwrap();
        let repo_dir = tmp.path().join("alias_repo");
        fs::create_dir_all(&repo_dir).unwrap();
        fs::write(
            repo_dir.join("billing.ts"),
            "export function chargeCard(amount: number) { return amount * 2; }\nexport function checkout() { return chargeCard(42); }\n",
        )
        .unwrap();

        let engine = VibeGraphEngine::new(EngineConfig {
            data_dir: tmp.path().join(".vg"),
            low_memory: true,
            max_threads: Some(1),
            ..Default::default()
        })
        .unwrap();
        let cfg = ServerConfig {
            host: "127.0.0.1".into(),
            port: 0,
            data_dir: tmp.path().join(".vg"),
            static_dir: None,
            api_key: None,
            webhook_secret: None,
            ..Default::default()
        };
        let app = build_router(engine, &cfg);

        // Sending both `path` AND `repo_path` previously caused HTTP 422 `duplicate field`
        let (st, analyzed) = json_request(
            &app,
            "POST",
            "/api/v1/analyze",
            Some(json!({
                "repo_id": "alias_repo",
                "path": repo_dir.to_string_lossy(),
                "repo_path": repo_dir.to_string_lossy(),
                "incremental": true
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "analyze response: {analyzed}");

        // Sending `target` + `symbol` + `max_depth` + `depth` previously caused HTTP 422
        let (st, imp) = json_request(
            &app,
            "POST",
            "/api/v1/impact",
            Some(json!({
                "repo_id": "alias_repo",
                "target": "chargeCard",
                "symbol": "chargeCard",
                "direction": "upstream",
                "max_depth": 3,
                "depth": 3
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "impact response: {imp}");
        assert!(imp["blast_radius_count"].as_u64().unwrap_or(0) >= 1);

        // Sending both `query` + `search_query` and `include_source` + `includeSource`
        let (st, qres) = json_request(
            &app,
            "POST",
            "/api/v1/query",
            Some(json!({
                "repo_id": "alias_repo",
                "query": "chargeCard",
                "search_query": "chargeCard",
                "include_source": false,
                "includeSource": false
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "query response: {qres}");
        assert!(!qres["hits"].as_array().unwrap().is_empty());

        // Sending both `symbol` + `target` + `file` + `filePath`
        let (st, cres) = json_request(
            &app,
            "POST",
            "/api/v1/context",
            Some(json!({
                "repo_id": "alias_repo",
                "symbol": "chargeCard",
                "target": "chargeCard",
                "file_path": "billing.ts",
                "file": "billing.ts"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "context response: {cres}");
    }

    #[tokio::test]
    async fn test_rest_pdg_and_taint_routes_end_to_end() {
        assert_eq!(ServerConfig::default().port, 8585);

        let tmp = tempdir().unwrap();
        let repo_dir = tmp.path().join("pdg_svc");
        fs::create_dir_all(&repo_dir).unwrap();
        fs::write(
            repo_dir.join("api.ts"),
            r#"
export function runApi(req, res) {
  const input = req.body;
  const safe = escapeHtml(input);
  if (input) {
    res.send(safe);
    return db.query(input);
  }
  return null;
}
"#,
        )
        .unwrap();

        let engine = VibeGraphEngine::new(EngineConfig {
            data_dir: tmp.path().join(".vg"),
            low_memory: false,
            max_threads: Some(1),
            ..Default::default()
        })
        .unwrap();
        let cfg = ServerConfig {
            host: "127.0.0.1".into(),
            port: 8585,
            data_dir: tmp.path().join(".vg"),
            static_dir: None,
            api_key: None,
            webhook_secret: None,
            ..Default::default()
        };
        let app = build_router(engine, &cfg);

        let (st, an) = json_request(
            &app,
            "POST",
            "/api/v1/analyze",
            Some(json!({
                "repo_id": "pdg_svc",
                "path": repo_dir.to_string_lossy(),
                "pdg": true
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "analyze: {an}");
        assert_eq!(an["pdg_enabled"], true);

        let (st, ov) = json_request(&app, "GET", "/api/v1/pdg?repo_id=pdg_svc", None).await;
        assert_eq!(st, StatusCode::OK, "pdg overview: {ov}");
        assert_eq!(ov["enabled"], true);
        assert!(ov["stats"]["functions_analyzed"].as_u64().unwrap_or(0) >= 1);

        let (st, qrep) = json_request(
            &app,
            "POST",
            "/api/v1/pdg/query",
            Some(json!({ "repo_id": "pdg_svc", "symbol": "runApi", "mode": "all" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "pdg query all: {qrep}");
        assert!(!qrep["flows"].as_array().unwrap().is_empty());
        assert!(!qrep["controls"].as_array().unwrap().is_empty());
        assert!(!qrep["blocks"].as_array().unwrap().is_empty());

        let (st, pimp) = json_request(
            &app,
            "POST",
            "/api/v1/pdg/impact",
            Some(json!({ "repo_id": "pdg_svc", "file_path": "api.ts", "depth": 2 })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "pdg/impact file_path alias: {pimp}");
        assert!(pimp["affected_statement_count"].as_u64().unwrap_or(0) >= 1);

        let (st, imp) = json_request(
            &app,
            "POST",
            "/api/v1/impact",
            Some(json!({ "repo_id": "pdg_svc", "target": "runApi", "mode": "pdg", "line": 3 })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "pdg impact: {imp}");
        assert_eq!(imp["mode"], "pdg");
        assert!(imp["affected_statement_count"].as_u64().unwrap_or(0) >= 1);

        let (st, taint) = json_request(
            &app,
            "GET",
            "/api/v1/taint?repo_id=pdg_svc",
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK, "taint: {taint}");
        assert!(taint["total_findings"].as_u64().unwrap_or(0) >= 1);
    }

    #[tokio::test]
    async fn test_rest_architecture_tasks_and_29_mcp_tools() {
        let tmp = tempdir().unwrap();
        let repo_dir = tmp.path().join("arch_app");
        fs::create_dir_all(repo_dir.join("src")).unwrap();
        fs::write(
            repo_dir.join("src/OrderController.ts"),
            r#"
export function chargeOrder(id: string) { return id; }
app.post('/api/orders/charge', (req, res) => chargeOrder(req.body.id));
"#,
        )
        .unwrap();

        let engine = VibeGraphEngine::new(EngineConfig {
            data_dir: tmp.path().join(".vg"),
            low_memory: false,
            max_threads: Some(1),
            ..Default::default()
        })
        .unwrap();
        engine
            .analyze(Some("arch_app"), &repo_dir, false)
            .unwrap();

        let cfg = ServerConfig {
            host: "127.0.0.1".into(),
            port: 0,
            data_dir: tmp.path().join(".vg"),
            static_dir: None,
            api_key: None,
            webhook_secret: None,
            ..Default::default()
        };
        let app = build_router(engine, &cfg);

        // 1. GET /api/v1/architecture (supports repo_id and projectId)
        let (st, arch) = json_request(&app, "GET", "/api/v1/architecture?repo_id=arch_app", None).await;
        assert_eq!(st, StatusCode::OK, "arch: {arch}");
        assert_eq!(arch["repo_id"], "arch_app");
        assert!(arch["umlUseCase"]["mermaidSyntax"]
            .as_str()
            .unwrap()
            .contains("flowchart LR"));
        assert!(!arch["umlUseCase"]["useCases"].as_array().unwrap().is_empty());

        let (st2, arch2) =
            json_request(&app, "GET", "/api/v1/architecture?projectId=arch_app", None).await;
        assert_eq!(st2, StatusCode::OK);
        assert_eq!(arch2["projectId"], "arch_app");

        // 2. GET /api/v1/tasks (initially empty)
        let (st, t_init) = json_request(&app, "GET", "/api/v1/tasks", None).await;
        assert_eq!(st, StatusCode::OK, "tasks init: {t_init}");
        assert_eq!(t_init["total"], 0);

        // 3. POST /api/v1/tasks register, link, cycle reject, fail (retry + escalate), rescue, complete, merge_success
        let (st, _) = json_request(
            &app,
            "POST",
            "/api/v1/tasks",
            Some(json!({ "action": "register", "task_id": "be-1", "title": "Port Tools", "ownerAgent": "be", "maxRetries": 1 })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let (st, _) = json_request(
            &app,
            "POST",
            "/api/v1/tasks",
            Some(json!({ "action": "register", "taskId": "fe-1", "title": "Wire UI", "ownerAgent": "fe", "maxRetries": 0 })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let (st, _) = json_request(
            &app,
            "POST",
            "/api/v1/tasks",
            Some(json!({ "action": "link", "upstreamTaskId": "be-1", "downstreamTaskId": "fe-1" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        // Cycle rejected with 400
        let (st, cyc) = json_request(
            &app,
            "POST",
            "/api/v1/tasks",
            Some(json!({ "action": "link", "upstream_task_id": "fe-1", "downstream_task_id": "be-1" })),
        )
        .await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "cycle resp: {cyc}");

        // Fail be-1 -> retry replacement `be-1:retry:1`
        let (st, f1) = json_request(
            &app,
            "POST",
            "/api/v1/tasks",
            Some(json!({ "action": "fail", "task_id": "be-1", "reason": "flake" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "fail1: {f1}");
        assert_eq!(f1["task"]["id"], "be-1:retry:1");

        // Fail replacement -> escalated + fe-1 blocked upstream
        let (st, f2) = json_request(
            &app,
            "POST",
            "/api/v1/tasks",
            Some(json!({ "action": "fail", "task_id": "be-1:retry:1", "reason": "hard error" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "fail2: {f2}");
        assert_eq!(f2["task"]["status"], "BLOCKED_ESCALATED");

        let (st, fe_blocked) =
            json_request(&app, "GET", "/api/v1/tasks?task_id=fe-1", None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(fe_blocked["task"]["status"], "BLOCKED_UPSTREAM_ESCALATION");

        // Rescue -> fe-1 unblocks to PENDING
        let (st, rescued) = json_request(
            &app,
            "POST",
            "/api/v1/tasks",
            Some(json!({ "action": "rescue", "task_id": "be-1:retry:1" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "rescue: {rescued}");
        assert_eq!(rescued["summary"]["pending"], 1);
        assert_eq!(rescued["summary"]["completed"], 1);

        // Put fe-1 into BLOCKED_ON_MERGE and run merge_success
        let (st, _) = json_request(
            &app,
            "POST",
            "/api/v1/tasks",
            Some(json!({ "action": "set_status", "task_id": "fe-1", "status": "BLOCKED_ON_MERGE" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let (st, merged) = json_request(
            &app,
            "POST",
            "/api/v1/tasks",
            Some(json!({ "action": "merge_success", "task_id": "fe-1" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "merge_success: {merged}");
        assert_eq!(merged["task"]["status"], "COMPLETED");

        // Missing task query -> 404
        let (st, _) = json_request(&app, "GET", "/api/v1/tasks?task_id=nope", None).await;
        assert_eq!(st, StatusCode::NOT_FOUND);

        // 4. Verify `/mcp` tools/list exposes all 29 first-class tools and tools/call routes legacy tools
        let (st, list_resp) = json_request(
            &app,
            "POST",
            "/mcp",
            Some(json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {} })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(list_resp["result"]["tools"].as_array().unwrap().len(), 29);

        let (st, arch_mcp) = json_request(
            &app,
            "POST",
            "/mcp",
            Some(json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": "get_project_architecture", "arguments": { "projectId": "arch_app" } }
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(arch_mcp["result"]["isError"], false);
        assert!(arch_mcp["result"]["structuredContent"]["umlUseCase"]["mermaidSyntax"].is_string());
    }

    #[tokio::test]
    async fn test_phase2_ui_endpoints_source_security_compression_and_sse_auth() {
        let tmp = tempdir().expect("tempdir");
        let repo_dir = tmp.path().join("shop_api");
        let data_dir = tmp.path().join(".vibegraph");
        fs::create_dir_all(repo_dir.join("src/main/java/com/shop")).unwrap();
        fs::create_dir_all(repo_dir.join("src/test/java/com/shop")).unwrap();

        fs::write(repo_dir.join(".env"), "DB_PASSWORD=super_secret_env_value\n").unwrap();
        fs::write(
            repo_dir.join("src/main/java/com/shop/OrderController.java"),
            r#"package com.shop;

@RestController
@RequestMapping("/api/v1/orders")
@RequiredArgsConstructor
public class OrderController {
    private final OrderService orderService;
    private static final String API_KEY = "sk-1234567890abcdefghijklmnop";
    // db_password=unquoted_super_secret_999
    /* -----BEGIN RSA PRIVATE KEY-----
       MIIEpAIBAAKCAQEAtokenpayloadline
       -----END RSA PRIVATE KEY----- */

    @GetMapping("/{id}")
    public String getOrder(String id) {
        return orderService.loadOrder(id);
    }
}
"#,
        )
        .unwrap();
        fs::write(
            repo_dir.join("src/main/java/com/shop/OrderService.java"),
            r#"package com.shop;

@Service
public class OrderService {
    public String loadOrder(String id) {
        return "order:" + id;
    }
}
"#,
        )
        .unwrap();
        fs::write(
            repo_dir.join("src/test/java/com/shop/OrderServiceTest.java"),
            r#"package com.shop;

public class OrderServiceTest {
    public void testLoadOrder() {
        new OrderService().loadOrder("1");
    }
}
"#,
        )
        .unwrap();

        let engine = VibeGraphEngine::new(EngineConfig {
            data_dir: data_dir.clone(),
            low_memory: true,
            max_threads: Some(2),
            ..Default::default()
        })
        .unwrap();

        let cfg = ServerConfig {
            host: "127.0.0.1".into(),
            port: 0,
            data_dir: data_dir.clone(),
            static_dir: None,
            api_key: None,
            webhook_secret: None,
            ..Default::default()
        };
        let app = build_router(engine.clone(), &cfg);

        // 1. Analyze + Repo lifecycle (GET /repos, GET /repos/{id}, POST /repos/{id}/analyze)
        let (st, _) = json_request(
            &app,
            "POST",
            "/api/v1/analyze",
            Some(json!({ "repo_id": "shop_api", "path": repo_dir.to_string_lossy() })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let (st, info) = json_request(&app, "GET", "/api/v1/repos/shop_api", None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(info["status"], "ready");
        assert!(info["files"].as_u64().unwrap() >= 3);
        assert!(info["files_count"].as_u64().unwrap() >= 3);
        assert!(info["storage_bytes"].as_u64().unwrap() > 0);

        let (st, rean) =
            json_request(&app, "POST", "/api/v1/repos/shop_api/analyze", Some(json!({ "incremental": true }))).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(rean["repo_id"], "shop_api");

        // 2. Graph with max_nodes=0 (uncapped), compact=true, node_stats/edge_stats, and gzip compression
        let (st, gr) = json_request(
            &app,
            "GET",
            "/api/v1/graph?repo_id=shop_api&max_nodes=0&compact=true&include_files=false",
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(gr["truncated"], false);
        assert!(gr["node_stats"].is_object());
        assert!(gr["edge_stats"].is_object());
        let g_nodes = gr["nodes"].as_array().unwrap();
        assert!(!g_nodes.is_empty());
        assert!(g_nodes.iter().all(|n| n["kind"] != "file" && n.get("signature").is_none()));
        assert!(gr["edges"].as_array().unwrap().iter().all(|e| e["id"].is_string()));

        let gzip_req = Request::builder()
            .method("GET")
            .uri("/api/v1/graph?repo_id=shop_api&max_nodes=0")
            .header("accept-encoding", "gzip")
            .body(Body::empty())
            .unwrap();
        let gzip_resp = app.clone().oneshot(gzip_req).await.unwrap();
        assert_eq!(gzip_resp.status(), StatusCode::OK);
        assert_eq!(
            gzip_resp
                .headers()
                .get("content-encoding")
                .and_then(|v| v.to_str().ok()),
            Some("gzip")
        );

        // 3. Explorer tree endpoint
        let (st, exp) = json_request(&app, "GET", "/api/v1/explorer?repo_id=shop_api", None).await;
        assert_eq!(st, StatusCode::OK);
        assert!(exp["total_files"].as_u64().unwrap() >= 3);
        assert!(!exp["tree"].as_array().unwrap().is_empty());
        assert!(exp["node_counts_by_kind"].is_object());

        // 4. Flows endpoint
        let (st, fl) = json_request(
            &app,
            "GET",
            "/api/v1/flows?repo_id=shop_api&q=orders&entry_kind=http_route",
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let flows = fl["flows"].as_array().unwrap();
        assert!(!flows.is_empty(), "expected /api/v1/orders flow: {fl}");
        assert_eq!(flows[0]["http_method"], "GET");
        assert_eq!(flows[0]["route_path"], "/api/v1/orders/{id}");
        assert!(!flows[0]["edge_ids"].as_array().unwrap().is_empty());

        // 5. Neighbors endpoint (query + path param)
        let (st, nbrs) =
            json_request(&app, "GET", "/api/v1/neighbors?repo_id=shop_api&node_id=loadOrder&hops=2", None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(nbrs["node"]["name"], "loadOrder");
        assert!(!nbrs["incoming"].as_array().unwrap().is_empty());

        let (st, nbrs2) = json_request(&app, "GET", "/api/v1/neighbors/loadOrder?repo_id=shop_api", None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(nbrs2["node"]["name"], "loadOrder");

        // 6. Source endpoint: clean un-numbered lines, full secret & PEM redaction, .env + traversal 403
        let (st, src) = json_request(
            &app,
            "GET",
            "/api/v1/source?repo_id=shop_api&path=src/main/java/com/shop/OrderController.java&start_line=1&end_line=25",
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK, "source resp: {src}");
        let content = src["content"].as_str().unwrap();
        assert!(!content.contains("   1 | "), "source content must NOT have line-number prefixes");
        assert!(!content.contains("sk-1234567890"));
        assert!(!content.contains("unquoted_super_secret_999"));
        assert!(!content.contains("MIIEpAIBAAKCAQEAtokenpayloadline"));
        assert_eq!(src["redacted"], true);

        let (st_env, _) = json_request(&app, "GET", "/api/v1/source?repo_id=shop_api&path=.env", None).await;
        assert_eq!(st_env, StatusCode::FORBIDDEN);

        let (st_trav, _) = json_request(&app, "GET", "/api/v1/source?repo_id=shop_api&path=../outside.txt", None).await;
        assert_eq!(st_trav, StatusCode::FORBIDDEN);

        // 7. Query include_source works in low_memory mode
        let (st, q_res) = json_request(
            &app,
            "GET",
            "/api/v1/query?repo_id=shop_api&query=loadOrder&include_source=true",
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert!(q_res["hits"][0]["source_snippet"].is_string());

        // 8. Impact with include_tests=false recalculates blast radius & returns affected_edges
        let (st, imp_all) = json_request(
            &app,
            "POST",
            "/api/v1/impact",
            Some(json!({ "repo_id": "shop_api", "target": "loadOrder", "include_tests": true })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert!(!imp_all["affected_edges"].as_array().unwrap().is_empty());

        let (st, imp_notest) = json_request(
            &app,
            "POST",
            "/api/v1/impact",
            Some(json!({
                "repo_id": "shop_api",
                "target": "loadOrder",
                "file_path": "src/main/java/com/shop/OrderService.java",
                "include_tests": false
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert!(
            imp_notest["blast_radius_count"].as_u64().unwrap()
                < imp_all["blast_radius_count"].as_u64().unwrap(),
            "include_tests=false should exclude OrderServiceTest"
        );
        assert!(
            !imp_notest["affected_files"]
                .as_array()
                .unwrap()
                .iter()
                .any(|f| f.as_str().unwrap_or("").contains("Test")),
            "affected_files must be recomputed without test files"
        );

        // 9. UML Use Case endpoint (detailed & grouped modes with PlantUML + views)
        let (st, uml_det) = json_request(
            &app,
            "GET",
            "/api/v1/diagrams/usecase?repo_id=shop_api&mode=detailed",
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert!(uml_det["plantUmlSyntax"].as_str().unwrap().contains("@startuml"));
        assert!(!uml_det["views"].as_array().unwrap().is_empty());

        let (st, uml_grp) = json_request(
            &app,
            "GET",
            "/api/v1/diagrams/usecase?repo_id=shop_api&mode=grouped",
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(uml_grp["mode"], "grouped");
        assert!(uml_grp["useCases"][0]["level"] == "summary");

        // 10. MCP search_source redacts secrets in lineText
        let (st, search_mcp) = json_request(
            &app,
            "POST",
            "/mcp",
            Some(json!({
                "jsonrpc": "2.0",
                "id": 99,
                "method": "tools/call",
                "params": { "name": "search_source", "arguments": { "projectId": "shop_api", "query": "API_KEY" } }
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let match_str = serde_json::to_string(&search_mcp["result"]["structuredContent"]).unwrap();
        assert!(!match_str.contains("sk-1234567890"));

        // 11. Delete repo removes it from memory and disk
        let (st, del) = json_request(&app, "DELETE", "/api/v1/repos/shop_api", None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(del["deleted"], true);
        let (st_gone, _) = json_request(&app, "GET", "/api/v1/repos/shop_api", None).await;
        assert_eq!(st_gone, StatusCode::NOT_FOUND);

        // 12. API key middleware allows `?api_key=` ONLY on `/api/v1/events/stream`
        let auth_cfg = ServerConfig {
            host: "127.0.0.1".into(),
            port: 0,
            data_dir,
            static_dir: None,
            api_key: Some("secret-sse-key".into()),
            webhook_secret: None,
            ..Default::default()
        };
        let auth_app = build_router(engine, &auth_cfg);
        let (st_rest_q, _) =
            json_request(&auth_app, "GET", "/api/v1/repos?api_key=secret-sse-key", None).await;
        assert_eq!(st_rest_q, StatusCode::UNAUTHORIZED);

        let sse_req = Request::builder()
            .method("GET")
            .uri("/api/v1/events/stream?api_key=secret-sse-key")
            .body(Body::empty())
            .unwrap();
        let sse_resp = auth_app.clone().oneshot(sse_req).await.unwrap();
        assert_eq!(sse_resp.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn test_graphrag_embed_hooks_b1_to_b5() {
        let tmp = tempdir().expect("tempdir");
        let repo_dir = tmp.path().join("embed_repo");
        let data_dir = tmp.path().join(".vibegraph");
        let static_dir = tmp.path().join("web_dist");
        fs::create_dir_all(repo_dir.join("src")).unwrap();
        fs::create_dir_all(static_dir.join("assets")).unwrap();

        fs::write(static_dir.join("index.html"), "<!doctype html><html><body>OK</body></html>").unwrap();
        fs::write(static_dir.join("assets/app-abc123.js"), "console.log('vibegraph');").unwrap();
        fs::write(
            repo_dir.join("src/math.py"),
            "def add_nums(a, b):\n    return a + b\n",
        )
        .unwrap();
        fs::write(
            repo_dir.join("src/extra.py"),
            "def obsolete_fn():\n    return 0\n",
        )
        .unwrap();

        // B4: Core MCP profile exposes 7 canonical tools in `tools/list`, while legacy tools remain callable in `tools/call`
        let engine = VibeGraphEngine::new(EngineConfig {
            data_dir: data_dir.clone(),
            low_memory: true,
            max_threads: Some(2),
            mcp_profile: vg_mcp::McpProfile::Core,
            ..Default::default()
        })
        .unwrap();
        engine.analyze(Some("embed_repo"), &repo_dir, false).unwrap();

        let cfg = ServerConfig {
            host: "127.0.0.1".into(),
            port: 0,
            data_dir: data_dir.clone(),
            static_dir: Some(static_dir),
            api_key: None,
            webhook_secret: None,
            base_path: Some("/vibegraph".into()),
            frame_ancestors: Some("'self' http://127.0.0.1:* http://localhost:5174".into()),
            cors_origins: Some(vec!["http://localhost:5174".into()]),
            port_file: None,
            idle_shutdown_secs: None,
        };
        let app = build_router(engine.clone(), &cfg);

        // B1 + B2: Base-path nesting, security headers, CSP frame-ancestors, no X-Frame-Options, immutable asset caching
        let health_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/vibegraph/api/v1/health")
                    .header("origin", "http://localhost:5174")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(health_resp.status(), StatusCode::OK);
        assert_eq!(
            health_resp
                .headers()
                .get("x-content-type-options")
                .and_then(|v| v.to_str().ok()),
            Some("nosniff")
        );
        assert!(health_resp.headers().get("x-frame-options").is_none());
        assert!(health_resp
            .headers()
            .get("content-security-policy")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .contains("frame-ancestors 'self' http://127.0.0.1:* http://localhost:5174"));
        assert_eq!(
            health_resp
                .headers()
                .get("access-control-allow-origin")
                .and_then(|v| v.to_str().ok()),
            Some("http://localhost:5174")
        );
        // B2: DEFAULT_FRAME_ANCESTORS must be valid CSP3 (no bracketed IPv6)
        assert!(!DEFAULT_FRAME_ANCESTORS.contains("[::1]"));
        assert!(DEFAULT_FRAME_ANCESTORS.contains("http://127.0.0.1:*"));
        assert!(DEFAULT_FRAME_ANCESTORS.contains("http://localhost:*"));

        // B1: Bare `/vibegraph?embed=1` permanently redirects to `/vibegraph/?embed=1`
        let bare_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/vibegraph?embed=1&theme=dark")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bare_resp.status(), StatusCode::PERMANENT_REDIRECT);
        assert_eq!(
            bare_resp
                .headers()
                .get("location")
                .and_then(|v| v.to_str().ok()),
            Some("/vibegraph/?embed=1&theme=dark")
        );

        // B1: Nested root `/vibegraph/` serves `index.html` with 200 OK + `Cache-Control: no-cache`
        let root_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/vibegraph/")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(root_resp.status(), StatusCode::OK);
        assert_eq!(
            root_resp
                .headers()
                .get("cache-control")
                .and_then(|v| v.to_str().ok()),
            Some("no-cache")
        );
        let root_bytes = axum::body::to_bytes(root_resp.into_body(), 1024 * 64)
            .await
            .unwrap();
        assert!(String::from_utf8_lossy(&root_bytes).contains("<body>OK</body>"));

        let asset_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/vibegraph/assets/app-abc123.js")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(asset_resp.status(), StatusCode::OK);
        assert_eq!(
            asset_resp
                .headers()
                .get("cache-control")
                .and_then(|v| v.to_str().ok()),
            Some("public, max-age=31536000, immutable")
        );

        // B4: MCP Core profile lists 7 canonical tools, yet legacy `list_projects` still runs
        let (st, list_core) = json_request(
            &app,
            "POST",
            "/vibegraph/mcp",
            Some(json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {} })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(list_core["result"]["tools"].as_array().unwrap().len(), 7);

        let (st, legacy_call) = json_request(
            &app,
            "POST",
            "/vibegraph/mcp",
            Some(json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": "list_projects", "arguments": {} }
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(legacy_call["result"]["isError"], false);

        // B5: Push sync-files incrementally updates modified file + removes deleted file
        let mut sse_rx = engine.subscribe_events();
        fs::write(
            repo_dir.join("src/math.py"),
            "def add_nums(a, b):\n    return a + b\ndef mul_nums(a, b):\n    return a * b\n",
        )
        .unwrap();
        fs::remove_file(repo_dir.join("src/extra.py")).unwrap();

        let (st, sync_res) = json_request(
            &app,
            "POST",
            "/vibegraph/api/v1/repos/embed_repo/sync-files",
            Some(json!({ "paths": ["src/math.py", "src/extra.py"] })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "sync-files: {sync_res}");
        assert_eq!(sync_res["files_updated"], 1);
        assert_eq!(sync_res["files_removed"], 1);
        let ev = sse_rx.try_recv().expect("expected SSE index_completed event");
        assert_eq!(ev.event_type, "index_completed");

        let (st, ctx_mul) = json_request(
            &app,
            "GET",
            "/vibegraph/api/v1/context?repo_id=embed_repo&symbol=mul_nums",
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(ctx_mul["symbol"]["name"], "mul_nums");

        // B3: Ephemeral `--port 0` + atomic `--port-file` + `--idle-shutdown-secs`
        let port_file = tmp.path().join("runtime/bridge.json");
        let srv_cfg = ServerConfig {
            host: "127.0.0.1".into(),
            port: 0,
            data_dir,
            static_dir: None,
            api_key: None,
            webhook_secret: None,
            base_path: Some("/vibegraph".into()),
            frame_ancestors: Some(DEFAULT_FRAME_ANCESTORS.into()),
            cors_origins: None,
            port_file: Some(port_file.clone()),
            idle_shutdown_secs: Some(1),
        };
        let handle = tokio::spawn(run_server(engine, srv_cfg));

        // Wait up to 3s for atomic port_file to appear
        let mut discovered_port = 0u16;
        for _ in 0..30 {
            if let Ok(raw) = fs::read_to_string(&port_file) {
                if let Ok(v) = serde_json::from_str::<Value>(&raw) {
                    discovered_port = v["port"].as_u64().unwrap_or(0) as u16;
                    assert_eq!(v["base_path"], "/vibegraph");
                    if discovered_port > 0 {
                        break;
                    }
                }
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert!(discovered_port > 0, "expected ephemeral port written to port_file");

        // Server should cleanly auto-shutdown on idle timeout and clean up `port_file`
        let res = tokio::time::timeout(Duration::from_secs(5), handle)
            .await
            .expect("server should exit cleanly after idle timeout");
        assert!(res.unwrap().is_ok());
        assert!(!port_file.exists(), "port_file should be cleaned up on graceful shutdown");
    }

    #[tokio::test]
    async fn test_phase4_packed_wire_etag_and_compression() {
        let tmp = tempdir().unwrap();
        let repo_dir = tmp.path().join("packed_app");
        let data_dir = tmp.path().join(".vibegraph");
        fs::create_dir_all(repo_dir.join("src/main/java/com/acme")).unwrap();
        fs::write(
            repo_dir.join("src/main/java/com/acme/OrderController.java"),
            r#"package com.acme;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/orders")
public class OrderController {
    private final OrderService service;

    @GetMapping("/list")
    public String listOrders() {
        return service.fetchOrders();
    }
}
"#,
        )
        .unwrap();
        fs::write(
            repo_dir.join("src/main/java/com/acme/OrderService.java"),
            r#"package com.acme;
import org.springframework.stereotype.Service;

@Service
public class OrderService {
    public String fetchOrders() {
        return "ok";
    }
}
"#,
        )
        .unwrap();

        let engine = VibeGraphEngine::new(EngineConfig {
            data_dir: data_dir.clone(),
            low_memory: false,
            max_threads: Some(2),
            ..Default::default()
        })
        .unwrap();
        engine
            .analyze(Some("packed_app"), &repo_dir, false)
            .unwrap();

        let app = build_router(
            engine.clone(),
            &ServerConfig {
                data_dir,
                static_dir: None,
                ..Default::default()
            },
        );

        // 1. Standard compact graph: verify 18-byte `e_<16hex>` edge IDs + ETag + 304
        let std_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/graph?repo_id=packed_app&compact=true")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(std_resp.status(), StatusCode::OK);
        let std_etag = std_resp
            .headers()
            .get("etag")
            .and_then(|v| v.to_str().ok())
            .expect("expected ETag header on /api/v1/graph")
            .to_string();
        assert!(std_etag.starts_with("W/\"vg-"));
        let std_bytes = axum::body::to_bytes(std_resp.into_body(), 10 * 1024 * 1024)
            .await
            .unwrap();
        let std_json: Value = serde_json::from_slice(&std_bytes).unwrap();
        let std_edges = std_json["edges"].as_array().unwrap();
        assert!(!std_edges.is_empty());
        let std_edge_ids: std::collections::HashSet<&str> = std_edges
            .iter()
            .map(|e| e["id"].as_str().unwrap())
            .collect();
        for eid in &std_edge_ids {
            assert_eq!(eid.len(), 18, "expected 18-byte compact edge id, got {eid}");
            assert!(eid.starts_with("e_"));
        }
        // Every execution flow edge_id must match an edge in the graph
        for proc_flow in std_json["processes"].as_array().unwrap() {
            for feid in proc_flow["edge_ids"].as_array().unwrap() {
                let s = feid.as_str().unwrap();
                assert!(
                    std_edge_ids.contains(s),
                    "flow edge_id {s} missing from graph edges"
                );
            }
        }

        // Repeat with If-None-Match -> 304 Not Modified
        let not_mod = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/graph?repo_id=packed_app&compact=true")
                    .header("if-none-match", &std_etag)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(not_mod.status(), StatusCode::NOT_MODIFIED);

        // 2. Packed format (`format=packed&include_processes=false`)
        let pk_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/graph?repo_id=packed_app&compact=true&format=packed&include_processes=false")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(pk_resp.status(), StatusCode::OK);
        let pk_etag = pk_resp
            .headers()
            .get("etag")
            .and_then(|v| v.to_str().ok())
            .unwrap()
            .to_string();
        assert_ne!(pk_etag, std_etag);
        let pk_bytes = axum::body::to_bytes(pk_resp.into_body(), 10 * 1024 * 1024)
            .await
            .unwrap();
        assert!(
            pk_bytes.len() < std_bytes.len(),
            "packed bytes ({}) must be smaller than standard bytes ({})",
            pk_bytes.len(),
            std_bytes.len()
        );
        let pk_json: Value = serde_json::from_slice(&pk_bytes).unwrap();
        assert_eq!(pk_json["format"], "packed");
        assert_eq!(pk_json["processes"].as_array().unwrap().len(), 0);
        for c in pk_json["clusters"].as_array().unwrap() {
            assert_eq!(
                c["member_ids"].as_array().map(Vec::len),
                Some(0),
                "packed clusters must keep empty member_ids array"
            );
        }

        // Verify packed tuples reconstruct exact standard edges 1-for-1
        let pk_nodes = pk_json["nodes"].as_array().unwrap();
        let pk_kinds = pk_json["edge_kinds"].as_array().unwrap();
        let pk_edges = pk_json["edges_packed"].as_array().unwrap();
        assert_eq!(pk_edges.len(), std_edges.len());
        for (i, tup) in pk_edges.iter().enumerate() {
            let arr = tup.as_array().unwrap();
            assert_eq!(arr.len(), 6);
            let src_idx = arr[0].as_u64().unwrap() as usize;
            let dst_idx = arr[1].as_u64().unwrap() as usize;
            let kind_idx = arr[2].as_u64().unwrap() as usize;
            let conf_pct = arr[3].as_u64().unwrap();
            let eid = arr[5].as_str().unwrap();
            assert!(conf_pct <= 100);
            assert_eq!(pk_nodes[src_idx]["id"], std_edges[i]["source_id"]);
            assert_eq!(pk_nodes[dst_idx]["id"], std_edges[i]["target_id"]);
            assert_eq!(pk_kinds[kind_idx], std_edges[i]["kind"]);
            assert_eq!(eid, std_edges[i]["id"].as_str().unwrap());
        }

        // 3. ETag invalidates immediately after `POST /api/v1/repos/{id}/sync-files`
        fs::write(
            repo_dir.join("src/main/java/com/acme/OrderService.java"),
            r#"package com.acme;
import org.springframework.stereotype.Service;

@Service
public class OrderService {
    public String fetchOrders() {
        return "ok";
    }
    public String cancelOrder() {
        return "cancelled";
    }
}
"#,
        )
        .unwrap();
        let (st, _) = json_request(
            &app,
            "POST",
            "/api/v1/repos/packed_app/sync-files",
            Some(json!({ "paths": ["src/main/java/com/acme/OrderService.java"] })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let after_sync = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/graph?repo_id=packed_app&compact=true&format=packed&include_processes=false")
                    .header("if-none-match", &pk_etag)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            after_sync.status(),
            StatusCode::OK,
            "stale ETag must not return 304 after sync-files"
        );
        let new_etag = after_sync
            .headers()
            .get("etag")
            .and_then(|v| v.to_str().ok())
            .unwrap()
            .to_string();
        assert_ne!(new_etag, pk_etag);

        // 4. Brotli compression works cleanly at fast Precise(4) level
        let br_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/graph?repo_id=packed_app&compact=true&format=packed&include_processes=false")
                    .header("accept-encoding", "br")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(br_resp.status(), StatusCode::OK);
        assert_eq!(
            br_resp
                .headers()
                .get("content-encoding")
                .and_then(|v| v.to_str().ok()),
            Some("br")
        );

        // 5. Singular/plural grammar check on single-endpoint usecase diagram
        let (st, uc) = json_request(
            &app,
            "GET",
            "/api/v1/diagrams/usecase?repo_id=packed_app&mode=summary",
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let uc_str = serde_json::to_string(&uc).unwrap();
        assert!(
            !uc_str.contains("1 endpoints"),
            "singular grammar bug found: {uc_str}"
        );
        assert!(
            uc_str.contains("1 endpoint"),
            "expected '1 endpoint' in usecase diagram: {uc_str}"
        );

        // 6. Cached read endpoints return ETag, 304 Not Modified, and pre-compressed gzip
        for ep in [
            "/api/v1/explorer?repo_id=packed_app",
            "/api/v1/flows?repo_id=packed_app",
            "/api/v1/architecture?repo_id=packed_app",
            "/api/v1/diagrams/usecase?repo_id=packed_app",
            "/api/v1/repos",
        ] {
            let r1 = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(ep)
                        .header("accept-encoding", "gzip, br")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r1.status(), StatusCode::OK, "expected 200 for {ep}");
            let etag = r1
                .headers()
                .get("etag")
                .and_then(|v| v.to_str().ok())
                .expect("cached endpoint must emit ETag")
                .to_string();
            let r304 = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(ep)
                        .header("if-none-match", &etag)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                r304.status(),
                StatusCode::NOT_MODIFIED,
                "expected 304 Not Modified for {ep}"
            );
        }
    }
}
