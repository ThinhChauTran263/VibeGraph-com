<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import {
  AlertCircle,
  ArrowUpRight,
  FolderGit2,
  Globe2,
  HardDrive,
  LayoutGrid,
  Network,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Terminal,
  Trash2,
  Workflow,
  X,
} from 'lucide-vue-next'
import PolyglotMatrixView from '@/components/PolyglotMatrixView.vue'
import BlastRadiusLabView from '@/components/BlastRadiusLabView.vue'
import N8nMcpPanel from '@/components/N8nMcpPanel.vue'
import { useStudioStore } from '@/stores/studioStore'
import {
  LANGUAGE_CATALOG,
  type DashboardSubTab,
  type LanguageId,
  type RepoInfo,
} from '@/types/vibegraph'

const store = useStudioStore()

const repoFilter = ref('')
const confirmDeleteRepoId = ref<string | null>(null)
const actionError = ref<string | null>(null)
const isRefreshingRepos = ref(false)

const subTabs: Array<{ id: DashboardSubTab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'polyglot', label: 'Polyglot matrix' },
  { id: 'blast-radius', label: 'Impact & triage lab' },
  { id: 'ops', label: 'MCP & automations' },
]

interface NormalizedRepoRow extends RepoInfo {
  isActive: boolean
  topLanguages: Array<{ id: LanguageId; label: string; color: string; pct: number }>
}

const normalizedRepos = computed<NormalizedRepoRow[]>(() => {
  const byId = new Map<string, RepoInfo>()
  for (const info of store.repoInfos) {
    byId.set(info.repo_id, info)
  }

  const orderedIds =
    store.repoInfos.length > 0
      ? store.repoInfos.map((r) => r.repo_id)
      : store.availableRepos.length > 0
        ? store.availableRepos
        : [store.snapshot.repo_id]

  const seen = new Set<string>()
  const rows: NormalizedRepoRow[] = []

  for (const id of orderedIds) {
    if (!id || seen.has(id)) continue
    seen.add(id)
    const existing = byId.get(id)
    const isActive = id === store.snapshot.repo_id
    const activeFilesCount = isActive
      ? new Set(store.snapshot.nodes.map((n) => n.file_path).filter(Boolean)).size
      : undefined

    const languages = existing?.languages ?? (isActive ? store.snapshot.language_breakdown : undefined)
    const langEntries = Object.entries(languages ?? {})
      .filter(([, count]) => typeof count === 'number' && count > 0)
      .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
    const langTotal = langEntries.reduce((sum, [, c]) => sum + (c ?? 0), 0) || 1
    const topLanguages = langEntries.slice(0, 4).map(([lang, count]) => {
      const meta = LANGUAGE_CATALOG[lang as LanguageId] ?? LANGUAGE_CATALOG.unknown
      return {
        id: meta.id,
        label: meta.label,
        color: meta.color,
        pct: Math.max(1, Math.round(((count ?? 0) / langTotal) * 100)),
      }
    })

    rows.push({
      repo_id: id,
      root_path: existing?.root_path ?? null,
      node_count: existing?.node_count ?? (isActive ? store.snapshot.nodes.length : 0),
      edge_count: existing?.edge_count ?? (isActive ? store.snapshot.edges.length : 0),
      files_count: existing?.files_count ?? activeFilesCount,
      cluster_count: existing?.cluster_count ?? (isActive ? store.snapshot.clusters.length : undefined),
      process_count: existing?.process_count ?? (isActive ? store.snapshot.processes.length : undefined),
      status: existing?.status ?? (store.connectionMode === 'live' ? 'READY' : 'DEMO'),
      storage_bytes: existing?.storage_bytes,
      languages,
      last_indexed_ms: existing?.last_indexed_ms ?? null,
      isActive,
      topLanguages,
    })
  }

  return rows
})

