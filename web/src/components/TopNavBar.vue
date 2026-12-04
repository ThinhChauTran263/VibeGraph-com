<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import {
  ExternalLink,
  FolderGit2,
  LayoutDashboard,
  Moon,
  Network,
  Play,
  Radio,
  RefreshCw,
  Server,
  Sun,
  Workflow,
  X,
} from 'lucide-vue-next'
import BrandMark from '@/components/ui/BrandMark.vue'
import VgSelect, { type VgSelectOption } from '@/components/ui/VgSelect.vue'
import { useStudioStore } from '@/stores/studioStore'
import type { StudioViewTab } from '@/types/vibegraph'

const store = useStudioStore()

const analyzePath = ref('.')
const analyzeRepoId = ref('')
const analyzeIncremental = ref(true)
const analyzePdg = ref(true)
const analyzeError = ref<string | null>(null)

const editServerUrl = ref(store.serverUrl)
const editApiKey = ref(store.apiKey)
const isProbing = ref(false)

const navItems: Array<{ id: StudioViewTab; label: string }> = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'graph', label: 'Graph' },
  { id: 'diagrams', label: 'Diagrams' },
]

const embedNavItems: Array<{ id: StudioViewTab; label: string }> = [
  { id: 'graph', label: 'Graph' },
  { id: 'diagrams', label: 'Diagrams' },
]

function openStandalonePopout() {
  if (typeof window === 'undefined') return
  const url = new URL(window.location.href)
  url.searchParams.delete('embed')
  url.searchParams.delete('chrome')
  url.searchParams.delete('api_base')
  window.open(url.toString(), '_blank', 'noopener,noreferrer')
}

const repoOptions = computed<VgSelectOption[]>(() => {
  const infoMap = new Map(store.repoInfos.map((r) => [r.repo_id, r]))
  const list = store.availableRepos.length > 0 ? store.availableRepos : [store.snapshot.repo_id]
  return list.map((repo) => {
    const info = infoMap.get(repo)
    const count =
      repo === store.snapshot.repo_id
        ? store.snapshot.nodes.length
        : (info?.node_count ?? undefined)
    return {
      value: repo,
      label: repo,
      meta: count !== undefined && count > 0 ? count.toLocaleString() : undefined,
    }
  })
})

function onRepoSwitch(val: string | number) {
  void store.selectRepository(String(val))
}

function openServerDialog() {
  editServerUrl.value = store.serverUrl
  editApiKey.value = store.apiKey
  store.showServerModal = true
}

async function submitAnalyze() {
  analyzeError.value = null
  try {
    await store.analyzeRepositoryPath(
      analyzePath.value,
      analyzeRepoId.value,
      analyzeIncremental.value,
      analyzePdg.value,
    )
    store.showIndexModal = false
  } catch (err) {
    analyzeError.value = err instanceof Error ? err.message : String(err)
  }
}

async function submitServerConnect() {
  isProbing.value = true
  try {
    await store.connectServer(editServerUrl.value, editApiKey.value)
    store.showServerModal = false
  } finally {
    isProbing.value = false
  }
}

function handleModalEscape(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  if (store.showIndexModal) {
    e.stopPropagation()
    store.showIndexModal = false
  } else if (store.showServerModal) {
    e.stopPropagation()
    store.showServerModal = false
  }
}

onMounted(() => window.addEventListener('keydown', handleModalEscape, true))
onUnmounted(() => window.removeEventListener('keydown', handleModalEscape, true))
</script>

