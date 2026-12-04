import type {
  AgentTask,
  ExecutionFlow,
  FunctionalCluster,
  GraphSnapshot,
  LanguageId,
  PdgImpactReport,
  PdgIndexData,
  PdgQueryMode,
  PdgQueryReport,
  RelationEdge,
  RelationKind,
  SymbolKind,
  SymbolNode,
  TaintExplainReport,
  TaskDagSnapshot,
  VibeGraphSseEvent,
} from '@/types/vibegraph'

interface RawSeedNode {
  key: string
  name: string
  qualified: string
  kind: SymbolKind
  language: LanguageId
  file: string
  lines: [number, number]
  cluster: string
  sig: string
  doc: string
  source: string
  exported?: boolean
}

const REPO_ID = 'vibegraph-polyglot-2.0'

function makeNode(seed: RawSeedNode): SymbolNode {
  const id = `${REPO_ID}::${seed.file}::${seed.kind}::${seed.qualified}`
  return {
    id,
    name: seed.name,
    qualified_name: seed.qualified,
    kind: seed.kind,
    language: seed.language,
    file_path: seed.file,
    start_line: seed.lines[0],
    end_line: seed.lines[1],
    signature: seed.sig,
    doc_comment: seed.doc,
    visibility: seed.exported === false ? 'private' : 'public',
    is_exported: seed.exported !== false,
    cluster_id: seed.cluster,
    metadata: {
      key: seed.key,
      source: seed.source,
    },
  }
}

