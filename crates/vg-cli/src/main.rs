mod watcher;

use anyhow::{bail, Result};
use clap::{Parser, Subcommand, ValueEnum};
use std::net::SocketAddr;
use std::path::PathBuf;
use vg_core::pdg::PdgQueryMode;
use vg_core::{ImpactDirection, ImpactProfile, RiskLevel};
use vg_index::SearchMode;
use vg_mcp::{
    current_process_rss_bytes, parse_sink_kind, run_http_server, run_stdio_server, EngineConfig,
    McpProfile, VibeGraphEngine,
};
use vg_server::{
    discover_default_static_dir, normalize_base_path, run_server, ServerConfig,
    DEFAULT_FRAME_ANCESTORS,
};

#[derive(Debug, Parser)]
#[command(
    name = "vibegraph",
    version,
    about = "VibeGraph Next-Gen — Local-First Multi-Language Code Property Graph, Hybrid Search, REST/SSE & MCP Engine"
)]
pub struct Cli {
    /// Local directory for persistent `.vgsnap.gz` snapshots & webhook subscriptions
    #[arg(long, global = true, env = "VIBEGRAPH_DATA_DIR", default_value = ".vibegraph")]
    pub data_dir: PathBuf,

    /// Enable Ultra-Low-RAM mode (64-dim compact vectors, trimmed metadata, minimal worker pool)
    #[arg(long, global = true, default_value_t = false)]
    pub low_memory: bool,

    /// Cap Rayon worker threads (defaults to 2 in `--low-memory` mode, else logical CPU count)
    #[arg(long, global = true, env = "VIBEGRAPH_THREADS")]
    pub threads: Option<usize>,

    /// Enable Control-Flow BasicBlocks, Ferrante CDG, Reaching Definitions & Taint Tracking (`--pdg`)
    #[arg(long, global = true, default_value_t = false)]
    pub pdg: bool,

    /// MCP tool catalog visibility profile (`full` = all 29 tools, `core` = 7 canonical Next-Gen tools in tools/list)
    #[arg(long, global = true, env = "VIBEGRAPH_MCP_PROFILE", default_value = "full")]
    pub mcp_profile: String,

    #[command(subcommand)]
    pub command: Commands,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, ValueEnum)]
pub enum McpTransport {
    Stdio,
    Http,
}

#[derive(Debug, Subcommand)]
pub enum Commands {
    /// Parse and index a multi-language repository into VibeGraph's Code Property Graph + Hybrid Index
    Analyze {
        /// Path to the repository root
        #[arg(default_value = ".")]
        path: PathBuf,

        /// Custom repository identifier (defaults to directory name)
        #[arg(long)]
        repo_id: Option<String>,

        /// Perform full re-index instead of incremental SHA-256 diffing
        #[arg(long, default_value_t = false)]
        full: bool,

        /// Output machine-readable JSON
        #[arg(long, default_value_t = false)]
        json: bool,
    },

    /// Start the `axum` REST + SSE + Streamable HTTP `/mcp` + Static Obsidian Web Studio server
    Serve {
        #[arg(long, env = "VIBEGRAPH_HOST", default_value = "127.0.0.1")]
        host: String,

        #[arg(short, long, env = "VIBEGRAPH_PORT", default_value_t = 8585)]
        port: u16,

        /// Optional repository path to index immediately on startup
        #[arg(long)]
        repo: Option<PathBuf>,

        #[arg(long)]
        repo_id: Option<String>,

        /// Path to built frontend assets (`web/dist`) for single-binary UI hosting
        #[arg(long, visible_alias = "web-dir", env = "VIBEGRAPH_WEB_DIST")]
        static_dir: Option<PathBuf>,

        /// Optional API key enforcing `X-API-Key` or `Authorization: Bearer`
        #[arg(long, env = "VIBEGRAPH_API_KEY")]
        api_key: Option<String>,

        /// Optional HMAC-SHA256 secret for verifying inbound `/api/v1/webhooks/git` payloads
        #[arg(long, env = "VIBEGRAPH_WEBHOOK_SECRET")]
        webhook_secret: Option<String>,

        /// Optional reverse-proxy URL base path prefix (e.g. `/vibegraph`)
        #[arg(long, env = "VIBEGRAPH_BASE_PATH")]
        base_path: Option<String>,

        /// CSP `frame-ancestors` policy value for safe iframe embedding
        #[arg(long, env = "VIBEGRAPH_FRAME_ANCESTORS", default_value = DEFAULT_FRAME_ANCESTORS)]
        frame_ancestors: Option<String>,

        /// Optional comma-separated list of allowed CORS origins (defaults to permissive)
        #[arg(long, env = "VIBEGRAPH_CORS_ORIGINS")]
        cors_origins: Option<String>,

        /// Optional atomic JSON port-discovery file written after socket bind (supports `--port 0`)
        #[arg(long, env = "VIBEGRAPH_PORT_FILE")]
        port_file: Option<PathBuf>,

        /// Optional idle auto-shutdown timeout in seconds (0 disables)
        #[arg(long, env = "VIBEGRAPH_IDLE_SHUTDOWN_SECS")]
        idle_shutdown_secs: Option<u64>,
    },

