use anyhow::{Context, Result};
use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::mpsc;
use vg_core::LanguageId;
use vg_mcp::{current_process_rss_bytes, VibeGraphEngine};

pub async fn run_file_watcher(
    engine: Arc<VibeGraphEngine>,
    repo_path: PathBuf,
    repo_id: Option<String>,
    debounce_ms: u64,
) -> Result<()> {
    let canon_root = repo_path
        .canonicalize()
        .unwrap_or_else(|_| repo_path.clone());

    let initial = engine.analyze(repo_id.as_deref(), &canon_root, true)?;
    let active_repo_id = initial.repo_id.clone();
    let rss_mb = current_process_rss_bytes() as f64 / (1024.0 * 1024.0);
    println!(
        "[vibegraph watch] Initial index ready for '{}' ({} nodes, {} edges, {}ms, RSS {:.1} MB). Watching {:?}...",
        active_repo_id, initial.nodes, initial.edges, initial.duration_ms, rss_mb, canon_root
    );

    let (tx, mut rx) = mpsc::unbounded_channel::<PathBuf>();

    let mut watcher = RecommendedWatcher::new(
        move |res: notify::Result<Event>| {
            if let Ok(event) = res {
                if matches!(
                    event.kind,
                    EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_)
                ) {
                    for p in event.paths {
                        if !is_ignored_watch_path(&p)
                            && LanguageId::from_path(&p).is_some()
                        {
                            let _ = tx.send(p);
                        }
                    }
                }
            }
        },
        Config::default(),
    )
    .context("failed to initialize filesystem watcher")?;

    watcher
        .watch(&canon_root, RecursiveMode::Recursive)
        .with_context(|| format!("failed to watch directory {:?}", canon_root))?;

    let debounce = Duration::from_millis(debounce_ms.clamp(50, 10_000));

    loop {
        tokio::select! {
            Some(first_path) = rx.recv() => {
                let mut touched = HashSet::new();
                touched.insert(first_path);

                // Coalesce burst of file save events within debounce window
                let deadline = tokio::time::Instant::now() + debounce;
                while let Ok(Some(next_path)) = tokio::time::timeout_at(deadline, rx.recv()).await {
                    touched.insert(next_path);
                }

                let rel_files: Vec<String> = touched
                    .into_iter()
                    .map(|p| {
                        p.strip_prefix(&canon_root)
                            .unwrap_or(&p)
                            .to_string_lossy()
                            .replace('\\', "/")
                    })
                    .collect();

                let eng = engine.clone();
                let rid = active_repo_id.clone();
                let root_clone = canon_root.clone();
                let rel_clone = rel_files.clone();

                let res = tokio::task::spawn_blocking(move || -> Result<_> {
                    let summary = eng.analyze(Some(&rid), &root_clone, true)?;
                    let chg = eng.detect_changes(
                        Some(&rid),
                        None,
                        None,
                        None,
                        None,
                        None,
                        Some(&rel_clone),
                        3,
                    )?;
                    Ok((summary, chg))
                })
                .await;

                match res {
                    Ok(Ok((sum, chg))) => {
                        let rss = current_process_rss_bytes() as f64 / (1024.0 * 1024.0);
                        println!(
                            "[vibegraph watch] Incremental sync in {}ms ({} changed files -> {} blast radius, risk={}, RSS {:.1} MB)",
                            sum.duration_ms,
                            rel_files.len(),
                            chg.impact.blast_radius_count,
                            chg.impact.risk_level,
                            rss
                        );
                    }
                    Ok(Err(e)) => eprintln!("[vibegraph watch] re-index warning: {}", e),
                    Err(e) => eprintln!("[vibegraph watch] task join error: {}", e),
                }
            }
            _ = tokio::signal::ctrl_c() => {
                println!("\n[vibegraph watch] Shutting down cleanly.");
                break;
            }
        }
    }

    Ok(())
}

pub fn is_ignored_watch_path(path: &Path) -> bool {
    path.components().any(|c| {
        let s = c.as_os_str().to_string_lossy();
        matches!(
            s.as_ref(),
            ".git"
                | "node_modules"
                | "target"
                | "dist"
                | "build"
                | ".vibegraph"
                | ".gitnexus"
                | "__pycache__"
                | ".venv"
        )
    })
}