const SEED_NODES: RawSeedNode[] = [
  // ── Cluster 1: Rust CPG Core & Graph Engine (Rust) ──────────────────────────
  {
    key: 'rs_indexer',
    name: 'WorkspaceIndexer::index_directory',
    qualified: 'vg_lang::indexer::WorkspaceIndexer::index_directory',
    kind: 'method',
    language: 'rust',
    file: 'crates/vg-lang/src/indexer.rs',
    lines: [42, 118],
    cluster: 'cluster-cpg-engine',
    sig: 'pub fn index_directory(&self, repo_id: &str, root: &Path, prev: &HashMap<String, FileDigest>) -> Result<IndexBatch>',
    doc: 'Walks repository files in parallel via ignore + rayon, computing SHA-256 digests and running Tree-sitter .scm extractors.',
    source: `pub fn index_directory(\n    &self,\n    repo_id: &str,\n    root: &Path,\n    prev_digests: &HashMap<String, FileDigest>,\n) -> Result<IndexBatch> {\n    let candidates = collect_tracked_files(root)?;\n    let extracted: Vec<ExtractedFile> = candidates\n        .par_iter()\n        .filter_map(|path| self.extract_if_changed(repo_id, path, prev_digests).ok())\n        .collect();\n    Ok(IndexBatch::from_extracted(extracted, prev_digests))\n}`,
  },
  {
    key: 'rs_ts_extract',
    name: 'extract_source',
    qualified: 'vg_lang::extractor::extract_source',
    kind: 'function',
    language: 'rust',
    file: 'crates/vg-lang/src/extractor.rs',
    lines: [19, 88],
    cluster: 'cluster-cpg-engine',
    sig: 'pub fn extract_source(repo_id: &str, rel_path: &str, source: &str, lang: LanguageId) -> Result<ExtractedFile>',
    doc: 'Executes compiled Tree-sitter S-expression queries for 12+ languages to emit canonical SymbolNode and UnresolvedRef items.',
    source: `pub fn extract_source(repo_id: &str, rel_path: &str, source: &str, lang: LanguageId) -> Result<ExtractedFile> {\n    let mut parser = tree_sitter::Parser::new();\n    parser.set_language(&grammar_for(lang)?)?;\n    let tree = parser.parse(source, None).context("AST parse failed")?;\n    run_scm_captures(repo_id, rel_path, source.as_bytes(), &tree, lang)\n}`,
  },
  {
    key: 'rs_code_graph',
    name: 'CodeGraph',
    qualified: 'vg_graph::graph::CodeGraph',
    kind: 'struct',
    language: 'rust',
    file: 'crates/vg-graph/src/graph.rs',
    lines: [14, 62],
    cluster: 'cluster-cpg-engine',
    sig: 'pub struct CodeGraph { inner: StableDiGraph<SymbolNode, RelationEdge>, index: HashMap<String, NodeIndex> }',
    doc: 'In-memory directed Code Property Graph backed by petgraph::StableDiGraph with O(1) symbol lookup.',
    source: `pub struct CodeGraph {\n    pub repo_id: String,\n    inner: StableDiGraph<SymbolNode, RelationEdge>,\n    by_id: HashMap<String, NodeIndex>,\n    clusters: Vec<FunctionalCluster>,\n    processes: Vec<ExecutionFlow>,\n}`,
  },
  {
    key: 'rs_compute_impact',
    name: 'CodeGraph::compute_impact',
    qualified: 'vg_graph::impact::CodeGraph::compute_impact',
    kind: 'method',
    language: 'rust',
    file: 'crates/vg-graph/src/impact.rs',
    lines: [31, 142],
    cluster: 'cluster-cpg-engine',
    sig: 'pub fn compute_impact(&self, target: &str, dir: ImpactDirection, max_depth: usize, min_conf: f32, profile: ImpactProfile) -> ImpactReport',
    doc: 'Runs confidence-weighted multi-hop BFS across callers/callees and scores blast radius LOW/MEDIUM/HIGH/CRITICAL.',
    source: `pub fn compute_impact(\n    &self,\n    target: &str,\n    direction: ImpactDirection,\n    max_depth: usize,\n    min_confidence: f32,\n    profile: ImpactProfile,\n) -> ImpactReport {\n    let seeds = self.resolve_target_nodes(target);\n    let hops = self.traverse_weighted_bfs(&seeds, direction, max_depth, min_confidence, profile);\n    ImpactScorer::evaluate(&self.repo_id, target, seeds, hops, direction, max_depth)\n}`,
  },
  {
    key: 'rs_louvain',
    name: 'detect_functional_clusters',
    qualified: 'vg_graph::clusters::detect_functional_clusters',
    kind: 'function',
    language: 'rust',
    file: 'crates/vg-graph/src/clusters.rs',
    lines: [22, 105],
    cluster: 'cluster-cpg-engine',
    sig: 'pub fn detect_functional_clusters(graph: &CodeGraph) -> Vec<FunctionalCluster>',
    doc: 'Modularity-maximizing Louvain community detection grouping tightly coupled symbols into functional clusters.',
    source: `pub fn detect_functional_clusters(graph: &CodeGraph) -> Vec<FunctionalCluster> {\n    let modularity_partition = louvain_phase_one(graph.petgraph(), 1.0);\n    synthesize_cluster_labels(graph, modularity_partition)\n}`,
  },
  {
    key: 'rs_trace_flows',
    name: 'trace_execution_flows',
    qualified: 'vg_graph::processes::trace_execution_flows',
    kind: 'function',
    language: 'rust',
    file: 'crates/vg-graph/src/processes.rs',
    lines: [18, 96],
    cluster: 'cluster-cpg-engine',
    sig: 'pub fn trace_execution_flows(graph: &CodeGraph) -> Vec<ExecutionFlow>',
    doc: 'Discovers HTTP route, CLI, and public entry points and traces bounded acyclic call chains across clusters.',
    source: `pub fn trace_execution_flows(graph: &CodeGraph) -> Vec<ExecutionFlow> {\n    graph.entry_points()\n        .into_iter()\n        .map(|entry| walk_call_spine(graph, entry, 8))\n        .filter(|flow| flow.steps.len() >= 2)\n        .collect()\n}`,
  },

  // ── Cluster 2: Axum REST + SSE + MCP Server (Rust) ──────────────────────────
  {
    key: 'rs_api_impact',
    name: 'post_impact_handler',
    qualified: 'vg_server::routes::post_impact_handler',
    kind: 'route',
    language: 'rust',
    file: 'crates/vg-server/src/routes.rs',
    lines: [88, 134],
    cluster: 'cluster-mcp-server',
    sig: 'pub async fn post_impact_handler(State(state): State<AppState>, Json(req): Json<ImpactRequest>) -> Json<ImpactReport>',
    doc: 'POST /api/v1/impact endpoint serving Web Studio and n8n blast-radius gates; emits SSE alert when risk >= HIGH.',
    source: `pub async fn post_impact_handler(\n    State(state): State<Arc<AppState>>,\n    Json(req): Json<ImpactRequest>,\n) -> Result<Json<ImpactReport>, ApiError> {\n    let report = state.compute_repo_impact(&req)?;\n    if matches!(report.risk_level, RiskLevel::High | RiskLevel::Critical) {\n        state.events.publish_blast_alert(&report);\n    }\n    Ok(Json(report))\n}`,
  },
  {
    key: 'rs_api_analyze',
    name: 'post_analyze_handler',
    qualified: 'vg_server::routes::post_analyze_handler',
    kind: 'route',
    language: 'rust',
    file: 'crates/vg-server/src/routes.rs',
    lines: [40, 86],
    cluster: 'cluster-mcp-server',
    sig: 'pub async fn post_analyze_handler(State(state): State<AppState>, Json(req): Json<AnalyzeRequest>) -> Json<AnalyzeResponse>',
    doc: 'POST /api/v1/analyze triggers full or incremental SHA-256 repository indexing and broadcasts index_completed on SSE.',
    source: `pub async fn post_analyze_handler(\n    State(state): State<Arc<AppState>>,\n    Json(req): Json<AnalyzeRequest>,\n) -> Result<Json<AnalyzeResponse>, ApiError> {\n    let summary = state.index_repository(&req.path, req.incremental.unwrap_or(true)).await?;\n    state.events.publish_index_completed(&summary);\n    Ok(Json(summary))\n}`,
  },
  {
    key: 'rs_mcp_dispatch',
    name: 'McpRouter::dispatch_rpc',
    qualified: 'vg_mcp::server::McpRouter::dispatch_rpc',
    kind: 'method',
    language: 'rust',
    file: 'crates/vg-mcp/src/server.rs',
    lines: [55, 148],
    cluster: 'cluster-mcp-server',
    sig: 'pub async fn dispatch_rpc(&self, req: JsonRpcRequest) -> JsonRpcResponse',
    doc: 'JSON-RPC 2.0 Model Context Protocol dispatcher over stdio and Streamable HTTP (/mcp) for AI agents and n8n.',
    source: `pub async fn dispatch_rpc(&self, req: JsonRpcRequest) -> JsonRpcResponse {\n    match req.method.as_str() {\n        "tools/list" => self.list_vibegraph_tools(req.id),\n        "tools/call" => self.invoke_tool(req.id, req.params).await,\n        "resources/read" => self.read_repo_resource(req.id, req.params),\n        _ => JsonRpcResponse::method_not_found(req.id),\n    }\n}`,
  },
  {
    key: 'rs_hybrid_search',
    name: 'HybridIndex::search',
    qualified: 'vg_index::hybrid::HybridIndex::search',
    kind: 'method',
    language: 'rust',
    file: 'crates/vg-index/src/hybrid.rs',
    lines: [64, 129],
    cluster: 'cluster-mcp-server',
    sig: 'pub fn search(&self, query: &str, limit: usize) -> Vec<SearchHit>',
    doc: 'Reciprocal Rank Fusion (RRF) combining BM25 lexical scoring over camelCase/snake_case tokens with dense vector cosine similarity.',
    source: `pub fn search(&self, query: &str, limit: usize) -> Vec<SearchHit> {\n    let lexical = self.bm25_scorer.query(query, limit * 2);\n    let semantic = self.vector_index.ann_search(query, limit * 2);\n    reciprocal_rank_fusion(lexical, semantic, 60.0, limit)\n}`,
  },

  // ── Cluster 3: TypeScript/JS Web Studio & n8n Automation ────────────────────
  {
    key: 'ts_n8n_node',
    name: 'VibeGraph.execute',
    qualified: 'n8n_nodes_vibegraph.VibeGraph.execute',
    kind: 'method',
    language: 'typescript',
    file: 'integrations/n8n/n8n-nodes-vibegraph/nodes/VibeGraph/VibeGraph.node.ts',
    lines: [112, 214],
    cluster: 'cluster-ts-automation',
    sig: 'async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]>',
    doc: 'Executes VibeGraph operations inside n8n workflows (Analyze, Impact Blast Radius, Query Flows, Context, Changes, Explain Failure).',
    source: `async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {\n  const operation = this.getNodeParameter('operation', 0) as string;\n  const credentials = await this.getCredentials('vibeGraphApi');\n  const response = await invokeVibeGraphEndpoint(this, credentials.baseUrl as string, operation);\n  return [this.helpers.returnJsonArray(response)];\n}`,
  },
  {
    key: 'ts_n8n_trigger',
    name: 'VibeGraphTrigger.webhook',
    qualified: 'n8n_nodes_vibegraph.VibeGraphTrigger.webhook',
    kind: 'method',
    language: 'typescript',
    file: 'integrations/n8n/n8n-nodes-vibegraph/nodes/VibeGraphTrigger/VibeGraphTrigger.node.ts',
    lines: [74, 142],
    cluster: 'cluster-ts-automation',
    sig: 'async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData>',
    doc: 'Receives live SSE/webhook events from vg-server and triggers n8n PR review or Slack escalation on HIGH/CRITICAL blast radius.',
    source: `async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {\n  const body = this.getBodyData() as VibeGraphWebhookPayload;\n  if (!matchesSeverityFilter(body.risk_level, this.getNodeParameter('minRisk', 'HIGH'))) {\n    return { noWebhookResponse: true };\n  }\n  return { workflowData: [this.helpers.returnJsonArray([body])] };\n}`,
  },
  {
    key: 'ts_studio_client',
    name: 'VgStudioClient.fetchImpact',
    qualified: 'web.services.VgStudioClient.fetchImpact',
    kind: 'method',
    language: 'typescript',
    file: 'web/src/services/vgApi.ts',
    lines: [95, 132],
    cluster: 'cluster-ts-automation',
    sig: 'async fetchImpact(params: ImpactQueryParams): Promise<ImpactReport>',
    doc: 'Queries POST /api/v1/impact on vg-server with automatic graceful fallback to the local in-browser CPG engine.',
    source: `async fetchImpact(params: ImpactQueryParams): Promise<ImpactReport> {\n  const res = await this.request<ImpactReport>('/api/v1/impact', {\n    method: 'POST',\n    body: JSON.stringify(params),\n  });\n  return normalizeImpactReport(res);\n}`,
  },
  {
    key: 'js_edge_worker',
    name: 'normalizeGitWebhookPayload',
    qualified: 'edge.webhook.normalizeGitWebhookPayload',
    kind: 'function',
    language: 'javascript',
    file: 'integrations/n8n/scripts/webhook-relay.mjs',
    lines: [12, 54],
    cluster: 'cluster-ts-automation',
    sig: 'export function normalizeGitWebhookPayload(headers, rawBody)',
    doc: 'Normalizes GitHub pull_request and GitLab Merge Request webhook payloads into canonical changed_files lists.',
    source: `export function normalizeGitWebhookPayload(headers, rawBody) {\n  const event = headers['x-github-event'] || headers['x-gitlab-event'] || 'push';\n  const files = extractChangedFiles(rawBody);\n  return { repo_id: rawBody.repository?.name ?? 'default', changed_files: files, event };\n}`,
  },

  // ── Cluster 4: Java & Kotlin Enterprise Domain Services ─────────────────────
  {
    key: 'java_ledger_ctrl',
    name: 'SettlementController.authorizeTransfer',
    qualified: 'com.vibegraph.fin.SettlementController.authorizeTransfer',
    kind: 'route',
    language: 'java',
    file: 'services/ledger-java/src/main/java/com/vibegraph/fin/SettlementController.java',
    lines: [48, 92],
    cluster: 'cluster-jvm-domain',
    sig: '@PostMapping("/v1/settlements/authorize") public ResponseEntity<TransferReceipt> authorizeTransfer(@RequestBody TransferCmd cmd)',
    doc: 'Spring Boot REST entry point validating idempotency keys and delegating ledger settlement.',
    source: `@PostMapping("/v1/settlements/authorize")\npublic ResponseEntity<TransferReceipt> authorizeTransfer(@Valid @RequestBody TransferCmd cmd) {\n    riskPolicyGuard.assertWithinExposure(cmd.accountId(), cmd.amountCents());\n    TransferReceipt receipt = ledgerEngine.commitAtomicJournal(cmd);\n    return ResponseEntity.ok(receipt);\n}`,
  },
  {
    key: 'java_ledger_engine',
    name: 'LedgerEngine.commitAtomicJournal',
    qualified: 'com.vibegraph.fin.LedgerEngine.commitAtomicJournal',
    kind: 'method',
    language: 'java',
    file: 'services/ledger-java/src/main/java/com/vibegraph/fin/LedgerEngine.java',
    lines: [63, 128],
    cluster: 'cluster-jvm-domain',
    sig: '@Transactional public TransferReceipt commitAtomicJournal(TransferCmd cmd)',
    doc: 'Core double-entry journal writer; high-criticality shared dependency across JVM, Kotlin, C#, and Ruby billing flows.',
    source: `@Transactional(isolation = Isolation.SERIALIZABLE)\npublic TransferReceipt commitAtomicJournal(TransferCmd cmd) {\n    AccountSnapshot debit = accountRepo.lockForUpdate(cmd.sourceAccount());\n    debit.ensureSufficientFunds(cmd.amountCents());\n    long txSeq = nativeCrcHasher.computeJournalSeal(cmd.idempotencyKey(), cmd.amountCents());\n    return journalStore.appendDoubleEntry(debit, cmd.targetAccount(), cmd.amountCents(), txSeq);\n}`,
  },
  {
    key: 'kt_risk_guard',
    name: 'RiskPolicyGuard.assertWithinExposure',
    qualified: 'com.vibegraph.fin.risk.RiskPolicyGuard.assertWithinExposure',
    kind: 'method',
    language: 'kotlin',
    file: 'services/risk-kotlin/src/main/kotlin/com/vibegraph/fin/risk/RiskPolicyGuard.kt',
    lines: [27, 69],
    cluster: 'cluster-jvm-domain',
    sig: 'fun assertWithinExposure(accountId: String, amountCents: Long): ExposureVerdict',
    doc: 'Kotlin coroutine-aware real-time velocity & anomaly policy evaluator calling Python ML fraud scorer.',
    source: `fun assertWithinExposure(accountId: String, amountCents: Long): ExposureVerdict {\n    val score = anomalyGrpcClient.scoreTransaction(accountId, amountCents)\n    if (score >= 0.85) {\n        throw HighRiskExposureException("Velocity score $score exceeds threshold for $accountId")\n    }\n    return ExposureVerdict.Approved(score)\n}`,
  },

  // ── Cluster 5: Python AI Embeddings & Anomaly Scorer ────────────────────────
  {
    key: 'py_fraud_scorer',
    name: 'AnomalyScorer.score_transaction',
    qualified: 'ml_service.scorer.AnomalyScorer.score_transaction',
    kind: 'method',
    language: 'python',
    file: 'services/ml-python/ml_service/scorer.py',
    lines: [34, 82],
    cluster: 'cluster-py-ai',
    sig: 'def score_transaction(self, account_id: str, amount_cents: int) -> float:',
    doc: 'Computes real-time graph-neural-network risk probability using structural feature embeddings.',
    source: `def score_transaction(self, account_id: str, amount_cents: int) -> float:\n    vec = self.embedder.encode_account_subgraph(account_id)\n    norm_amt = math.log1p(max(amount_cents, 0)) / 18.0\n    logits = self.onnx_session.run(None, {"subgraph": vec, "amount": norm_amt})\n    return float(logits[0])`,
  },
  {
    key: 'py_code_embedder',
    name: 'CodeEmbedder.encode_account_subgraph',
    qualified: 'ml_service.embeddings.CodeEmbedder.encode_account_subgraph',
    kind: 'method',
    language: 'python',
    file: 'services/ml-python/ml_service/embeddings.py',
    lines: [19, 60],
    cluster: 'cluster-py-ai',
    sig: 'def encode_account_subgraph(self, entity_key: str) -> list[float]:',
    doc: 'Generates normalized 384-dim embeddings using C++ SIMD cosine kernel acceleration.',
    source: `def encode_account_subgraph(self, entity_key: str) -> list[float]:\n    raw_tokens = self.feature_store.fetch_neighborhood(entity_key)\n    dense = self.model.encode(raw_tokens)\n    return simd_l2_normalize(dense)`,
  },

  // ── Cluster 6: Go Edge Gateway & C/C++ Native Acceleration ──────────────────
  {
    key: 'go_edge_proxy',
    name: 'EdgeGateway.ServeHTTP',
    qualified: 'gateway.proxy.EdgeGateway.ServeHTTP',
    kind: 'method',
    language: 'go',
    file: 'services/gateway-go/internal/proxy/gateway.go',
    lines: [52, 110],
    cluster: 'cluster-systems-edge',
    sig: 'func (g *EdgeGateway) ServeHTTP(w http.ResponseWriter, r *http.Request)',
    doc: 'Zero-allocation Go edge router enforcing mTLS, token-bucket rate limits, and routing to Rust/JVM backends.',
    source: `func (g *EdgeGateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {\n\tctx, span := g.tracer.Start(r.Context(), "EdgeGateway.ServeHTTP")\n\tdefer span.End()\n\tif !g.limiter.Allow(r.RemoteAddr) {\n\t\thttp.Error(w, "rate limit exceeded", http.StatusTooManyRequests)\n\t\treturn\n\t}\n\tg.dispatchUpstream(ctx, w, r)\n}`,
  },
  {
    key: 'cpp_simd_kernel',
    name: 'simd_l2_normalize',
    qualified: 'vg_native::simd::simd_l2_normalize',
    kind: 'function',
    language: 'cpp',
    file: 'native/simd-cpp/src/vector_norm.cpp',
    lines: [16, 58],
    cluster: 'cluster-systems-edge',
    sig: 'std::vector<float> simd_l2_normalize(std::span<const float> input)',
    doc: 'AVX2/NEON vectorized L2 normalization and cosine similarity routine shared by vg-index and Python ML.',
    source: `std::vector<float> simd_l2_normalize(std::span<const float> input) {\n    float sum_sq = c_dot_product_f32(input.data(), input.data(), input.size());\n    const float inv_norm = sum_sq > 1e-12f ? (1.0f / std::sqrt(sum_sq)) : 0.0f;\n    std::vector<float> out(input.size());\n    for (size_t i = 0; i < input.size(); ++i) out[i] = input[i] * inv_norm;\n    return out;\n}`,
  },
  {
    key: 'c_crc_seal',
    name: 'c_dot_product_f32',
    qualified: 'c_dot_product_f32',
    kind: 'function',
    language: 'c',
    file: 'native/crc-c/src/fast_math.c',
    lines: [11, 44],
    cluster: 'cluster-systems-edge',
    sig: 'float c_dot_product_f32(const float* a, const float* b, size_t len)',
    doc: 'Unrolled C99 FMA kernel and CRC64 seal primitive invoked across Rust/C++/Java JNI boundaries.',
    source: `float c_dot_product_f32(const float* a, const float* b, size_t len) {\n    float acc0 = 0.0f, acc1 = 0.0f;\n    size_t i = 0;\n    for (; i + 1 < len; i += 2) {\n        acc0 += a[i] * b[i];\n        acc1 += a[i + 1] * b[i + 1];\n    }\n    if (i < len) acc0 += a[i] * b[i];\n    return acc0 + acc1;\n}`,
  },

  // ── Cluster 7: C#, Ruby, PHP, Swift Client & Billing Integrations ───────────
  {
    key: 'cs_audit_sink',
    name: 'ComplianceLedgerSink.PublishAuditAsync',
    qualified: 'VibeGraph.Compliance.ComplianceLedgerSink.PublishAuditAsync',
    kind: 'method',
    language: 'csharp',
    file: 'services/compliance-csharp/ComplianceLedgerSink.cs',
    lines: [29, 76],
    cluster: 'cluster-client-channels',
    sig: 'public async Task<AuditAck> PublishAuditAsync(TransferReceipt receipt, CancellationToken ct)',
    doc: '.NET 9 immutable SOC2 compliance event publisher subscribed to ledger journal commits.',
    source: `public async Task<AuditAck> PublishAuditAsync(TransferReceipt receipt, CancellationToken ct)\n{\n    ArgumentNullException.ThrowIfNull(receipt);\n    var envelope = AuditEnvelope.FromTransfer(receipt, TimeProvider.System.GetUtcNow());\n    await _wormStorage.AppendSignedAsync(envelope, ct);\n    return new AuditAck(envelope.SequenceId, true);\n}`,
  },
  {
    key: 'rb_invoice_job',
    name: 'InvoiceReconciler#perform',
    qualified: 'Billing::InvoiceReconciler#perform',
    kind: 'method',
    language: 'ruby',
    file: 'services/billing-ruby/app/jobs/invoice_reconciler.rb',
    lines: [14, 51],
    cluster: 'cluster-client-channels',
    sig: 'def perform(settlement_batch_id, dry_run: false)',
    doc: 'Sidekiq background worker reconciling settled ledger journals with customer subscription invoices.',
    source: `def perform(settlement_batch_id, dry_run: false)\n  receipts = LedgerGatewayClient.fetch_batch(settlement_batch_id)\n  receipts.each do |receipt|\n    InvoiceRecord.mark_settled!(receipt.external_ref, receipt.amount_cents) unless dry_run\n  end\nend`,
  },
  {
    key: 'php_webhook_ctrl',
    name: 'MerchantWebhookController::dispatchPartnerCallback',
    qualified: 'App\\Http\\Controllers\\MerchantWebhookController::dispatchPartnerCallback',
    kind: 'method',
    language: 'php',
    file: 'services/merchant-php/app/Http/Controllers/MerchantWebhookController.php',
    lines: [24, 67],
    cluster: 'cluster-client-channels',
    sig: 'public function dispatchPartnerCallback(Request $request): JsonResponse',
    doc: 'Laravel partner portal webhook dispatcher verifying HMAC-SHA256 signatures and forwarding transfer commands.',
    source: `public function dispatchPartnerCallback(Request $request): JsonResponse\n{\n    $this->hmacVerifier->verifyHeader($request->header('X-VG-Signature'), $request->getContent());\n    $payload = $request->validate(['account_id' => 'required|string', 'amount_cents' => 'required|integer']);\n    $receipt = $this->gatewayHttp->post('/v1/settlements/authorize', $payload);\n    return response()->json(['status' => 'dispatched', 'receipt' => $receipt]);\n}`,
  },
  {
    key: 'swift_ios_sdk',
    name: 'VibeWalletClient.submitTransfer',
    qualified: 'VibeWalletSDK.VibeWalletClient.submitTransfer',
    kind: 'method',
    language: 'swift',
    file: 'clients/ios-swift/Sources/VibeWalletSDK/VibeWalletClient.swift',
    lines: [31, 78],
    cluster: 'cluster-client-channels',
    sig: 'public func submitTransfer(accountId: String, amountCents: Int64) async throws -> TransferReceipt',
    doc: 'Swift 6 actor-isolated iOS client signing transfer intents with Secure Enclave keys via Go EdgeGateway.',
    source: `public func submitTransfer(accountId: String, amountCents: Int64) async throws -> TransferReceipt {\n    let signedReq = try await enclaveSigner.signTransfer(accountId: accountId, amountCents: amountCents)\n    let (data, _) = try await urlSession.upload(for: gatewayEndpoint, from: signedReq)\n    return try JSONDecoder().decode(TransferReceipt.self, from: data)\n}`,
  },
]