const filteredRepos = computed(() => {
  const q = repoFilter.value.trim().toLowerCase()
  if (!q) return normalizedRepos.value
  return normalizedRepos.value.filter(
    (r) =>
      r.repo_id.toLowerCase().includes(q) ||
      (r.root_path?.toLowerCase().includes(q) ?? false) ||
      (r.status?.toLowerCase().includes(q) ?? false),
  )
})

const telemetry = computed(() => {
  const list = normalizedRepos.value
  const totalNodes = list.reduce((acc, r) => acc + r.node_count, 0)
  const totalEdges = list.reduce((acc, r) => acc + r.edge_count, 0)
  const totalClusters = list.reduce(
    (acc, r) => acc + (r.cluster_count ?? (r.isActive ? store.snapshot.clusters.length : 0)),
    0,
  )
  const totalFlows = Math.max(
    store.unifiedFlows.length,
    list.reduce(
      (acc, r) => acc + (r.process_count ?? (r.isActive ? store.snapshot.processes.length : 0)),
      0,
    ),
  )
  return {
    repos: list.length,
    nodes: totalNodes,
    edges: totalEdges,
    clusters: totalClusters,
    flows: totalFlows,
  }
})

const activeLanguagesCount = computed(() => store.languageBreakdownSorted.length)

const telemetrySummaryItems = computed<Array<{ id: string; label: string; value: string }>>(() => {
  const t = telemetry.value
  const items: Array<{ id: string; label: string; value: string }> = []
  if (t.repos > 0) items.push({ id: 'repos', label: 'Indexed repos', value: t.repos.toLocaleString() })
  if (t.nodes > 0) items.push({ id: 'nodes', label: 'Total nodes', value: t.nodes.toLocaleString() })
  if (t.edges > 0) items.push({ id: 'edges', label: 'Total edges', value: t.edges.toLocaleString() })
  if (t.clusters > 0) items.push({ id: 'clusters', label: 'Clusters', value: t.clusters.toLocaleString() })
  if (t.flows > 0) items.push({ id: 'flows', label: 'Execution flows', value: t.flows.toLocaleString() })
  if (store.pdgOverview?.enabled && store.pdgOverview.stats.taint_findings > 0) {
    items.push({
      id: 'taint',
      label: 'Taint findings',
      value: store.pdgOverview.stats.taint_findings.toLocaleString(),
    })
  }
  return items
})

function repoMetrics(
  repo: NormalizedRepoRow,
): Array<{ id: string; label: string; value: string; icon?: 'size' }> {
  const out: Array<{ id: string; label: string; value: string; icon?: 'size' }> = []
  if (typeof repo.files_count === 'number' && repo.files_count > 0) {
    out.push({ id: 'files', label: 'Files', value: repo.files_count.toLocaleString() })
  }
  if (repo.node_count > 0) {
    out.push({ id: 'nodes', label: 'Nodes', value: repo.node_count.toLocaleString() })
  }
  if (repo.edge_count > 0) {
    out.push({ id: 'edges', label: 'Edges', value: repo.edge_count.toLocaleString() })
  }
  if (typeof repo.storage_bytes === 'number' && repo.storage_bytes > 0) {
    out.push({ id: 'size', label: 'Size', value: formatBytes(repo.storage_bytes), icon: 'size' })
  }
  return out
}

function formatBytes(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function formatIndexedTime(ms?: number | null): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return ''
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000))
  if (diffSec < 60) return 'indexed just now'
  if (diffSec < 3600) return `indexed ${Math.floor(diffSec / 60)}m ago`
  if (diffSec < 86400) return `indexed ${Math.floor(diffSec / 3600)}h ago`
  return `indexed ${Math.floor(diffSec / 86400)}d ago`
}