    /// Run the Model Context Protocol (MCP) JSON-RPC 2.0 server (`stdio` or Streamable `http`)
    Mcp {
        #[arg(long, value_enum, default_value_t = McpTransport::Stdio)]
        transport: McpTransport,

        #[arg(long, default_value = "127.0.0.1")]
        host: String,

        #[arg(short, long, default_value_t = 8586)]
        port: u16,

        /// Optional repository path to index before serving MCP tools
        #[arg(long)]
        repo: Option<PathBuf>,

        #[arg(long)]
        repo_id: Option<String>,
    },

    /// Compute upstream/downstream blast-radius impact & LOW/MEDIUM/HIGH/CRITICAL risk score
    Impact {
        /// Symbol name, qualified name, UID, or file path
        target: String,

        /// Repository ID or local directory path (auto-indexes if directory is not yet indexed)
        #[arg(long)]
        repo: Option<String>,

        #[arg(short, long, default_value = "upstream")]
        direction: String,

        #[arg(long, default_value_t = 3)]
        depth: usize,

        #[arg(long, default_value = "call_graph")]
        profile: String,

        /// Impact mode: `callgraph` (symbol graph) or `pdg` (statement CDG + Data-Flow + Taint slice)
        #[arg(long, default_value = "callgraph")]
        mode: String,

        /// Optional 1-based line inside `target` when `--mode pdg` is set
        #[arg(long)]
        line: Option<u32>,

        #[arg(long, default_value_t = 0.0)]
        min_confidence: f32,

        /// Exit with non-zero code 2 if risk meets or exceeds threshold (`medium`, `high`, `critical`) — ideal for CI gates
        #[arg(long)]
        fail_on: Option<String>,

        #[arg(long, default_value_t = false)]
        json: bool,
    },

    /// Run hybrid BM25F + dense vector RRF search across symbols, clusters, and execution flows
    Query {
        /// Search query string
        query: String,

        #[arg(long)]
        repo: Option<String>,

        #[arg(short, long, default_value_t = 10)]
        limit: usize,

        #[arg(short, long, default_value = "hybrid")]
        mode: String,

        #[arg(long, default_value_t = false)]
        include_source: bool,

        #[arg(long, default_value_t = false)]
        json: bool,
    },

    /// Watch a repository with `notify` for live incremental CPG + Hybrid Index updates
    Watch {
        /// Path to watch
        #[arg(default_value = ".")]
        path: PathBuf,

        #[arg(long)]
        repo_id: Option<String>,

        /// Debounce window in milliseconds
        #[arg(long, default_value_t = 300)]
        debounce_ms: u64,

        /// Also serve REST + SSE + `/mcp` + Web Studio concurrently while watching
        #[arg(long, default_value_t = false)]
        serve: bool,

        #[arg(long, default_value = "127.0.0.1")]
        host: String,

        #[arg(short, long, default_value_t = 8585)]
        port: u16,
    },

    /// Query Control-Flow BasicBlocks, Ferrante CDG (`controls`), or Reaching Definitions (`flows`)
    Pdg {
        /// Function name, qualified name, ID, or file path
        target: String,

        /// Projection mode: `controls`, `flows`, `cfg`, or `all`
        #[arg(short, long, default_value = "controls")]
        mode: String,

        #[arg(long)]
        repo: Option<String>,

        #[arg(short, long, default_value_t = 100)]
        limit: usize,

        #[arg(long, default_value_t = false)]
        json: bool,
    },

