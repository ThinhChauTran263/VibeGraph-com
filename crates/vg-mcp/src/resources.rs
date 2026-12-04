use crate::engine::VibeGraphEngine;
use crate::protocol::{McpResourceDefinition, McpResourceTemplate};
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};

pub fn resource_templates() -> Vec<McpResourceTemplate> {
    vec![
        McpResourceTemplate {
            uri_template: "vibegraph://repo/{name}/context".to_string(),
            name: "Repository Context Overview".to_string(),
            description: "Codebase statistics, language breakdown, git HEAD staleness, and available VibeGraph tools.".to_string(),
            mime_type: "application/json".to_string(),
        },
        McpResourceTemplate {
            uri_template: "vibegraph://repo/{name}/clusters".to_string(),
            name: "Repository Functional Clusters".to_string(),
            description: "Detected functional modules/communities with cohesion scores, dominant files, and keywords.".to_string(),
            mime_type: "application/json".to_string(),
        },
        McpResourceTemplate {
            uri_template: "vibegraph://repo/{name}/processes".to_string(),
            name: "Repository Execution Flows".to_string(),
            description: "End-to-end execution flows (processes) traced from HTTP routes, CLI entry points, and handlers.".to_string(),
            mime_type: "application/json".to_string(),
        },
        McpResourceTemplate {
            uri_template: "vibegraph://repo/{name}/pdg".to_string(),
            name: "Repository Program Dependence & Taint Summary".to_string(),
            description: "CFG BasicBlocks, Control Dependence (CDG), Reaching Definitions, and Taint findings/sanitizer kills (--pdg).".to_string(),
            mime_type: "application/json".to_string(),
        },
    ]
}

pub fn list_concrete_resources(engine: &VibeGraphEngine) -> Vec<McpResourceDefinition> {
    let mut out = vec![McpResourceDefinition {
        uri: "vibegraph://repos".to_string(),
        name: "All Indexed Repositories".to_string(),
        description: "Catalog of all repositories indexed in VibeGraph with freshness status.".to_string(),
        mime_type: "application/json".to_string(),
    }];

    for repo in engine.list_repos() {
        let name = &repo.repo_id;
        out.push(McpResourceDefinition {
            uri: format!("vibegraph://repo/{}/context", name),
            name: format!("{} — Context Overview", name),
            description: format!(
                "Overview & staleness ({}) for repository '{}'",
                repo.staleness, name
            ),
            mime_type: "application/json".to_string(),
        });
        out.push(McpResourceDefinition {
            uri: format!("vibegraph://repo/{}/clusters", name),
            name: format!("{} — Functional Clusters ({})", name, repo.clusters),
            description: format!("Functional modules for repository '{}'", name),
            mime_type: "application/json".to_string(),
        });
        out.push(McpResourceDefinition {
            uri: format!("vibegraph://repo/{}/processes", name),
            name: format!("{} — Execution Flows ({})", name, repo.processes),
            description: format!("Execution processes for repository '{}'", name),
            mime_type: "application/json".to_string(),
        });
        out.push(McpResourceDefinition {
            uri: format!("vibegraph://repo/{}/pdg", name),
            name: format!(
                "{} — PDG & Taint ({})",
                name,
                if repo.pdg_enabled { "enabled" } else { "disabled" }
            ),
            description: format!("Program Dependence & Taint analysis for repository '{}'", name),
            mime_type: "application/json".to_string(),
        });
    }

    out
}

pub fn read_resource(engine: &VibeGraphEngine, uri: &str) -> Result<Value> {
    if uri == "vibegraph://repos" {
        let repos = engine.list_repos();
        let text = serde_json::to_string_pretty(&json!({ "repos": repos }))?;
        return Ok(json!({
            "contents": [{
                "uri": uri,
                "mimeType": "application/json",
                "text": text
            }]
        }));
    }

    let rest = uri
        .strip_prefix("vibegraph://repo/")
        .or_else(|| uri.strip_prefix("gitnexus://repo/"))
        .ok_or_else(|| anyhow!("unsupported resource URI scheme: {}", uri))?;

    let parts: Vec<&str> = rest.split('/').filter(|s| !s.is_empty()).collect();
    if parts.len() < 2 {
        bail!(
            "invalid repo resource URI '{}' (expected vibegraph://repo/{{name}}/context|clusters|processes)",
            uri
        );
    }

    let repo_name = parts[0];
    let section = parts[1];

    let payload = match section {
        "context" => {
            let repos = engine.list_repos();
            let info = repos
                .into_iter()
                .find(|r| r.repo_id == repo_name)
                .ok_or_else(|| anyhow!("repository '{}' not found", repo_name))?;
            let available_tools: Vec<String> = crate::tools::tool_definitions()
                .into_iter()
                .map(|t| t.name)
                .collect();
            let conventions = crate::legacy_suite::tool_get_project_conventions(
                engine,
                Some(repo_name),
            )
            .ok();
            json!({
                "repo": info,
                "conventions": conventions,
                "available_tools": available_tools,
                "available_resources": [
                    format!("vibegraph://repo/{}/context", repo_name),
                    format!("vibegraph://repo/{}/clusters", repo_name),
                    format!("vibegraph://repo/{}/processes", repo_name),
                    format!("vibegraph://repo/{}/pdg", repo_name)
                ]
            })
        }
        "pdg" => {
            let pdg = engine.pdg_overview(Some(repo_name))?;
            json!({
                "repo_id": repo_name,
                "pdg_enabled": pdg.enabled,
                "taint_model_version": pdg.taint_model_version,
                "stats": pdg.stats,
                "taint_findings": pdg.taint_findings,
                "sanitizer_kills": pdg.sanitizer_kills
            })
        }
        "clusters" => {
            let (rid, clusters) = engine.repo_clusters(Some(repo_name))?;
            json!({
                "repo_id": rid,
                "cluster_count": clusters.len(),
                "clusters": clusters
            })
        }
        "processes" => {
            let (rid, processes) = engine.repo_processes(Some(repo_name))?;
            json!({
                "repo_id": rid,
                "process_count": processes.len(),
                "processes": processes
            })
        }
        "cluster" if parts.len() >= 3 => {
            let cid = parts[2];
            let (rid, clusters) = engine.repo_clusters(Some(repo_name))?;
            let found = clusters
                .into_iter()
                .find(|c| c.cluster_id == cid || c.label == cid)
                .ok_or_else(|| anyhow!("cluster '{}' not found in '{}'", cid, rid))?;
            json!({ "repo_id": rid, "cluster": found })
        }
        "process" if parts.len() >= 3 => {
            let pid = parts[2];
            let (rid, processes) = engine.repo_processes(Some(repo_name))?;
            let found = processes
                .into_iter()
                .find(|p| p.process_id == pid || p.label == pid)
                .ok_or_else(|| anyhow!("process '{}' not found in '{}'", pid, rid))?;
            json!({ "repo_id": rid, "process": found })
        }
        other => bail!("unknown repo resource section '{}'", other),
    };

    let text = serde_json::to_string_pretty(&payload)?;
    Ok(json!({
        "contents": [{
            "uri": uri,
            "mimeType": "application/json",
            "text": text
        }]
    }))
}
