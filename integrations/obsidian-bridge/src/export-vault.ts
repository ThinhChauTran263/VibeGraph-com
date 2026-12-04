import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { VibeGraphHttpClient } from './client';
import { GraphResponse, ImpactReport, VaultExportStats } from './types';
import { writeObsidianVault } from './vault-builder';

export interface CliParsedArgs {
  url: string;
  repoId?: string;
  analyzePath?: string;
  impactTarget?: string;
  fromJson?: string;
  outDir?: string;
  subfolder?: string;
  apiKey?: string;
  maxNodes?: number;
  clean: boolean;
  includeObsidianConfig: boolean;
  excludeFileNodes: boolean;
  help: boolean;
}

export function formatCliHelp(): string {
  return `Usage: vibegraph-obsidian-export --out <vault-dir> [options]

Options:
  --out, -o <dir>          Target Obsidian vault folder (required)
  --url, -u <url>          Local VibeGraph server URL (default: http://127.0.0.1:8585)
  --repo, -r <id>          Repository ID (auto-detected from /api/v1/health if omitted)
  --analyze, -a <src-dir>  Trigger POST /api/v1/analyze on <src-dir> before exporting
  --impact, -i <symbol>    Overlay POST /api/v1/impact blast-radius tags & report
  --from-json <file.json>  Offline mode: build vault from a saved /api/v1/graph JSON file
  --max-nodes <n>          Cap graph nodes requested (?max_nodes=n) for low-RAM laptops
  --subfolder <folder>     Export notes inside an existing vault subfolder (e.g. "CodeGraph")
  --api-key <key>          Optional X-API-Key / Bearer token (or VIBEGRAPH_API_KEY env)
  --exclude-file-nodes     Omit top-level file container nodes from symbol notes
  --no-obsidian-config     Do not write/overwrite .obsidian/graph.json & appearance.json
  --no-clean               Keep prior files in clusters/, flows/, symbols/, impact/
  --help, -h               Show this help message
`;
}

export function parseCliArgs(argv: string[]): CliParsedArgs {
  const parsed: CliParsedArgs = {
    url: process.env.VIBEGRAPH_URL ?? 'http://127.0.0.1:8585',
    apiKey: process.env.VIBEGRAPH_API_KEY,
    clean: true,
    includeObsidianConfig: true,
    excludeFileNodes: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = (): string => {
      const val = argv[++i];
      if (!val || val.startsWith('--')) {
        throw new Error(`Missing value for flag ${arg}`);
      }
      return val;
    };

    switch (arg) {
      case '--help':
      case '-h':
        parsed.help = true;
        break;
      case '--out':
      case '-o':
        parsed.outDir = next();
        break;
      case '--url':
      case '-u':
        parsed.url = next();
        break;
      case '--repo':
      case '-r':
        parsed.repoId = next();
        break;
      case '--analyze':
      case '-a':
        parsed.analyzePath = next();
        break;
      case '--impact':
      case '-i':
        parsed.impactTarget = next();
        break;
      case '--from-json':
        parsed.fromJson = next();
        break;
      case '--subfolder':
        parsed.subfolder = next();
        break;
      case '--api-key':
        parsed.apiKey = next();
        break;
      case '--max-nodes': {
        const n = Number.parseInt(next(), 10);
        if (!Number.isFinite(n) || n <= 0) {
          throw new Error(`Invalid --max-nodes positive integer`);
        }
        parsed.maxNodes = n;
        break;
      }
      case '--exclude-file-nodes':
        parsed.excludeFileNodes = true;
        break;
      case '--no-obsidian-config':
        parsed.includeObsidianConfig = false;
        break;
      case '--no-clean':
        parsed.clean = false;
        break;
      case '--clean':
        parsed.clean = true;
        break;
      default:
        throw new Error(`Unknown CLI argument: "${arg}". Pass --help for usage.`);
    }
  }

  return parsed;
}

export async function runExportVaultCli(
  argv: string[],
  logger: Pick<Console, 'log' | 'error'> = console,
): Promise<VaultExportStats | null> {
  const args = parseCliArgs(argv);
  if (args.help) {
    logger.log(formatCliHelp());
    return null;
  }
  if (!args.outDir) {
    throw new Error('Missing required --out <vault-dir> flag.\n\n' + formatCliHelp());
  }

  const resolvedOut = resolve(args.outDir);
  let graph: GraphResponse;
  let impactReport: ImpactReport | undefined;

  if (args.fromJson) {
    const raw = await readFile(resolve(args.fromJson), 'utf8');
    graph = JSON.parse(raw) as GraphResponse;
  } else {
    const client = new VibeGraphHttpClient({
      baseUrl: args.url,
      apiKey: args.apiKey,
    });

    let repoId = args.repoId;
    if (args.analyzePath) {
      const analyzed = await client.analyze({
        path: resolve(args.analyzePath),
        repo_id: repoId,
        incremental: true,
      });
      repoId = analyzed.repo_id;
      logger.log(
        `[VibeGraph] Indexed repo "${analyzed.repo_id}" (${analyzed.files_indexed} files, ${analyzed.nodes} nodes, ${analyzed.edges} edges in ${analyzed.duration_ms}ms)`,
      );
    } else if (!repoId) {
      const health = await client.health();
      repoId = health.repos?.[0];
    }

    graph = await client.getGraph({
      repoId,
      maxNodes: args.maxNodes,
    });

    if (args.impactTarget) {
      impactReport = await client.computeImpact({
        repo_id: graph.repo_id || repoId,
        target: args.impactTarget,
        direction: 'both',
        max_depth: 3,
      });
    }
  }

  const stats = await writeObsidianVault(resolvedOut, graph, {
    subfolder: args.subfolder,
    includeObsidianConfig: args.includeObsidianConfig,
    excludeFileNodes: args.excludeFileNodes,
    impactReport,
    clean: args.clean,
  });

  logger.log(
    `[VibeGraph] Exported Obsidian Vault "${stats.repoId}" -> ${stats.outDir} (${stats.symbolNotes} symbols, ${stats.clusterNotes} clusters, ${stats.flowNotes} flows, ${stats.edgesLinked} wikilinks)`,
  );
  return stats;
}

if (typeof require !== 'undefined' && require.main === module) {
  runExportVaultCli(process.argv.slice(2)).catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[VibeGraph Error] ${msg}`);
    process.exitCode = 1;
  });
}
