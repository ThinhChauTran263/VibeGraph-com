import assert from 'node:assert/strict';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  buildObsidianGraphConfig,
  generateVaultBundle,
  hexToObsidianRgb,
  runExportVaultCli,
  sanitizeVaultSlug,
} from '../src/index';
import { GraphResponse, ImpactReport } from '../src/types';

function createSamplePolyglotGraph(): GraphResponse {
  return {
    repo_id: 'polyglot-demo',
    language_breakdown: {
      rust: 2,
      typescript: 1,
    },
    nodes: [
      {
        id: 'polyglot-demo::src/api.rs::route::handle_checkout',
        name: 'handle_checkout',
        qualified_name: 'api::handle_checkout',
        kind: 'route',
        language: 'rust',
        file_path: 'src/api.rs',
        start_line: 12,
        end_line: 44,
        signature: 'pub async fn handle_checkout(req: CheckoutReq) -> Result<Json<Receipt>>',
        doc_comment: 'POST /api/checkout HTTP route handler.',
        visibility: 'pub',
        is_exported: true,
        cluster_id: 'cluster_payments',
      },
      {
        id: 'polyglot-demo::src/billing.rs::function::charge_card',
        name: 'charge_card',
        qualified_name: 'billing::charge_card<T>',
        kind: 'function',
        language: 'rust',
        file_path: 'src/billing.rs',
        start_line: 5,
        end_line: 38,
        signature: 'pub fn charge_card<T: Ledger>(amount_cents: u64) -> Result<TxId>',
        doc_comment: 'Executes idempotent payment capture.',
        visibility: 'pub',
        is_exported: true,
        cluster_id: 'cluster_payments',
      },
      {
        id: 'polyglot-demo::web/client.ts::function::CON',
        name: 'CON',
        qualified_name: 'CON',
        kind: 'function',
        language: 'typescript',
        file_path: 'web/client.ts',
        start_line: 1,
        end_line: 9,
        is_exported: true,
        cluster_id: 'cluster_payments',
      },
    ],
    edges: [
      {
        source_id: 'polyglot-demo::src/api.rs::route::handle_checkout',
        target_id: 'polyglot-demo::src/billing.rs::function::charge_card',
        kind: 'calls',
        confidence: 1.0,
        line: 27,
        call_site: 'billing::charge_card(req.total)',
      },
      {
        source_id: 'polyglot-demo::web/client.ts::function::CON',
        target_id: 'polyglot-demo::src/api.rs::route::handle_checkout',
        kind: 'calls',
        confidence: 0.85,
        line: 4,
      },
    ],
    clusters: [
      {
        cluster_id: 'cluster_payments',
        label: 'Payments & Checkout',
        cohesion_score: 0.912,
        member_ids: [
          'polyglot-demo::src/api.rs::route::handle_checkout',
          'polyglot-demo::src/billing.rs::function::charge_card',
          'polyglot-demo::web/client.ts::function::CON',
        ],
        dominant_files: ['src/api.rs', 'src/billing.rs'],
        keywords: ['checkout', 'billing', 'payment'],
      },
    ],
    processes: [
      {
        process_id: 'proc_checkout',
        label: 'POST /api/checkout -> charge_card',
        entry_point_id: 'polyglot-demo::src/api.rs::route::handle_checkout',
        entry_kind: 'http_route',
        steps: [
          {
            step_index: 0,
            symbol_id: 'polyglot-demo::src/api.rs::route::handle_checkout',
            qualified_name: 'api::handle_checkout',
            file_path: 'src/api.rs',
            line: 12,
            confidence: 1.0,
          },
          {
            step_index: 1,
            symbol_id: 'polyglot-demo::src/billing.rs::function::charge_card',
            qualified_name: 'billing::charge_card<T>',
            file_path: 'src/billing.rs',
            line: 27,
            confidence: 1.0,
          },
        ],
        cluster_span: ['cluster_payments'],
      },
    ],
  };
}