const NODE_MAP = new Map<string, SymbolNode>()
const DEMO_NODES: SymbolNode[] = SEED_NODES.map((seed) => {
  const node = makeNode(seed)
  NODE_MAP.set(seed.key, node)
  return node
})

function idOf(key: string): string {
  const found = NODE_MAP.get(key)
  if (!found) throw new Error(`Missing demo seed key: ${key}`)
  return found.id
}

function edge(
  fromKey: string,
  toKey: string,
  kind: RelationKind,
  confidence = 0.95,
  line = 48,
  callSite?: string,
): RelationEdge {
  return {
    source_id: idOf(fromKey),
    target_id: idOf(toKey),
    kind,
    confidence,
    line,
    call_site: callSite ?? `${fromKey} -> ${toKey}`,
  }
}

const DEMO_EDGES: RelationEdge[] = [
  // Rust CPG & Server Spine
  edge('rs_api_analyze', 'rs_indexer', 'calls', 0.99, 52, 'state.index_repository(...)'),
  edge('rs_indexer', 'rs_ts_extract', 'calls', 0.98, 68, 'self.extract_if_changed(...)'),
  edge('rs_api_analyze', 'rs_code_graph', 'writes', 0.95, 58, 'CodeGraph::from_extracted(...)'),
  edge('rs_code_graph', 'rs_louvain', 'calls', 0.96, 39, 'detect_functional_clusters(self)'),
  edge('rs_code_graph', 'rs_trace_flows', 'calls', 0.96, 42, 'trace_execution_flows(self)'),
  edge('rs_api_impact', 'rs_compute_impact', 'calls', 0.99, 102, 'graph.compute_impact(...)'),
  edge('rs_compute_impact', 'rs_code_graph', 'reads', 0.99, 54, 'self.traverse_weighted_bfs(...)'),
  edge('rs_mcp_dispatch', 'rs_compute_impact', 'calls', 0.97, 89, 'vibegraph_impact(...)'),
  edge('rs_mcp_dispatch', 'rs_hybrid_search', 'calls', 0.97, 94, 'vibegraph_query(...)'),
  edge('rs_hybrid_search', 'cpp_simd_kernel', 'calls', 0.91, 82, 'ffi::simd_l2_normalize(...)'),

  // TypeScript Studio + n8n Automation -> vg-server / vg-mcp
  edge('ts_studio_client', 'rs_api_impact', 'calls', 0.96, 108, 'POST /api/v1/impact'),
  edge('ts_studio_client', 'rs_api_analyze', 'calls', 0.96, 74, 'POST /api/v1/analyze'),
  edge('ts_n8n_node', 'rs_api_impact', 'calls', 0.98, 154, 'invokeVibeGraphEndpoint("impact")'),
  edge('ts_n8n_node', 'rs_api_analyze', 'calls', 0.95, 148, 'invokeVibeGraphEndpoint("analyze")'),
  edge('ts_n8n_node', 'rs_mcp_dispatch', 'calls', 0.93, 179, 'POST /mcp tools/call'),
  edge('js_edge_worker', 'ts_n8n_trigger', 'calls', 0.92, 38, 'forwardNormalizedWebhook(...)'),
  edge('rs_api_impact', 'ts_n8n_trigger', 'handles_route', 0.9, 114, 'SSE blast_radius_alert'),

  // Multi-language Polyglot Enterprise Mesh -> Go -> Java -> Kotlin -> Python -> C++ -> C
  edge('swift_ios_sdk', 'go_edge_proxy', 'calls', 0.94, 52, 'POST /v1/settlements/authorize'),
  edge('php_webhook_ctrl', 'go_edge_proxy', 'calls', 0.93, 49, 'gatewayHttp->post(...)'),
  edge('go_edge_proxy', 'java_ledger_ctrl', 'calls', 0.97, 88, 'dispatchUpstream -> ledger-java'),
  edge('go_edge_proxy', 'rs_api_impact', 'calls', 0.91, 92, 'dispatchUpstream -> vg-server'),
  edge('java_ledger_ctrl', 'kt_risk_guard', 'calls', 0.99, 61, 'riskPolicyGuard.assertWithinExposure(...)'),
  edge('java_ledger_ctrl', 'java_ledger_engine', 'calls', 0.99, 63, 'ledgerEngine.commitAtomicJournal(...)'),
  edge('kt_risk_guard', 'py_fraud_scorer', 'calls', 0.94, 41, 'anomalyGrpcClient.scoreTransaction(...)'),
  edge('py_fraud_scorer', 'py_code_embedder', 'calls', 0.97, 48, 'self.embedder.encode_account_subgraph(...)'),
  edge('py_code_embedder', 'cpp_simd_kernel', 'calls', 0.95, 42, 'simd_l2_normalize(dense)'),
  edge('cpp_simd_kernel', 'c_crc_seal', 'calls', 0.99, 28, 'c_dot_product_f32(...)'),
  edge('java_ledger_engine', 'c_crc_seal', 'calls', 0.92, 87, 'nativeCrcHasher.computeJournalSeal(...)'),
  edge('java_ledger_engine', 'cs_audit_sink', 'calls', 0.93, 108, 'complianceBus.PublishAuditAsync(...)'),
  edge('rb_invoice_job', 'java_ledger_engine', 'calls', 0.9, 27, 'LedgerGatewayClient.fetch_batch(...)'),
]

