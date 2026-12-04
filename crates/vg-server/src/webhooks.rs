use crate::dto::{WebhookSubscribeRequest, WebhookSubscription};
use chrono::Utc;
use hmac::{Hmac, Mac};
use serde_json::Value;
use sha2::Sha256;
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use uuid::Uuid;
use vg_mcp::{VibeGraphEngine, VibeGraphEvent};

type HmacSha256 = Hmac<Sha256>;

#[derive(Clone)]
pub struct WebhookRegistry {
    subs: Arc<RwLock<BTreeMap<String, WebhookSubscription>>>,
    persist_path: PathBuf,
    http_client: reqwest::Client,
}

impl WebhookRegistry {
    pub fn new(data_dir: PathBuf) -> Self {
        let persist_path = data_dir.join("webhook_subscriptions.json");
        let mut initial = BTreeMap::new();
        if let Ok(bytes) = fs::read(&persist_path) {
            if let Ok(list) = serde_json::from_slice::<Vec<WebhookSubscription>>(&bytes) {
                for sub in list {
                    initial.insert(sub.subscription_id.clone(), sub);
                }
            }
        }

        let http_client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .unwrap_or_default();

        Self {
            subs: Arc::new(RwLock::new(initial)),
            persist_path,
            http_client,
        }
    }

    pub fn subscribe(&self, req: WebhookSubscribeRequest) -> WebhookSubscription {
        let id = format!("vgsub_{}", Uuid::new_v4().simple());
        let events = if req.events.is_empty() {
            vec![
                "blast_radius_alert".to_string(),
                "index_completed".to_string(),
                "architecture_drift".to_string(),
            ]
        } else {
            req.events
                .into_iter()
                .map(|e| canonical_event_name(&e))
                .collect()
        };

        let sub = WebhookSubscription {
            subscription_id: id.clone(),
            callback_url: req.callback_url,
            events,
            repo_id: req.repo_id.filter(|s| !s.trim().is_empty()),
            secret: req.secret.filter(|s| !s.trim().is_empty()),
            created_at: Utc::now().to_rfc3339(),
        };

        {
            let mut guard = self.subs.write().unwrap();
            guard.insert(id, sub.clone());
            self.persist_locked(&guard);
        }

        sub
    }

    pub fn unsubscribe(&self, id: &str) -> bool {
        let mut guard = self.subs.write().unwrap();
        let removed = guard.remove(id).is_some();
        if removed {
            self.persist_locked(&guard);
        }
        removed
    }

    pub fn get(&self, id: &str) -> Option<WebhookSubscription> {
        let guard = self.subs.read().unwrap();
        guard.get(id).cloned()
    }

    pub fn list(&self) -> Vec<WebhookSubscription> {
        let guard = self.subs.read().unwrap();
        guard.values().cloned().collect()
    }

    fn persist_locked(&self, map: &BTreeMap<String, WebhookSubscription>) {
        let list: Vec<&WebhookSubscription> = map.values().collect();
        if let Ok(bytes) = serde_json::to_vec_pretty(&list) {
            let _ = fs::write(&self.persist_path, bytes);
        }
    }

    /// Spawns background task forwarding live `VibeGraphEvent`s to subscribed webhook URLs (`n8n` `VibeGraphTrigger`).
    pub fn spawn_dispatcher(&self, engine: Arc<VibeGraphEngine>) {
        let mut rx = engine.subscribe_events();
        let subs_ref = self.subs.clone();
        let client = self.http_client.clone();

        tokio::spawn(async move {
            while let Ok(ev) = rx.recv().await {
                let matching: Vec<WebhookSubscription> = {
                    let guard = subs_ref.read().unwrap();
                    guard
                        .values()
                        .filter(|sub| subscription_matches(sub, &ev))
                        .cloned()
                        .collect()
                };

                if matching.is_empty() {
                    continue;
                }

                let Ok(body_str) = serde_json::to_string(&ev) else {
                    continue;
                };

                for sub in matching {
                    let client = client.clone();
                    let body = body_str.clone();
                    let ev_type = ev.event_type.clone();
                    tokio::spawn(async move {
                        let mut req = client
                            .post(&sub.callback_url)
                            .header("Content-Type", "application/json")
                            .header("X-VibeGraph-Event", &ev_type)
                            .header("X-VibeGraph-Subscription", &sub.subscription_id);

                        if let Some(secret) = &sub.secret {
                            let sig = compute_hmac_sha256_header(secret, body.as_bytes());
                            req = req.header("X-VibeGraph-Signature", sig);
                        }

                        let _ = req.body(body).send().await;
                    });
                }
            }
        });
    }
}

