use crate::dto::*;
use crate::webhooks::{
    canonical_event_name, extract_git_webhook_facts, verify_hmac_sha256_header, WebhookRegistry,
};
use axum::body::Bytes;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::header::{
    ACCEPT_ENCODING, CACHE_CONTROL, CONTENT_ENCODING, CONTENT_TYPE, ETAG, IF_NONE_MATCH, VARY,
};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::Json;
use flate2::write::GzEncoder;
use flate2::Compression;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::convert::Infallible;
use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use std::time::Duration;
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::StreamExt;
use vg_core::pdg::PdgQueryMode;
use vg_core::{
    GraphFilterOptions, ImpactDirection, ImpactProfile, LanguageId, RelationKind, RiskLevel,
    SymbolKind,
};
use vg_index::SearchMode;
use vg_mcp::{
    current_process_rss_bytes, execute_task_dag_action, legacy_suite, parse_sink_kind,
    summarize_tasks, VibeGraphEngine,
};

const MAX_RESPONSE_CACHE_ENTRIES: usize = 64;
const PRECOMPRESS_MIN_BYTES: usize = 1024;

#[derive(Clone)]
struct CachedJsonEntry {
    etag: String,
    etag_header: HeaderValue,
    body: Bytes,
    gzip_body: Option<Bytes>,
}

/// Version-stamped, zero-copy `Bytes` JSON + pre-compressed gzip response & ETag cache,
/// invalidated automatically whenever `engine.graph_version()` advances (analyze / sync / delete).
#[derive(Default)]
pub struct ResponseByteCache {
    version: u64,
    entries: HashMap<String, CachedJsonEntry>,
}

impl ResponseByteCache {
    pub fn new() -> Self {
        Self::default()
    }
}

#[derive(Clone)]
pub struct AppState {
    pub engine: Arc<VibeGraphEngine>,
    pub webhooks: WebhookRegistry,
    pub webhook_secret: Option<String>,
    pub sse_seq: Arc<AtomicU64>,
    pub response_cache: Arc<RwLock<ResponseByteCache>>,
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

fn precompress_gzip(raw: &[u8]) -> Option<Bytes> {
    if raw.len() < PRECOMPRESS_MIN_BYTES {
        return None;
    }
    let mut enc = GzEncoder::new(Vec::with_capacity(raw.len() / 4), Compression::fast());
    enc.write_all(raw).ok()?;
    let compressed = enc.finish().ok()?;
    if compressed.len() < raw.len() {
        Some(Bytes::from(compressed))
    } else {
        None
    }
}

fn client_accepts_gzip(headers: &HeaderMap) -> bool {
    headers
        .get(ACCEPT_ENCODING)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|enc| {
            enc.split(',').any(|part| {
                let mut iter = part.trim().split(';');
                let token = iter.next().unwrap_or("").trim();
                if !token.eq_ignore_ascii_case("gzip") {
                    return false;
                }
                !iter.any(|p| p.trim().eq_ignore_ascii_case("q=0"))
            })
        })
}

fn serve_cached_entry(headers: &HeaderMap, entry: &CachedJsonEntry) -> Response {
    let cache_val = HeaderValue::from_static("no-cache");
    if etag_matches_if_none_match(headers, &entry.etag) {
        return (
            StatusCode::NOT_MODIFIED,
            [
                (ETAG, entry.etag_header.clone()),
                (CACHE_CONTROL, cache_val),
                (VARY, HeaderValue::from_static("accept-encoding")),
            ],
        )
            .into_response();
    }
    if let Some(ref gz) = entry.gzip_body {
        if client_accepts_gzip(headers) {
            return (
                StatusCode::OK,
                [
                    (CONTENT_TYPE, HeaderValue::from_static("application/json")),
                    (CONTENT_ENCODING, HeaderValue::from_static("gzip")),
                    (VARY, HeaderValue::from_static("accept-encoding")),
                    (ETAG, entry.etag_header.clone()),
                    (CACHE_CONTROL, cache_val),
                ],
                gz.clone(),
            )
                .into_response();
        }
    }
    (
        StatusCode::OK,
        [
            (CONTENT_TYPE, HeaderValue::from_static("application/json")),
            (VARY, HeaderValue::from_static("accept-encoding")),
            (ETAG, entry.etag_header.clone()),
            (CACHE_CONTROL, cache_val),
        ],
        entry.body.clone(),
    )
        .into_response()
}