const DEMO_CLUSTERS: FunctionalCluster[] = [
  {
    cluster_id: 'cluster-cpg-engine',
    label: 'Rust CPG & Petgraph Engine',
    cohesion_score: 0.94,
    member_ids: [
      idOf('rs_indexer'),
      idOf('rs_ts_extract'),
      idOf('rs_code_graph'),
      idOf('rs_compute_impact'),
      idOf('rs_louvain'),
      idOf('rs_trace_flows'),
    ],
    dominant_files: [
      'crates/vg-lang/src/indexer.rs',
      'crates/vg-graph/src/impact.rs',
      'crates/vg-graph/src/clusters.rs',
    ],
    keywords: ['tree-sitter', 'petgraph', 'blast-radius', 'louvain', 'cpg'],
  },
  {
    cluster_id: 'cluster-mcp-server',
    label: 'Axum REST, SSE & MCP Server',
    cohesion_score: 0.91,
    member_ids: [
      idOf('rs_api_impact'),
      idOf('rs_api_analyze'),
      idOf('rs_mcp_dispatch'),
      idOf('rs_hybrid_search'),
    ],
    dominant_files: [
      'crates/vg-server/src/routes.rs',
      'crates/vg-mcp/src/server.rs',
      'crates/vg-index/src/hybrid.rs',
    ],
    keywords: ['axum', 'sse', 'mcp', 'json-rpc', 'bm25-rrf'],
  },
  {
    cluster_id: 'cluster-ts-automation',
    label: 'Web Studio & n8n Automation',
    cohesion_score: 0.89,
    member_ids: [
      idOf('ts_n8n_node'),
      idOf('ts_n8n_trigger'),
      idOf('ts_studio_client'),
      idOf('js_edge_worker'),
    ],
    dominant_files: [
      'integrations/n8n/n8n-nodes-vibegraph/nodes/VibeGraph/VibeGraph.node.ts',
      'web/src/services/vgApi.ts',
    ],
    keywords: ['n8n', 'webhook', 'studio-ui', 'pr-gate', 'sse-trigger'],
  },
  {
    cluster_id: 'cluster-jvm-domain',
    label: 'JVM Settlement & Risk Guard',
    cohesion_score: 0.93,
    member_ids: [idOf('java_ledger_ctrl'), idOf('java_ledger_engine'), idOf('kt_risk_guard')],
    dominant_files: [
      'services/ledger-java/src/main/java/com/vibegraph/fin/LedgerEngine.java',
      'services/risk-kotlin/src/main/kotlin/com/vibegraph/fin/risk/RiskPolicyGuard.kt',
    ],
    keywords: ['settlement', 'double-entry', 'kotlin-risk', 'transactional'],
  },
  {
    cluster_id: 'cluster-py-ai',
    label: 'Python ML Embeddings & Fraud',
    cohesion_score: 0.92,
    member_ids: [idOf('py_fraud_scorer'), idOf('py_code_embedder')],
    dominant_files: [
      'services/ml-python/ml_service/scorer.py',
      'services/ml-python/ml_service/embeddings.py',
    ],
    keywords: ['onnx', 'embeddings', 'anomaly-score', 'subgraph'],
  },
  {
    cluster_id: 'cluster-systems-edge',
    label: 'Go Gateway & Native C/C++ SIMD',
    cohesion_score: 0.87,
    member_ids: [idOf('go_edge_proxy'), idOf('cpp_simd_kernel'), idOf('c_crc_seal')],
    dominant_files: [
      'services/gateway-go/internal/proxy/gateway.go',
      'native/simd-cpp/src/vector_norm.cpp',
      'native/crc-c/src/fast_math.c',
    ],
    keywords: ['mtls-gateway', 'avx2-simd', 'c99-fma', 'ffi'],
  },
  {
    cluster_id: 'cluster-client-channels',
    label: 'Polyglot Client & Compliance Channels',
    cohesion_score: 0.84,
    member_ids: [
      idOf('cs_audit_sink'),
      idOf('rb_invoice_job'),
      idOf('php_webhook_ctrl'),
      idOf('swift_ios_sdk'),
    ],
    dominant_files: [
      'services/compliance-csharp/ComplianceLedgerSink.cs',
      'services/billing-ruby/app/jobs/invoice_reconciler.rb',
      'clients/ios-swift/Sources/VibeWalletSDK/VibeWalletClient.swift',
    ],
    keywords: ['soc2-audit', 'sidekiq', 'partner-hmac', 'swift-actor'],
  },
]

function buildStep(index: number, key: string, confidence = 0.96) {
  const node = NODE_MAP.get(key)!
  return {
    step_index: index,
    symbol_id: node.id,
    qualified_name: node.qualified_name,
    file_path: node.file_path,
    line: node.start_line,
    confidence,
  }
}