describe('Obsidian Bridge & Vault Exporter', () => {
  it('converts hex colors and generates authentic .obsidian/graph.json', () => {
    assert.equal(hexToObsidianRgb('#f43f5e'), 0xf43f5e);
    const cfg = buildObsidianGraphConfig('VibeGraph');
    assert.equal(cfg['collapse-color-group'], false);
    assert.equal(cfg.showArrow, true);
    assert.equal(cfg.search, 'path:"VibeGraph"');
    assert.ok(cfg.colorGroups.some((g) => g.query === 'tag:#risk/CRITICAL'));
    assert.ok(cfg.colorGroups.some((g) => g.query === 'tag:#lang/rust'));
    assert.ok(cfg.colorGroups.some((g) => g.query === 'tag:#lang/swift'));
  });

  it('sanitizes Windows reserved device names, generics, and long slugs deterministically', () => {
    assert.equal(sanitizeVaultSlug('CON'), 'CON_vg');
    assert.equal(sanitizeVaultSlug('nul'), 'nul_vg');
    assert.equal(
      sanitizeVaultSlug('billing::charge_card<T: Ledger>'),
      'billing__charge_card_T_Ledger',
    );
    const huge = 'a'.repeat(200);
    const slug = sanitizeVaultSlug(huge, 60);
    assert.ok(slug.length <= 60);
  });

  it('generates interconnected MOC, Cluster, Flow, Symbol, and Blast-Radius notes', () => {
    const graph = createSamplePolyglotGraph();
    const impact: ImpactReport = {
      repo_id: 'polyglot-demo',
      target: 'billing::charge_card<T>',
      target_symbols: [graph.nodes[1]],
      direction: 'upstream',
      max_depth: 3,
      risk_level: 'CRITICAL',
      risk_score: 0.96,
      blast_radius_count: 2,
      affected_files: ['src/api.rs', 'web/client.ts'],
      affected_processes: ['proc_checkout'],
      affected_clusters: ['cluster_payments'],
      by_depth: {
        '1': [
          {
            node: graph.nodes[0],
            depth: 1,
            confidence: 1.0,
            via_edge: 'calls',
            path: [graph.nodes[1].id, graph.nodes[0].id],
          },
        ],
      },
      summary: 'Critical payment capture blast radius.',
    };

    const bundle = generateVaultBundle(graph, {
      impactReport: impact,
      generatedAtIso: '2026-11-18T00:00:00.000Z',
    });

    assert.equal(bundle.stats.symbolNotes, 3);
    assert.equal(bundle.stats.clusterNotes, 1);
    assert.equal(bundle.stats.flowNotes, 1);
    assert.equal(bundle.stats.impactNotes, 1);
    assert.equal(bundle.stats.edgesLinked, 2);

    assert.ok(bundle.files.has('.obsidian/graph.json'));
    assert.ok(bundle.files.has('00-MOC-Overview.md'));
    assert.ok(bundle.files.has('symbols/typescript/CON_vg.md'));

    const chargeNote = bundle.files.get('symbols/rust/billing__charge_card_T.md')!;
    assert.ok(chargeNote.includes('risk/CRITICAL'));
    assert.ok(
      chargeNote.includes(
        '[[symbols/rust/api__handle_checkout|api::handle_checkout]]',
      ),
    );
    const expectedFlowSlug = sanitizeVaultSlug(
      'proc_checkout-POST /api/checkout -> charge_card',
      80,
    );
    assert.ok(
      chargeNote.includes(
        `[[flows/${expectedFlowSlug}|Flow: POST /api/checkout -> charge_card]]`,
      ),
    );

    const flowNote = bundle.files.get(`flows/${expectedFlowSlug}.md`)!;
    assert.ok(flowNote.includes('```mermaid'));
    assert.ok(flowNote.includes('flowchart TD'));
  });

  it('exports vault end-to-end against a live HTTP vg-server AND --from-json offline mode', async () => {
    const graph = createSamplePolyglotGraph();
    let capturedAuth = '';
    let capturedMaxNodes = '';

    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      capturedAuth = String(req.headers['x-api-key'] ?? '');
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');

      res.setHeader('Content-Type', 'application/json');
      if (url.pathname === '/api/v1/health') {
        res.end(JSON.stringify({ status: 'ok', version: '2.0.0', repos: ['polyglot-demo'] }));
        return;
      }
      if (url.pathname === '/api/v1/graph') {
        capturedMaxNodes = url.searchParams.get('max_nodes') ?? '';
        res.end(JSON.stringify(graph));
        return;
      }
      if (url.pathname === '/api/v1/impact') {
        const report: ImpactReport = {
          repo_id: 'polyglot-demo',
          target: 'api::handle_checkout',
          target_symbols: [graph.nodes[0]],
          direction: 'both',
          max_depth: 3,
          risk_level: 'HIGH',
          risk_score: 0.81,
          blast_radius_count: 1,
          affected_files: ['src/billing.rs'],
          affected_processes: ['proc_checkout'],
          affected_clusters: ['cluster_payments'],
          by_depth: {},
          summary: 'High checkout impact',
        };
        res.end(JSON.stringify(report));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'not found' }));
    });

    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    const tempRoot = await mkdtemp(join(tmpdir(), 'vg-obsidian-test-'));
    try {
      const liveVaultDir = join(tempRoot, 'live-vault');
      const logs: string[] = [];
      const stats = await runExportVaultCli(
        [
          '--url',
          `http://127.0.0.1:${port}`,
          '--api-key',
          'secret-vg-key',
          '--max-nodes',
          '2500',
          '--impact',
          'api::handle_checkout',
          '--out',
          liveVaultDir,
        ],
        {
          log: (m: string) => logs.push(m),
          error: (m: string) => logs.push(m),
        },
      );

      assert.ok(stats);
      assert.equal(capturedAuth, 'secret-vg-key');
      assert.equal(capturedMaxNodes, '2500');
      assert.equal(stats.symbolNotes, 3);
      assert.equal(stats.impactNotes, 1);

      const graphJsonRaw = await readFile(
        join(liveVaultDir, '.obsidian', 'graph.json'),
        'utf8',
      );
      const parsedGraphCfg = JSON.parse(graphJsonRaw) as { showArrow: boolean };
      assert.equal(parsedGraphCfg.showArrow, true);

      // Test offline --from-json mode
      const snapJsonPath = join(tempRoot, 'snapshot.json');
      const offlineVaultDir = join(tempRoot, 'offline-vault');
      await writeFile(snapJsonPath, JSON.stringify(graph), 'utf8');
      const offlineStats = await runExportVaultCli(
        ['--from-json', snapJsonPath, '--out', offlineVaultDir],
        { log: () => {}, error: () => {} },
      );
      assert.ok(offlineStats);
      assert.equal(offlineStats.symbolNotes, 3);
    } finally {
      server.close();
      await rm(tempRoot, { recursive: true, force: true });
    }
  });
});
