import {
  App,
  Modal,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  TFile,
  normalizePath,
} from 'obsidian';
import { VibeGraphHttpClient } from './client';
import { SseVibeGraphEvent } from './types';
import { generateVaultBundle, renderImpactReportNote } from './vault-builder';

export interface VibeGraphPluginSettings {
  serverUrl: string;
  repoId: string;
  apiKey: string;
  vaultSubfolder: string;
  maxNodes: number;
  overwriteGraphJson: boolean;
  excludeFileNodes: boolean;
  autoSyncSse: boolean;
}

const DEFAULT_SETTINGS: VibeGraphPluginSettings = {
  serverUrl: 'http://127.0.0.1:8585',
  repoId: '',
  apiKey: '',
  vaultSubfolder: 'VibeGraph',
  maxNodes: 5000,
  overwriteGraphJson: true,
  excludeFileNodes: false,
  autoSyncSse: false,
};

export default class VibeGraphObsidianPlugin extends Plugin {
  public settings: VibeGraphPluginSettings = { ...DEFAULT_SETTINGS };
  private statusBarEl: HTMLElement | null = null;
  private eventSource: EventSource | null = null;
  private lastSymbolPathMap: Map<string, string> = new Map();

  public async onload(): Promise<void> {
    await this.loadSettings();

    this.statusBarEl = this.addStatusBarItem();
    this.updateStatusBar('VG: Idle', false);

    this.addRibbonIcon('git-fork', 'Sync VibeGraph Codebase Vault', async () => {
      await this.syncFromServer();
    });

    this.addCommand({
      id: 'vibegraph-sync-graph',
      name: 'Sync Codebase Graph from Local VibeGraph Server',
      callback: async () => {
        await this.syncFromServer();
      },
    });

    this.addCommand({
      id: 'vibegraph-analyze-and-sync',
      name: 'Analyze Local Repository Path & Sync Vault',
      callback: () => {
        new AnalyzeRepoModal(this.app, async (repoPath: string) => {
          await this.analyzeAndSync(repoPath);
        }).open();
      },
    });

    this.addCommand({
      id: 'vibegraph-blast-radius-active-note',
      name: 'Run Blast-Radius Impact Analysis on Active Symbol Note',
      checkCallback: (checking: boolean) => {
        const activeFile = this.app.workspace.getActiveFile();
        if (!activeFile) return false;
        if (!checking) {
          void this.runImpactForFile(activeFile);
        }
        return true;
      },
    });

    this.addCommand({
      id: 'vibegraph-toggle-live-sse',
      name: 'Toggle Live SSE Auto-Sync (/api/v1/events/stream)',
      callback: async () => {
        this.settings.autoSyncSse = !this.settings.autoSyncSse;
        await this.saveSettings();
        this.reconfigureSseStream();
        new Notice(
          `VibeGraph Live SSE Auto-Sync ${this.settings.autoSyncSse ? 'enabled' : 'disabled'}.`,
        );
      },
    });

    this.addSettingTab(new VibeGraphSettingTab(this.app, this));
    this.reconfigureSseStream();
  }

  public onunload(): void {
    this.closeSseStream();
  }

  private createClient(): VibeGraphHttpClient {
    return new VibeGraphHttpClient({
      baseUrl: this.settings.serverUrl,
      apiKey: this.settings.apiKey || undefined,
    });
  }

  private updateStatusBar(label: string, online: boolean, critical = false): void {
    if (!this.statusBarEl) return;
    this.statusBarEl.empty();
    const wrap = this.statusBarEl.createSpan({ cls: 'vibegraph-status-bar' });
    const dotCls = critical
      ? 'vibegraph-status-dot is-critical'
      : online
        ? 'vibegraph-status-dot'
        : 'vibegraph-status-dot is-offline';
    wrap.createSpan({ cls: dotCls });
    wrap.createSpan({ text: label });
  }

  public async analyzeAndSync(repoPath: string): Promise<void> {
    try {
      this.updateStatusBar('VG: Indexing...', true);
      const client = this.createClient();
      const res = await client.analyze({
        path: repoPath,
        repo_id: this.settings.repoId || undefined,
        incremental: true,
      });
      if (!this.settings.repoId && res.repo_id) {
        this.settings.repoId = res.repo_id;
        await this.saveSettings();
      }
      new Notice(
        `VibeGraph indexed ${res.files_indexed} files (${res.nodes} symbols) in ${res.duration_ms}ms.`,
      );
      await this.syncFromServer();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.updateStatusBar('VG: Error', false);
      new Notice(`VibeGraph analyze failed: ${msg}`);
    }
  }