const DEMO_PROCESSES: ExecutionFlow[] = [
  {
    process_id: 'proc-pr-blast-radius-gate',
    label: 'PR Webhook -> Blast-Radius Gate -> SSE Alert',
    entry_point_id: idOf('js_edge_worker'),
    entry_kind: 'Webhook / n8n Pipeline',
    steps: [
      buildStep(1, 'js_edge_worker', 0.95),
      buildStep(2, 'ts_n8n_node', 0.98),
      buildStep(3, 'rs_api_impact', 0.99),
      buildStep(4, 'rs_compute_impact', 0.99),
      buildStep(5, 'rs_code_graph', 0.99),
      buildStep(6, 'ts_n8n_trigger', 0.94),
    ],
    cluster_span: ['cluster-ts-automation', 'cluster-mcp-server', 'cluster-cpg-engine'],
  },
  {
    process_id: 'proc-incremental-cpg-index',
    label: 'Incremental SHA-256 Tree-sitter CPG Indexing',
    entry_point_id: idOf('rs_api_analyze'),
    entry_kind: 'HTTP POST /api/v1/analyze',
    steps: [
      buildStep(1, 'rs_api_analyze', 0.99),
      buildStep(2, 'rs_indexer', 0.99),
      buildStep(3, 'rs_ts_extract', 0.98),
      buildStep(4, 'rs_code_graph', 0.97),
      buildStep(5, 'rs_louvain', 0.96),
      buildStep(6, 'rs_trace_flows', 0.96),
    ],
    cluster_span: ['cluster-mcp-server', 'cluster-cpg-engine'],
  },
  {
    process_id: 'proc-mcp-hybrid-copilot',
    label: 'MCP AI Agent Hybrid RRF & SIMD Vector Query',
    entry_point_id: idOf('rs_mcp_dispatch'),
    entry_kind: 'MCP Streamable HTTP /mcp',
    steps: [
      buildStep(1, 'rs_mcp_dispatch', 0.99),
      buildStep(2, 'rs_hybrid_search', 0.97),
      buildStep(3, 'cpp_simd_kernel', 0.93),
      buildStep(4, 'c_crc_seal', 0.99),
    ],
    cluster_span: ['cluster-mcp-server', 'cluster-systems-edge'],
  },
  {
    process_id: 'proc-polyglot-settlement',
    label: 'Mobile Swift -> Go Gateway -> JVM Ledger -> ML & Audit',
    entry_point_id: idOf('swift_ios_sdk'),
    entry_kind: 'Cross-Language Payment Flow',
    steps: [
      buildStep(1, 'swift_ios_sdk', 0.95),
      buildStep(2, 'go_edge_proxy', 0.97),
      buildStep(3, 'java_ledger_ctrl', 0.99),
      buildStep(4, 'kt_risk_guard', 0.98),
      buildStep(5, 'py_fraud_scorer', 0.95),
      buildStep(6, 'java_ledger_engine', 0.99),
      buildStep(7, 'cs_audit_sink', 0.94),
    ],
    cluster_span: [
      'cluster-client-channels',
      'cluster-systems-edge',
      'cluster-jvm-domain',
      'cluster-py-ai',
    ],
  },
  {
    process_id: 'proc-partner-reconciliation',
    label: 'Partner PHP Webhook -> Ledger -> Ruby Sidekiq Invoice',
    entry_point_id: idOf('php_webhook_ctrl'),
    entry_kind: 'Partner Billing Pipeline',
    steps: [
      buildStep(1, 'php_webhook_ctrl', 0.94),
      buildStep(2, 'go_edge_proxy', 0.96),
      buildStep(3, 'java_ledger_ctrl', 0.98),
      buildStep(4, 'java_ledger_engine', 0.99),
      buildStep(5, 'rb_invoice_job', 0.91),
    ],
    cluster_span: ['cluster-client-channels', 'cluster-systems-edge', 'cluster-jvm-domain'],
  },
]

function computeBreakdown(nodes: SymbolNode[]): Partial<Record<LanguageId, number>> {
  const counts: Partial<Record<LanguageId, number>> = {}
  for (const node of nodes) {
    counts[node.language] = (counts[node.language] ?? 0) + 1
  }
  return counts
}

export const DEMO_GRAPH_SNAPSHOT: GraphSnapshot = {
  repo_id: REPO_ID,
  nodes: DEMO_NODES,
  edges: DEMO_EDGES,
  clusters: DEMO_CLUSTERS,
  processes: DEMO_PROCESSES,
  language_breakdown: computeBreakdown(DEMO_NODES),
}

export const INITIAL_SSE_EVENTS: VibeGraphSseEvent[] = [
  {
    id: 'evt-boot-1',
    event_type: 'index_completed',
    repo_id: REPO_ID,
    timestamp: new Date(Date.now() - 140_000).toISOString(),
    risk_level: 'LOW',
    summary:
      'Indexed 24 polyglot symbols across 13 languages (Rust, TS, JS, Java, Python, Go, C++, C, C#, Kotlin, Ruby, PHP, Swift) in 38ms.',
  },
  {
    id: 'evt-boot-2',
    event_type: 'blast_radius_alert',
    repo_id: REPO_ID,
    timestamp: new Date(Date.now() - 65_000).toISOString(),
    risk_level: 'CRITICAL',
    summary:
      'PR #418 modified c_dot_product_f32 (fast_math.c): CRITICAL upstream blast radius across 11 symbols & 3 execution flows.',
  },
  {
    id: 'evt-boot-3',
    event_type: 'architecture_drift',
    repo_id: REPO_ID,
    timestamp: new Date(Date.now() - 18_000).toISOString(),
    risk_level: 'MEDIUM',
    summary:
      'Cross-cluster coupling detected between cluster-jvm-domain and cluster-systems-edge via JNI seal boundary.',
  },
]

export const SAMPLE_STACKTRACE = `com.vibegraph.fin.risk.HighRiskExposureException: Velocity score 0.93 exceeds threshold for acct_9941
    at com.vibegraph.fin.risk.RiskPolicyGuard.assertWithinExposure(services/risk-kotlin/src/main/kotlin/com/vibegraph/fin/risk/RiskPolicyGuard.kt:34)
    at com.vibegraph.fin.SettlementController.authorizeTransfer(services/ledger-java/src/main/java/com/vibegraph/fin/SettlementController.java:51)
    at gateway.proxy.EdgeGateway.ServeHTTP(services/gateway-go/internal/proxy/gateway.go:63)
Caused by: ml_service.scorer.AnomalyScorer.score_transaction(services/ml-python/ml_service/scorer.py:40)
    at vg_native::simd::simd_l2_normalize(native/simd-cpp/src/vector_norm.cpp:21)`

export interface N8nWorkflowBlueprint {
  id: string
  filename: string
  title: string
  triggerType: string
  status: 'active' | 'ready'
  avgLatencyMs: number
  runs24h: number
  riskGate: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'INFO'
  description: string
  steps: string[]
  mcpToolsUsed: string[]
}

export const N8N_WORKFLOW_BLUEPRINTS: N8nWorkflowBlueprint[] = [
  {
    id: 'wf-01',
    filename: '01-github-pr-blast-radius-gate.json',
    title: 'GitHub/GitLab PR Blast-Radius Gate',
    triggerType: 'GitHub PR Webhook + VibeGraph Impact',
    status: 'active',
    avgLatencyMs: 310,
    runs24h: 42,
    riskGate: 'CRITICAL',
    description:
      'Intercepts pull requests, runs /api/v1/changes + /api/v1/impact, synthesizes an AI architectural review, and blocks merge on CRITICAL blast radius.',
    steps: [
      'GitHub PR Webhook',
      'VibeGraph: Detect Git Changes',
      'VibeGraph: Impact Analysis',
      'n8n AI Reviewer Agent',
      'PR Review Comment + Slack Gate',
    ],
    mcpToolsUsed: ['vibegraph_detect_changes', 'vibegraph_impact', 'vibegraph_context'],
  },
  {
    id: 'wf-02',
    filename: '02-ai-agent-mcp-codebase-copilot.json',
    title: 'AI Agent MCP Codebase Copilot',
    triggerType: 'Slack / Teams Mention -> Streamable HTTP /mcp',
    status: 'active',
    avgLatencyMs: 640,
    runs24h: 118,
    riskGate: 'INFO',
    description:
      'Connects n8n AI Agent directly to vg-mcp Streamable HTTP (/mcp) using MCP Client Tool for zero-hallucination polyglot architecture Q&A.',
    steps: [
      'Chat / Slack Trigger',
      'n8n AI Agent (LangChain)',
      'MCP Client Tool (/mcp)',
      'Cite Symbol + Execution Flows',
    ],
    mcpToolsUsed: ['vibegraph_query', 'vibegraph_context', 'vibegraph_rename_plan'],
  },
  {
    id: 'wf-03',
    filename: '03-sentry-incident-root-cause-triager.json',
    title: 'Sentry Incident Root-Cause Triager',
    triggerType: 'Error Alert Webhook -> Explain Failure Path',
    status: 'active',
    avgLatencyMs: 420,
    runs24h: 17,
    riskGate: 'HIGH',
    description:
      'Maps production stacktraces across polyglot call chains via /api/v1/explain-failure, identifies root-cause symbols, and opens enriched Linear/Jira tickets.',
    steps: [
      'Sentry Error Webhook',
      'VibeGraph: Explain Failure Path',
      'VibeGraph: Symbol 360 Context',
      'AI Root-Cause Synthesizer',
      'Create Linear Incident',
    ],
    mcpToolsUsed: ['vibegraph_explain_failure_path', 'vibegraph_context'],
  },
  {
    id: 'wf-04',
    filename: '04-live-git-sync-and-architecture-digest.json',
    title: 'Live Git Sync & Architecture Drift Digest',
    triggerType: 'VibeGraphTrigger SSE + Push Cron',
    status: 'ready',
    avgLatencyMs: 195,
    runs24h: 64,
    riskGate: 'MEDIUM',
    description:
      'Triggers incremental SHA-256 re-indexing on git push, tracks Louvain cluster cohesion drift, and posts daily polyglot tech-debt digests.',
    steps: [
      'VibeGraphTrigger (SSE Stream)',
      'VibeGraph: Analyze Incremental',
      'Cluster Cohesion Delta Check',
      'Architecture Digest Report',
    ],
    mcpToolsUsed: ['vibegraph_query', 'vibegraph_detect_changes'],
  },
]

