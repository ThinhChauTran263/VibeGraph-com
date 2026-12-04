import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import {
  ExecutionFlow,
  FunctionalCluster,
  GraphResponse,
  hexToObsidianRgb,
  ImpactReport,
  ObsidianGraphConfig,
  RelationEdge,
  RiskLevel,
  SymbolNode,
  VaultExportOptions,
  VaultExportStats,
  VaultRenderOptions,
} from './types';

const WINDOWS_RESERVED_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

/**
 * Deterministic 32-bit FNV-1a hash formatted as 6 lowercase hex digits.
 */
export function shortHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return (hash >>> 0).toString(16).padStart(8, '0').slice(0, 6);
}

/**
 * Sanitize an arbitrary symbol, cluster, or flow identifier into a safe cross-platform
 * Windows/macOS/Linux Obsidian note basename (without `.md`).
 */
export function sanitizeVaultSlug(raw: string, maxLen = 88): string {
  const PLACEHOLDER = '\uE000';
  let cleaned = raw
    .replace(/::/g, PLACEHOLDER)
    .replace(/[<>:"/\\|?*\x00-\x1f#^[\]\s]+/g, '_')
    .replace(/_+/g, '_')
    .split(PLACEHOLDER)
    .join('__')
    .replace(/_{3,}/g, '__')
    .replace(/^[._-]+|[._-\s]+$/g, '');

  if (!cleaned) {
    cleaned = 'symbol';
  }
  if (cleaned.length > maxLen) {
    cleaned = `${cleaned.slice(0, maxLen - 7)}_${shortHash(raw)}`;
  }
  if (WINDOWS_RESERVED_NAMES.has(cleaned.toUpperCase())) {
    cleaned = `${cleaned}_vg`;
  }
  return cleaned;
}

function escapeYamlScalar(val: string): string {
  return JSON.stringify(val);
}

function normalizePrefix(subfolder?: string): string {
  if (!subfolder) {
    return '';
  }
  const trimmed = subfolder
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .trim();
  return trimmed ? `${trimmed}/` : '';
}

function confidenceBadge(confidence: number): string {
  const pct = Math.round(Math.max(0, Math.min(1, confidence)) * 100);
  const tag = confidence >= 0.99 ? 'EXTRACTED' : 'INFERRED';
  return `\`${tag} ${pct}%\``;
}

const RISK_RANK: Record<RiskLevel, number> = {
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  CRITICAL: 4,
};

function mergeHigherRisk(a: RiskLevel | undefined, b: RiskLevel): RiskLevel {
  if (!a) return b;
  return RISK_RANK[b] > RISK_RANK[a] ? b : a;
}

function depthToRisk(depth: number, overall: RiskLevel): RiskLevel {
  if (depth <= 1) return overall;
  if (depth === 2) {
    return overall === 'CRITICAL' ? 'HIGH' : overall === 'HIGH' ? 'MEDIUM' : 'LOW';
  }
  return overall === 'CRITICAL' ? 'MEDIUM' : 'LOW';
}

/**
 * Build the native Obsidian `.obsidian/graph.json` pre-configured with
 * Blast-Radius Risk groups, Cluster/Flow hubs, all 13 language colors,
 * directional arrows, LOD fade threshold, and calibrated D3 forces (#17, #24).
 */
export function buildObsidianGraphConfig(subfolder?: string): ObsidianGraphConfig {
  const pref = normalizePrefix(subfolder);
  return {
    'collapse-filter': false,
    search: pref ? `path:"${pref.slice(0, -1)}"` : '',
    showTags: false,
    showAttachments: false,
    hideUnresolved: true,
    showOrphans: true,
    'collapse-color-group': false,
    colorGroups: [
      { query: 'tag:#risk/CRITICAL', color: { a: 1, rgb: hexToObsidianRgb('#f43f5e') } },
      { query: 'tag:#risk/HIGH', color: { a: 1, rgb: hexToObsidianRgb('#f97316') } },
      { query: 'tag:#risk/MEDIUM', color: { a: 1, rgb: hexToObsidianRgb('#eab308') } },
      { query: `path:"${pref}flows"`, color: { a: 1, rgb: hexToObsidianRgb('#06b6d4') } },
      { query: `path:"${pref}clusters"`, color: { a: 1, rgb: hexToObsidianRgb('#a855f7') } },
      { query: 'tag:#kind/route', color: { a: 1, rgb: hexToObsidianRgb('#10b981') } },
      { query: 'tag:#lang/rust', color: { a: 1, rgb: hexToObsidianRgb('#fb923c') } },
      { query: 'tag:#lang/typescript', color: { a: 1, rgb: hexToObsidianRgb('#38bdf8') } },
      { query: 'tag:#lang/javascript', color: { a: 1, rgb: hexToObsidianRgb('#facc15') } },
      { query: 'tag:#lang/java', color: { a: 1, rgb: hexToObsidianRgb('#f87171') } },
      { query: 'tag:#lang/python', color: { a: 1, rgb: hexToObsidianRgb('#4ade80') } },
      { query: 'tag:#lang/go', color: { a: 1, rgb: hexToObsidianRgb('#2dd4bf') } },
      { query: 'tag:#lang/cpp OR tag:#lang/c', color: { a: 1, rgb: hexToObsidianRgb('#60a5fa') } },
      { query: 'tag:#lang/csharp', color: { a: 1, rgb: hexToObsidianRgb('#c084fc') } },
      { query: 'tag:#lang/kotlin', color: { a: 1, rgb: hexToObsidianRgb('#a78bfa') } },
      { query: 'tag:#lang/swift', color: { a: 1, rgb: hexToObsidianRgb('#fb7185') } },
      { query: 'tag:#lang/ruby', color: { a: 1, rgb: hexToObsidianRgb('#e11d48') } },
      { query: 'tag:#lang/php', color: { a: 1, rgb: hexToObsidianRgb('#818cf8') } },
    ],
    'collapse-display': false,
    lineSizeMultiplier: 0.85,
    nodeSizeMultiplier: 1.12,
    showArrow: true,
    textFadeMultiplier: -0.4,
    'collapse-forces': false,
    centerStrength: 0.35,
    repelStrength: 11.5,
    linkStrength: 0.75,
    linkDistance: 185,
  };
}

export function buildObsidianAppearanceConfig(): Record<string, unknown> {
  return {
    theme: 'obsidian',
    accentColor: '#7c3aed',
    enabledCssSnippets: ['vibegraph-obsidian'],
  };
}

export function buildObsidianCssSnippet(): string {
  return `/* VibeGraph Obsidian Dark Studio Theme (#0d0f14) */
.theme-dark .workspace-leaf-content[data-type="graph"] .view-content,
.theme-dark .workspace-leaf-content[data-type="localgraph"] .view-content {
  background-color: #0d0f14;
}

.theme-dark .graph-view.color-fill-focused {
  color: #a855f7;
}

.theme-dark .graph-view.color-line-highlight {
  color: #38bdf8;
}

.theme-dark .graph-view.color-arrow {
  color: #94a3b8;
}
`;
}

export interface GeneratedVaultBundle {
  /** POSIX-normalized relative path -> UTF-8 content */
  files: Map<string, string>;
  stats: Omit<VaultExportStats, 'outDir'>;
}

/**
 * Render an standalone Blast-Radius Markdown note with wikilinks into the vault.
 */
export function renderImpactReportNote(
  impact: ImpactReport,
  symbolPathById: ReadonlyMap<string, string>,
  symbolById: ReadonlyMap<string, SymbolNode>,
  generatedAtIso: string,
): { relPath: string; content: string } {
  const slug = sanitizeVaultSlug(impact.target, 72);
  const relPath = `impact/Blast-Radius-${slug}.md`;

  const lines: string[] = [
    '---',
    `vibegraph_type: "impact_report"`,
    `repo_id: ${escapeYamlScalar(impact.repo_id)}`,
    `target: ${escapeYamlScalar(impact.target)}`,
    `risk_level: ${escapeYamlScalar(impact.risk_level)}`,
    `risk_score: ${Number(impact.risk_score ?? 0).toFixed(2)}`,
    `blast_radius_count: ${impact.blast_radius_count}`,
    `generated_at: ${escapeYamlScalar(generatedAtIso)}`,
    'tags:',
    '  - vibegraph',
    '  - impact-report',
    `  - risk/${impact.risk_level}`,
    '---',
    '',
    `# Blast-Radius Report: \`${impact.target}\``,
    '',
    `> [!${impact.risk_level === 'CRITICAL' || impact.risk_level === 'HIGH' ? 'danger' : 'warning'}] Risk Level: **${impact.risk_level}** (Score: \`${Number(impact.risk_score ?? 0).toFixed(2)}\`, Affected Symbols: **${impact.blast_radius_count}**)`,
    `> ${impact.summary || 'Automated upstream/downstream blast-radius traversal.'}`,
    '',
    '## Target Symbols',
    '',
  ];

  if (impact.target_symbols.length === 0) {
    lines.push(`- \`${impact.target}\``);
  } else {
    for (const sym of impact.target_symbols) {
      const linkPath = symbolPathById.get(sym.id);
      const wiki = linkPath
        ? `[[${linkPath.replace(/\.md$/, '')}|${sym.qualified_name}]]`
        : `\`${sym.qualified_name}\``;
      lines.push(`- ${wiki} (\`${sym.kind}\` in \`${sym.file_path}:${sym.start_line}\`)`);
    }
  }

  lines.push('', '## Impacted Symbols by Hop Depth', '');
  const sortedDepths = Object.keys(impact.by_depth ?? {}).sort(
    (a, b) => Number(a) - Number(b),
  );
  if (sortedDepths.length === 0) {
    lines.push('_No upstream/downstream symbols impacted within configured depth._');
  } else {
    for (const depthKey of sortedDepths) {
      const items = impact.by_depth[depthKey] ?? [];
      if (items.length === 0) continue;
      lines.push(`### Depth ${depthKey} (${items.length} symbol${items.length === 1 ? '' : 's'})`, '');
      for (const item of items) {
        const node = symbolById.get(item.node.id) ?? item.node;
        const linkPath = symbolPathById.get(node.id);
        const wiki = linkPath
          ? `[[${linkPath.replace(/\.md$/, '')}|${node.qualified_name}]]`
          : `\`${node.qualified_name}\``;
        lines.push(
          `- ${wiki} — via \`${item.via_edge}\` ${confidenceBadge(item.confidence)} (\`${node.file_path}:${node.start_line}\`)`,
        );
      }
      lines.push('');
    }
  }

  if (impact.affected_files?.length) {
    lines.push('## Affected Files', '');
    for (const file of impact.affected_files) {
      lines.push(`- \`${file}\``);
    }
    lines.push('');
  }

  return { relPath, content: lines.join('\n') };
}

/**
 * Pure deterministic generator: converts a VibeGraph `GraphResponse` (#11) into a
 * zero-bloat interconnected Obsidian Markdown vault (`Map<posixRelPath, utf8Content>`).
 */
export function generateVaultBundle(
  graph: GraphResponse,
  options: VaultRenderOptions = {},
): GeneratedVaultBundle {
  const generatedAt = options.generatedAtIso ?? new Date().toISOString();
  const prefix = normalizePrefix(options.subfolder);
  const includeObsidianConfig = options.includeObsidianConfig ?? true;

  const activeNodes = (graph.nodes ?? []).filter((n) =>
    options.excludeFileNodes ? n.kind !== 'file' : true,
  );
  const symbolById = new Map<string, SymbolNode>();
  for (const node of activeNodes) {
    symbolById.set(node.id, node);
  }

  // Build risk map from optional ImpactReport
  const riskBySymbolId = new Map<string, RiskLevel>();
  if (options.impactReport) {
    for (const target of options.impactReport.target_symbols ?? []) {
      riskBySymbolId.set(
        target.id,
        mergeHigherRisk(riskBySymbolId.get(target.id), options.impactReport.risk_level),
      );
    }
    for (const [depthStr, list] of Object.entries(options.impactReport.by_depth ?? {})) {
      const hopRisk = depthToRisk(Number(depthStr) || 1, options.impactReport.risk_level);
      for (const impacted of list ?? []) {
        riskBySymbolId.set(
          impacted.node.id,
          mergeHigherRisk(riskBySymbolId.get(impacted.node.id), hopRisk),
        );
      }
    }
  }

  // Assign collision-proof note paths for symbols: `<prefix>symbols/<lang>/<slug>.md`
  const usedPaths = new Set<string>();
  const symbolPathById = new Map<string, string>();
  const sortedNodes = [...activeNodes].sort((a, b) => a.id.localeCompare(b.id));

  for (const node of sortedNodes) {
    const langDir = sanitizeVaultSlug((node.language || 'unknown').toLowerCase(), 24);
    const baseSlug = sanitizeVaultSlug(
      node.qualified_name || node.name || node.id,
      80,
    );
    let candidate = `${prefix}symbols/${langDir}/${baseSlug}.md`;
    if (usedPaths.has(candidate.toLowerCase())) {
      candidate = `${prefix}symbols/${langDir}/${baseSlug}_${shortHash(node.id)}.md`;
    }
    usedPaths.add(candidate.toLowerCase());
    symbolPathById.set(node.id, candidate);
  }

  // Assign collision-proof note paths for clusters: `<prefix>clusters/<slug>.md`
  const clusterPathById = new Map<string, string>();
  const clusterById = new Map<string, FunctionalCluster>();
  for (const cluster of graph.clusters ?? []) {
    clusterById.set(cluster.cluster_id, cluster);
    const baseSlug = sanitizeVaultSlug(
      `${cluster.cluster_id}-${cluster.label || 'cluster'}`,
      80,
    );
    let candidate = `${prefix}clusters/${baseSlug}.md`;
    if (usedPaths.has(candidate.toLowerCase())) {
      candidate = `${prefix}clusters/${baseSlug}_${shortHash(cluster.cluster_id)}.md`;
    }
    usedPaths.add(candidate.toLowerCase());
    clusterPathById.set(cluster.cluster_id, candidate);
  }

  // Assign collision-proof note paths for execution flows: `<prefix>flows/<slug>.md`
  const flowPathById = new Map<string, string>();
  const flowsBySymbolId = new Map<string, Array<{ flow: ExecutionFlow; stepIndex: number }>>();
  for (const flow of graph.processes ?? []) {
    const baseSlug = sanitizeVaultSlug(
      `${flow.process_id}-${flow.label || 'flow'}`,
      80,
    );
    let candidate = `${prefix}flows/${baseSlug}.md`;
    if (usedPaths.has(candidate.toLowerCase())) {
      candidate = `${prefix}flows/${baseSlug}_${shortHash(flow.process_id)}.md`;
    }
    usedPaths.add(candidate.toLowerCase());
    flowPathById.set(flow.process_id, candidate);

    for (const step of flow.steps ?? []) {
      const bucket = flowsBySymbolId.get(step.symbol_id) ?? [];
      bucket.push({ flow, stepIndex: step.step_index });
      flowsBySymbolId.set(step.symbol_id, bucket);
    }
  }

  // Index outgoing & incoming edges between active nodes
  const outgoingById = new Map<string, RelationEdge[]>();
  const incomingById = new Map<string, RelationEdge[]>();
  let edgesLinked = 0;

  for (const edge of graph.edges ?? []) {
    if (!symbolPathById.has(edge.source_id) || !symbolPathById.has(edge.target_id)) {
      continue;
    }
    edgesLinked++;
    const outList = outgoingById.get(edge.source_id) ?? [];
    outList.push(edge);
    outgoingById.set(edge.source_id, outList);

    const inList = incomingById.get(edge.target_id) ?? [];
    inList.push(edge);
    incomingById.set(edge.target_id, inList);
  }

  const wikiForSymbol = (id: string, fallbackLabel?: string): string => {
    const notePath = symbolPathById.get(id);
    const sym = symbolById.get(id);
    const label = sym ? sym.qualified_name || sym.name : fallbackLabel ?? id;
    if (!notePath) {
      return `\`${label}\``;
    }
    return `[[${notePath.replace(/\.md$/, '')}|${label}]]`;
  };

  const wikiForCluster = (clusterId: string): string => {
    const notePath = clusterPathById.get(clusterId);
    const cluster = clusterById.get(clusterId);
    const label = cluster ? `Cluster: ${cluster.label}` : clusterId;
    if (!notePath) {
      return `\`${label}\``;
    }
    return `[[${notePath.replace(/\.md$/, '')}|${label}]]`;
  };

  const wikiForFlow = (processId: string): string => {
    const notePath = flowPathById.get(processId);
    const flow = (graph.processes ?? []).find((p) => p.process_id === processId);
    const label = flow ? `Flow: ${flow.label}` : processId;
    if (!notePath) {
      return `\`${label}\``;
    }
    return `[[${notePath.replace(/\.md$/, '')}|${label}]]`;
  };

  const files = new Map<string, string>();

  // 1. Optional `.obsidian/` configuration files (always placed at vault root `.obsidian/`)
  if (includeObsidianConfig) {
    files.set(
      '.obsidian/graph.json',
      `${JSON.stringify(buildObsidianGraphConfig(options.subfolder), null, 2)}\n`,
    );
    files.set(
      '.obsidian/appearance.json',
      `${JSON.stringify(buildObsidianAppearanceConfig(), null, 2)}\n`,
    );
    files.set('.obsidian/snippets/vibegraph-obsidian.css', buildObsidianCssSnippet());
  }

  // 2. Render Cluster notes
  for (const cluster of graph.clusters ?? []) {
    const relPath = clusterPathById.get(cluster.cluster_id)!;
    const clusterTag = sanitizeVaultSlug(cluster.cluster_id, 48).toLowerCase();
    const lines: string[] = [
      '---',
      `vibegraph_type: "cluster"`,
      `cluster_id: ${escapeYamlScalar(cluster.cluster_id)}`,
      `label: ${escapeYamlScalar(cluster.label)}`,
      `cohesion_score: ${Number(cluster.cohesion_score ?? 0).toFixed(3)}`,
      `member_count: ${cluster.member_ids?.length ?? 0}`,
      'tags:',
      '  - vibegraph',
      '  - kind/cluster',
      `  - cluster/${clusterTag}`,
      '---',
      '',
      `# Cluster: ${cluster.label}`,
      '',
      `> [!abstract] Cohesion Score: \`${Number(cluster.cohesion_score ?? 0).toFixed(3)}\` | Members: **${cluster.member_ids?.length ?? 0}**`,
      `> Keywords: ${(cluster.keywords ?? []).map((k) => `\`${k}\``).join(', ') || '_none_'}`,
      '',
    ];

    if (cluster.dominant_files?.length) {
      lines.push('## Dominant Files', '');
      for (const f of cluster.dominant_files) {
        lines.push(`- \`${f}\``);
      }
      lines.push('');
    }

    lines.push('## Member Symbols', '');
    for (const memberId of cluster.member_ids ?? []) {
      const sym = symbolById.get(memberId);
      const suffix = sym ? ` — \`${sym.kind}\` (\`${sym.file_path}:${sym.start_line}\`)` : '';
      lines.push(`- ${wikiForSymbol(memberId)}${suffix}`);
    }
    lines.push('');

    files.set(relPath, lines.join('\n'));
  }

  // 3. Render Execution Flow (`Process`) notes
  for (const flow of graph.processes ?? []) {
    const relPath = flowPathById.get(flow.process_id)!;
    const orderedSteps = [...(flow.steps ?? [])].sort(
      (a, b) => a.step_index - b.step_index,
    );
    const lines: string[] = [
      '---',
      `vibegraph_type: "execution_flow"`,
      `process_id: ${escapeYamlScalar(flow.process_id)}`,
      `label: ${escapeYamlScalar(flow.label)}`,
      `entry_point_id: ${escapeYamlScalar(flow.entry_point_id)}`,
      `entry_kind: ${escapeYamlScalar(flow.entry_kind)}`,
      `step_count: ${orderedSteps.length}`,
      'tags:',
      '  - vibegraph',
      '  - kind/flow',
      '---',
      '',
      `# Execution Flow: ${flow.label}`,
      '',
      `> [!tip] Entry Point (${flow.entry_kind}): ${wikiForSymbol(flow.entry_point_id)}`,
      '',
      '## Step-by-Step Call Trace',
      '',
    ];

    for (const step of orderedSteps) {
      lines.push(
        `${step.step_index + 1}. ${wikiForSymbol(step.symbol_id, step.qualified_name)} — \`${step.file_path}:${step.line}\` ${confidenceBadge(step.confidence)}`,
      );
    }

    if (orderedSteps.length >= 2) {
      lines.push('', '## Flow Diagram', '', '```mermaid', 'flowchart TD');
      for (let i = 0; i < orderedSteps.length; i++) {
        const s = orderedSteps[i];
        const safeLabel = (s.qualified_name || s.symbol_id).replace(/"/g, "'");
        lines.push(`  S${i}["${i + 1}. ${safeLabel}"]`);
        if (i > 0) {
          lines.push(`  S${i - 1} --> S${i}`);
        }
      }
      lines.push('```');
    }

    if (flow.cluster_span?.length) {
      lines.push('', '## Spanned Clusters', '');
      for (const cid of flow.cluster_span) {
        lines.push(`- ${wikiForCluster(cid)}`);
      }
    }
    lines.push('');

    files.set(relPath, lines.join('\n'));
  }

  // 4. Render Symbol notes
  for (const node of sortedNodes) {
    const relPath = symbolPathById.get(node.id)!;
    const langTag = sanitizeVaultSlug((node.language || 'unknown').toLowerCase(), 24);
    const kindTag = sanitizeVaultSlug((node.kind || 'symbol').toLowerCase(), 24);
    const risk = riskBySymbolId.get(node.id);
    const tags = ['vibegraph', `lang/${langTag}`, `kind/${kindTag}`];
    if (node.cluster_id) {
      tags.push(`cluster/${sanitizeVaultSlug(node.cluster_id, 48).toLowerCase()}`);
    }
    if (risk) {
      tags.push(`risk/${risk}`);
    }

    const aliases = Array.from(
      new Set([node.name, node.qualified_name].filter((s) => Boolean(s && s.trim()))),
    );

    const lines: string[] = [
      '---',
      `vibegraph_type: "symbol"`,
      `vibegraph_id: ${escapeYamlScalar(node.id)}`,
      `name: ${escapeYamlScalar(node.name)}`,
      `qualified_name: ${escapeYamlScalar(node.qualified_name)}`,
      `kind: ${escapeYamlScalar(String(node.kind))}`,
      `language: ${escapeYamlScalar(String(node.language))}`,
      `file_path: ${escapeYamlScalar(node.file_path)}`,
      `start_line: ${node.start_line}`,
      `end_line: ${node.end_line}`,
      `is_exported: ${Boolean(node.is_exported)}`,
    ];
    if (node.visibility) {
      lines.push(`visibility: ${escapeYamlScalar(node.visibility)}`);
    }
    if (node.cluster_id) {
      lines.push(`cluster_id: ${escapeYamlScalar(node.cluster_id)}`);
    }
    if (risk) {
      lines.push(`risk_level: ${escapeYamlScalar(risk)}`);
    }
    lines.push('aliases:');
    for (const alias of aliases) {
      lines.push(`  - ${escapeYamlScalar(alias)}`);
    }
    lines.push('tags:');
    for (const t of tags) {
      lines.push(`  - ${t}`);
    }
    lines.push('---', '', `# \`${node.qualified_name || node.name}\``, '');

    if (risk) {
      lines.push(
        `> [!${risk === 'CRITICAL' || risk === 'HIGH' ? 'danger' : 'warning'}] Blast-Radius Risk: **${risk}**`,
        '',
      );
    }

    lines.push(
      `- **Kind**: \`${node.kind}\` (${node.is_exported ? 'exported' : 'internal'}${node.visibility ? `, ${node.visibility}` : ''})`,
      `- **Language**: \`${node.language}\``,
      `- **Location**: \`${node.file_path}:${node.start_line}-${node.end_line}\``,
    );
    if (node.cluster_id) {
      lines.push(`- **Cluster**: ${wikiForCluster(node.cluster_id)}`);
    }
    lines.push('');

    if (node.signature) {
      lines.push('## Signature', '', `\`\`\`${node.language || ''}`, node.signature, '```', '');
    }

    if (node.doc_comment) {
      lines.push('## Documentation', '', node.doc_comment.trim(), '');
    }

    const participatingFlows = flowsBySymbolId.get(node.id) ?? [];
    if (participatingFlows.length > 0) {
      lines.push('## Execution Flows', '');
      for (const { flow, stepIndex } of participatingFlows) {
        lines.push(`- ${wikiForFlow(flow.process_id)} (Step #${stepIndex + 1})`);
      }
      lines.push('');
    }

    const outEdges = outgoingById.get(node.id) ?? [];
    if (outEdges.length > 0) {
      lines.push('## Outgoing Relationships', '');
      for (const edge of outEdges) {
        const loc = edge.line ? ` (line ${edge.line})` : '';
        lines.push(
          `- **${edge.kind}** → ${wikiForSymbol(edge.target_id)}${loc} ${confidenceBadge(edge.confidence)}`,
        );
      }
      lines.push('');
    }

    const inEdges = incomingById.get(node.id) ?? [];
    if (inEdges.length > 0) {
      lines.push('## Incoming Relationships (Callers & Dependents)', '');
      for (const edge of inEdges) {
        const loc = edge.line ? ` (line ${edge.line})` : '';
        lines.push(
          `- **${edge.kind}** ← ${wikiForSymbol(edge.source_id)}${loc} ${confidenceBadge(edge.confidence)}`,
        );
      }
      lines.push('');
    }

    files.set(relPath, lines.join('\n'));
  }

  // 5. Optional Impact Report note
  let impactNotes = 0;
  let impactRelPath: string | undefined;
  if (options.impactReport) {
    const rendered = renderImpactReportNote(
      options.impactReport,
      symbolPathById,
      symbolById,
      generatedAt,
    );
    impactRelPath = `${prefix}${rendered.relPath}`;
    files.set(impactRelPath, rendered.content);
    impactNotes = 1;
  }

  // 6. Master Map of Content (`00-MOC-Overview.md`)
  const langCounts: Record<string, number> = { ...(graph.language_breakdown ?? {}) };
  if (Object.keys(langCounts).length === 0) {
    for (const n of activeNodes) {
      const k = String(n.language || 'unknown');
      langCounts[k] = (langCounts[k] ?? 0) + 1;
    }
  }

  const mocLines: string[] = [
    '---',
    `vibegraph_type: "moc"`,
    `repo_id: ${escapeYamlScalar(graph.repo_id)}`,
    `generated_at: ${escapeYamlScalar(generatedAt)}`,
    `node_count: ${activeNodes.length}`,
    `edge_count: ${edgesLinked}`,
    'tags:',
    '  - vibegraph',
    '  - kind/moc',
    '---',
    '',
    `# VibeGraph Knowledge Vault — \`${graph.repo_id}\``,
    '',
    `> [!info] Local-First Code Property Graph Snapshot`,
    `> Symbols: **${activeNodes.length}** | Linked Edges: **${edgesLinked}** | Clusters: **${graph.clusters?.length ?? 0}** | Execution Flows: **${graph.processes?.length ?? 0}**`,
    '',
  ];

  if (impactRelPath && options.impactReport) {
    mocLines.push(
      `> [!danger] Active Blast-Radius Overlay: [[${impactRelPath.replace(/\.md$/, '')}|Blast Radius: ${options.impactReport.target} (${options.impactReport.risk_level})]]`,
      '',
    );
  }

  mocLines.push('## Language Breakdown', '', '| Language | Symbols |', '|---|---:|');
  for (const [lang, count] of Object.entries(langCounts).sort((a, b) => b[1] - a[1])) {
    mocLines.push(`| \`${lang}\` | ${count} |`);
  }
  mocLines.push('');

  if ((graph.clusters ?? []).length > 0) {
    mocLines.push('## Functional Clusters', '');
    for (const c of graph.clusters) {
      mocLines.push(
        `- ${wikiForCluster(c.cluster_id)} — ${c.member_ids?.length ?? 0} symbols (cohesion \`${Number(c.cohesion_score ?? 0).toFixed(2)}\`)`,
      );
    }
    mocLines.push('');
  }

  if ((graph.processes ?? []).length > 0) {
    mocLines.push('## Execution Flows (`Processes`)', '');
    for (const p of graph.processes) {
      mocLines.push(
        `- ${wikiForFlow(p.process_id)} — ${p.steps?.length ?? 0} steps (${p.entry_kind})`,
      );
    }
    mocLines.push('');
  }

  const routeSymbols = sortedNodes.filter((n) => n.kind === 'route');
  if (routeSymbols.length > 0) {
    mocLines.push('## Entry Routes & Endpoints', '');
    for (const r of routeSymbols) {
      mocLines.push(`- ${wikiForSymbol(r.id)} (\`${r.file_path}:${r.start_line}\`)`);
    }
    mocLines.push('');
  }

  files.set(`${prefix}00-MOC-Overview.md`, mocLines.join('\n'));

  return {
    files,
    stats: {
      repoId: graph.repo_id,
      totalFilesWritten: files.size,
      symbolNotes: sortedNodes.length,
      clusterNotes: graph.clusters?.length ?? 0,
      flowNotes: graph.processes?.length ?? 0,
      impactNotes,
      edgesLinked,
    },
  };
}