fn get_or_build_cached_json<T, F>(
    state: &AppState,
    headers: &HeaderMap,
    cache_key: String,
    err_code: &str,
    build: F,
) -> Response
where
    T: Serialize,
    F: FnOnce() -> anyhow::Result<T>,
{
    let ver = state.engine.graph_version();
    if let Ok(guard) = state.response_cache.read() {
        if guard.version == ver {
            if let Some(entry) = guard.entries.get(&cache_key) {
                return serve_cached_entry(headers, entry);
            }
        }
    }

    match build() {
        Ok(payload) => match serde_json::to_vec(&payload) {
            Ok(vec_bytes) => {
                let hash = fnv1a_64(&vec_bytes);
                let etag = format!("W/\"vg-v{ver}-{hash:016x}\"");
                let etag_header = HeaderValue::from_str(&etag)
                    .unwrap_or_else(|_| HeaderValue::from_static("W/\"vg-json\""));
                let gzip_body = precompress_gzip(&vec_bytes);
                let entry = CachedJsonEntry {
                    etag,
                    etag_header,
                    body: Bytes::from(vec_bytes),
                    gzip_body,
                };
                let resp = serve_cached_entry(headers, &entry);
                if let Ok(mut guard) = state.response_cache.write() {
                    if guard.version != ver {
                        guard.entries.clear();
                        guard.version = ver;
                    } else if guard.entries.len() >= MAX_RESPONSE_CACHE_ENTRIES {
                        guard.entries.clear();
                    }
                    guard.entries.insert(cache_key, entry);
                }
                resp
            }
            Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, err_code, e.to_string()),
        },
        Err(e) => err_resp(StatusCode::NOT_FOUND, err_code, e.to_string()),
    }
}

fn err_resp(status: StatusCode, code: &str, msg: impl Into<String>) -> Response {
    (
        status,
        Json(json!({
            "error": {
                "code": code,
                "message": msg.into()
            }
        })),
    )
        .into_response()
}

pub async fn health_handler(State(state): State<AppState>) -> Json<HealthResponse> {
    let repos = state.engine.repo_ids();
    let (total_nodes, total_edges, index_memory_bytes) = state.engine.total_graph_counts();
    let rss_bytes = current_process_rss_bytes();
    let rss_mb = (rss_bytes as f64 / (1024.0 * 1024.0) * 100.0).round() / 100.0;

    Json(HealthResponse {
        status: "ok".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        local_first: true,
        low_memory: state.engine.low_memory(),
        rss_bytes,
        rss_mb,
        indexed_repos: repos.len(),
        total_nodes,
        total_edges,
        index_memory_bytes,
        repos,
    })
}

pub async fn list_repos_handler(State(state): State<AppState>, headers: HeaderMap) -> Response {
    get_or_build_cached_json(
        &state,
        &headers,
        "repos".to_string(),
        "REPOS_ERROR",
        || {
            let repos = state.engine.list_repos();
            Ok(json!({
                "repos": repos,
                "total": repos.len()
            }))
        },
    )
}

pub async fn repo_get_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    match state.engine.get_repo(&id) {
        Ok(info) => (StatusCode::OK, Json(info)).into_response(),
        Err(e) => err_resp(StatusCode::NOT_FOUND, "REPO_NOT_FOUND", e.to_string()),
    }
}

pub async fn repo_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    match state.engine.delete_repo(&id) {
        Ok(true) => (
            StatusCode::OK,
            Json(json!({
                "deleted": true,
                "repo_id": id
            })),
        )
            .into_response(),
        Ok(false) => err_resp(
            StatusCode::NOT_FOUND,
            "REPO_NOT_FOUND",
            format!("repository '{}' not found", id),
        ),
        Err(e) => err_resp(
            StatusCode::INTERNAL_SERVER_ERROR,
            "DELETE_FAILED",
            e.to_string(),
        ),
    }
}

pub async fn repo_reanalyze_post_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    body: Option<Json<ReanalyzeRequest>>,
) -> Response {
    let req = body.map(|Json(r)| r).unwrap_or(ReanalyzeRequest {
        incremental: true,
        pdg: None,
    });
    let engine = state.engine.clone();
    let res = tokio::task::spawn_blocking(move || {
        engine.reanalyze_repo(&id, req.incremental, req.pdg)
    })
    .await;

    match res {
        Ok(Ok(summary)) => (StatusCode::OK, Json(summary)).into_response(),
        Ok(Err(e)) => {
            let msg = e.to_string();
            let status = if msg.contains("not indexed") {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::BAD_REQUEST
            };
            err_resp(status, "ANALYZE_FAILED", msg)
        }
        Err(e) => err_resp(
            StatusCode::INTERNAL_SERVER_ERROR,
            "TASK_JOIN_ERROR",
            e.to_string(),
        ),
    }
}