export interface McpCatalogTool {
  name: string
  category: 'core' | 'legacy'
  route: string
  summary: string
  sampleArg: string
  sampleArgs: Record<string, unknown>
}

export const MCP_TOOLS_CATALOG: McpCatalogTool[] = [
  // ── 11 Canonical VibeGraph 2.0 Tools ──
  {
    name: 'vibegraph_impact',
    category: 'core',
    route: 'POST /api/v1/impact',
    summary: 'Multi-hop upstream/downstream blast-radius & CRITICAL risk scorer',
    sampleArg: 'c_dot_product_f32',
    sampleArgs: { target: 'c_dot_product_f32', direction: 'upstream', max_depth: 4 },
  },
  {
    name: 'vibegraph_query',
    category: 'core',
    route: 'POST /api/v1/query',
    summary: 'Hybrid BM25 + SIMD vector RRF search across symbols, clusters & flows',
    sampleArg: 'settlement ledger risk',
    sampleArgs: { query: 'settlement ledger risk', limit: 8 },
  },
  {
    name: 'vibegraph_context',
    category: 'core',
    route: 'POST /api/v1/context',
    summary: '360-degree callers, callees, importers, cluster & source snippet',
    sampleArg: 'LedgerEngine.commitAtomicJournal',
    sampleArgs: { symbol: 'LedgerEngine.commitAtomicJournal', include_source: true },
  },
  {
    name: 'vibegraph_detect_changes',
    category: 'core',
    route: 'POST /api/v1/changes',
    summary: 'Maps git diff files/refs to modified symbols, impact & affected tests',
    sampleArg: 'native/crc-c/src/fast_math.c',
    sampleArgs: { changed_files: ['native/crc-c/src/fast_math.c'] },
  },
  {
    name: 'vibegraph_rename_plan',
    category: 'core',
    route: 'POST /api/v1/rename-plan',
    summary: 'Graph-verified multi-file symbol rename planner with confidence flags',
    sampleArg: 'commitAtomicJournal -> commitSealedJournal',
    sampleArgs: { symbol: 'LedgerEngine.commitAtomicJournal', new_name: 'commitSealedJournal' },
  },
  {
    name: 'vibegraph_explain_failure_path',
    category: 'core',
    route: 'POST /api/v1/explain-failure',
    summary: 'Resolves stacktrace frames onto CPG execution flows & root-cause candidates',
    sampleArg: 'HighRiskExposureException',
    sampleArgs: {
      stacktrace:
        'at com.vibegraph.fin.risk.RiskPolicyGuard.assertWithinExposure(services/risk-kotlin/src/main/kotlin/com/vibegraph/fin/risk/RiskPolicyGuard.kt:34)',
      error_message: 'HighRiskExposureException',
    },
  },
  {
    name: 'vibegraph_list_repos',
    category: 'core',
    route: 'GET /api/v1/repos',
    summary: 'Lists all indexed local repositories, language counts & git staleness',
    sampleArg: 'all indexed repos',
    sampleArgs: {},
  },
  {
    name: 'vibegraph_analyze',
    category: 'core',
    route: 'POST /api/v1/analyze',
    summary: 'Indexes or incrementally refreshes a polyglot repository into the CPG',
    sampleArg: 'incremental + pdg',
    sampleArgs: { path: '.', incremental: true, pdg: true },
  },
  {
    name: 'vibegraph_pdg_query',
    category: 'core',
    route: 'POST /api/v1/pdg/query',
    summary: 'Intra-procedural BasicBlocks, Ferrante CDG controls & Reaching-Def flows (--pdg)',
    sampleArg: 'commitAtomicJournal',
    sampleArgs: { target: 'commitAtomicJournal', mode: 'all' },
  },
  {
    name: 'vibegraph_taint_explain',
    category: 'core',
    route: 'POST /api/v1/taint',
    summary: 'Intra/inter-procedural source -> sink taint paths & sanitizer kills',
    sampleArg: 'sql-injection',
    sampleArgs: { sink_kind: 'sql-injection', limit: 25 },
  },
  {
    name: 'vibegraph_task_dag',
    category: 'core',
    route: 'POST /api/v1/tasks',
    summary: 'Agent Task DAG state machine: register, link, complete, fail/retry & rescue',
    sampleArg: 'status',
    sampleArgs: { action: 'status' },
  },

  // ── 18 Legacy Java v1 Parity Tools ──
  {
    name: 'list_projects',
    category: 'legacy',
    route: 'MCP alias -> list_projects',
    summary: 'Lists indexed project descriptors, node/edge totals & language breakdown',
    sampleArg: 'projects',
    sampleArgs: {},
  },
  {
    name: 'get_project_architecture',
    category: 'legacy',
    route: 'GET /api/v1/architecture',
    summary: 'Returns architectural layers, cross-layer flows & As-Built UML use-case model',
    sampleArg: 'architecture + umlUseCase',
    sampleArgs: {},
  },
  {
    name: 'get_layer_pattern',
    category: 'legacy',
    route: 'MCP -> get_layer_pattern',
    summary: 'Inspects symbols, common dependencies & do/dont rules for an architectural layer',
    sampleArg: 'SERVICE',
    sampleArgs: { layer: 'SERVICE' },
  },
  {
    name: 'get_project_conventions',
    category: 'legacy',
    route: 'MCP -> get_project_conventions',
    summary: 'Extracts project rules & conventions from RULES.md, AGENTS.md & manifests',
    sampleArg: 'conventions',
    sampleArgs: {},
  },
  {
    name: 'get_class_context',
    category: 'legacy',
    route: 'MCP -> get_class_context',
    summary: 'Resolves class/struct methods, fields, supertypes, subtypes & incoming refs',
    sampleArg: 'LedgerEngine',
    sampleArgs: { classQuery: 'LedgerEngine', includeSource: true },
  },
  {
    name: 'get_method_source',
    category: 'legacy',
    route: 'MCP -> get_method_source',
    summary: 'Reads bounded, secret-redacted source snippet for a method or function',
    sampleArg: 'commitAtomicJournal',
    sampleArgs: { methodQuery: 'commitAtomicJournal' },
  },
  {
    name: 'get_method_cpg_context',
    category: 'legacy',
    route: 'MCP -> get_method_cpg_context',
    summary: 'Combines callers/callees with PDG CDG, reaching-defs & taint findings',
    sampleArg: 'commitAtomicJournal',
    sampleArgs: { methodQuery: 'commitAtomicJournal', profile: 'full' },
  },
  {
    name: 'get_source_file',
    category: 'legacy',
    route: 'MCP -> get_source_file',
    summary: 'Reads bounded source file slice with path-confinement & secret redaction',
    sampleArg: 'services/ledger-java/.../LedgerEngine.java',
    sampleArgs: {
      filePath: 'services/ledger-java/src/main/java/com/vibegraph/fin/LedgerEngine.java',
      startLine: 1,
      endLine: 120,
    },
  },
  {
    name: 'search_source',
    category: 'legacy',
    route: 'MCP -> search_source',
    summary: 'Searches indexed source lines + hybrid semantic matches across all languages',
    sampleArg: 'commitAtomicJournal',
    sampleArgs: { query: 'commitAtomicJournal', maxResults: 15 },
  },
  {
    name: 'find_references',
    category: 'legacy',
    route: 'MCP -> find_references',
    summary: 'Finds incoming call, import, type & inheritance references to a target symbol',
    sampleArg: 'LedgerEngine.commitAtomicJournal',
    sampleArgs: { symbolQuery: 'LedgerEngine.commitAtomicJournal' },
  },
  {
    name: 'get_impact_analysis',
    category: 'legacy',
    route: 'MCP -> get_impact_analysis',
    summary: 'Legacy v1 blast-radius analyzer returning direct/total dependents & tests',
    sampleArg: 'c_dot_product_f32',
    sampleArgs: { target: 'c_dot_product_f32', depth: 3, profile: 'dependency' },
  },
  {
    name: 'trace_endpoint',
    category: 'legacy',
    route: 'MCP -> trace_endpoint',
    summary: 'Traces an HTTP/RPC route node through handlers, services, types & taint',
    sampleArg: '/v1/settlements/authorize',
    sampleArgs: { routePath: '/v1/settlements/authorize' },
  },
  {
    name: 'find_related_tests',
    category: 'legacy',
    route: 'MCP -> find_related_tests',
    summary: 'Finds graph-referenced and naming-convention unit/integration tests',
    sampleArg: 'LedgerEngine',
    sampleArgs: { query: 'LedgerEngine' },
  },
  {
    name: 'suggest_test_plan',
    category: 'legacy',
    route: 'MCP -> suggest_test_plan',
    summary: 'Generates multi-tier unit, API, frontend & PDG taint verification commands',
    sampleArg: 'settlement authorization',
    sampleArgs: {
      changeDescription: 'Update settlement authorization and API contract',
      files: ['services/ledger-java/src/main/java/com/vibegraph/fin/LedgerEngine.java'],
    },
  },
  {
    name: 'plan_code_change',
    category: 'legacy',
    route: 'MCP -> plan_code_change',
    summary: 'Ranks candidate files, symbols, impact radius & test plan for a change request',
    sampleArg: 'Harden settlement velocity guard',
    sampleArgs: { changeRequest: 'Harden settlement velocity exposure check' },
  },
  {
    name: 'verify_change',
    category: 'legacy',
    route: 'MCP -> verify_change',
    summary: 'Verifies changed files against impacted routes, symbols & regression tests',
    sampleArg: 'fast_math.c',
    sampleArgs: { changedFiles: ['native/crc-c/src/fast_math.c'] },
  },
  {
    name: 'explain_failure_path',
    category: 'legacy',
    route: 'MCP -> explain_failure_path',
    summary: 'Maps runtime exception traces across JVM/Python/Go/Rust/TS call spines',
    sampleArg: 'HighRiskExposureException',
    sampleArgs: {
      stackTrace:
        'at com.vibegraph.fin.SettlementController.authorizeTransfer(services/ledger-java/src/main/java/com/vibegraph/fin/SettlementController.java:51)',
      errorMessage: 'HighRiskExposureException',
    },
  },
  {
    name: 'explain_compile_error',
    category: 'legacy',
    route: 'MCP -> explain_compile_error',
    summary: 'Parses rustc, tsc/vue-tsc, javac, go & gcc diagnostics into enclosing symbols',
    sampleArg: 'LedgerEngine.java:63',
    sampleArgs: {
      compilerOutput:
        'services/ledger-java/src/main/java/com/vibegraph/fin/LedgerEngine.java:63: error: incompatible types',
    },
  },
]