    /// Inspect intra/inter-procedural taint paths (sources -> sinks) and sanitizer kills
    Taint {
        /// Optional filter by function name, file path, source, or sink
        #[arg(long)]
        target: Option<String>,

        /// Optional sink category filter (`sql-injection`, `command-injection`, `code-injection`, `path-traversal`, `xss`)
        #[arg(long)]
        sink_kind: Option<String>,

        #[arg(long)]
        repo: Option<String>,

        #[arg(short, long, default_value_t = 50)]
        limit: usize,

        /// Exit with code 2 when any unsanitized taint finding is detected (CI security gate)
        #[arg(long, default_value_t = false)]
        fail_on_finding: bool,

        #[arg(long, default_value_t = false)]
        json: bool,
    },
}

#[tokio::main]
async fn main() -> Result<()> {
    let mut cli = Cli::parse();
    if !cli.low_memory {
        if let Ok(v) = std::env::var("VIBEGRAPH_LOW_MEMORY") {
            cli.low_memory = matches!(
                v.trim().to_ascii_lowercase().as_str(),
                "1" | "true" | "yes" | "on"
            );
        }
    }
    if !cli.pdg {
        if let Ok(v) = std::env::var("VIBEGRAPH_PDG") {
            cli.pdg = matches!(
                v.trim().to_ascii_lowercase().as_str(),
                "1" | "true" | "yes" | "on"
            );
        }
    }
    if cli.data_dir == std::path::Path::new(".vibegraph") {
        if let Ok(sd) = std::env::var("VIBEGRAPH_STORAGE_DIR") {
            if !sd.trim().is_empty() {
                cli.data_dir = PathBuf::from(sd.trim());
            }
        }
    }

    // Configure Rayon thread pool discipline (#17 Local-First Low-RAM)
    let desired_threads = cli.threads.or(if cli.low_memory { Some(2) } else { None });
    if let Some(n) = desired_threads {
        let _ = rayon::ThreadPoolBuilder::new()
            .num_threads(n.max(1))
            .build_global();
    }

    // Important: for `mcp --transport stdio`, write logs strictly to stderr so stdout stays pure JSON-RPC
    let is_stdio_mcp = matches!(
        cli.command,
        Commands::Mcp {
            transport: McpTransport::Stdio,
            ..
        }
    );
    if is_stdio_mcp {
        tracing_subscriber::fmt()
            .with_writer(std::io::stderr)
            .with_env_filter(
                tracing_subscriber::EnvFilter::try_from_default_env()
                    .unwrap_or_else(|_| "warn".into()),
            )
            .init();
    } else {
        tracing_subscriber::fmt()
            .with_env_filter(
                tracing_subscriber::EnvFilter::try_from_default_env()
                    .unwrap_or_else(|_| "warn,vg_server=info".into()),
            )
            .init();
    }

    let engine = VibeGraphEngine::new(EngineConfig {
        data_dir: cli.data_dir.clone(),
        low_memory: cli.low_memory,
        max_threads: desired_threads,
        enable_pdg: cli.pdg,
        custom_queries_dir: None,
        mcp_profile: McpProfile::from_str_loose(&cli.mcp_profile),
    })?;

    match cli.command {
        Commands::Analyze {
            path,
            repo_id,
            full,
            json,
        } => {
            let summary = engine.analyze_with_options(
                repo_id.as_deref(),
                &path,
                !full,
                if cli.pdg { Some(true) } else { None },
            )?;
            if json {
                println!("{}", serde_json::to_string_pretty(&summary)?);
            } else {
                let rss_mb = current_process_rss_bytes() as f64 / (1024.0 * 1024.0);
                println!("VibeGraph Analysis Complete");
                println!("  Repo ID        : {}", summary.repo_id);
                println!("  Path           : {}", summary.path);
                println!(
                    "  Files          : {} indexed, {} unchanged",
                    summary.files_indexed, summary.files_skipped
                );
                println!(
                    "  CPG Topology   : {} nodes, {} edges, {} clusters, {} flows",
                    summary.nodes, summary.edges, summary.clusters, summary.processes
                );
                if let Some(ref ps) = summary.pdg_stats {
                    println!(
                        "  PDG & Taint    : {} funcs, {} blocks, {} CDG, {} DFG, {} taint findings ({} sanitizer kills)",
                        ps.functions_analyzed,
                        ps.basic_blocks,
                        ps.cdg_edges,
                        ps.reaching_def_edges,
                        ps.taint_findings,
                        ps.sanitizer_kills
                    );
                }
                println!("  Languages      : {:?}", summary.language_breakdown);
                println!(
                    "  Performance    : {} ms | Process RSS: {:.1} MB",
                    summary.duration_ms, rss_mb
                );
            }
        }

        Commands::Serve {
            host,
            port,
            repo,
            repo_id,
            static_dir,
            api_key,
            webhook_secret,
            base_path,
            frame_ancestors,
            cors_origins,
            port_file,
            idle_shutdown_secs,
        } => {
            if let Some(repo_path) = repo {
                let sum = engine.analyze(repo_id.as_deref(), &repo_path, true)?;
                eprintln!(
                    "[vibegraph serve] Indexed '{}' ({} nodes, {} edges) in {}ms",
                    sum.repo_id, sum.nodes, sum.edges, sum.duration_ms
                );
            }
            let parsed_cors = cors_origins
                .map(|csv| {
                    csv.split(',')
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                })
                .filter(|v| !v.is_empty());
            let cfg = ServerConfig {
                host,
                port,
                data_dir: cli.data_dir,
                static_dir: static_dir.or_else(discover_default_static_dir),
                api_key,
                webhook_secret,
                base_path: normalize_base_path(base_path.as_deref()),
                frame_ancestors: frame_ancestors.filter(|s| !s.trim().is_empty()),
                cors_origins: parsed_cors,
                port_file,
                idle_shutdown_secs: idle_shutdown_secs.filter(|&n| n > 0),
            };
            run_server(engine, cfg).await?;
        }

        Commands::Mcp {
            transport,
            host,
            port,
            repo,
            repo_id,
        } => {
            if let Some(repo_path) = repo {
                let _ = engine.analyze(repo_id.as_deref(), &repo_path, true)?;
            }
            match transport {
                McpTransport::Stdio => run_stdio_server(engine).await?,
                McpTransport::Http => {
                    let addr: SocketAddr = format!("{}:{}", host, port).parse()?;
                    eprintln!("[vibegraph mcp] Streamable HTTP MCP listening on http://{}/mcp", addr);
                    run_http_server(engine, addr).await?;
                }
            }
        }

        Commands::Impact {
            target,
            repo,
            direction,
            depth,
            profile,
            mode,
            line,
            min_confidence,
            fail_on,
            json,
        } => {
            let resolved_repo_id = ensure_repo_available(&engine, repo.as_deref())?;
            if mode.eq_ignore_ascii_case("pdg") {
                let report = engine.pdg_impact(resolved_repo_id.as_deref(), &target, line, depth)?;
                if json {
                    println!("{}", serde_json::to_string_pretty(&report)?);
                } else {
                    println!(
                        "PDG Impact on '{}' -> Risk={:?}, {} affected statements, {} callees, {} taint findings",
                        target,
                        report.risk,
                        report.affected_statement_count,
                        report.interprocedural_callees.len(),
                        report.taint_findings_in_target.len()
                    );
                    for stmt in report.affected_statements.iter().take(25) {
                        println!(
                            "  - [{}:{}] ({}) {}",
                            stmt.file_path, stmt.line, stmt.reason, stmt.text
                        );
                    }
                }
                if let Some(gate) = fail_on {
                    let threshold = parse_risk_threshold(&gate)?;
                    if report.risk >= threshold {
                        std::process::exit(2);
                    }
                }
                return Ok(());
            }
            let report = engine.impact(
                resolved_repo_id.as_deref(),
                &target,
                ImpactDirection::from_str_loose(&direction),
                depth,
                min_confidence,
                ImpactProfile::from_str_loose(&profile),
                true,
            )?;

            if json {
                println!("{}", serde_json::to_string_pretty(&report)?);
            } else {
                println!("{}", report.summary);
                for (d, items) in &report.by_depth {
                    println!("  Depth {} ({} symbols):", d, items.len());
                    for item in items.iter().take(15) {
                        println!(
                            "    - [{}] {} ({}:{}) conf={:.2}",
                            item.via_edge,
                            item.node.qualified_name,
                            item.node.file_path,
                            item.node.start_line,
                            item.confidence
                        );
                    }
                }
            }

            if let Some(gate) = fail_on {
                let threshold = parse_risk_threshold(&gate)?;
                if report.risk_level >= threshold {
                    std::process::exit(2);
                }
            }
        }

        Commands::Query {
            query,
            repo,
            limit,
            mode,
            include_source,
            json,
        } => {
            let resolved_repo_id = ensure_repo_available(&engine, repo.as_deref())?;
            let res = engine.query(
                resolved_repo_id.as_deref(),
                &query,
                limit,
                SearchMode::from_str_loose(&mode),
                include_source,
                true,
            )?;

            if json {
                println!("{}", serde_json::to_string_pretty(&res)?);
            } else {
                println!(
                    "Query '{}' ({:?}) -> {} hits, {} flows, {} clusters",
                    res.query,
                    res.mode,
                    res.hits.len(),
                    res.processes.len(),
                    res.clusters.len()
                );
                for hit in &res.hits {
                    println!(
                        "  #{:<2} [{:?}] {} ({}) score={:.4}",
                        hit.rank,
                        hit.hit_kind,
                        hit.qualified_name,
                        hit.file_path.as_deref().unwrap_or("-"),
                        hit.score
                    );
                }
            }
        }

        Commands::Watch {
            path,
            repo_id,
            debounce_ms,
            serve,
            host,
            port,
        } => {
            if serve {
                let srv_engine = engine.clone();
                let cfg = ServerConfig {
                    host,
                    port,
                    data_dir: cli.data_dir,
                    static_dir: discover_default_static_dir(),
                    api_key: std::env::var("VIBEGRAPH_API_KEY").ok(),
                    webhook_secret: std::env::var("VIBEGRAPH_WEBHOOK_SECRET").ok(),
                    ..Default::default()
                };
                tokio::spawn(async move {
                    if let Err(e) = run_server(srv_engine, cfg).await {
                        eprintln!("[vibegraph watch --serve] HTTP server error: {}", e);
                    }
                });
            }
            watcher::run_file_watcher(engine, path, repo_id, debounce_ms).await?;
        }

        Commands::Pdg {
            target,
            mode,
            repo,
            limit,
            json,
        } => {
            let resolved_repo_id = ensure_repo_available(&engine, repo.as_deref())?;
            let qmode = match mode.trim().to_ascii_lowercase().as_str() {
                "all" => PdgQueryMode::All,
                "flows" | "dataflow" | "reaching_defs" => PdgQueryMode::Flows,
                "cfg" | "blocks" => PdgQueryMode::Cfg,
                _ => PdgQueryMode::Controls,
            };
            let report = engine.pdg_query(resolved_repo_id.as_deref(), &target, qmode, limit)?;
            if json {
                println!("{}", serde_json::to_string_pretty(&report)?);
            } else if !report.pdg_enabled {
                println!("{}", report.note.unwrap_or_else(|| "PDG disabled".into()));
            } else {
                println!(
                    "PDG Query ({:?}) '{}' -> {} functions, {} entries",
                    report.mode, report.target, report.matched_functions, report.total_edges
                );
                for c in report.controls.iter().take(20) {
                    println!(
                        "  [CDG {:?}{}] {}:{} `{}` -> {}:{} `{}`",
                        c.label,
                        if c.guard { " GUARD" } else { "" },
                        c.file_path,
                        c.controller_line,
                        c.controller_text,
                        c.file_path,
                        c.dependent_line,
                        c.dependent_text
                    );
                }
                for f in report.flows.iter().take(20) {
                    println!(
                        "  [DFG {}] {} `{}` def L{} -> use L{}",
                        f.reason, f.file_path, f.variable, f.def_line, f.use_line
                    );
                }
                for b in report.blocks.iter().take(20) {
                    println!(
                        "  [CFG B#{} {:?}] L{}-L{} {}",
                        b.index, b.kind, b.start_line, b.end_line, b.text
                    );
                }
            }
        }

        Commands::Taint {
            target,
            sink_kind,
            repo,
            limit,
            fail_on_finding,
            json,
        } => {
            let resolved_repo_id = ensure_repo_available(&engine, repo.as_deref())?;
            let sk = sink_kind.as_deref().and_then(parse_sink_kind);
            let report = engine.explain_taint(
                resolved_repo_id.as_deref(),
                target.as_deref(),
                sk,
                limit,
            )?;
            if json {
                println!("{}", serde_json::to_string_pretty(&report)?);
            } else if !report.pdg_enabled {
                println!("{}", report.note.unwrap_or_else(|| "PDG disabled".into()));
            } else {
                println!(
                    "Taint Analysis -> {} finding(s), {} sanitizer kill(s)",
                    report.total_findings,
                    report.sanitizer_kills.len()
                );
                for f in &report.findings {
                    println!(
                        "  [{}] {}:{} {} -> {} (source `{}` L{}, interproc={})",
                        f.sink_kind.as_str(),
                        f.file_path,
                        f.sink_line,
                        f.function_name,
                        f.sink_name,
                        f.source_name,
                        f.source_line,
                        f.interprocedural
                    );
                }
                for k in &report.sanitizer_kills {
                    println!(
                        "  [SANITIZED] {}:{} `{}` sanitized by `{}`",
                        k.file_path, k.line, k.variable, k.sanitizer
                    );
                }
            }
            if fail_on_finding && report.total_findings > 0 {
                std::process::exit(2);
            }
        }
    }

    Ok(())
}