pub async fn repo_sync_files_post_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<SyncFilesRequest>,
) -> Response {
    let engine = state.engine.clone();
    let res = tokio::task::spawn_blocking(move || engine.sync_files(&id, &req.paths)).await;
    match res {
        Ok(Ok(summary)) => (StatusCode::OK, Json(summary)).into_response(),
        Ok(Err(e)) => {
            let msg = e.to_string();
            let status = if msg.contains("not indexed") {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::BAD_REQUEST
            };
            err_resp(status, "SYNC_FILES_FAILED", msg)
        }
        Err(e) => err_resp(
            StatusCode::INTERNAL_SERVER_ERROR,
            "TASK_JOIN_ERROR",
            e.to_string(),
        ),
    }
}

pub async fn analyze_post_handler(
    State(state): State<AppState>,
    Json(req): Json<AnalyzeRequest>,
) -> Response {
    if req.path.trim().is_empty() {
        return err_resp(
            StatusCode::BAD_REQUEST,
            "INVALID_ARGUMENT",
            "'path' (or 'repo_path') is required",
        );
    }

    let engine = state.engine.clone();
    let res = tokio::task::spawn_blocking(move || {
        engine.analyze_with_options(
            req.repo_id.as_deref(),
            Path::new(req.path.trim()),
            req.incremental,
            req.pdg,
        )
    })
    .await;

    match res {
        Ok(Ok(summary)) => (StatusCode::OK, Json(summary)).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, "ANALYZE_FAILED", e.to_string()),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, "TASK_JOIN_ERROR", e.to_string()),
    }
}

pub async fn graph_get_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<GraphQueryRequest>,
) -> Response {
    execute_graph_view(state, headers, q)
}

pub async fn graph_post_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(q): Json<GraphQueryRequest>,
) -> Response {
    execute_graph_view(state, headers, q)
}

fn normalize_etag(tag: &str) -> &str {
    let t = tag.trim();
    t.strip_prefix("W/")
        .or_else(|| t.strip_prefix("w/"))
        .unwrap_or(t)
}

fn etag_matches_if_none_match(headers: &HeaderMap, current_etag: &str) -> bool {
    let Some(raw) = headers.get(IF_NONE_MATCH).and_then(|v| v.to_str().ok()) else {
        return false;
    };
    let target = normalize_etag(current_etag);
    raw.split(',').any(|part| {
        let trimmed = part.trim();
        trimmed == "*" || normalize_etag(trimmed) == target
    })
}

fn parse_csv_symbol_kinds(raw: Option<&str>) -> Vec<SymbolKind> {
    raw.unwrap_or("")
        .split(',')
        .filter_map(|s| SymbolKind::from_str_loose(s))
        .collect()
}

fn parse_csv_relation_kinds(raw: Option<&str>) -> Vec<RelationKind> {
    raw.unwrap_or("")
        .split(',')
        .filter_map(|s| RelationKind::from_str_loose(s))
        .collect()
}

fn parse_csv_languages(raw: Option<&str>) -> Vec<LanguageId> {
    raw.unwrap_or("")
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(LanguageId::from_name)
        .filter(|l| *l != LanguageId::Unknown)
        .collect()
}

fn execute_graph_view(state: AppState, headers: HeaderMap, q: GraphQueryRequest) -> Response {
    let filters = GraphFilterOptions {
        kinds: parse_csv_symbol_kinds(q.kinds.as_deref()),
        edge_kinds: parse_csv_relation_kinds(q.edge_kinds.as_deref()),
        languages: parse_csv_languages(q.languages.as_deref()),
        file_prefix: q.file_prefix,
        include_files: q.include_files,
        compact: q.compact.unwrap_or(false),
    };
    let packed = q
        .format
        .as_deref()
        .is_some_and(|f| f.trim().eq_ignore_ascii_case("packed"));
    let include_processes = q.include_processes.unwrap_or(true);

    let ver = state.engine.graph_version();
    let cache_key = format!(
        "graph|{}|{}|{}|{:?}|{:?}|{:?}|{:?}|{:?}|{:?}|{:?}|{}|{}|{}",
        q.repo_id.as_deref().unwrap_or(""),
        q.center.as_deref().unwrap_or(""),
        q.hops.unwrap_or(2),
        q.max_nodes,
        q.max_edges,
        q.kinds.as_deref(),
        q.edge_kinds.as_deref(),
        q.languages.as_deref(),
        filters.file_prefix.as_deref(),
        q.include_files,
        filters.compact,
        packed,
        include_processes
    );
    if let Ok(guard) = state.response_cache.read() {
        if guard.version == ver {
            if let Some(entry) = guard.entries.get(&cache_key) {
                return serve_cached_entry(&headers, entry);
            }
        }
    }

    match state.engine.graph_view_json_bytes(
        q.repo_id.as_deref(),
        q.center.as_deref(),
        q.hops.unwrap_or(2),
        q.max_nodes,
        q.max_edges,
        &filters,
        packed,
        include_processes,
    ) {
        Ok((etag, bytes)) => {
            let etag_header = HeaderValue::from_str(&etag)
                .unwrap_or_else(|_| HeaderValue::from_static("W/\"vg-graph\""));
            let gzip_body = precompress_gzip(bytes.as_slice());
            let entry = CachedJsonEntry {
                etag,
                etag_header,
                body: Bytes::copy_from_slice(bytes.as_slice()),
                gzip_body,
            };
            let resp = serve_cached_entry(&headers, &entry);
            if let Ok(mut guard) = state.response_cache.write() {
                if guard.version != ver {
                    guard.entries.clear();
                    guard.version = ver;
                } else if guard.entries.len() >= MAX_RESPONSE_CACHE_ENTRIES {
                    guard.entries.clear();
                }
                guard.entries.insert(cache_key, entry);
            }
            resp
        }
        Err(e) => err_resp(StatusCode::NOT_FOUND, "GRAPH_NOT_FOUND", e.to_string()),
    }
}