  public async syncFromServer(): Promise<void> {
    try {
      this.updateStatusBar('VG: Syncing...', true);
      const client = this.createClient();
      let repoId = this.settings.repoId.trim() || undefined;
      if (!repoId) {
        const health = await client.health();
        repoId = health.repos?.[0];
      }

      const graph = await client.getGraph({
        repoId,
        maxNodes: this.settings.maxNodes > 0 ? this.settings.maxNodes : undefined,
      });

      const bundle = generateVaultBundle(graph, {
        subfolder: this.settings.vaultSubfolder,
        includeObsidianConfig: this.settings.overwriteGraphJson,
        excludeFileNodes: this.settings.excludeFileNodes,
      });

      this.lastSymbolPathMap.clear();
      for (const node of graph.nodes ?? []) {
        for (const relPath of bundle.files.keys()) {
          if (relPath.endsWith('.md') && relPath.includes('/symbols/')) {
            const content = bundle.files.get(relPath);
            if (content?.includes(`vibegraph_id: ${JSON.stringify(node.id)}`)) {
              this.lastSymbolPathMap.set(node.id, relPath);
              break;
            }
          }
        }
      }

      await this.writeFilesToObsidianAdapter(bundle.files);

      this.updateStatusBar(`VG: ${bundle.stats.symbolNotes} syms`, true);
      new Notice(
        `VibeGraph synced "${graph.repo_id}": ${bundle.stats.symbolNotes} symbols, ${bundle.stats.clusterNotes} clusters, ${bundle.stats.flowNotes} flows.`,
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.updateStatusBar('VG: Offline', false);
      new Notice(`VibeGraph sync failed: ${msg}`);
    }
  }

  private async runImpactForFile(file: TFile): Promise<void> {
    const cache = this.app.metadataCache.getFileCache(file);
    const fm = cache?.frontmatter;
    const target: string =
      (typeof fm?.qualified_name === 'string' && fm.qualified_name) ||
      (typeof fm?.name === 'string' && fm.name) ||
      file.basename;
    const repoId: string | undefined =
      (typeof fm?.repo_id === 'string' && fm.repo_id) ||
      this.settings.repoId.trim() ||
      undefined;

    try {
      const client = this.createClient();
      const report = await client.computeImpact({
        repo_id: repoId,
        target,
        direction: 'both',
        max_depth: 3,
      });

      const symLookup = new Map(report.target_symbols.map((s) => [s.id, s]));
      const rendered = renderImpactReportNote(
        report,
        this.lastSymbolPathMap,
        symLookup,
        new Date().toISOString(),
      );
      const prefix = this.settings.vaultSubfolder.trim()
        ? `${this.settings.vaultSubfolder.trim().replace(/^\/+|\/+$/g, '')}/`
        : '';
      const fullRelPath = normalizePath(`${prefix}${rendered.relPath}`);

      await this.writeFilesToObsidianAdapter(new Map([[fullRelPath, rendered.content]]));
      this.updateStatusBar(
        `VG: ${report.risk_level} (${report.blast_radius_count})`,
        true,
        report.risk_level === 'CRITICAL',
      );
      new Notice(
        `Blast-Radius [${report.risk_level}]: ${report.blast_radius_count} affected symbols -> ${fullRelPath}`,
      );

      const createdFile = this.app.vault.getAbstractFileByPath(fullRelPath);
      if (createdFile instanceof TFile) {
        await this.app.workspace.getLeaf('split').openFile(createdFile);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      new Notice(`VibeGraph impact analysis failed: ${msg}`);
    }
  }

  private async writeFilesToObsidianAdapter(files: Map<string, string>): Promise<void> {
    const ensuredFolders = new Set<string>();
    const adapter = this.app.vault.adapter;

    for (const [rawPath, content] of files.entries()) {
      const normPath = normalizePath(rawPath);
      const parts = normPath.split('/');
      if (parts.length > 1) {
        let current = '';
        for (let i = 0; i < parts.length - 1; i++) {
          current = current ? `${current}/${parts[i]}` : parts[i];
          if (!ensuredFolders.has(current)) {
            if (!(await adapter.exists(current))) {
              await adapter.mkdir(current);
            }
            ensuredFolders.add(current);
          }
        }
      }
      await adapter.write(normPath, content);
    }
  }

  public reconfigureSseStream(): void {
    this.closeSseStream();
    if (!this.settings.autoSyncSse || typeof EventSource === 'undefined') {
      return;
    }
    const base = this.settings.serverUrl.replace(/\/+$/, '');
    const streamUrl = `${base}/api/v1/events/stream`;
    try {
      const es = new EventSource(streamUrl);
      const handlePayload = (rawData: string) => {
        try {
          const ev = JSON.parse(rawData) as SseVibeGraphEvent;
          if (ev.event_type === 'index_completed') {
            void this.syncFromServer();
          } else if (
            ev.event_type === 'blast_radius_alert' &&
            (ev.risk_level === 'HIGH' || ev.risk_level === 'CRITICAL')
          ) {
            this.updateStatusBar(`VG: ${ev.risk_level} ALERT`, true, true);
            new Notice(`[VibeGraph ${ev.risk_level}] ${ev.summary}`);
          }
        } catch {
          // Ignore heartbeat / non-JSON SSE frames
        }
      };

      es.onmessage = (e: MessageEvent) => handlePayload(String(e.data));
      es.addEventListener('vibegraph_event', (e: Event) =>
        handlePayload(String((e as MessageEvent).data)),
      );
      es.addEventListener('index_completed', (e: Event) =>
        handlePayload(String((e as MessageEvent).data)),
      );
      es.addEventListener('blast_radius_alert', (e: Event) =>
        handlePayload(String((e as MessageEvent).data)),
      );
      this.eventSource = es;
    } catch {
      this.updateStatusBar('VG: SSE Offline', false);
    }
  }

  private closeSseStream(): void {
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
  }

  public async loadSettings(): Promise<void> {
    const saved = (await this.loadData()) as Partial<VibeGraphPluginSettings> | null;
    this.settings = { ...DEFAULT_SETTINGS, ...(saved ?? {}) };
  }

  public async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }
}

class AnalyzeRepoModal extends Modal {
  private repoPath = '';
  private readonly onSubmit: (path: string) => Promise<void>;