export const DEMO_TASKS_SNAPSHOT: TaskDagSnapshot = {
  tasks: [
    {
      id: 'task-index-cpg',
      title: 'Index polyglot workspace & build PDG slices',
      owner_agent: 'vg-indexer',
      status: 'COMPLETED',
      retry_count: 0,
      max_retries: 2,
      depends_on: [],
      dependents: ['task-blast-gate', 'task-uml-export'],
      replacement_task_id: null,
      failure_reason: null,
      updated_at: new Date(Date.now() - 180_000).toISOString(),
    },
    {
      id: 'task-blast-gate',
      title: 'Evaluate PR #418 upstream blast radius',
      owner_agent: 'n8n-pr-gate',
      status: 'IN_PROGRESS',
      retry_count: 0,
      max_retries: 2,
      depends_on: ['task-index-cpg'],
      dependents: ['task-merge-release'],
      replacement_task_id: null,
      failure_reason: null,
      updated_at: new Date(Date.now() - 60_000).toISOString(),
    },
    {
      id: 'task-uml-export',
      title: 'Synthesize As-Built UML 2.5.1 architecture',
      owner_agent: 'arch-reviewer',
      status: 'PENDING',
      retry_count: 0,
      max_retries: 1,
      depends_on: ['task-index-cpg'],
      dependents: ['task-merge-release'],
      replacement_task_id: null,
      failure_reason: null,
      updated_at: new Date(Date.now() - 45_000).toISOString(),
    },
    {
      id: 'task-merge-release',
      title: 'Merge gate after blast & UML sign-off',
      owner_agent: 'release-bot',
      status: 'PENDING',
      retry_count: 0,
      max_retries: 1,
      depends_on: ['task-blast-gate', 'task-uml-export'],
      dependents: [],
      replacement_task_id: null,
      failure_reason: null,
      updated_at: new Date(Date.now() - 30_000).toISOString(),
    },
  ],
  events: [
    {
      event_type: 'task_completed',
      task_id: 'task-index-cpg',
      details: 'Indexed polyglot CPG and released downstream gates',
      timestamp: new Date(Date.now() - 180_000).toISOString(),
    },
    {
      event_type: 'task_registered',
      task_id: 'task-blast-gate',
      details: 'Registered PR blast-radius check (max_retries=2)',
      timestamp: new Date(Date.now() - 60_000).toISOString(),
    },
  ],
}

export function applyLocalTaskDagAction(
  current: TaskDagSnapshot,
  payload: Record<string, unknown>,
): TaskDagSnapshot {
  const next: TaskDagSnapshot = JSON.parse(JSON.stringify(current)) as TaskDagSnapshot
  const action = String(payload.action ?? 'snapshot').toLowerCase()
  const now = new Date().toISOString()

  const findTask = (id: string): AgentTask | undefined => next.tasks.find((t) => t.id === id)

  if (action === 'register') {
    const id = String(payload.task_id ?? payload.id ?? `task-${Date.now().toString(36)}`).trim()
    if (id && !findTask(id)) {
      const title = String(payload.title ?? id).trim() || id
      const owner = String(payload.owner_agent ?? 'agent').trim() || 'agent'
      const maxRetries = Number(payload.max_retries ?? 2) || 0
      next.tasks.push({
        id,
        title,
        owner_agent: owner,
        status: 'PENDING',
        retry_count: 0,
        max_retries: maxRetries,
        depends_on: [],
        dependents: [],
        replacement_task_id: null,
        failure_reason: null,
        updated_at: now,
      })
      next.events.unshift({
        event_type: 'task_registered',
        task_id: id,
        details: `Registered task '${title}' (max_retries=${maxRetries})`,
        timestamp: now,
      })
    }
  } else if (action === 'link') {
    const upId = String(payload.upstream_task_id ?? '').trim()
    const downId = String(payload.downstream_task_id ?? '').trim()
    const up = findTask(upId)
    const down = findTask(downId)
    if (up && down && upId !== downId) {
      if (!up.dependents.includes(downId)) up.dependents.push(downId)
      if (!down.depends_on.includes(upId)) down.depends_on.push(upId)
      up.updated_at = now
      down.updated_at = now
      next.events.unshift({
        event_type: 'task_linked',
        task_id: downId,
        details: `Linked dependency ${upId} -> ${downId}`,
        timestamp: now,
      })
    }
  } else if (action === 'complete' || action === 'merge_complete') {
    const tid = String(payload.task_id ?? '').trim()
    const task = findTask(tid)
    if (task) {
      task.status = 'COMPLETED'
      task.updated_at = now
      for (const depId of task.dependents) {
        const dep = findTask(depId)
        if (
          dep &&
          dep.status === 'BLOCKED_UPSTREAM_ESCALATION' &&
          dep.depends_on.every((u) => findTask(u)?.status === 'COMPLETED')
        ) {
          dep.status = 'PENDING'
          dep.updated_at = now
        }
      }
      next.events.unshift({
        event_type: action === 'merge_complete' ? 'merge_completed' : 'task_completed',
        task_id: tid,
        details: `Task '${tid}' marked COMPLETED`,
        timestamp: now,
      })
    }
  } else if (action === 'fail') {
    const tid = String(payload.task_id ?? '').trim()
    const reason = String(payload.reason ?? 'Execution failed').trim() || 'Execution failed'
    const task = findTask(tid)
    if (task && ['PENDING', 'IN_PROGRESS', 'BLOCKED_ON_MERGE'].includes(task.status)) {
      if (task.retry_count < task.max_retries) {
        const nextRetry = task.retry_count + 1
        const baseId = tid.split(':retry:')[0] ?? tid
        const repId = `${baseId}:retry:${nextRetry}`
        const replacement: AgentTask = {
          id: repId,
          title: task.title,
          owner_agent: task.owner_agent,
          status: 'PENDING',
          retry_count: nextRetry,
          max_retries: task.max_retries,
          depends_on: [...task.depends_on],
          dependents: [...task.dependents],
          replacement_task_id: null,
          failure_reason: reason,
          updated_at: now,
        }
        for (const upId of task.depends_on) {
          const up = findTask(upId)
          if (up) {
            up.dependents = up.dependents.filter((x) => x !== tid)
            if (!up.dependents.includes(repId)) up.dependents.push(repId)
          }
        }
        for (const downId of task.dependents) {
          const down = findTask(downId)
          if (down) {
            down.depends_on = down.depends_on.filter((x) => x !== tid)
            if (!down.depends_on.includes(repId)) down.depends_on.push(repId)
          }
        }
        task.status = 'SUPERSEDED'
        task.replacement_task_id = repId
        task.failure_reason = reason
        task.depends_on = []
        task.dependents = []
        task.updated_at = now
        next.tasks.push(replacement)
        next.events.unshift({
          event_type: 'task_retried',
          task_id: tid,
          replacement_task_id: repId,
          details: reason,
          timestamp: now,
        })
      } else {
        task.status = 'BLOCKED_ESCALATED'
        task.failure_reason = reason
        task.updated_at = now
        const queue = [...task.dependents]
        const visited = new Set<string>()
        while (queue.length > 0) {
          const depId = queue.shift()!
          if (visited.has(depId)) continue
          visited.add(depId)
          const dep = findTask(depId)
          if (dep && ['PENDING', 'IN_PROGRESS', 'BLOCKED_ON_MERGE'].includes(dep.status)) {
            dep.status = 'BLOCKED_UPSTREAM_ESCALATION'
            dep.updated_at = now
            queue.push(...dep.dependents)
          }
        }
        next.events.unshift({
          event_type: 'task_escalated',
          task_id: tid,
          details: reason,
          timestamp: now,
        })
      }
    }
  } else if (action === 'rescue') {
    const tid = String(payload.task_id ?? '').trim()
    const task = findTask(tid)
    if (task && task.status === 'BLOCKED_ESCALATED') {
      task.status = 'COMPLETED'
      task.updated_at = now
      for (const depId of task.dependents) {
        const dep = findTask(depId)
        if (
          dep &&
          dep.status === 'BLOCKED_UPSTREAM_ESCALATION' &&
          dep.depends_on.every((u) => findTask(u)?.status === 'COMPLETED')
        ) {
          dep.status = 'PENDING'
          dep.updated_at = now
        }
      }
      next.events.unshift({
        event_type: 'task_rescued',
        task_id: tid,
        details: `Task '${tid}' manually rescued -> COMPLETED`,
        timestamp: now,
      })
    }
  }

  next.events = next.events.slice(0, 30)
  return next
}