pub async fn source_get_handler(
    State(state): State<AppState>,
    Query(q): Query<SourceFileQuery>,
) -> Response {
    if q.target.trim().is_empty() {
        return err_resp(
            StatusCode::BAD_REQUEST,
            "INVALID_ARGUMENT",
            "'path' (or 'node_id') is required",
        );
    }
    match state.engine.source_file(
        q.repo_id.as_deref(),
        q.target.trim(),
        q.start_line,
        q.end_line,
    ) {
        Ok(resp) => (StatusCode::OK, Json(resp)).into_response(),
        Err(e) => {
            let msg = e.to_string();
            let (status, code) = if msg.contains("denied")
                || msg.contains("escapes repository root")
                || msg.contains("traversal rejected")
            {
                (StatusCode::FORBIDDEN, "SOURCE_FORBIDDEN")
            } else if msg.contains("not found") || msg.contains("not indexed") {
                (StatusCode::NOT_FOUND, "SOURCE_NOT_FOUND")
            } else {
                (StatusCode::BAD_REQUEST, "SOURCE_ERROR")
            };
            err_resp(status, code, msg)
        }
    }
}

pub async fn explorer_get_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<ExplorerQuery>,
) -> Response {
    let key = format!("explorer|{}", q.repo_id.as_deref().unwrap_or(""));
    get_or_build_cached_json(&state, &headers, key, "EXPLORER_NOT_FOUND", || {
        state.engine.explorer(q.repo_id.as_deref())
    })
}

pub async fn flows_get_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<FlowsQuery>,
) -> Response {
    let limit = q.limit.unwrap_or(250);
    let key = format!(
        "flows|{}|{}|{}|{}",
        q.repo_id.as_deref().unwrap_or(""),
        q.q.as_deref().unwrap_or(""),
        q.entry_kind.as_deref().unwrap_or(""),
        limit
    );
    get_or_build_cached_json(&state, &headers, key, "FLOWS_NOT_FOUND", || {
        let (repo_id, total, flows) = state.engine.list_flows(
            q.repo_id.as_deref(),
            q.q.as_deref(),
            q.entry_kind.as_deref(),
            limit,
        )?;
        Ok(json!({
            "repo_id": repo_id,
            "total": total,
            "flows": flows
        }))
    })
}

pub async fn neighbors_get_handler(
    State(state): State<AppState>,
    Query(q): Query<NeighborsQuery>,
) -> Response {
    let Some(node_id) = q.node_id.as_deref().filter(|s| !s.trim().is_empty()) else {
        return err_resp(
            StatusCode::BAD_REQUEST,
            "INVALID_ARGUMENT",
            "'node_id' (or 'symbol') is required",
        );
    };
    match state.engine.neighbors(
        q.repo_id.as_deref(),
        node_id.trim(),
        q.file_path.as_deref(),
        q.hops.unwrap_or(1),
    ) {
        Ok(report) => (StatusCode::OK, Json(report)).into_response(),
        Err(e) => err_resp(StatusCode::NOT_FOUND, "NODE_NOT_FOUND", e.to_string()),
    }
}

pub async fn neighbors_path_get_handler(
    State(state): State<AppState>,
    AxumPath(node_id): AxumPath<String>,
    Query(q): Query<NeighborsQuery>,
) -> Response {
    match state.engine.neighbors(
        q.repo_id.as_deref(),
        node_id.trim(),
        q.file_path.as_deref(),
        q.hops.unwrap_or(1),
    ) {
        Ok(report) => (StatusCode::OK, Json(report)).into_response(),
        Err(e) => err_resp(StatusCode::NOT_FOUND, "NODE_NOT_FOUND", e.to_string()),
    }
}