  constructor(app: App, onSubmit: (path: string) => Promise<void>) {
    super(app);
    this.onSubmit = onSubmit;
  }

  public onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h3', { text: 'Analyze Local Repository with VibeGraph' });

    const input = contentEl.createEl('input', {
      type: 'text',
      placeholder: 'e.g. D:/Projects/my-polyglot-repo',
      cls: 'vibegraph-modal-input',
    });
    input.addEventListener('input', () => {
      this.repoPath = input.value.trim();
    });

    const btn = contentEl.createEl('button', {
      text: 'Analyze & Sync Vault',
      cls: 'mod-cta',
    });
    btn.addEventListener('click', () => {
      if (!this.repoPath) {
        new Notice('Please enter a local repository path.');
        return;
      }
      this.close();
      void this.onSubmit(this.repoPath);
    });
  }
}

class VibeGraphSettingTab extends PluginSettingTab {
  private readonly plugin: VibeGraphObsidianPlugin;

  constructor(app: App, plugin: VibeGraphObsidianPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  public display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl('h2', { text: 'VibeGraph Code Intelligence Bridge' });

    new Setting(containerEl)
      .setName('Local VibeGraph Server URL')
      .setDesc('Default local-first Rust server endpoint (http://127.0.0.1:8585)')
      .addText((text) =>
        text
          .setPlaceholder('http://127.0.0.1:8585')
          .setValue(this.plugin.settings.serverUrl)
          .onChange(async (val) => {
            this.plugin.settings.serverUrl = val.trim() || 'http://127.0.0.1:8585';
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('Repository ID')
      .setDesc('Leave blank to auto-select the active repository from /api/v1/health')
      .addText((text) =>
        text
          .setPlaceholder('auto')
          .setValue(this.plugin.settings.repoId)
          .onChange(async (val) => {
            this.plugin.settings.repoId = val.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('Vault Subfolder')
      .setDesc('Folder inside this vault where VibeGraph notes are written (empty = vault root)')
      .addText((text) =>
        text
          .setPlaceholder('VibeGraph')
          .setValue(this.plugin.settings.vaultSubfolder)
          .onChange(async (val) => {
            this.plugin.settings.vaultSubfolder = val.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('Max Nodes Budget (?max_nodes=)')
      .setDesc('Viewport budget cap to keep Obsidian & VibeGraph ultra-fast on low-RAM laptops')
      .addText((text) =>
        text
          .setPlaceholder('5000')
          .setValue(String(this.plugin.settings.maxNodes))
          .onChange(async (val) => {
            const parsed = Number.parseInt(val, 10);
            if (Number.isFinite(parsed) && parsed > 0) {
              this.plugin.settings.maxNodes = parsed;
              await this.plugin.saveSettings();
            }
          }),
      );

    new Setting(containerEl)
      .setName('API Key (Optional)')
      .setDesc('Sent as X-API-Key and Authorization: Bearer headers when server auth is enabled')
      .addText((text) =>
        text
          .setPlaceholder('Optional API Key')
          .setValue(this.plugin.settings.apiKey)
          .onChange(async (val) => {
            this.plugin.settings.apiKey = val.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('Configure Obsidian Graph Colors & Forces (.obsidian/graph.json)')
      .setDesc('Pre-populate Risk (CRITICAL/HIGH/MEDIUM), Cluster, Flow, and 13-Language color groups')
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.overwriteGraphJson)
          .onChange(async (val) => {
            this.plugin.settings.overwriteGraphJson = val;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('Live SSE Auto-Sync')
      .setDesc('Listen to GET /api/v1/events/stream and auto-refresh vault notes when code changes')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.autoSyncSse).onChange(async (val) => {
          this.plugin.settings.autoSyncSse = val;
          await this.plugin.saveSettings();
          this.plugin.reconfigureSseStream();
        }),
      );
  }
}
