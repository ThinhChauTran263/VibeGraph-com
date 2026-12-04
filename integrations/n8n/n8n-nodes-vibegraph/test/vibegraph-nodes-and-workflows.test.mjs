import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const testDir = dirname(fileURLToPath(import.meta.url));
const pkgRoot = join(testDir, '..');
const n8nRoot = join(pkgRoot, '..');
const workflowsDir = join(n8nRoot, 'workflows');

const compiled = require('../dist/index.js');
const {
	VibeGraph,
	VibeGraphTrigger,
	VibeGraphApi,
	SseStreamParser,
	buildAuthHeaders,
	extractChangedFilesFromUnifiedDiff,
	meetsRiskThreshold,
	verifyWebhookSignature,
} = compiled;

const CANONICAL_MCP_TOOLS = new Set([
	'vibegraph_impact',
	'vibegraph_query',
	'vibegraph_context',
	'vibegraph_detect_changes',
	'vibegraph_rename_plan',
	'vibegraph_explain_failure_path',
]);

async function startMockVgServer(customHandler) {
	const requests = [];
	const server = createServer((req, res) => {
		let rawBody = '';
		req.on('data', (chunk) => {
			rawBody += chunk.toString('utf8');
		});
		req.on('end', () => {
			let jsonBody = null;
			if (rawBody) {
				try {
					jsonBody = JSON.parse(rawBody);
				} catch {
					jsonBody = rawBody;
				}
			}
			requests.push({
				method: req.method,
				url: req.url,
				headers: req.headers,
				body: jsonBody,
			});
			customHandler(req, res, jsonBody);
		});
	});

	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	const addr = server.address();
	const baseUrl = `http://127.0.0.1:${addr.port}`;

	return {
		baseUrl,
		requests,
		close: () =>
			new Promise((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}

function createMockExecuteContext({ baseUrl, mcpUrl, apiKey = 'vg-secret-key', paramsByItem }) {
	const node = {
		id: 'test-vg-node',
		name: 'VibeGraph',
		type: 'n8n-nodes-vibegraph.vibeGraph',
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
	};

	return {
		getInputData() {
			return paramsByItem.map((_, idx) => ({ json: { idx } }));
		},
		getNodeParameter(name, itemIndex, fallback) {
			const row = paramsByItem[itemIndex] ?? {};
			return row[name] !== undefined ? row[name] : fallback;
		},
		async getCredentials() {
			return {
				baseUrl,
				mcpUrl: mcpUrl ?? `${baseUrl}/mcp`,
				apiKey,
				authHeaderMode: 'both',
				defaultRepoId: 'vibegraph-default',
				webhookSecret: 'whsec_test_123',
				requestTimeoutMs: 5000,
				allowUnauthorizedCerts: false,
			};
		},
		getNode() {
			return node;
		},
		continueOnFail() {
			return false;
		},
		helpers: {
			async httpRequest(options) {
				const res = await fetch(options.url, {
					method: options.method ?? 'GET',
					headers: options.headers ?? {},
					body: options.body ? JSON.stringify(options.body) : undefined,
				});
				const text = await res.text();
				if (!res.ok) {
					const err = new Error(`HTTP ${res.status}: ${text}`);
					err.statusCode = res.status;
					err.httpCode = String(res.status);
					throw err;
				}
				return text ? JSON.parse(text) : {};
			},
		},
	};
}

test('package.json & dist assets match n8n community node specification', () => {
	const pkgJson = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8'));
	assert.equal(pkgJson.name, 'n8n-nodes-vibegraph');
	assert.equal(pkgJson.n8n.n8nNodesApiVersion, 1);

	for (const relPath of [...pkgJson.n8n.credentials, ...pkgJson.n8n.nodes]) {
		assert.ok(existsSync(join(pkgRoot, relPath)), `Missing compiled entry: ${relPath}`);
	}
	assert.ok(existsSync(join(pkgRoot, 'dist/credentials/vibegraph.svg')));
	assert.ok(existsSync(join(pkgRoot, 'dist/nodes/VibeGraph/vibegraph.svg')));
	assert.ok(existsSync(join(pkgRoot, 'dist/nodes/VibeGraphTrigger/vibegraph.svg')));
});

test('VibeGraphApi credentials default to local-first 127.0.0.1:8585 and build proper auth headers', () => {
	const cred = new VibeGraphApi();
	assert.equal(cred.name, 'vibeGraphApi');
	assert.equal(cred.test.request.url, '/api/v1/health');
	const baseUrlProp = cred.properties.find((p) => p.name === 'baseUrl');
	assert.equal(baseUrlProp.default, 'http://127.0.0.1:8585');

	const bothHeaders = buildAuthHeaders({
		baseUrl: 'http://127.0.0.1:8585',
		mcpUrl: 'http://127.0.0.1:8585/mcp',
		apiKey: 'secret-token',
		authHeaderMode: 'both',
		defaultRepoId: 'vg',
		webhookSecret: '',
		requestTimeoutMs: 5000,
		allowUnauthorizedCerts: false,
	});
	assert.equal(bothHeaders['X-API-Key'], 'secret-token');
	assert.equal(bothHeaders.Authorization, 'Bearer secret-token');
});

test('Helper utilities: unified diff parser, risk thresholds, HMAC verification, and SSE frame parser', () => {
	const sampleDiff = [
		'diff --git a/crates/vg-graph/src/impact.rs b/crates/vg-graph/src/impact.rs',
		'index 1234567..89abcde 100644',
		'--- a/crates/vg-graph/src/impact.rs',
		'+++ b/crates/vg-graph/src/impact.rs',
		'@@ -10,3 +10,4 @@',
		'diff --git a/old.rs b/dev/null',
		'--- a/old.rs',
		'+++ /dev/null',
		'diff --git a/crates/vg-server/src/routes.rs b/crates/vg-server/src/routes.rs',
		'+++ b/crates/vg-server/src/routes.rs\t2026-11-18 00:00:00',
	].join('\n');

	const extracted = extractChangedFilesFromUnifiedDiff(sampleDiff);
	assert.deepEqual(extracted, ['crates/vg-graph/src/impact.rs', 'crates/vg-server/src/routes.rs']);

	assert.equal(meetsRiskThreshold('CRITICAL', 'HIGH'), true);
	assert.equal(meetsRiskThreshold('HIGH', 'CRITICAL'), false);
	assert.equal(meetsRiskThreshold('LOW', 'MEDIUM'), false);

	const body = JSON.stringify({ event_type: 'blast_radius_alert', risk_level: 'CRITICAL' });
	const validSig = 'sha256=' + createHmac('sha256', 'my_secret').update(body).digest('hex');
	assert.equal(verifyWebhookSignature(body, validSig, 'my_secret'), true);
	assert.equal(verifyWebhookSignature(body + 'x', validSig, 'my_secret'), false);

	const sse = new SseStreamParser();
	const framesPart1 = sse.feed(': heartbeat\r\nid: evt-1\r\nevent: blast_radius_alert\r\ndata: {"risk_level":');
	assert.equal(framesPart1.length, 0);
	const framesPart2 = sse.feed('"CRITICAL"}\r\n\r\n');
	assert.equal(framesPart2.length, 1);
	assert.equal(framesPart2[0].id, 'evt-1');
	assert.equal(framesPart2[0].event, 'blast_radius_alert');
	assert.deepEqual(JSON.parse(framesPart2[0].data), { risk_level: 'CRITICAL' });
});

test('VibeGraph Action Node executes all 6 operations against vg-server REST + MCP fallback', async () => {
	let explainFailureMode = 'direct'; // 'direct' | 'mcp_fallback'

	const mock = await startMockVgServer((req, res, body) => {
		res.setHeader('Content-Type', 'application/json');
		if (req.url === '/api/v1/analyze' && req.method === 'POST') {
			res.end(
				JSON.stringify({
					repo_id: body.repo_id,
					files_indexed: 42,
					files_skipped: 108,
					nodes: 920,
					edges: 2410,
					clusters: 11,
					processes: 19,
					language_breakdown: { rust: 30, typescript: 12 },
					duration_ms: 84,
				}),
			);
			return;
		}
		if (req.url === '/api/v1/impact' && req.method === 'POST') {
			res.end(
				JSON.stringify({
					repo_id: body.repo_id,
					target: body.target,
					direction: body.direction,
					max_depth: body.max_depth,
					risk_level: body.target.includes('Critical') ? 'CRITICAL' : 'MEDIUM',
					risk_score: 0.94,
					blast_radius_count: 64,
					affected_files: ['src/core.rs'],
					affected_processes: ['POST /api/v1/impact -> compute_impact'],
					affected_clusters: ['impact-engine'],
					by_depth: {},
					summary: 'Critical blast radius',
				}),
			);
			return;
		}
		if (req.url === '/api/v1/query' && req.method === 'POST') {
			res.end(
				JSON.stringify({
					repo_id: body.repo_id,
					query: body.query,
					hits: [{ score: 0.98, symbol: { name: 'compute_impact' } }],
					processes: [{ process_id: 'p1', label: 'Impact Flow', steps: [] }],
					clusters: [],
				}),
			);
			return;
		}
		if (req.url === '/api/v1/context' && req.method === 'POST') {
			res.end(
				JSON.stringify({
					symbol: { name: body.symbol, file_path: 'src/impact.rs', start_line: 10, end_line: 55 },
					callers: [{ name: 'handle_impact' }],
					callees: [{ name: 'bfs_traverse' }],
					importers: [],
					type_refs: [],
					processes: [],
					source_snippet: 'pub fn compute_impact() {}',
				}),
			);
			return;
		}
		if (req.url === '/api/v1/changes' && req.method === 'POST') {
			res.end(
				JSON.stringify({
					repo_id: body.repo_id,
					changed_files: body.changed_files ?? ['src/impact.rs'],
					changed_symbols: [{ qualified_name: 'vg_graph::compute_impact', kind: 'function' }],
					impact: { risk_level: 'HIGH', blast_radius_count: 19 },
					affected_tests: ['tests/impact_test.rs'],
				}),
			);
			return;
		}
		if (req.url === '/api/v1/explain-failure' && req.method === 'POST') {
			if (explainFailureMode === 'mcp_fallback') {
				res.statusCode = 404;
				res.end(JSON.stringify({ error: 'Not found' }));
				return;
			}
			res.end(
				JSON.stringify({
					frames: [{ function_name: 'OrderService::charge', is_in_project: true }],
					root_cause_candidates: [{ qualified_name: 'OrderService::charge' }],
					execution_flows: [],
					summary: 'Resolved via primary REST endpoint',
				}),
			);
			return;
		}
		if (req.url === '/api/v1/failure-path' && req.method === 'POST') {
			res.statusCode = 404;
			res.end(JSON.stringify({ error: 'Not found' }));
			return;
		}
		if (req.url === '/mcp' && req.method === 'POST') {
			res.end(
				JSON.stringify({
					jsonrpc: '2.0',
					id: body.id,
					result: {
						content: [
							{
								type: 'text',
								text: JSON.stringify({
									frames: [{ function_name: 'McpResolved::fn', is_in_project: true }],
									root_cause_candidates: [{ qualified_name: 'McpResolved::fn' }],
									execution_flows: [],
									summary: 'Resolved via vg-mcp JSON-RPC fallback',
								}),
							},
						],
					},
				}),
			);
			return;
		}
		res.statusCode = 404;
		res.end(JSON.stringify({ error: 'Unhandled route' }));
	});

	try {
		const node = new VibeGraph();
		assert.equal(node.description.usableAsTool, true);

		const ctx = createMockExecuteContext({
			baseUrl: mock.baseUrl,
			paramsByItem: [
				{
					operation: 'analyzeRepository',
					repoId: 'vg-repo',
					repoPath: '/workspace/vibegraph',
					incremental: true,
					languages: ['rust', 'typescript'],
				},
				{
					operation: 'impactAnalysis',
					repoId: 'vg-repo',
					targetSymbol: 'CriticalService::execute',
					direction: 'upstream',
					maxDepth: 4,
					profile: 'call_graph',
					minConfidence: 0.6,
					riskGateThreshold: 'CRITICAL',
					failOnGateBlock: false,
				},
				{
					operation: 'queryExecutionFlows',
					repoId: 'vg-repo',
					query: 'impact calculation flow',
					limit: 5,
					searchMode: 'hybrid',
					includeSource: true,
				},
				{
					operation: 'getSymbolContext',
					repoId: 'vg-repo',
					symbol: 'compute_impact',
					filePath: 'src/impact.rs',
					contextIncludeSource: true,
				},
				{
					operation: 'detectGitChanges',
					repoId: 'vg-repo',
					changeInputMode: 'unifiedDiff',
					diffText: 'diff --git a/src/a.rs b/src/a.rs\n--- a/src/a.rs\n+++ b/src/a.rs\n',
					changesMaxDepth: 3,
				},
				{
					operation: 'explainFailurePath',
					repoId: 'vg-repo',
					stacktrace: 'at OrderService::charge (src/order.rs:42)',
					errorMessage: 'panic on unwrap',
					maxHops: 4,
				},
			],
		});

		const [results] = await node.execute.call(ctx);
		assert.equal(results.length, 6);
		assert.equal(results[0].json.files_indexed, 42);
		assert.equal(results[1].json.risk_level, 'CRITICAL');
		assert.equal(results[1].json.gate_blocked, true);
		assert.equal(results[2].json.hits.length, 1);
		assert.equal(results[3].json.symbol.name, 'compute_impact');
		assert.deepEqual(results[4].json.changed_files, ['src/a.rs']);
		assert.equal(results[4].json.risk_level, 'HIGH');
		assert.equal(results[5].json.summary, 'Resolved via primary REST endpoint');

		// Verify auth headers sent on every request
		assert.equal(mock.requests[0].headers['x-api-key'], 'vg-secret-key');
		assert.equal(mock.requests[0].headers.authorization, 'Bearer vg-secret-key');

		// Test hard gate failure when failOnGateBlock = true
		const failCtx = createMockExecuteContext({
			baseUrl: mock.baseUrl,
			paramsByItem: [
				{
					operation: 'impactAnalysis',
					targetSymbol: 'CriticalService::execute',
					riskGateThreshold: 'CRITICAL',
					failOnGateBlock: true,
				},
			],
		});
		await assert.rejects(() => node.execute.call(failCtx), /Blast-Radius Gate blocked execution/);

		// Test MCP Streamable HTTP fallback when REST explain-failure returns 404
		explainFailureMode = 'mcp_fallback';
		const mcpFallbackCtx = createMockExecuteContext({
			baseUrl: mock.baseUrl,
			paramsByItem: [
				{
					operation: 'explainFailurePath',
					stacktrace: 'at McpResolved::fn (src/lib.rs:9)',
				},
			],
		});
		const [fallbackResults] = await node.execute.call(mcpFallbackCtx);
		assert.equal(fallbackResults[0].json.summary, 'Resolved via vg-mcp JSON-RPC fallback');
	} finally {
		await mock.close();
	}
});

test('VibeGraphTrigger Node verifies HMAC webhooks, lifecycle subscribe/unsubscribe, and live SSE streaming', async () => {
	const trigger = new VibeGraphTrigger();
	const emittedBatches = [];

	const sseServer = createServer((req, res) => {
		if (req.url?.startsWith('/api/v1/webhooks/subscribe') && req.method === 'POST') {
			res.setHeader('Content-Type', 'application/json');
			res.end(JSON.stringify({ subscription_id: 'sub-999' }));
			return;
		}
		if (req.url === '/api/v1/webhooks/subscribe/sub-999' && req.method === 'DELETE') {
			res.setHeader('Content-Type', 'application/json');
			res.end(JSON.stringify({ deleted: true }));
			return;
		}
		if (req.url?.startsWith('/api/v1/events/stream')) {
			res.writeHead(200, {
				'Content-Type': 'text/event-stream',
				'Cache-Control': 'no-cache',
				Connection: 'keep-alive',
			});
			res.write(': keep-alive\n\n');
			// 1. LOW risk blast radius -> should be filtered out (minRiskLevel = HIGH)
			res.write(
				'id: 1\nevent: blast_radius_alert\ndata: {"event_type":"blast_radius_alert","repo_id":"vg","risk_level":"LOW","summary":"minor"}\n\n',
			);
			// 2. CRITICAL risk blast radius -> should emit!
			res.write(
				'id: 2\nevent: blast_radius_alert\ndata: {"event_type":"blast_radius_alert","repo_id":"vg","risk_level":"CRITICAL","summary":"critical hub modified"}\n\n',
			);
			// 3. Architecture drift alias -> should emit!
			res.write(
				'id: 3\nevent: architecture_drift_alert\ndata: {"event_type":"architecture_drift_alert","repo_id":"vg","summary":"cyclic cluster edge"}\n\n',
			);
		}
	});

	await new Promise((resolve) => sseServer.listen(0, '127.0.0.1', resolve));
	const baseUrl = `http://127.0.0.1:${sseServer.address().port}`;

	try {
		// 1. Test webhook auto-registration lifecycle
		const staticStore = {};
		const hookCtx = {
			getNodeParameter(name, fallback) {
				const map = {
					transportMode: 'webhook',
					autoRegisterWebhook: true,
					events: ['blast_radius_alert', 'index_completed'],
					repoIdFilter: 'vg',
				};
				return map[name] ?? fallback;
			},
			getWorkflowStaticData() {
				return staticStore;
			},
			getNodeWebhookUrl() {
				return 'http://localhost:5678/webhook/vibegraph-events';
			},
			async getCredentials() {
				return {
					baseUrl,
					apiKey: 'k',
					authHeaderMode: 'both',
					webhookSecret: 'sec_123',
				};
			},
			getNode() {
				return { name: 'VibeGraph Trigger' };
			},
			helpers: {
				async httpRequest(opts) {
					const r = await fetch(opts.url, {
						method: opts.method,
						headers: opts.headers,
						body: opts.body ? JSON.stringify(opts.body) : undefined,
					});
					return JSON.parse(await r.text());
				},
			},
		};

		assert.equal(await trigger.webhookMethods.default.checkExists.call(hookCtx), false);
		assert.equal(await trigger.webhookMethods.default.create.call(hookCtx), true);
		assert.equal(staticStore.subscriptionId, 'sub-999');
		assert.equal(await trigger.webhookMethods.default.checkExists.call(hookCtx), true);
		assert.equal(await trigger.webhookMethods.default.delete.call(hookCtx), true);
		assert.equal(staticStore.subscriptionId, undefined);

		// 2. Test webhook HMAC verification + event filtering
		const webhookPayload = {
			event_type: 'blast_radius_alert',
			repo_id: 'vg',
			risk_level: 'HIGH',
			summary: 'High blast radius PR',
		};
		const rawJson = JSON.stringify(webhookPayload);
		const validHmac = 'sha256=' + createHmac('sha256', 'sec_123').update(rawJson).digest('hex');

		let statusSent = 200;
		const makeWebhookCtx = (sigHeader) => ({
			async getCredentials() {
				return { baseUrl, webhookSecret: 'sec_123' };
			},
			getRequestObject() {
				return { rawBody: rawJson };
			},
			getHeaderData() {
				return { 'x-vibegraph-signature': sigHeader };
			},
			getBodyData() {
				return webhookPayload;
			},
			getResponseObject() {
				return {
					status(code) {
						statusSent = code;
						return { json() {} };
					},
				};
			},
			getNodeParameter(name, fallback) {
				const map = {
					events: ['blast_radius_alert'],
					minRiskLevel: 'HIGH',
					repoIdFilter: 'vg',
				};
				return map[name] ?? fallback;
			},
			helpers: {
				returnJsonArray(arr) {
					return arr.map((item) => ({ json: item }));
				},
			},
		});

		const validRes = await trigger.webhook.call(makeWebhookCtx(validHmac));
		assert.equal(validRes.webhookResponse.triggered, true);
		assert.equal(validRes.workflowData[0][0].json.risk_level, 'HIGH');

		const invalidRes = await trigger.webhook.call(makeWebhookCtx('sha256=' + '0'.repeat(64)));
		assert.equal(invalidRes.noWebhookResponse, true);
		assert.equal(statusSent, 401);

		// 3. Test live SSE streaming trigger
		const sseTriggerCtx = {
			getNodeParameter(name, fallback) {
				const map = {
					transportMode: 'sse',
					events: ['blast_radius_alert', 'architecture_drift'],
					minRiskLevel: 'HIGH',
					repoIdFilter: 'vg',
					sseReconnectDelayMs: 500,
				};
				return map[name] ?? fallback;
			},
			async getCredentials() {
				return { baseUrl, apiKey: 'k', authHeaderMode: 'both' };
			},
			emit(data) {
				emittedBatches.push(data);
			},
			helpers: {
				returnJsonArray(arr) {
					return arr.map((item) => ({ json: item }));
				},
			},
		};

		const response = await trigger.trigger.call(sseTriggerCtx);
		const deadline = Date.now() + 3000;
		while (emittedBatches.length < 2 && Date.now() < deadline) {
			await new Promise((r) => setTimeout(r, 40));
		}
		await response.closeFunction();

		assert.equal(emittedBatches.length, 2);
		assert.equal(emittedBatches[0][0][0].json.event_type, 'blast_radius_alert');
		assert.equal(emittedBatches[0][0][0].json.risk_level, 'CRITICAL');
		assert.equal(emittedBatches[0][0][0].json._sse_event_id, '2');
		assert.equal(emittedBatches[1][0][0].json.event_type, 'architecture_drift');
		assert.equal(emittedBatches[1][0][0].json._sse_event_id, '3');
	} finally {
		sseServer.closeAllConnections();
		await new Promise((resolve) => sseServer.close(resolve));
	}
});

test('All 4 n8n JSON workflows are structurally valid, cross-referenced, and syntax-checked', () => {
	const expectedFiles = [
		'01-github-pr-blast-radius-gate.json',
		'02-ai-agent-mcp-codebase-copilot.json',
		'03-sentry-incident-root-cause-triager.json',
		'04-live-git-sync-and-architecture-digest.json',
	];

	const actualFiles = readdirSync(workflowsDir)
		.filter((f) => f.endsWith('.json'))
		.sort();
	assert.deepEqual(actualFiles, expectedFiles);

	const vgNodeDef = new VibeGraph().description;
	const vgOps = new Set(
		vgNodeDef.properties.find((p) => p.name === 'operation').options.map((o) => o.value),
	);
	const vgPropNames = new Set(vgNodeDef.properties.map((p) => p.name));

	const vgTriggerDef = new VibeGraphTrigger().description;
	const vgTriggerEvents = new Set(
		vgTriggerDef.properties.find((p) => p.name === 'events').options.map((o) => o.value),
	);
	const vgTriggerPropNames = new Set(vgTriggerDef.properties.map((p) => p.name));

	for (const file of expectedFiles) {
		const rawText = readFileSync(join(workflowsDir, file), 'utf8');
		const wf = JSON.parse(rawText);

		assert.ok(typeof wf.name === 'string' && wf.name.length > 5, `${file}: missing workflow name`);
		assert.ok(Array.isArray(wf.nodes) && wf.nodes.length >= 8, `${file}: expected rich node graph`);
		assert.ok(wf.connections && typeof wf.connections === 'object', `${file}: missing connections`);

		const nodeNames = new Set();
		const nodeIds = new Set();

		for (const node of wf.nodes) {
			assert.ok(node.id && !nodeIds.has(node.id), `${file}: duplicate or missing node id ${node.id}`);
			assert.ok(
				node.name && !nodeNames.has(node.name),
				`${file}: duplicate or missing node name ${node.name}`,
			);
			nodeIds.add(node.id);
			nodeNames.add(node.name);
			assert.ok(
				Array.isArray(node.position) && node.position.length === 2,
				`${file}: invalid position on ${node.name}`,
			);

			// Validate custom VibeGraph action nodes
			if (node.type === 'n8n-nodes-vibegraph.vibeGraph') {
				assert.ok(
					vgOps.has(node.parameters.operation),
					`${file} -> ${node.name}: unknown operation ${node.parameters.operation}`,
				);
				for (const paramKey of Object.keys(node.parameters)) {
					assert.ok(
						vgPropNames.has(paramKey),
						`${file} -> ${node.name}: parameter "${paramKey}" does not exist on VibeGraph.node.ts`,
					);
				}
			}

			// Validate custom VibeGraphTrigger nodes
			if (node.type === 'n8n-nodes-vibegraph.vibeGraphTrigger') {
				for (const paramKey of Object.keys(node.parameters)) {
					assert.ok(
						vgTriggerPropNames.has(paramKey),
						`${file} -> ${node.name}: parameter "${paramKey}" does not exist on VibeGraphTrigger.node.ts`,
					);
				}
				for (const ev of node.parameters.events ?? []) {
					assert.ok(
						vgTriggerEvents.has(ev),
						`${file} -> ${node.name}: unsupported trigger event "${ev}"`,
					);
				}
			}

			// Validate MCP Client Tool nodes align with vg-mcp Streamable HTTP v1.4 contract
			if (node.type === '@n8n/n8n-nodes-langchain.mcpClientTool') {
				assert.equal(node.typeVersion, 1.4, `${file} -> ${node.name}: expected mcpClientTool v1.4`);
				assert.equal(node.parameters.serverTransport, 'httpStreamable');
				for (const toolName of node.parameters.includeTools ?? []) {
					assert.ok(
						CANONICAL_MCP_TOOLS.has(toolName),
						`${file} -> ${node.name}: MCP tool "${toolName}" not in vg-mcp contract`,
					);
				}
			}

			// Parse-check embedded JavaScript in all n8n Code nodes
			if (node.type === 'n8n-nodes-base.code' && typeof node.parameters.jsCode === 'string') {
				assert.doesNotThrow(
					() => new Function('$input', '$', '$env', '$getWorkflowStaticData', node.parameters.jsCode),
					`${file} -> ${node.name}: invalid JavaScript syntax in jsCode`,
				);
			}
		}

		// Verify every source and target node in connections exists in nodes[]
		for (const [sourceNodeName, outputsMap] of Object.entries(wf.connections)) {
			assert.ok(
				nodeNames.has(sourceNodeName),
				`${file}: connection source "${sourceNodeName}" missing from nodes`,
			);
			for (const [connType, branches] of Object.entries(outputsMap)) {
				assert.ok(Array.isArray(branches), `${file}: invalid branches on ${sourceNodeName}.${connType}`);
				for (const branch of branches) {
					for (const edge of branch) {
						assert.ok(
							nodeNames.has(edge.node),
							`${file}: connection target "${edge.node}" from "${sourceNodeName}" missing from nodes`,
						);
						assert.equal(edge.type, connType);
					}
				}
			}
		}
	}
});