function statusPillClasses(status?: string): { wrapper: string; dot: string; label: string } {
  const norm = (status ?? 'READY').toUpperCase()
  if (norm === 'READY' || norm === 'INDEXED' || norm === 'OK') {
    return {
      wrapper:
        'border-[var(--vg-success-border)] bg-[var(--vg-success-soft)] text-[var(--vg-success-text)]',
      dot: 'bg-[var(--vg-success)]',
      label: 'Ready',
    }
  }
  if (norm === 'INDEXING' || norm === 'RUNNING') {
    return {
      wrapper:
        'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)] text-[var(--vg-accent)]',
      dot: 'bg-[var(--vg-accent)]',
      label: 'Indexing',
    }
  }
  if (norm === 'ERROR' || norm === 'FAILED') {
    return {
      wrapper:
        'border-[var(--vg-danger-border)] bg-[var(--vg-danger-soft)] text-[var(--vg-danger-text)]',
      dot: 'bg-[var(--vg-danger)]',
      label: 'Error',
    }
  }
  return {
    wrapper:
      'border-[var(--vg-warning-border)] bg-[var(--vg-warning-soft)] text-[var(--vg-warning-text)]',
    dot: 'bg-[var(--vg-warning)]',
    label: norm === 'DEMO' ? 'Demo' : status ?? 'Ready',
  }
}

async function handleRefreshRepos() {
  actionError.value = null
  isRefreshingRepos.value = true
  try {
    await store.refreshRepos()
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : String(err)
  } finally {
    isRefreshingRepos.value = false
  }
}

async function handleOpenView(repoId: string, view: 'graph' | 'diagrams') {
  actionError.value = null
  try {
    await store.openRepoInView(repoId, view)
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : String(err)
  }
}

async function handleReindex(repoId: string) {
  actionError.value = null
  try {
    await store.reindexRepository(repoId)
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : String(err)
  }
}

async function handleConfirmDelete(repoId: string) {
  actionError.value = null
  try {
    await store.deleteRepository(repoId)
    confirmDeleteRepoId.value = null
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : String(err)
  }
}

function handleEscapeKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && confirmDeleteRepoId.value) {
    confirmDeleteRepoId.value = null
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleEscapeKey)
  if (store.repoInfos.length === 0) {
    void store.refreshRepos()
  }
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleEscapeKey)
})
</script>

