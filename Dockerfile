# syntax=docker/dockerfile:1
# ==============================================================================
# VibeGraph Next-Gen — Multi-Stage Self-Contained Build (Rust Core + Vue/Vite UI)
# Produces a single <40MB runtime container serving REST, SSE, MCP (/mcp), & Web
# ==============================================================================

FROM node:22-alpine AS web-builder
WORKDIR /build/web
COPY web/package*.json ./
RUN npm install --no-audit --no-fund
COPY web/ ./
RUN npm run build

FROM rust:1.90-slim-bookworm AS rust-builder
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential pkg-config ca-certificates git \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /build
COPY Cargo.toml ./
COPY crates/ ./crates/
RUN cargo build --release -p vg-cli --bin vibegraph

FROM debian:bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates git curl \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=rust-builder /build/target/release/vibegraph /usr/local/bin/vibegraph
COPY --from=web-builder /build/web/dist /app/web/dist

ENV VIBEGRAPH_HOST=0.0.0.0 \
    VIBEGRAPH_PORT=8585 \
    VIBEGRAPH_WEB_DIST=/app/web/dist \
    VIBEGRAPH_DATA_DIR=/data/.vibegraph

VOLUME ["/data", "/repos"]
EXPOSE 8585

HEALTHCHECK --interval=15s --timeout=5s --start-period=5s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8585/api/v1/health || exit 1

ENTRYPOINT ["vibegraph"]
CMD ["serve", "--host", "0.0.0.0", "--port", "8585", "--web-dir", "/app/web/dist"]