/**
 * Write a generated Obsidian Vault directly to disk (`outDir`).
 * When `options.clean` is true, only VibeGraph's managed folders (`clusters`, `flows`, `symbols`, `impact`)
 * are cleaned so user-authored Markdown notes in the vault are never deleted.
 */
export async function writeObsidianVault(
  outDir: string,
  graph: GraphResponse,
  options: VaultExportOptions = {},
): Promise<VaultExportStats> {
  const prefix = normalizePrefix(options.subfolder);
  if (options.clean) {
    for (const managed of ['clusters', 'flows', 'symbols', 'impact']) {
      const targetDir = join(outDir, ...posix.normalize(`${prefix}${managed}`).split('/'));
      await rm(targetDir, { recursive: true, force: true });
    }
  }

  const bundle = generateVaultBundle(graph, options);
  const createdDirs = new Set<string>();

  for (const [posixRelPath, content] of bundle.files.entries()) {
    const fullPath = join(outDir, ...posixRelPath.split('/'));
    const parent = dirname(fullPath);
    if (!createdDirs.has(parent)) {
      await mkdir(parent, { recursive: true });
      createdDirs.add(parent);
    }
    await writeFile(fullPath, content, 'utf8');
  }

  return {
    ...bundle.stats,
    outDir,
  };
}