<template>
  <section
    data-testid="dashboard-view"
    class="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-[var(--vg-bg-canvas)]"
    aria-label="Workspace Dashboard"
  >
    <!-- Dashboard Sub-Navigation Bar -->
    <div
      class="flex min-h-[44px] shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] px-4 py-1.5"
    >
      <nav
        class="flex flex-wrap items-center gap-1"
        role="tablist"
        aria-label="Dashboard sections"
      >
        <button
          v-for="tab in subTabs"
          :key="tab.id"
          type="button"
          role="tab"
          :aria-selected="store.dashboardTab === tab.id"
          :data-testid="`dashboard-tab-${tab.id}`"
          class="flex h-7 items-center gap-1.5 rounded-[6px] border px-2.5 text-[12px] font-medium whitespace-nowrap transition-colors duration-150 cursor-pointer"
          :class="
            store.dashboardTab === tab.id
              ? 'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)] text-[var(--vg-ink-primary)]'
              : 'border-transparent text-[var(--vg-ink-secondary)] hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)]'
          "
          @click="store.dashboardTab = tab.id"
        >
          <LayoutGrid
            v-if="tab.id === 'overview'"
            class="h-3.5 w-3.5 shrink-0"
            :class="store.dashboardTab === tab.id ? 'text-[var(--vg-accent)]' : 'text-[var(--vg-ink-muted)]'"
          />
          <Globe2
            v-else-if="tab.id === 'polyglot'"
            class="h-3.5 w-3.5 shrink-0"
            :class="store.dashboardTab === tab.id ? 'text-[var(--vg-accent)]' : 'text-[var(--vg-ink-muted)]'"
          />
          <ShieldAlert
            v-else-if="tab.id === 'blast-radius'"
            class="h-3.5 w-3.5 shrink-0"
            :class="store.dashboardTab === tab.id ? 'text-[var(--vg-accent)]' : 'text-[var(--vg-ink-muted)]'"
          />
          <Terminal
            v-else
            class="h-3.5 w-3.5 shrink-0"
            :class="store.dashboardTab === tab.id ? 'text-[var(--vg-accent)]' : 'text-[var(--vg-ink-muted)]'"
          />
          <span>{{ tab.label }}</span>
        </button>
      </nav>

      <div class="flex items-center gap-2">
        <span
          v-if="store.snapshot.nodes.length > 0"
          class="hidden sm:inline font-mono text-[11px] text-[var(--vg-ink-muted)] tabular-nums"
        >
          {{ store.snapshot.repo_id }} · {{ store.snapshot.nodes.length.toLocaleString() }} nodes
        </span>
        <button
          type="button"
          data-testid="dashboard-index-btn"
          class="vg-btn-primary flex h-7 items-center gap-1.5 rounded-[6px] px-2.5 text-[12px] font-medium whitespace-nowrap cursor-pointer"
          @click="store.showIndexModal = true"
        >
          <Plus class="h-3.5 w-3.5 shrink-0" />
          <span>Index repository</span>
        </button>
      </div>
    </div>

    <!-- Sub-Tab 1: Overview -->
    <div
      v-if="store.dashboardTab === 'overview'"
      class="studio-scroll flex-1 overflow-y-auto px-4 py-5 sm:px-6"
    >
      <div class="mx-auto max-w-6xl space-y-5">
        <!-- Page Header -->
        <div class="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 class="text-[18px] font-semibold leading-[24px] tracking-[-0.02em] text-[var(--vg-ink-primary)]">
              Workspace
            </h1>
            <p class="mt-0.5 text-[12px] text-[var(--vg-ink-secondary)]">
              <template v-if="store.connectionMode === 'live'">
                Connected to <span class="font-mono text-[var(--vg-ink-primary)]">{{ store.serverUrl }}</span>
                · vg-server v{{ store.serverVersion }}
              </template>
              <template v-else>
                Standalone demo workspace · connect <span class="font-mono text-[var(--vg-ink-primary)]">vg-server</span> to index live repositories
              </template>
            </p>
          </div>

          <div class="flex items-center gap-2">
            <button
              type="button"
              class="vg-btn-ghost flex h-8 items-center gap-1.5 rounded-[6px] px-3 text-[12px] font-medium cursor-pointer"
              :disabled="isRefreshingRepos"
              @click="handleRefreshRepos"
            >
              <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': isRefreshingRepos }" />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        <!-- Inline Error Banner -->
        <div
          v-if="actionError"
          role="alert"
          class="flex items-center justify-between gap-3 rounded-[8px] border border-[var(--vg-danger-border)] bg-[var(--vg-danger-soft)] px-3.5 py-2.5 text-[12px] text-[var(--vg-danger-text)]"
        >
          <div class="flex min-w-0 items-center gap-2">
            <AlertCircle class="h-4 w-4 shrink-0" />
            <span class="truncate font-mono text-[11px]">{{ actionError }}</span>
          </div>
          <button
            type="button"
            class="rounded-[4px] p-1 hover:bg-black/15 cursor-pointer"
            aria-label="Dismiss error"
            @click="actionError = null"
          >
            <X class="h-3.5 w-3.5" />
          </button>
        </div>

        <!-- Compact Telemetry Strip (Non-zero metrics only) -->
        <div
          data-testid="dashboard-telemetry-strip"
          class="grid grid-cols-2 divide-y divide-[var(--vg-border-hairline)] rounded-[10px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] sm:grid-flow-col sm:auto-cols-fr sm:divide-x sm:divide-y-0"
        >
          <div
            v-for="item in telemetrySummaryItems"
            :key="item.id"
            :data-testid="`telemetry-metric-${item.id}`"
            class="px-4 py-3"
          >
            <div class="text-[11px] font-medium text-[var(--vg-ink-muted)]">{{ item.label }}</div>
            <div class="mt-1 font-mono text-[20px] font-semibold leading-[24px] tracking-[-0.02em] text-[var(--vg-ink-primary)] tabular-nums">
              {{ item.value }}
            </div>
          </div>

          <div class="px-4 py-3">
            <div class="text-[11px] font-medium text-[var(--vg-ink-muted)]">Engine status</div>
            <div class="mt-1 flex items-baseline gap-1.5 font-mono text-[14px] font-semibold leading-[24px] tabular-nums">
              <span
                class="h-2 w-2 shrink-0 self-center rounded-full"
                :class="store.connectionMode === 'live' ? 'bg-[var(--vg-success)]' : 'bg-[var(--vg-warning)]'"
              />
              <span class="text-[var(--vg-ink-primary)]">
                {{ store.connectionMode === 'live' ? `${store.serverLatencyMs ?? 1}ms` : 'Demo' }}
              </span>
              <span
                v-if="store.serverRssMb !== null && store.serverRssMb > 0"
                class="text-[11px] font-normal text-[var(--vg-ink-muted)]"
              >
                {{ store.serverRssMb.toFixed(0) }} MB
              </span>
            </div>
          </div>
        </div>

        <!-- Indexed Repositories List -->
        <div class="space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <h2 class="text-[14px] font-semibold tracking-[-0.01em] text-[var(--vg-ink-primary)]">
                Indexed repositories
              </h2>
              <span
                v-if="filteredRepos.length > 0"
                class="rounded-[4px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--vg-ink-secondary)] tabular-nums"
              >
                {{ filteredRepos.length }}
              </span>
            </div>

            <div v-if="normalizedRepos.length > 2" class="relative w-56">
              <Search class="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--vg-ink-muted)]" />
              <input
                v-model="repoFilter"
                type="text"
                placeholder="Filter repositories..."
                class="vg-input h-7 w-full rounded-[6px] pl-8 pr-7 text-[12px]"
              />
              <button
                v-if="repoFilter"
                type="button"
                class="absolute right-2 top-1.5 text-[var(--vg-ink-muted)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
                aria-label="Clear repository filter"
                @click="repoFilter = ''"
              >
                <X class="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <!-- Empty State -->
          <div
            v-if="filteredRepos.length === 0"
            class="flex flex-col items-center justify-center rounded-[10px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] px-6 py-12 text-center"
          >
            <FolderGit2 class="h-6 w-6 text-[var(--vg-ink-muted)]" />
            <p class="mt-2.5 text-[13px] font-medium text-[var(--vg-ink-primary)]">
              {{ repoFilter ? `No repositories match "${repoFilter}"` : 'No indexed repositories yet' }}
            </p>
            <p class="mt-1 max-w-sm text-[12px] text-[var(--vg-ink-secondary)]">
              {{
                repoFilter
                  ? 'Clear the filter to see all indexed projects.'
                  : 'Index a local directory to build its Code Property Graph, execution flows, and UML diagrams.'
              }}
            </p>
            <button
              v-if="repoFilter"
              type="button"
              class="vg-btn-ghost mt-4 h-8 rounded-[6px] px-3 text-[12px] font-medium cursor-pointer"
              @click="repoFilter = ''"
            >
              Clear filter
            </button>
            <button
              v-else
              type="button"
              class="vg-btn-primary mt-4 flex h-8 items-center gap-1.5 rounded-[6px] px-3.5 text-[12px] font-medium cursor-pointer"
              @click="store.showIndexModal = true"
            >
              <Plus class="h-3.5 w-3.5" />
              <span>Index repository</span>
            </button>
          </div>

          <!-- Structured Repository Rows -->
          <div
            v-else
            class="divide-y divide-[var(--vg-border-hairline)] overflow-hidden rounded-[10px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)]"
          >
            <article
              v-for="repo in filteredRepos"
              :key="repo.repo_id"
              :data-testid="`repo-card-${repo.repo_id}`"
              class="flex flex-col gap-3.5 px-4 py-3.5 transition-colors duration-150 hover:bg-[var(--vg-surface-2)]/60 lg:flex-row lg:items-center lg:justify-between"
            >
              <!-- Identity + Path + Language Strip -->
              <div class="min-w-0 flex-1 space-y-1.5">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="truncate text-[14px] font-semibold tracking-[-0.01em] text-[var(--vg-ink-primary)]">
                    {{ repo.repo_id }}
                  </span>

                  <span
                    class="inline-flex items-center gap-1.5 rounded-[4px] border px-1.5 py-0.5 font-mono text-[10px] font-medium"
                    :class="statusPillClasses(repo.status).wrapper"
                  >
                    <span class="h-1.5 w-1.5 rounded-full" :class="statusPillClasses(repo.status).dot" />
                    {{ statusPillClasses(repo.status).label }}
                  </span>

                  <span
                    v-if="repo.isActive"
                    class="rounded-[4px] border border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--vg-accent)]"
                  >
                    Active
                  </span>
                </div>

                <div class="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-[var(--vg-ink-muted)]">
                  <span
                    v-if="repo.root_path"
                    class="max-w-full truncate"
                    :title="repo.root_path"
                  >
                    {{ repo.root_path }}
                  </span>
                  <span v-else-if="!repo.isActive || store.connectionMode === 'live'">
                    Indexed workspace graph
                  </span>
                  <span v-else>
                    Bundled 13-language reference snapshot
                  </span>
                  <span v-if="repo.last_indexed_ms" class="shrink-0">
                    · {{ formatIndexedTime(repo.last_indexed_ms) }}
                  </span>
                </div>

                <!-- Dominant Language Distribution Bar -->
                <div v-if="repo.topLanguages.length > 0" class="flex flex-wrap items-center gap-2.5 pt-0.5">
                  <div class="flex h-1.5 w-32 shrink-0 overflow-hidden rounded-full bg-[var(--vg-surface-3)]">
                    <span
                      v-for="lang in repo.topLanguages"
                      :key="lang.id"
                      :style="{ width: `${lang.pct}%`, backgroundColor: lang.color }"
                      :title="`${lang.label}: ${lang.pct}%`"
                    />
                  </div>
                  <div class="flex flex-wrap items-center gap-2 text-[11px] text-[var(--vg-ink-secondary)]">
                    <span
                      v-for="lang in repo.topLanguages.slice(0, 3)"
                      :key="lang.id"
                      class="inline-flex items-center gap-1 font-mono text-[10px] tabular-nums"
                    >
                      <span class="h-1.5 w-1.5 rounded-full" :style="{ backgroundColor: lang.color }" />
                      {{ lang.label }} {{ lang.pct }}%
                    </span>
                  </div>
                </div>
              </div>

              <!-- Numeric Telemetry (Present non-zero metrics only) -->
              <div
                v-if="repoMetrics(repo).length > 0"
                class="flex shrink-0 flex-wrap items-center gap-4 rounded-[6px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] px-3 py-2 font-mono tabular-nums"
              >
                <div v-for="metric in repoMetrics(repo)" :key="metric.id">
                  <div class="flex items-center gap-1 text-[10px] text-[var(--vg-ink-muted)]">
                    <HardDrive v-if="metric.icon === 'size'" class="h-2.5 w-2.5 shrink-0" />
                    <span>{{ metric.label }}</span>
                  </div>
                  <div class="mt-0.5 text-[12px] font-semibold text-[var(--vg-ink-primary)]">
                    {{ metric.value }}
                  </div>
                </div>
              </div>

              <!-- Crisp Row Actions -->
              <div class="flex shrink-0 flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  :data-testid="`repo-open-graph-${repo.repo_id}`"
                  class="flex h-7 items-center gap-1.5 rounded-[6px] px-2.5 text-[12px] font-medium whitespace-nowrap cursor-pointer"
                  :class="repo.isActive ? 'vg-btn-primary' : 'vg-btn-ghost text-[var(--vg-ink-primary)]'"
                  :disabled="store.isLoadingGraph"
                  @click="handleOpenView(repo.repo_id, 'graph')"
                >
                  <Network class="h-3.5 w-3.5 shrink-0" />
                  <span>Open Graph</span>
                </button>

                <button
                  type="button"
                  :data-testid="`repo-open-diagrams-${repo.repo_id}`"
                  class="vg-btn-ghost flex h-7 items-center gap-1.5 rounded-[6px] px-2.5 text-[12px] font-medium whitespace-nowrap cursor-pointer"
                  :disabled="store.isLoadingGraph"
                  @click="handleOpenView(repo.repo_id, 'diagrams')"
                >
                  <Workflow class="h-3.5 w-3.5 shrink-0" />
                  <span>Diagrams</span>
                </button>

                <button
                  type="button"
                  :data-testid="`repo-reindex-${repo.repo_id}`"
                  class="vg-btn-ghost flex h-7 min-w-[82px] items-center justify-center gap-1.5 rounded-[6px] px-2.5 text-[12px] font-medium whitespace-nowrap disabled:opacity-45 cursor-pointer"
                  :disabled="store.connectionMode !== 'live' || store.isReindexingRepo === repo.repo_id"
                  :title="
                    store.connectionMode === 'live'
                      ? `Incrementally re-index ${repo.repo_id}`
                      : 'Connect to live vg-server to re-index'
                  "
                  @click="handleReindex(repo.repo_id)"
                >
                  <RefreshCw
                    class="h-3.5 w-3.5 shrink-0"
                    :class="{ 'animate-spin': store.isReindexingRepo === repo.repo_id }"
                  />
                  <span>{{ store.isReindexingRepo === repo.repo_id ? 'Indexing…' : 'Re-index' }}</span>
                </button>

                <!-- Inline Delete Confirmation (Zero window.confirm) -->
                <div
                  v-if="confirmDeleteRepoId === repo.repo_id"
                  class="flex items-center gap-1 rounded-[6px] border border-[var(--vg-danger-border)] bg-[var(--vg-danger-soft)] px-2 py-0.5"
                >
                  <span class="text-[11px] font-medium text-[var(--vg-danger-text)] whitespace-nowrap">
                    Remove?
                  </span>
                  <button
                    type="button"
                    :data-testid="`repo-confirm-delete-${repo.repo_id}`"
                    class="vg-btn-danger flex h-6 min-w-[58px] items-center justify-center gap-1 rounded-[4px] px-2 text-[11px] font-semibold disabled:opacity-50 cursor-pointer"
                    :disabled="store.isDeletingRepo === repo.repo_id"
                    @click="handleConfirmDelete(repo.repo_id)"
                  >
                    <RefreshCw
                      v-if="store.isDeletingRepo === repo.repo_id"
                      class="h-3 w-3 animate-spin"
                    />
                    <span>{{ store.isDeletingRepo === repo.repo_id ? 'Deleting' : 'Delete' }}</span>
                  </button>
                  <button
                    type="button"
                    class="flex h-6 items-center rounded-[4px] px-1.5 text-[11px] font-medium text-[var(--vg-ink-secondary)] hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
                    :disabled="store.isDeletingRepo === repo.repo_id"
                    @click="confirmDeleteRepoId = null"
                  >
                    Cancel
                  </button>
                </div>

                <button
                  v-else
                  type="button"
                  :data-testid="`repo-delete-${repo.repo_id}`"
                  class="vg-btn-ghost flex h-7 w-7 items-center justify-center rounded-[6px] text-[var(--vg-ink-muted)] hover:border-[var(--vg-danger-border)] hover:bg-[var(--vg-danger-soft)] hover:text-[var(--vg-danger-text)] disabled:opacity-40 cursor-pointer"
                  :disabled="store.connectionMode !== 'live'"
                  :title="
                    store.connectionMode === 'live'
                      ? `Delete ${repo.repo_id}`
                      : 'Connect to live vg-server to delete repositories'
                  "
                  :aria-label="`Delete ${repo.repo_id}`"
                  @click="confirmDeleteRepoId = repo.repo_id"
                >
                  <Trash2 class="h-3.5 w-3.5" />
                </button>
              </div>
            </article>
          </div>
        </div>

        <!-- Secondary Analysis Workspaces Strip -->
        <div
          class="grid grid-cols-1 divide-y divide-[var(--vg-border-hairline)] overflow-hidden rounded-[10px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] md:grid-cols-3 md:divide-x md:divide-y-0"
        >
          <button
            type="button"
            class="group flex items-start justify-between gap-3 px-4 py-3.5 text-left transition-colors duration-150 hover:bg-[var(--vg-surface-2)] cursor-pointer"
            @click="store.dashboardTab = 'polyglot'"
          >
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <Globe2 class="h-4 w-4 shrink-0 text-[var(--vg-accent)]" />
                <span class="text-[13px] font-semibold text-[var(--vg-ink-primary)]">
                  Polyglot matrix
                </span>
              </div>
              <p class="mt-1 text-[12px] text-[var(--vg-ink-secondary)] tabular-nums">
                <template v-if="activeLanguagesCount > 0">
                  {{ activeLanguagesCount }} detected {{ activeLanguagesCount === 1 ? 'language' : 'languages' }} and cross-language call bridges.
                </template>
                <template v-else>
                  Detected languages and cross-language call bridges.
                </template>
              </p>
            </div>
            <ArrowUpRight class="mt-0.5 h-4 w-4 shrink-0 text-[var(--vg-ink-muted)] transition-colors duration-150 group-hover:text-[var(--vg-ink-primary)]" />
          </button>

          <button
            type="button"
            class="group flex items-start justify-between gap-3 px-4 py-3.5 text-left transition-colors duration-150 hover:bg-[var(--vg-surface-2)] cursor-pointer"
            @click="store.dashboardTab = 'blast-radius'"
          >
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <ShieldAlert class="h-4 w-4 shrink-0 text-[var(--vg-danger)]" />
                <span class="text-[13px] font-semibold text-[var(--vg-ink-primary)]">
                  Impact &amp; triage lab
                </span>
              </div>
              <p class="mt-1 text-[12px] text-[var(--vg-ink-secondary)]">
                Git diff PR gate, stacktrace failure path resolution, and PDG taint tracking.
              </p>
            </div>
            <ArrowUpRight class="mt-0.5 h-4 w-4 shrink-0 text-[var(--vg-ink-muted)] transition-colors duration-150 group-hover:text-[var(--vg-ink-primary)]" />
          </button>

          <button
            type="button"
            class="group flex items-start justify-between gap-3 px-4 py-3.5 text-left transition-colors duration-150 hover:bg-[var(--vg-surface-2)] cursor-pointer"
            @click="store.dashboardTab = 'ops'"
          >
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <Terminal class="h-4 w-4 shrink-0 text-[var(--vg-success)]" />
                <span class="text-[13px] font-semibold text-[var(--vg-ink-primary)]">
                  MCP &amp; automations
                </span>
              </div>
              <p class="mt-1 text-[12px] text-[var(--vg-ink-secondary)] tabular-nums">
                29-tool MCP JSON-RPC inspector<template v-if="store.tasksDag.tasks.length > 0">, {{ store.tasksDag.tasks.length }} DAG {{ store.tasksDag.tasks.length === 1 ? 'task' : 'tasks' }}</template>, and SSE triggers.
              </p>
            </div>
            <ArrowUpRight class="mt-0.5 h-4 w-4 shrink-0 text-[var(--vg-ink-muted)] transition-colors duration-150 group-hover:text-[var(--vg-ink-primary)]" />
          </button>
        </div>
      </div>
    </div>

    <!-- Sub-Tab 2: Polyglot Matrix -->
    <PolyglotMatrixView v-else-if="store.dashboardTab === 'polyglot'" />

    <!-- Sub-Tab 3: Impact & Triage Lab -->
    <BlastRadiusLabView v-else-if="store.dashboardTab === 'blast-radius'" />

    <!-- Sub-Tab 4: MCP & Automations -->
    <N8nMcpPanel v-else />
  </section>
</template>