pub async fn usecase_diagram_get_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<UseCaseDiagramQuery>,
) -> Response {
    let key = format!(
        "usecase|{}|{}",
        q.repo_id.as_deref().unwrap_or(""),
        q.mode.as_deref().unwrap_or("")
    );
    get_or_build_cached_json(&state, &headers, key, "DIAGRAM_NOT_FOUND", || {
        legacy_suite::tool_get_usecase_diagram(
            &state.engine,
            q.repo_id.as_deref(),
            q.mode.as_deref(),
        )
    })
}

pub async fn impact_get_handler(
    State(state): State<AppState>,
    Query(req): Query<ImpactRequest>,
) -> Response {
    execute_impact(state, req)
}

pub async fn impact_post_handler(
    State(state): State<AppState>,
    Json(req): Json<ImpactRequest>,
) -> Response {
    execute_impact(state, req)
}

fn execute_impact(state: AppState, req: ImpactRequest) -> Response {
    if req.target.trim().is_empty() {
        return err_resp(
            StatusCode::BAD_REQUEST,
            "INVALID_ARGUMENT",
            "'target' (or 'symbol') is required",
        );
    }
    let max_depth = req.max_depth.unwrap_or(3);
    if req
        .mode
        .as_deref()
        .is_some_and(|m| m.eq_ignore_ascii_case("pdg"))
    {
        return match state.engine.pdg_impact(
            req.repo_id.as_deref(),
            req.target.trim(),
            req.line,
            max_depth,
        ) {
            Ok(report) => (StatusCode::OK, Json(report)).into_response(),
            Err(e) => err_resp(StatusCode::NOT_FOUND, "PDG_IMPACT_ERROR", e.to_string()),
        };
    }
    let direction = req
        .direction
        .as_deref()
        .map(ImpactDirection::from_str_loose)
        .unwrap_or(ImpactDirection::Upstream);
    let min_confidence = req.min_confidence.unwrap_or(0.0);
    let profile = req
        .profile
        .as_deref()
        .map(ImpactProfile::from_str_loose)
        .unwrap_or(ImpactProfile::CallGraph);
    let include_tests = req.include_tests.unwrap_or(true);

    match state.engine.impact_with_file(
        req.repo_id.as_deref(),
        req.target.trim(),
        req.file_path.as_deref(),
        direction,
        max_depth,
        min_confidence,
        profile,
        include_tests,
    ) {
        Ok(report) => (StatusCode::OK, Json(report)).into_response(),
        Err(e) => err_resp(StatusCode::NOT_FOUND, "IMPACT_ERROR", e.to_string()),
    }
}

pub async fn query_get_handler(
    State(state): State<AppState>,
    Query(req): Query<QueryRequest>,
) -> Response {
    execute_query(state, req)
}

pub async fn query_post_handler(
    State(state): State<AppState>,
    Json(req): Json<QueryRequest>,
) -> Response {
    execute_query(state, req)
}

fn execute_query(state: AppState, req: QueryRequest) -> Response {
    if req.query.trim().is_empty() {
        return err_resp(
            StatusCode::BAD_REQUEST,
            "INVALID_ARGUMENT",
            "'query' is required",
        );
    }
    let limit = req.limit.unwrap_or(15);
    let mode = req
        .mode
        .as_deref()
        .map(SearchMode::from_str_loose)
        .unwrap_or(SearchMode::Hybrid);
    let include_source = req.include_source.unwrap_or(false);
    let include_flows = req.include_flows.unwrap_or(true);

    let kinds = parse_csv_symbol_kinds(req.kinds.as_deref());
    let languages = parse_csv_languages(req.languages.as_deref());

    match state.engine.query_filtered(
        req.repo_id.as_deref(),
        req.query.trim(),
        limit,
        mode,
        include_source,
        include_flows,
        &kinds,
        &languages,
        req.file_glob.as_deref(),
    ) {
        Ok(res) => (StatusCode::OK, Json(res)).into_response(),
        Err(e) => err_resp(StatusCode::NOT_FOUND, "QUERY_ERROR", e.to_string()),
    }
}

pub async fn context_get_handler(
    State(state): State<AppState>,
    Query(req): Query<ContextRequest>,
) -> Response {
    execute_context(state, req)
}

pub async fn context_post_handler(
    State(state): State<AppState>,
    Json(req): Json<ContextRequest>,
) -> Response {
    execute_context(state, req)
}