pub fn canonical_event_name(raw: &str) -> String {
    let norm = raw.trim().to_ascii_lowercase().replace('-', "_");
    match norm.as_str() {
        "architecture_drift_alert" | "architecture_drift" | "drift_alert" => {
            "architecture_drift".to_string()
        }
        "blast_radius_alert" | "blast_radius_detected" | "high_blast_radius" => {
            "blast_radius_alert".to_string()
        }
        "index_completed" | "indexing_completed" | "analyze_completed" => {
            "index_completed".to_string()
        }
        other => other.to_string(),
    }
}

fn subscription_matches(sub: &WebhookSubscription, ev: &VibeGraphEvent) -> bool {
    if let Some(repo_filter) = &sub.repo_id {
        if repo_filter != &ev.repo_id {
            return false;
        }
    }
    let ev_canon = canonical_event_name(&ev.event_type);
    sub.events
        .iter()
        .any(|wanted| canonical_event_name(wanted) == ev_canon || wanted == "*")
}

pub fn compute_hmac_sha256_header(secret: &str, payload: &[u8]) -> String {
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts arbitrary key size");
    mac.update(payload);
    let hex_digest = hex::encode(mac.finalize().into_bytes());
    format!("sha256={}", hex_digest)
}

pub fn verify_hmac_sha256_header(secret: &str, payload: &[u8], header_val: &str) -> bool {
    let provided = header_val.trim().trim_start_matches("sha256=");
    let Ok(provided_bytes) = hex::decode(provided) else {
        return false;
    };
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts arbitrary key size");
    mac.update(payload);
    mac.verify_slice(&provided_bytes).is_ok()
}

/// Extracts `(repo_id_opt, repo_path_opt, changed_files)` from GitHub push/PR, GitLab push, or generic JSON webhook payloads.
pub fn extract_git_webhook_facts(payload: &Value) -> (Option<String>, Option<String>, Vec<String>) {
    let repo_id = payload
        .get("repo_id")
        .and_then(|v| v.as_str())
        .or_else(|| {
            payload
                .get("repository")
                .and_then(|r| r.get("name"))
                .and_then(|v| v.as_str())
        })
        .or_else(|| {
            payload
                .get("project")
                .and_then(|p| p.get("name"))
                .and_then(|v| v.as_str())
        })
        .map(|s| s.to_string());

    let repo_path = payload
        .get("path")
        .or_else(|| payload.get("repo_path"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let mut files_set = HashSet::new();
    let mut changed_files = Vec::new();

    if let Some(arr) = payload.get("changed_files").and_then(|v| v.as_array()) {
        for f in arr.iter().filter_map(|x| x.as_str()) {
            if files_set.insert(f.to_string()) {
                changed_files.push(f.to_string());
            }
        }
    }

    // GitHub / GitLab push `commits: [{ added: [], modified: [], removed: [] }]`
    if let Some(commits) = payload.get("commits").and_then(|v| v.as_array()) {
        for commit in commits {
            for field in ["added", "modified", "removed"] {
                if let Some(arr) = commit.get(field).and_then(|v| v.as_array()) {
                    for f in arr.iter().filter_map(|x| x.as_str()) {
                        if files_set.insert(f.to_string()) {
                            changed_files.push(f.to_string());
                        }
                    }
                }
            }
        }
    }

    (repo_id, repo_path, changed_files)
}