<template>
  <!-- Compact 36px Embed Bar (`?embed=1&chrome=minimal`) -->
  <header
    v-if="store.embedMode && store.embedChrome === 'minimal'"
    data-testid="embed-minimal-bar"
    class="relative z-30 flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--vg-border-hairline)] bg-[var(--vg-bg-chrome)] px-2.5"
  >
    <nav
      class="flex items-center gap-0.5 rounded-[7px] border border-[var(--vg-border-hairline)] bg-[var(--vg-bg-canvas)] p-[2px]"
      role="tablist"
      aria-label="Embedded workspace views"
    >
      <button
        v-for="tab in embedNavItems"
        :key="tab.id"
        type="button"
        role="tab"
        :aria-selected="store.activeView === tab.id"
        :data-testid="`nav-${tab.id}`"
        class="flex h-6 shrink-0 items-center gap-1.5 rounded-[5px] border px-2 text-[11.5px] font-medium whitespace-nowrap cursor-pointer"
        :class="
          store.activeView === tab.id
            ? 'border-[var(--vg-border-default)] bg-[var(--vg-surface-2)] text-[var(--vg-ink-primary)]'
            : 'border-transparent text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)]'
        "
        @click="store.activeView = tab.id"
      >
        <Network v-if="tab.id === 'graph'" class="h-3 w-3 shrink-0" />
        <Workflow v-else class="h-3 w-3 shrink-0" />
        <span>{{ tab.label }}</span>
      </button>
    </nav>

    <div class="flex min-w-0 items-center gap-1.5">
      <div class="w-36 sm:w-44">
        <VgSelect
          :model-value="store.snapshot.repo_id"
          :options="repoOptions"
          aria-label="Active repository"
          size="xs"
          align="right"
          @update:model-value="onRepoSwitch"
        />
      </div>

      <button
        type="button"
        class="vg-btn-ghost flex h-6 items-center gap-1 rounded-[5px] px-2 text-[11px] font-medium cursor-pointer"
        title="Re-index active repository"
        :disabled="store.isReindexingRepo === store.snapshot.repo_id"
        @click="store.reindexRepository(store.snapshot.repo_id)"
      >
        <RefreshCw
          class="h-3 w-3 shrink-0"
          :class="{ 'animate-spin': store.isReindexingRepo === store.snapshot.repo_id }"
        />
        <span class="hidden sm:inline">Re-index</span>
      </button>

      <button
        type="button"
        class="vg-btn-ghost flex h-6 w-6 items-center justify-center rounded-[5px] cursor-pointer"
        title="Open standalone VibeGraph in new tab"
        aria-label="Open standalone VibeGraph"
        @click="openStandalonePopout"
      >
        <ExternalLink class="h-3 w-3" />
      </button>
    </div>
  </header>

  <!-- Full Standalone Top Navigation Bar -->
  <header
    v-else
    class="relative z-30 flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--vg-border-hairline)] bg-[var(--vg-bg-chrome)] px-3 sm:px-4"
  >
    <!-- Left: Brand + Primary Navigation (Dashboard | Graph | Diagrams) -->
    <div class="flex min-w-0 items-center gap-3">
      <button
        type="button"
        class="flex shrink-0 items-center gap-2 rounded-[6px] py-1 pr-1 text-left cursor-pointer focus-visible:outline-2"
        aria-label="VibeGraph home"
        @click="store.activeView = 'graph'"
      >
        <BrandMark :size="22" />
        <span class="hidden sm:inline text-[14px] font-semibold tracking-[-0.02em] text-[var(--vg-ink-primary)]">
          VibeGraph
        </span>
      </button>

      <span class="h-4 w-px shrink-0 bg-[var(--vg-border-hairline)]" aria-hidden="true" />

      <nav
        class="flex items-center gap-0.5 rounded-[8px] border border-[var(--vg-border-hairline)] bg-[var(--vg-bg-canvas)] p-[3px]"
        role="tablist"
        aria-label="Primary workspace views"
      >
        <button
          v-for="tab in navItems"
          :key="tab.id"
          type="button"
          role="tab"
          :aria-selected="store.activeView === tab.id"
          :data-testid="`nav-${tab.id}`"
          class="flex h-7 shrink-0 items-center gap-1.5 rounded-[6px] border px-2.5 text-[12px] font-medium whitespace-nowrap cursor-pointer"
          :class="
            store.activeView === tab.id
              ? 'border-[var(--vg-border-default)] bg-[var(--vg-surface-2)] text-[var(--vg-ink-primary)]'
              : 'border-transparent text-[var(--vg-ink-secondary)] hover:bg-[var(--vg-surface-1)] hover:text-[var(--vg-ink-primary)]'
          "
          @click="store.activeView = tab.id"
        >
          <LayoutDashboard
            v-if="tab.id === 'dashboard'"
            class="h-3.5 w-3.5 shrink-0"
            :class="store.activeView === tab.id ? 'text-[var(--vg-accent)]' : 'text-[var(--vg-ink-muted)]'"
          />
          <Network
            v-else-if="tab.id === 'graph'"
            class="h-3.5 w-3.5 shrink-0"
            :class="store.activeView === tab.id ? 'text-[var(--vg-accent)]' : 'text-[var(--vg-ink-muted)]'"
          />
          <Workflow
            v-else
            class="h-3.5 w-3.5 shrink-0"
            :class="store.activeView === tab.id ? 'text-[var(--vg-accent)]' : 'text-[var(--vg-ink-muted)]'"
          />
          <span>{{ tab.label }}</span>
        </button>
      </nav>
    </div>

    <!-- Right: Project Switcher + Index + Theme + Live Connection Status -->
    <div class="flex min-w-0 items-center gap-2">
      <div class="w-36 sm:w-48">
        <VgSelect
          :model-value="store.snapshot.repo_id"
          :options="repoOptions"
          aria-label="Active repository"
          size="xs"
          align="right"
          @update:model-value="onRepoSwitch"
        />
      </div>

      <button
        type="button"
        data-testid="open-index-modal"
        class="vg-btn-ghost flex h-7 shrink-0 items-center gap-1.5 rounded-[6px] px-2.5 text-[12px] font-medium cursor-pointer"
        title="Index local repository"
        @click="store.showIndexModal = true"
      >
        <FolderGit2 class="h-3.5 w-3.5 shrink-0 text-[var(--vg-accent)]" />
        <span class="hidden md:inline">Index</span>
      </button>

      <button
        type="button"
        data-testid="theme-toggle"
        class="vg-btn-ghost flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] cursor-pointer"
        :title="store.theme === 'dark' ? 'Switch to light theme (T)' : 'Switch to dark theme (T)'"
        aria-label="Toggle theme"
        @click="store.toggleTheme()"
      >
        <Sun v-if="store.theme === 'dark'" class="h-3.5 w-3.5 text-[var(--vg-ink-secondary)]" />
        <Moon v-else class="h-3.5 w-3.5 text-[var(--vg-ink-secondary)]" />
      </button>

      <button
        type="button"
        data-testid="server-status-pill"
        class="flex h-7 shrink-0 items-center gap-1.5 rounded-[6px] border px-2 text-[11px] font-medium cursor-pointer"
        :class="
          store.connectionMode === 'live'
            ? 'border-[var(--vg-success-border)] bg-[var(--vg-success-soft)] text-[var(--vg-success-text)]'
            : 'border-[var(--vg-border-default)] bg-[var(--vg-surface-1)] text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)]'
        "
        title="Server connection settings"
        @click="openServerDialog"
      >
        <span
          class="h-1.5 w-1.5 shrink-0 rounded-full"
          :class="store.connectionMode === 'live' ? 'bg-[var(--vg-success)]' : 'bg-[var(--vg-warning)]'"
        />
        <span class="font-mono tabular-nums whitespace-nowrap">
          <template v-if="store.connectionMode === 'live'">
            <span class="hidden sm:inline">Live · </span>{{ store.serverLatencyMs ?? 1 }}ms
          </template>
          <template v-else>Demo</template>
        </span>
        <Radio v-if="store.sseConnected" class="h-3 w-3 shrink-0 opacity-80" />
      </button>
    </div>

    <!-- Modal: Index Local Repository -->
    <Teleport to="body">
      <Transition name="vg-fade">
        <div
          v-if="store.showIndexModal"
          data-testid="analyze-modal"
          class="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[4px]"
          @click.self="store.showIndexModal = false"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="index-modal-title"
            class="w-full max-w-md rounded-[12px] border border-[var(--vg-border-default)] bg-[var(--vg-surface-1)] p-5 shadow-[var(--vg-shadow-modal)]"
          >
            <div class="flex items-center justify-between">
              <div class="flex items-center gap-2">
                <FolderGit2 class="h-4 w-4 text-[var(--vg-accent)]" />
                <h2 id="index-modal-title" class="text-[15px] font-semibold tracking-[-0.015em] text-[var(--vg-ink-primary)]">
                  Index local repository
                </h2>
              </div>
              <button
                type="button"
                class="flex h-7 w-7 items-center justify-center rounded-[6px] text-[var(--vg-ink-muted)] hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
                aria-label="Close modal"
                @click="store.showIndexModal = false"
              >
                <X class="h-4 w-4" />
              </button>
            </div>

            <p class="mt-1.5 text-[12px] text-[var(--vg-ink-secondary)]">
              Scan a local workspace path into the Code Property Graph with incremental SHA-256 diffing.
            </p>

            <div class="mt-4 space-y-3">
              <div>
                <label class="block text-[11px] font-medium text-[var(--vg-ink-secondary)]" for="analyze-path">
                  Repository path
                </label>
                <input
                  id="analyze-path"
                  v-model="analyzePath"
                  data-testid="analyze-path-input"
                  type="text"
                  placeholder="d:/Users/User/IdeaProjects/VibeGraph"
                  class="vg-input mt-1 w-full rounded-[6px] px-3 py-2 font-mono text-[12px]"
                />
                <div class="mt-1.5 flex flex-wrap gap-1.5">
                  <button
                    v-for="preset in [
                      { label: 'Current workspace', path: '.', id: 'vibegraph' },
                      { label: 'Polyglot showcase', path: 'fixtures/polyglot-showcase', id: 'polyglot-showcase' },
                      { label: 'PDG showcase', path: 'fixtures/pdg-taint-showcase', id: 'pdg-taint-showcase' },
                    ]"
                    :key="preset.id"
                    type="button"
                    class="vg-btn-ghost rounded-[4px] px-2 py-0.5 font-mono text-[10px] cursor-pointer"
                    @click="
                      analyzePath = preset.path;
                      analyzeRepoId = preset.id
                    "
                  >
                    {{ preset.label }}
                  </button>
                </div>
              </div>

              <div>
                <label class="block text-[11px] font-medium text-[var(--vg-ink-secondary)]" for="analyze-id">
                  Repository ID (optional)
                </label>
                <input
                  id="analyze-id"
                  v-model="analyzeRepoId"
                  data-testid="analyze-repo-input"
                  type="text"
                  placeholder="Derived from directory name"
                  class="vg-input mt-1 w-full rounded-[6px] px-3 py-2 font-mono text-[12px]"
                />
              </div>

              <div class="space-y-1.5 pt-1">
                <label class="flex items-center gap-2 text-[12px] text-[var(--vg-ink-secondary)] cursor-pointer">
                  <input v-model="analyzeIncremental" type="checkbox" class="accent-[var(--vg-accent)]" />
                  <span>Incremental SHA-256 file diffing</span>
                </label>
                <label class="flex items-center gap-2 text-[12px] text-[var(--vg-ink-secondary)] cursor-pointer">
                  <input
                    v-model="analyzePdg"
                    data-testid="analyze-pdg-checkbox"
                    type="checkbox"
                    class="accent-[var(--vg-accent)]"
                  />
                  <span>Compute PDG control/data-flow &amp; taint analysis</span>
                </label>
              </div>

              <div
                v-if="analyzeError"
                role="alert"
                class="rounded-[6px] border border-[var(--vg-danger-border)] bg-[var(--vg-danger-soft)] px-3 py-2 font-mono text-[11px] text-[var(--vg-danger-text)]"
              >
                {{ analyzeError }}
              </div>
            </div>

            <div class="mt-5 flex justify-end gap-2">
              <button
                type="button"
                class="vg-btn-ghost h-8 rounded-[6px] px-3 text-[12px] font-medium cursor-pointer"
                @click="store.showIndexModal = false"
              >
                Cancel
              </button>
              <button
                type="button"
                :disabled="store.isAnalyzing"
                class="vg-btn-primary flex h-8 items-center gap-1.5 rounded-[6px] px-3.5 text-[12px] font-semibold disabled:opacity-50 cursor-pointer"
                @click="submitAnalyze"
              >
                <RefreshCw v-if="store.isAnalyzing" class="h-3.5 w-3.5 animate-spin" />
                <Play v-else class="h-3.5 w-3.5" />
                <span>{{ store.isAnalyzing ? 'Indexing…' : 'Index repository' }}</span>
              </button>
            </div>
          </div>
        </div>
      </Transition>

      <!-- Modal: Server Connection -->
      <Transition name="vg-fade">
        <div
          v-if="store.showServerModal"
          data-testid="server-modal"
          class="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[4px]"
          @click.self="store.showServerModal = false"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="server-modal-title"
            class="w-full max-w-md rounded-[12px] border border-[var(--vg-border-default)] bg-[var(--vg-surface-1)] p-5 shadow-[var(--vg-shadow-modal)]"
          >
            <div class="flex items-center justify-between">
              <div class="flex items-center gap-2">
                <Server class="h-4 w-4 text-[var(--vg-success)]" />
                <h2 id="server-modal-title" class="text-[15px] font-semibold tracking-[-0.015em] text-[var(--vg-ink-primary)]">
                  Server connection
                </h2>
              </div>
              <button
                type="button"
                class="flex h-7 w-7 items-center justify-center rounded-[6px] text-[var(--vg-ink-muted)] hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
                aria-label="Close modal"
                @click="store.showServerModal = false"
              >
                <X class="h-4 w-4" />
              </button>
            </div>

            <div class="mt-4 space-y-3">
              <div>
                <label class="block text-[11px] font-medium text-[var(--vg-ink-secondary)]" for="vg-server-url">
                  vg-server base URL
                </label>
                <input
                  id="vg-server-url"
                  v-model="editServerUrl"
                  type="url"
                  placeholder="http://127.0.0.1:8585"
                  class="vg-input mt-1 w-full rounded-[6px] px-3 py-2 font-mono text-[12px]"
                />
              </div>

              <div>
                <label class="block text-[11px] font-medium text-[var(--vg-ink-secondary)]" for="vg-api-key">
                  API key (optional)
                </label>
                <input
                  id="vg-api-key"
                  v-model="editApiKey"
                  type="password"
                  placeholder="Leave blank if auth disabled"
                  class="vg-input mt-1 w-full rounded-[6px] px-3 py-2 font-mono text-[12px]"
                />
              </div>

              <div class="rounded-[6px] border border-[var(--vg-border-hairline)] bg-[var(--vg-bg-code)] px-3 py-2 font-mono text-[11px] text-[var(--vg-ink-secondary)]">
                {{ store.statusBanner }}
              </div>
            </div>

            <div class="mt-5 flex items-center justify-between gap-2">
              <button
                type="button"
                class="vg-btn-ghost h-8 rounded-[6px] px-3 text-[12px] font-medium cursor-pointer"
                @click="
                  store.switchToDemoMode();
                  store.showServerModal = false
                "
              >
                Switch to Demo
              </button>
              <button
                type="button"
                :disabled="isProbing"
                class="vg-btn-primary flex h-8 items-center gap-1.5 rounded-[6px] px-3.5 text-[12px] font-semibold disabled:opacity-50 cursor-pointer"
                @click="submitServerConnect"
              >
                <RefreshCw v-if="isProbing" class="h-3.5 w-3.5 animate-spin" />
                <span>{{ isProbing ? 'Connecting…' : 'Connect' }}</span>
              </button>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>
  </header>
</template>