fn execute_context(state: AppState, req: ContextRequest) -> Response {
    if req.symbol.trim().is_empty() {
        return err_resp(
            StatusCode::BAD_REQUEST,
            "INVALID_ARGUMENT",
            "'symbol' is required",
        );
    }
    match state.engine.context(
        req.repo_id.as_deref(),
        req.symbol.trim(),
        req.file_path.as_deref(),
        req.include_callers.unwrap_or(true),
        req.include_callees.unwrap_or(true),
        req.include_source.unwrap_or(true),
    ) {
        Ok(ctx) => (StatusCode::OK, Json(ctx)).into_response(),
        Err(e) => err_resp(StatusCode::NOT_FOUND, "SYMBOL_NOT_FOUND", e.to_string()),
    }
}

pub async fn changes_get_handler(
    State(state): State<AppState>,
    Query(req): Query<ChangesRequest>,
) -> Response {
    execute_changes(state, req)
}

pub async fn changes_post_handler(
    State(state): State<AppState>,
    Json(req): Json<ChangesRequest>,
) -> Response {
    execute_changes(state, req)
}

fn execute_changes(state: AppState, req: ChangesRequest) -> Response {
    let explicit_files: Option<Vec<String>> = req.changed_files.or_else(|| {
        req.files.map(|csv| {
            csv.split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect()
        })
    });

    match state.engine.detect_changes(
        req.repo_id.as_deref(),
        req.repo_path.as_deref(),
        req.scope.as_deref(),
        req.base_ref.as_deref(),
        req.head_ref.as_deref(),
        req.diff_text.as_deref(),
        explicit_files.as_deref(),
        req.max_depth.unwrap_or(3),
    ) {
        Ok(report) => {
            let mut val = serde_json::to_value(&report).unwrap_or_else(|_| json!({}));
            if let Some(obj) = val.as_object_mut() {
                obj.insert(
                    "risk_level".to_string(),
                    json!(report.impact.risk_level),
                );
            }
            (StatusCode::OK, Json(val)).into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_REQUEST, "CHANGES_ERROR", e.to_string()),
    }
}

pub async fn explain_failure_post_handler(
    State(state): State<AppState>,
    Json(req): Json<ExplainFailureRequest>,
) -> Response {
    if req.stacktrace.trim().is_empty() {
        return err_resp(
            StatusCode::BAD_REQUEST,
            "INVALID_ARGUMENT",
            "'stacktrace' is required",
        );
    }
    match state.engine.explain_failure_path(
        req.repo_id.as_deref(),
        &req.stacktrace,
        req.error_message.as_deref(),
    ) {
        Ok(report) => (StatusCode::OK, Json(report)).into_response(),
        Err(e) => err_resp(StatusCode::NOT_FOUND, "FAILURE_PATH_ERROR", e.to_string()),
    }
}

pub async fn rename_plan_post_handler(
    State(state): State<AppState>,
    Json(req): Json<RenamePlanRequest>,
) -> Response {
    if req.symbol.trim().is_empty() || req.new_name.trim().is_empty() {
        return err_resp(
            StatusCode::BAD_REQUEST,
            "INVALID_ARGUMENT",
            "'symbol' and 'new_name' are required",
        );
    }
    match state.engine.rename_plan(
        req.repo_id.as_deref(),
        req.symbol.trim(),
        req.new_name.trim(),
        req.file_path.as_deref(),
    ) {
        Ok(plan) => (StatusCode::OK, Json(plan)).into_response(),
        Err(e) => err_resp(StatusCode::NOT_FOUND, "RENAME_PLAN_ERROR", e.to_string()),
    }
}

pub async fn git_webhook_post_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: String,
) -> Response {
    if let Some(secret) = &state.webhook_secret {
        if !secret.is_empty() {
            let sig = headers
                .get("x-hub-signature-256")
                .or_else(|| headers.get("x-vibegraph-signature"))
                .and_then(|v| v.to_str().ok())
                .unwrap_or("");
            if !verify_hmac_sha256_header(secret, body.as_bytes(), sig) {
                return err_resp(
                    StatusCode::UNAUTHORIZED,
                    "INVALID_SIGNATURE",
                    "Webhook HMAC-SHA256 signature verification failed",
                );
            }
        }
    }

    let payload: Value = match serde_json::from_str(&body) {
        Ok(v) => v,
        Err(e) => {
            return err_resp(
                StatusCode::BAD_REQUEST,
                "INVALID_JSON",
                format!("Malformed git webhook JSON: {}", e),
            );
        }
    };

    let (repo_id_opt, repo_path_opt, changed_files) = extract_git_webhook_facts(&payload);

    // Incrementally re-index if local checkout exists
    let target_root = repo_path_opt
        .as_deref()
        .map(std::path::PathBuf::from)
        .or_else(|| state.engine.repo_root_path(repo_id_opt.as_deref()));

    if let Some(root) = target_root {
        if root.exists() {
            let engine = state.engine.clone();
            let rid = repo_id_opt.clone();
            let _ = tokio::task::spawn_blocking(move || {
                let _ = engine.analyze(rid.as_deref(), &root, true);
            })
            .await;
        }
    }

    match state.engine.detect_changes(
        repo_id_opt.as_deref(),
        repo_path_opt.as_deref(),
        Some("all"),
        None,
        None,
        None,
        Some(&changed_files),
        3,
    ) {
        Ok(chg) => {
            let risk = chg.impact.risk_level;
            let event_type = if matches!(risk, RiskLevel::High | RiskLevel::Critical) {
                "blast_radius_alert"
            } else {
                "index_completed"
            };
            (
                StatusCode::OK,
                Json(GitWebhookResponse {
                    accepted: true,
                    repo_id: chg.repo_id,
                    risk_level: risk,
                    blast_radius_count: chg.impact.blast_radius_count,
                    event_type: event_type.to_string(),
                    changed_files: chg.changed_files,
                }),
            )
                .into_response()
        }
        Err(_) => (
            StatusCode::ACCEPTED,
            Json(GitWebhookResponse {
                accepted: true,
                repo_id: repo_id_opt.unwrap_or_else(|| "unindexed".to_string()),
                risk_level: RiskLevel::Low,
                blast_radius_count: 0,
                event_type: "webhook_received".to_string(),
                changed_files,
            }),
        )
            .into_response(),
    }
}