fn ensure_repo_available(engine: &VibeGraphEngine, repo_arg: Option<&str>) -> Result<Option<String>> {
    if let Some(arg) = repo_arg {
        let p = PathBuf::from(arg);
        if p.exists() && p.is_dir() {
            let sum = engine.analyze(None, &p, true)?;
            return Ok(Some(sum.repo_id));
        }
        return Ok(Some(arg.to_string()));
    }
    if engine.repo_ids().is_empty() {
        let cwd = std::env::current_dir()?;
        let sum = engine.analyze(None, &cwd, true)?;
        return Ok(Some(sum.repo_id));
    }
    Ok(None)
}

fn parse_risk_threshold(s: &str) -> Result<RiskLevel> {
    match s.trim().to_ascii_lowercase().as_str() {
        "low" => Ok(RiskLevel::Low),
        "medium" | "med" => Ok(RiskLevel::Medium),
        "high" => Ok(RiskLevel::High),
        "critical" | "crit" => Ok(RiskLevel::Critical),
        other => bail!("invalid --fail-on threshold '{}' (expected low|medium|high|critical)", other),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::CommandFactory;

    #[test]
    fn verify_clap_cli_schema_and_subcommands() {
        Cli::command().debug_assert();

        let parsed = Cli::try_parse_from([
            "vibegraph",
            "--low-memory",
            "--threads",
            "2",
            "impact",
            "OrderService::save",
            "--direction",
            "upstream",
            "--depth",
            "4",
            "--fail-on",
            "high",
            "--json",
        ])
        .expect("parses impact subcommand");

        assert!(parsed.low_memory);
        assert_eq!(parsed.threads, Some(2));
        match parsed.command {
            Commands::Impact {
                target,
                depth,
                json,
                ..
            } => {
                assert_eq!(target, "OrderService::save");
                assert_eq!(depth, 4);
                assert!(json);
            }
            _ => panic!("expected Impact subcommand"),
        }

        let serve_default = Cli::try_parse_from(["vibegraph", "serve"]).expect("serve defaults");
        match serve_default.command {
            Commands::Serve { port, .. } => assert_eq!(port, 8585),
            _ => panic!("expected Serve"),
        }

        let mcp_default = Cli::try_parse_from(["vibegraph", "mcp"]).expect("mcp defaults");
        match mcp_default.command {
            Commands::Mcp { port, .. } => assert_eq!(port, 8586),
            _ => panic!("expected Mcp"),
        }

        let pdg_cmd = Cli::try_parse_from([
            "vibegraph",
            "--pdg",
            "taint",
            "--sink-kind",
            "sql-injection",
            "--json",
        ])
        .expect("taint command");
        assert!(pdg_cmd.pdg);
    }

    #[test]
    fn test_watcher_ignore_rules() {
        assert!(watcher::is_ignored_watch_path(std::path::Path::new(
            "project/node_modules/pkg/index.js"
        )));
        assert!(watcher::is_ignored_watch_path(std::path::Path::new(
            "project/.vibegraph/snapshots/demo.vgsnap.gz"
        )));
        assert!(!watcher::is_ignored_watch_path(std::path::Path::new(
            "project/src/main.rs"
        )));
    }
}
