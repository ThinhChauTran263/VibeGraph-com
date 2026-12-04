use axum::extract::{Request, State};
use axum::http::header::{CACHE_CONTROL, CONTENT_SECURITY_POLICY, CONTENT_TYPE, REFERRER_POLICY, X_CONTENT_TYPE_OPTIONS};
use axum::http::{HeaderValue, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Clone, Debug)]
pub struct SecurityAndCacheState {
    pub frame_ancestors_csp: Option<HeaderValue>,
    pub last_activity_secs: Arc<AtomicU64>,
}

pub fn now_epoch_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Applies GraphRAG sidecar embed headers (`B1` immutable `/assets/*` cache, `B2` CSP `frame-ancestors`,
/// `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`) and updates activity timestamp (`B3`).
pub async fn embed_security_and_cache_middleware(
    State(sec): State<SecurityAndCacheState>,
    req: Request,
    next: Next,
) -> Response {
    sec.last_activity_secs
        .store(now_epoch_secs(), Ordering::Relaxed);
    let req_path = req.uri().path().to_string();
    let mut resp = next.run(req).await;
    let is_success = resp.status().is_success();
    let headers = resp.headers_mut();

    headers.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    if let Some(ref csp) = sec.frame_ancestors_csp {
        headers.insert(CONTENT_SECURITY_POLICY, csp.clone());
    }

    if is_success {
        if req_path.contains("/assets/") {
            headers.insert(
                CACHE_CONTROL,
                HeaderValue::from_static("public, max-age=31536000, immutable"),
            );
        } else if headers
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|ct| ct.starts_with("text/html"))
        {
            headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-cache"));
        }
    }

    resp
}

/// Optional API Key guard supporting `X-API-Key: <key>`, `Authorization: Bearer <key>`,
/// and `?api_key=<key>` strictly on `/api/v1/events/stream` (for browser `EventSource` SSE).
/// When `api_key` is `None` (local-first default), all requests pass with zero friction.
pub async fn api_key_auth_middleware(
    State(expected_key): State<Option<Arc<String>>>,
    req: Request,
    next: Next,
) -> Response {
    let Some(expected) = expected_key else {
        return next.run(req).await;
    };

    if expected.is_empty() {
        return next.run(req).await;
    }

    let headers = req.headers();
    let x_api_key = headers.get("x-api-key").and_then(|v| v.to_str().ok());
    let bearer_key = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer ").or_else(|| s.strip_prefix("bearer ")))
        .map(|s| s.trim());

    // Browser `EventSource` cannot set custom auth headers, so allow `?api_key=` strictly on SSE stream.
    let sse_query_key = if req.uri().path().ends_with("/api/v1/events/stream") {
        req.uri()
            .query()
            .and_then(|q| extract_query_param(q, &["api_key", "apiKey"]))
    } else {
        None
    };

    let matched = x_api_key.map(|k| k == expected.as_str()).unwrap_or(false)
        || bearer_key.map(|k| k == expected.as_str()).unwrap_or(false)
        || sse_query_key
            .as_deref()
            .map(|k| k == expected.as_str())
            .unwrap_or(false);

    if matched {
        next.run(req).await
    } else {
        (
            StatusCode::UNAUTHORIZED,
            Json(json!({
                "error": {
                    "code": "UNAUTHORIZED",
                    "message": "Invalid or missing API key (pass X-API-Key or Authorization: Bearer <key>)"
                }
            })),
        )
            .into_response()
    }
}

fn extract_query_param(query: &str, keys: &[&str]) -> Option<String> {
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if keys.iter().any(|cand| cand == &k) {
                let decoded = percent_decode_simple(v);
                if !decoded.is_empty() {
                    return Some(decoded);
                }
            }
        }
    }
    None
}

fn percent_decode_simple(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}