pub async fn webhook_subscribe_post_handler(
    State(state): State<AppState>,
    Json(req): Json<WebhookSubscribeRequest>,
) -> Response {
    if req.callback_url.trim().is_empty() {
        return err_resp(
            StatusCode::BAD_REQUEST,
            "INVALID_ARGUMENT",
            "'callback_url' is required",
        );
    }
    let sub = state.webhooks.subscribe(req);
    (StatusCode::CREATED, Json(sub)).into_response()
}

pub async fn webhook_subscriptions_list_handler(State(state): State<AppState>) -> Json<Value> {
    let subs = state.webhooks.list();
    Json(json!({
        "subscriptions": subs,
        "total": subs.len()
    }))
}

pub async fn webhook_subscription_get_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    match state.webhooks.get(&id) {
        Some(sub) => (StatusCode::OK, Json(sub)).into_response(),
        None => err_resp(
            StatusCode::NOT_FOUND,
            "NOT_FOUND",
            format!("subscription '{}' not found", id),
        ),
    }
}

pub async fn webhook_unsubscribe_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let deleted = state.webhooks.unsubscribe(&id);
    (
        StatusCode::OK,
        Json(json!({
            "deleted": deleted,
            "subscription_id": id
        })),
    )
        .into_response()
}

pub async fn pdg_overview_handler(
    State(state): State<AppState>,
    Query(q): Query<PdgOverviewQuery>,
) -> Response {
    match state.engine.pdg_overview(q.repo_id.as_deref()) {
        Ok(pdg) => (StatusCode::OK, Json(pdg)).into_response(),
        Err(e) => err_resp(StatusCode::NOT_FOUND, "PDG_NOT_FOUND", e.to_string()),
    }
}

pub async fn pdg_query_get_handler(
    State(state): State<AppState>,
    Query(req): Query<PdgQueryRequest>,
) -> Response {
    execute_pdg_query(state, req)
}

pub async fn pdg_query_post_handler(
    State(state): State<AppState>,
    Json(req): Json<PdgQueryRequest>,
) -> Response {
    execute_pdg_query(state, req)
}

fn execute_pdg_query(state: AppState, req: PdgQueryRequest) -> Response {
    let mode = match req
        .mode
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .as_deref()
    {
        Some("all") => PdgQueryMode::All,
        Some("flows" | "dataflow" | "reaching_defs") => PdgQueryMode::Flows,
        Some("cfg" | "blocks") => PdgQueryMode::Cfg,
        _ => PdgQueryMode::Controls,
    };
    let limit = req.limit.unwrap_or(100);
    match state
        .engine
        .pdg_query(req.repo_id.as_deref(), req.target.trim(), mode, limit)
    {
        Ok(rep) => (StatusCode::OK, Json(rep)).into_response(),
        Err(e) => err_resp(StatusCode::NOT_FOUND, "PDG_QUERY_ERROR", e.to_string()),
    }
}

pub async fn pdg_impact_get_handler(
    State(state): State<AppState>,
    Query(req): Query<PdgImpactRequest>,
) -> Response {
    execute_pdg_impact(state, req)
}

pub async fn pdg_impact_post_handler(
    State(state): State<AppState>,
    Json(req): Json<PdgImpactRequest>,
) -> Response {
    execute_pdg_impact(state, req)
}

