use anyhow::Result;
use vg_mcp::{EngineConfig, VibeGraphEngine};
use vg_server::{run_server, ServerConfig};

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,vg_server=info".into()),
        )
        .init();

    let config = ServerConfig::default();
    let engine = VibeGraphEngine::new(EngineConfig {
        data_dir: config.data_dir.clone(),
        low_memory: std::env::var("VIBEGRAPH_LOW_MEMORY")
            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(false),
        max_threads: None,
        enable_pdg: std::env::var("VIBEGRAPH_PDG")
            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(false),
        custom_queries_dir: None,
        ..Default::default()
    })?;

    run_server(engine, config).await
}