export const DEMO_PDG_OVERVIEW: PdgIndexData = {
  enabled: true,
  taint_model_version: 'vg-pdg-taint-v3',
  stats: {
    functions_analyzed: 4,
    basic_blocks: 18,
    cfg_edges: 21,
    cdg_edges: 7,
    reaching_def_edges: 11,
    taint_findings: 2,
    sanitizer_kills: 1,
  },
  functions: [
    {
      function_id: 'java_commit_atomic_journal',
      function_name: 'commitAtomicJournal',
      qualified_name: 'LedgerEngine.commitAtomicJournal',
      file_path: 'services/ledger-java/src/main/java/com/vibegraph/fin/LedgerEngine.java',
      language: 'java',
      start_line: 38,
      end_line: 64,
      entry_index: 0,
      exit_index: 1,
      block_count: 5,
      cfg_edge_count: 6,
      post_dom_ipdom: [2, -1, 1, 1, 1],
      blocks: [
        { id: 'B0', index: 0, kind: 'entry', start_line: 38, end_line: 38, text: 'entry' },
        {
          id: 'B2',
          index: 2,
          kind: 'branch',
          start_line: 41,
          end_line: 43,
          text: 'if (exposureScore > threshold)',
          callee_names: ['riskGuard.check'],
        },
        {
          id: 'B3',
          index: 3,
          kind: 'normal',
          start_line: 44,
          end_line: 45,
          text: 'throw new HighRiskExposureException(req.accountId)',
          is_early_exit: true,
        },
        {
          id: 'B4',
          index: 4,
          kind: 'normal',
          start_line: 47,
          end_line: 55,
          text: 'statement.executeQuery(sql); return commitReceipt;',
          callee_names: ['statement.executeQuery', 'commitReceipt'],
        },
        { id: 'B1', index: 1, kind: 'exit', start_line: 64, end_line: 64, text: 'exit' },
      ],
      cfg_edges: [
        { from: 0, to: 2, kind: 'seq' },
        { from: 2, to: 3, kind: 'cond-true' },
        { from: 2, to: 4, kind: 'cond-false' },
        { from: 3, to: 1, kind: 'throw' },
        { from: 4, to: 1, kind: 'return' },
      ],
      cdg_edges: [
        {
          function_id: 'java_commit_atomic_journal',
          function_name: 'commitAtomicJournal',
          file_path: 'services/ledger-java/src/main/java/com/vibegraph/fin/LedgerEngine.java',
          controller_block: 2,
          controller_line: 41,
          controller_text: 'if (exposureScore > threshold)',
          dependent_block: 3,
          dependent_line: 44,
          dependent_text: 'throw new HighRiskExposureException',
          label: 'T',
          guard: true,
        },
        {
          function_id: 'java_commit_atomic_journal',
          function_name: 'commitAtomicJournal',
          file_path: 'services/ledger-java/src/main/java/com/vibegraph/fin/LedgerEngine.java',
          controller_block: 2,
          controller_line: 41,
          controller_text: 'if (exposureScore > threshold)',
          dependent_block: 4,
          dependent_line: 47,
          dependent_text: 'statement.executeQuery(sql)',
          label: 'F',
          guard: true,
        },
      ],
      reaching_defs: [
        {
          function_id: 'java_commit_atomic_journal',
          function_name: 'commitAtomicJournal',
          file_path: 'services/ledger-java/src/main/java/com/vibegraph/fin/LedgerEngine.java',
          variable: 'rawAccount',
          binding_idx: 1,
          from_block: 2,
          to_block: 4,
          def_line: 39,
          use_line: 47,
          reason: 'flow',
        },
        {
          function_id: 'java_commit_atomic_journal',
          function_name: 'commitAtomicJournal',
          file_path: 'services/ledger-java/src/main/java/com/vibegraph/fin/LedgerEngine.java',
          variable: 'sql',
          binding_idx: 2,
          from_block: 4,
          to_block: 4,
          def_line: 46,
          use_line: 47,
          reason: 'intra-block',
        },
      ],
    },
  ],
  taint_findings: [
    {
      id: 'demo:sqli:java_commit',
      function_id: 'java_commit_atomic_journal',
      function_name: 'OrderController -> LedgerEngine.commitAtomicJournal',
      file_path: 'services/ledger-java/src/main/java/com/vibegraph/fin/LedgerEngine.java',
      language: 'java',
      sink_kind: 'sql-injection',
      sink_name: 'statement.executeQuery',
      sink_line: 47,
      source_kind: 'remote-input',
      source_name: 'req.getParameter("accountId") (in submitSettlement)',
      source_line: 19,
      interprocedural: true,
      cross_function_chain: ['submitSettlement', 'commitAtomicJournal'],
      confidence: 0.91,
      hops: [
        {
          line: 19,
          variable: 'req.getParameter',
          block_index: 2,
          via_call: true,
          note: 'source `req.getParameter("accountId")`',
        },
        {
          line: 24,
          variable: 'commitAtomicJournal',
          block_index: 2,
          via_call: true,
          note: 'calls `commitAtomicJournal` with tainted arg #0',
        },
        {
          line: 47,
          variable: 'sql',
          block_index: 4,
          via_call: true,
          note: 'reaches sink `statement.executeQuery` (sql-injection)',
        },
      ],
    },
    {
      id: 'demo:cmd:py_risk',
      function_id: 'py_export_audit',
      function_name: 'exportAuditSnapshot',
      file_path: 'analytics/risk-py/audit_exporter.py',
      language: 'python',
      sink_kind: 'command-injection',
      sink_name: 'os.system',
      sink_line: 28,
      source_kind: 'remote-input',
      source_name: 'request.args.get',
      source_line: 22,
      interprocedural: false,
      cross_function_chain: [],
      confidence: 0.91,
      hops: [
        {
          line: 22,
          variable: 'batch_id',
          block_index: 2,
          via_call: false,
          note: 'source `request.args.get`',
        },
        {
          line: 28,
          variable: 'batch_id',
          block_index: 2,
          via_call: true,
          note: 'reaches sink `os.system` (command-injection)',
        },
      ],
    },
  ],
  sanitizer_kills: [
    {
      function_id: 'ts_render_ledger_badge',
      function_name: 'renderReceiptPreview',
      file_path: 'web-portal/src/LedgerPreview.ts',
      variable: 'safeMemo',
      sanitizer: 'escapeHtml',
      line: 14,
      neutralizes: ['xss'],
    },
  ],
}

export const DEMO_TAINT_REPORT: TaintExplainReport = {
  pdg_enabled: true,
  note: null,
  target: null,
  total_findings: DEMO_PDG_OVERVIEW.taint_findings.length,
  truncated: false,
  findings: DEMO_PDG_OVERVIEW.taint_findings,
  sanitizer_kills: DEMO_PDG_OVERVIEW.sanitizer_kills,
  stats: DEMO_PDG_OVERVIEW.stats,
}

export function buildDemoPdgQuery(target: string, mode: PdgQueryMode): PdgQueryReport {
  const fn = DEMO_PDG_OVERVIEW.functions[0]!
  return {
    pdg_enabled: true,
    note: null,
    mode,
    target: target || fn.function_name,
    matched_functions: DEMO_PDG_OVERVIEW.functions.length,
    total_edges:
      mode === 'all'
        ? fn.cdg_edges.length + fn.reaching_defs.length + fn.cfg_edges.length
        : mode === 'controls'
          ? fn.cdg_edges.length
          : mode === 'flows'
            ? fn.reaching_defs.length
            : fn.cfg_edges.length,
    truncated: false,
    controls: mode === 'controls' || mode === 'all' ? fn.cdg_edges : [],
    flows: mode === 'flows' || mode === 'all' ? fn.reaching_defs : [],
    blocks: mode === 'cfg' || mode === 'all' ? fn.blocks : [],
    cfg_edges: mode === 'cfg' || mode === 'all' ? fn.cfg_edges : [],
    function_summaries: DEMO_PDG_OVERVIEW.functions.map((f) => ({
      function_id: f.function_id,
      function_name: f.function_name,
      qualified_name: f.qualified_name,
      file_path: f.file_path,
      start_line: f.start_line,
      end_line: f.end_line,
      block_count: f.block_count,
      cfg_edge_count: f.cfg_edge_count,
      cdg_count: f.cdg_edges.length,
      reaching_def_count: f.reaching_defs.length,
    })),
  }
}

export function buildDemoPdgImpact(target: string, line?: number): PdgImpactReport {
  const fn = DEMO_PDG_OVERVIEW.functions[0]!
  return {
    pdg_result_version: 3,
    mode: 'pdg',
    pdg_enabled: true,
    risk: 'CRITICAL',
    target_id: fn.function_id,
    target_name: target || fn.qualified_name,
    line: line ?? 41,
    affected_statement_count: 3,
    affected_statements: [
      {
        line: 41,
        file_path: fn.file_path,
        text: 'if (exposureScore > threshold)',
        scope: 'intra',
        reason: 'seed-line',
        block_index: 2,
      },
      {
        line: 44,
        file_path: fn.file_path,
        text: 'throw new HighRiskExposureException(req.accountId)',
        scope: 'intra',
        reason: 'cdg:T',
        block_index: 3,
      },
      {
        line: 47,
        file_path: fn.file_path,
        text: 'statement.executeQuery(sql); return commitReceipt;',
        scope: 'intra',
        reason: 'dataflow:rawAccount',
        block_index: 4,
      },
    ],
    by_depth: {
      '1': [
        `${fn.file_path}:41 [${fn.function_name}] if (exposureScore > threshold)`,
        `${fn.file_path}:47 [${fn.function_name}] statement.executeQuery(sql)`,
      ],
    },
    interprocedural_callees: ['RiskPolicyGuard.evaluate', 'NativeCrcMath.c_dot_product_f32'],
    taint_findings_in_target: [DEMO_PDG_OVERVIEW.taint_findings[0]!],
    note: null,
  }
}