fn execute_pdg_impact(state: AppState, req: PdgImpactRequest) -> Response {
    if req.target.trim().is_empty() {
        return err_resp(
            StatusCode::BAD_REQUEST,
            "INVALID_ARGUMENT",
            "'target' is required",
        );
    }
    match state.engine.pdg_impact(
        req.repo_id.as_deref(),
        req.target.trim(),
        req.line,
        req.max_depth.unwrap_or(3),
    ) {
        Ok(rep) => (StatusCode::OK, Json(rep)).into_response(),
        Err(e) => err_resp(StatusCode::NOT_FOUND, "PDG_IMPACT_ERROR", e.to_string()),
    }
}

pub async fn taint_get_handler(
    State(state): State<AppState>,
    Query(req): Query<TaintExplainRequest>,
) -> Response {
    execute_taint(state, req)
}

pub async fn taint_post_handler(
    State(state): State<AppState>,
    Json(req): Json<TaintExplainRequest>,
) -> Response {
    execute_taint(state, req)
}

fn execute_taint(state: AppState, req: TaintExplainRequest) -> Response {
    let sink_kind = req.sink_kind.as_deref().and_then(parse_sink_kind);
    let limit = req.limit.unwrap_or(50);
    match state.engine.explain_taint(
        req.repo_id.as_deref(),
        req.target.as_deref(),
        sink_kind,
        limit,
    ) {
        Ok(rep) => (StatusCode::OK, Json(rep)).into_response(),
        Err(e) => err_resp(StatusCode::NOT_FOUND, "TAINT_ERROR", e.to_string()),
    }
}

pub async fn sse_events_stream_handler(
    State(state): State<AppState>,
    Query(query): Query<EventStreamQuery>,
) -> Sse<impl futures::Stream<Item = Result<Event, Infallible>>> {
    let rx = state.engine.subscribe_events();
    let seq = state.sse_seq.clone();
    let repo_filter = query.repo_id.filter(|s| !s.trim().is_empty());
    let event_filters: Option<Vec<String>> = query.events.map(|csv| {
        csv.split(',')
            .map(canonical_event_name)
            .filter(|s| !s.is_empty())
            .collect()
    });
    let unnamed = query.unnamed.unwrap_or(false);

    let stream = BroadcastStream::new(rx).filter_map(move |msg| {
        let Ok(ev) = msg else {
            return None;
        };

        if let Some(ref rf) = repo_filter {
            if &ev.repo_id != rf {
                return None;
            }
        }

        if let Some(ref ef) = event_filters {
            let ev_c = canonical_event_name(&ev.event_type);
            if !ef.iter().any(|w| w == &ev_c || w == "*") {
                return None;
            }
        }

        let id_num = seq.fetch_add(1, Ordering::Relaxed) + 1;
        let payload = serde_json::to_string(&ev).unwrap_or_else(|_| "{}".to_string());
        let mut sse_ev = Event::default().id(id_num.to_string()).data(payload);
        if !unnamed {
            sse_ev = sse_ev.event(&ev.event_type);
        }
        Some(Ok(sse_ev))
    });

    Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("keep-alive"),
    )
}

pub async fn architecture_get_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<ArchitectureQuery>,
) -> Response {
    let key = format!("architecture|{}", q.repo_id.as_deref().unwrap_or(""));
    get_or_build_cached_json(&state, &headers, key, "ARCHITECTURE_NOT_FOUND", || {
        legacy_suite::tool_get_project_architecture(&state.engine, q.repo_id.as_deref())
    })
}

pub async fn tasks_get_handler(
    State(state): State<AppState>,
    Query(q): Query<TasksQuery>,
) -> Response {
    let task = if let Some(ref tid) = q.task_id {
        match state.engine.task_dag.get_task(tid) {
            Some(t) => Some(t),
            None => {
                return err_resp(
                    StatusCode::NOT_FOUND,
                    "TASK_NOT_FOUND",
                    format!("task '{}' not found", tid),
                );
            }
        }
    } else {
        None
    };
    let (tasks, events) = state.engine.task_dag.snapshot();
    (
        StatusCode::OK,
        Json(json!({
            "task": task,
            "total": tasks.len(),
            "summary": summarize_tasks(&tasks),
            "tasks": tasks,
            "events": events,
        })),
    )
        .into_response()
}

pub async fn tasks_post_handler(
    State(state): State<AppState>,
    Json(req): Json<TaskDagRequest>,
) -> Response {
    let args = serde_json::to_value(&req).unwrap_or_else(|_| json!({}));
    match execute_task_dag_action(&state.engine.task_dag, &args) {
        Ok(res) => (StatusCode::OK, Json(res)).into_response(),
        Err(e) => {
            let msg = e.to_string();
            let status = if msg.contains("not found") {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::BAD_REQUEST
            };
            err_resp(status, "TASK_DAG_ERROR", msg)
        }
    }
}
