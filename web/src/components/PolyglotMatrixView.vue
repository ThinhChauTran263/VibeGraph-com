<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowRight, Cpu, Filter, Globe2, Link2, Search, X } from 'lucide-vue-next'
import { useStudioStore } from '@/stores/studioStore'
import {
  LANGUAGE_CATALOG,
  type LanguageFamilyCategory,
  type LanguageId,
} from '@/types/vibegraph'

const store = useStudioStore()

const searchQuery = ref('')
const selectedCategory = ref<'all' | LanguageFamilyCategory>('all')
const showAllSupported = ref(false)

const ALL_CONCRETE_LANGUAGES = computed(() =>
  Object.values(LANGUAGE_CATALOG).filter((meta) => meta.id !== 'unknown'),
)

const totalSupportedCount = computed(() => ALL_CONCRETE_LANGUAGES.value.length)

const CATEGORY_DEFINITIONS: Array<{ id: LanguageFamilyCategory; label: string }> = [
  { id: 'tree_sitter_core', label: 'Core Grammars' },
  { id: 'tree_sitter_extended', label: 'Extended Grammars' },
  { id: 'hybrid_sfc_notebook', label: 'Hybrid SFC & Notebooks' },
  { id: 'structured_config_and_docs', label: 'Config & Docs' },
  { id: 'structured_domain', label: 'Domain & Legacy' },
]

const allLanguageCards = computed(() => {
  const nodes = store.snapshot.nodes
  const edges = store.snapshot.edges
  const nodeMap = new Map(nodes.map((n) => [n.id, n]))
  const totalNodes = Math.max(1, nodes.length)

  return ALL_CONCRETE_LANGUAGES.value
    .map((meta) => {
      const langNodes = nodes.filter((n) => n.language === meta.id)
      const files = new Set(langNodes.map((n) => n.file_path).filter(Boolean))
      const kinds = Array.from(new Set(langNodes.map((n) => n.kind)))

      let crossEdges = 0
      let totalEdges = 0
      for (const e of edges) {
        const s = nodeMap.get(e.source_id)
        const t = nodeMap.get(e.target_id)
        if (!s || !t) continue
        if (s.language === meta.id || t.language === meta.id) {
          totalEdges++
          if (s.language !== t.language) {
            crossEdges++
          }
        }
      }

      const reportedCount = store.snapshot.language_breakdown[meta.id] ?? langNodes.length
      const count = Math.max(reportedCount, langNodes.length)

      return {
        meta,
        count,
        fileCount: files.size,
        kinds,
        totalEdges,
        crossEdges,
        sharePct: Math.round((count / totalNodes) * 1000) / 10,
      }
    })
    .sort((a, b) => b.count - a.count || a.meta.label.localeCompare(b.meta.label))
})

const activeLanguagesCount = computed(
  () => allLanguageCards.value.filter((c) => c.count > 0).length,
)

const visibleBaseCards = computed(() =>
  showAllSupported.value
    ? allLanguageCards.value
    : allLanguageCards.value.filter((c) => c.count > 0),
)

const categoryTabs = computed<Array<{ id: 'all' | LanguageFamilyCategory; label: string }>>(() => {
  const pool = visibleBaseCards.value
  const populated = CATEGORY_DEFINITIONS.map((def) => {
    const count = pool.filter((card) => card.meta.category === def.id).length
    return {
      id: def.id,
      label: `${def.label} (${count})`,
      count,
    }
  }).filter((entry) => entry.count > 0)

  if (!showAllSupported.value && populated.length <= 1) {
    return []
  }

  return [
    { id: 'all', label: `All (${pool.length})` },
    ...populated.map(({ id, label }) => ({ id, label })),
  ]
})

const showFilterToolbar = computed(
  () =>
    categoryTabs.value.length > 0 ||
    visibleBaseCards.value.length > 4 ||
    showAllSupported.value ||
    searchQuery.value.trim().length > 0,
)

const filteredCards = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  return visibleBaseCards.value.filter((card) => {
    if (selectedCategory.value !== 'all' && card.meta.category !== selectedCategory.value) {
      return false
    }
    if (!q) return true
    return (
      card.meta.label.toLowerCase().includes(q) ||
      card.meta.id.toLowerCase().includes(q) ||
      card.meta.badge.toLowerCase().includes(q) ||
      card.meta.family.toLowerCase().includes(q) ||
      card.meta.grammarCrate.toLowerCase().includes(q) ||
      card.meta.extensions.some((ext) => ext.toLowerCase().includes(q))
    )
  })
})

function cardStatsText(card: { fileCount: number; totalEdges: number; crossEdges: number }): string {
  const parts: string[] = []
  if (card.fileCount > 0) parts.push(`${card.fileCount} ${card.fileCount === 1 ? 'file' : 'files'}`)
  if (card.totalEdges > 0) parts.push(`${card.totalEdges} ${card.totalEdges === 1 ? 'rel' : 'rels'}`)
  if (card.crossEdges > 0) parts.push(`${card.crossEdges} cross`)
  return parts.join(' · ')
}

function toggleShowAllSupported() {
  showAllSupported.value = !showAllSupported.value
  if (!showAllSupported.value) {
    const validIds = new Set(categoryTabs.value.map((t) => t.id))
    if (selectedCategory.value !== 'all' && !validIds.has(selectedCategory.value)) {
      selectedCategory.value = 'all'
    }
  }
}

const crossLanguageBridges = computed(() => {
  const nodeMap = new Map(store.snapshot.nodes.map((n) => [n.id, n]))
  return store.snapshot.edges
    .map((e) => {
      const src = nodeMap.get(e.source_id)
      const dst = nodeMap.get(e.target_id)
      if (!src || !dst || src.language === dst.language) return null
      return {
        edge: e,
        src,
        dst,
      }
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)
})

function isolateLanguageOnGraph(lang: LanguageId) {
  store.languageFilter = lang
  store.colorMode = 'language'
  store.activeView = 'graph'
}

function inspectBridgeNode(nodeId: string) {
  store.activeView = 'graph'
  void store.selectNode(nodeId, false, { panToNode: true })
}

function resetLanguageFilters() {
  searchQuery.value = ''
  selectedCategory.value = 'all'
}

const bridgesSectionRef = ref<HTMLElement | null>(null)
function scrollToBridges() {
  bridgesSectionRef.value?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}
</script>

<template>
  <div class="studio-scroll flex-1 overflow-y-auto bg-[var(--vg-bg-canvas)] px-4 py-5 sm:px-6">
    <div class="mx-auto max-w-6xl space-y-5">
      <!-- Header + Stacked Polyglot Distribution Bar -->
      <div class="rounded-[10px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] p-4 sm:p-5 space-y-4">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <Globe2 class="h-4 w-4 shrink-0 text-[var(--vg-accent)]" />
              <h1 class="text-[18px] font-semibold leading-[24px] tracking-[-0.02em] text-[var(--vg-ink-primary)]">
                {{ showAllSupported ? `Polyglot Language Matrix (${totalSupportedCount} Supported)` : 'Polyglot Language Matrix' }}
              </h1>
            </div>
            <p class="mt-1 text-[12px] text-[var(--vg-ink-secondary)]">
              <template v-if="showAllSupported">
                44 compiled Tree-sitter grammars + Vue/Jupyter hybrids + 11 structured domain extractors + pluggable custom
                <code class="rounded-[4px] bg-[var(--vg-surface-2)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--vg-accent)]">.scm</code>
                query packs.
              </template>
              <template v-else-if="activeLanguagesCount > 0">
                Detected languages in
                <span class="font-mono text-[var(--vg-ink-primary)]">{{ store.snapshot.repo_id }}</span>
                with Tree-sitter &amp; structured
                <code class="rounded-[4px] bg-[var(--vg-surface-2)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--vg-accent)]">.scm</code>
                extractors.
              </template>
              <template v-else>
                No source languages detected in the current repository snapshot.
              </template>
            </p>
          </div>

          <div class="flex flex-wrap items-center gap-1.5 font-mono text-[11px] tabular-nums">
            <span
              v-if="activeLanguagesCount > 0"
              class="rounded-[6px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] px-2.5 py-1 text-[var(--vg-warning-text)]"
            >
              {{
                showAllSupported
                  ? `${activeLanguagesCount} / ${totalSupportedCount} Active`
                  : `${activeLanguagesCount} ${activeLanguagesCount === 1 ? 'Language' : 'Languages'}`
              }}
            </span>
            <span
              v-if="store.snapshot.nodes.length > 0"
              class="rounded-[6px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] px-2.5 py-1 text-[var(--vg-ink-primary)]"
            >
              {{ store.snapshot.nodes.length.toLocaleString() }} Symbols
            </span>
            <button
              v-if="crossLanguageBridges.length > 0"
              type="button"
              class="rounded-[6px] border border-[var(--vg-success-border)] bg-[var(--vg-success-soft)] px-2.5 py-1 text-[var(--vg-success-text)] transition-colors duration-150 hover:border-[var(--vg-success)] cursor-pointer"
              @click="scrollToBridges"
            >
              {{ crossLanguageBridges.length }} Cross-Lang {{ crossLanguageBridges.length === 1 ? 'Bridge' : 'Bridges' }}
            </button>
            <button
              type="button"
              data-testid="toggle-show-all-languages"
              :aria-pressed="showAllSupported"
              class="rounded-[6px] border px-2.5 py-1 font-sans text-[11px] font-medium transition-colors duration-150 cursor-pointer"
              :class="
                showAllSupported
                  ? 'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)] text-[var(--vg-ink-primary)]'
                  : 'border-[var(--vg-border-hairline)] bg-transparent text-[var(--vg-ink-muted)] hover:border-[var(--vg-border-default)] hover:text-[var(--vg-ink-primary)]'
              "
              @click="toggleShowAllSupported"
            >
              {{ showAllSupported ? 'Detected only' : `Show all ${totalSupportedCount} supported` }}
            </button>
          </div>
        </div>

        <!-- Stacked Distribution Bar (Clickable to isolate language) -->
        <div
          v-if="activeLanguagesCount > 0"
          class="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full bg-[var(--vg-surface-2)] p-0.5"
        >
          <button
            v-for="card in allLanguageCards.filter((c) => c.count > 0)"
            :key="card.meta.id"
            type="button"
            class="h-full first:rounded-l-full last:rounded-r-full transition-opacity duration-150 hover:opacity-85 cursor-pointer"
            :style="{
              width: `${Math.max(2, card.sharePct)}%`,
              backgroundColor: card.meta.color,
            }"
            :title="`Isolate ${card.meta.label}: ${card.count} symbols (${card.sharePct}%)`"
            @click="isolateLanguageOnGraph(card.meta.id)"
          />
        </div>

        <!-- Search + Category Filters -->
        <div
          v-if="showFilterToolbar"
          class="flex flex-wrap items-center justify-between gap-2.5 border-t border-[var(--vg-border-hairline)] pt-3"
        >
          <div v-if="categoryTabs.length > 0" class="flex flex-wrap items-center gap-1">
            <button
              v-for="tab in categoryTabs"
              :key="tab.id"
              type="button"
              class="h-7 rounded-[6px] border px-2.5 text-[11px] font-medium transition-colors duration-150 cursor-pointer"
              :class="
                selectedCategory === tab.id
                  ? 'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)] text-[var(--vg-ink-primary)]'
                  : 'border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] text-[var(--vg-ink-secondary)] hover:border-[var(--vg-border-default)] hover:text-[var(--vg-ink-primary)]'
              "
              @click="selectedCategory = tab.id"
            >
              {{ tab.label }}
            </button>
          </div>

          <div class="relative ml-auto">
            <Search class="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--vg-ink-muted)]" />
            <input
              v-model="searchQuery"
              type="text"
              placeholder="Filter language, crate, ext..."
              class="vg-input h-7 w-56 rounded-[6px] pl-8 pr-7 font-mono text-[11px]"
            />
            <button
              v-if="searchQuery"
              type="button"
              class="absolute right-2 top-1.5 text-[var(--vg-ink-muted)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
              aria-label="Clear language filter"
              @click="searchQuery = ''"
            >
              <X class="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      <!-- Language Cards Grid -->
      <div
        v-if="filteredCards.length === 0"
        class="flex flex-col items-center justify-center rounded-[10px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] py-12 text-center"
      >
        <p class="text-[13px] text-[var(--vg-ink-secondary)]">
          {{
            searchQuery.trim()
              ? `No languages match "${searchQuery}".`
              : 'No languages detected in this repository.'
          }}
        </p>
        <button
          v-if="searchQuery.trim() || selectedCategory !== 'all'"
          type="button"
          class="vg-btn-ghost mt-3 h-8 rounded-[6px] px-3 text-[12px] font-medium text-[var(--vg-accent)] cursor-pointer"
          @click="resetLanguageFilters"
        >
          Reset filters
        </button>
        <button
          v-else-if="!showAllSupported"
          type="button"
          class="vg-btn-ghost mt-3 h-8 rounded-[6px] px-3 text-[12px] font-medium text-[var(--vg-accent)] cursor-pointer"
          @click="toggleShowAllSupported"
        >
          Show all {{ totalSupportedCount }} supported
        </button>
      </div>

      <div v-else class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        <div
          v-for="card in filteredCards"
          :key="card.meta.id"
          :data-testid="`lang-card-${card.meta.id}`"
          class="flex min-w-0 flex-col justify-between rounded-[8px] border bg-[var(--vg-surface-1)] p-3.5 transition-colors duration-150 hover:border-[var(--vg-border-strong)]"
          :class="
            card.count > 0
              ? 'border-[var(--vg-border-default)]'
              : 'border-[var(--vg-border-hairline)] opacity-75'
          "
        >
          <div class="min-w-0">
            <div class="flex items-center justify-between gap-2">
              <div class="flex min-w-0 items-center gap-2">
                <span
                  class="inline-flex shrink-0 items-center gap-1.5 rounded-[4px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--vg-ink-primary)]"
                >
                  <span
                    class="h-2 w-2 rounded-full"
                    :style="{ backgroundColor: card.meta.color }"
                  />
                  {{ card.meta.badge }}
                </span>
                <div class="min-w-0">
                  <div class="truncate text-[13px] font-semibold text-[var(--vg-ink-primary)]">
                    {{ card.meta.label }}
                  </div>
                  <div class="truncate font-mono text-[10px] text-[var(--vg-ink-muted)]">
                    {{ card.meta.extensions.join(' ') || card.meta.id }}
                  </div>
                </div>
              </div>
              <span
                v-if="card.count > 0"
                class="shrink-0 font-mono text-[16px] font-semibold text-[var(--vg-ink-primary)] tabular-nums"
              >
                {{ card.count.toLocaleString() }}
              </span>
            </div>

            <div class="mt-3 flex items-center justify-between gap-2 font-mono text-[10px] text-[var(--vg-ink-muted)]">
              <div class="flex min-w-0 items-center gap-1.5 truncate">
                <Cpu class="h-3 w-3 shrink-0 text-[var(--vg-accent)]" />
                <span class="truncate">{{ card.meta.grammarCrate }}</span>
              </div>
              <span class="shrink-0 rounded-[4px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] px-1.5 py-0.5 text-[9px] text-[var(--vg-ink-secondary)]">
                {{ card.meta.family }}
              </span>
            </div>

            <div v-if="card.kinds.length > 0" class="mt-2.5 flex flex-wrap gap-1">
              <span
                v-for="k in card.kinds.slice(0, 6)"
                :key="k"
                class="rounded-[4px] border border-[var(--vg-border-hairline)] bg-[var(--vg-bg-chrome)] px-1.5 py-0.5 font-mono text-[9px] text-[var(--vg-ink-secondary)]"
              >
                {{ k }}
              </span>
            </div>
          </div>

          <div
            v-if="cardStatsText(card) || card.count > 0"
            class="mt-3.5 flex items-center justify-between gap-2 border-t border-[var(--vg-border-hairline)] pt-2.5"
          >
            <span
              v-if="cardStatsText(card)"
              class="truncate font-mono text-[10px] text-[var(--vg-ink-muted)] tabular-nums"
            >
              {{ cardStatsText(card) }}
            </span>
            <span v-else />
            <button
              v-if="card.count > 0"
              type="button"
              class="vg-btn-ghost flex h-6 shrink-0 items-center gap-1 rounded-[5px] px-2 text-[10px] font-medium text-[var(--vg-accent)] cursor-pointer"
              @click="isolateLanguageOnGraph(card.meta.id)"
            >
              <Filter class="h-3 w-3" />
              <span>Isolate</span>
            </button>
          </div>
        </div>
      </div>

      <!-- Cross-Language Call / HTTP / FFI Bridge Explorer (Only shown when bridges exist) -->
      <div
        v-if="crossLanguageBridges.length > 0"
        ref="bridgesSectionRef"
        data-testid="cross-language-bridges-section"
        class="rounded-[10px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] p-4 sm:p-5 space-y-3"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <Link2 class="h-4 w-4 text-[var(--vg-success)]" />
            <h2 class="text-[14px] font-semibold tracking-[-0.01em] text-[var(--vg-ink-primary)]">
              Cross-Language Interop, HTTP &amp; FFI Call Bridges
            </h2>
          </div>
          <span class="font-mono text-[11px] text-[var(--vg-ink-muted)] tabular-nums">
            {{ crossLanguageBridges.length }} resolved across language boundaries
          </span>
        </div>

        <div class="grid grid-cols-1 gap-2 md:grid-cols-2">
          <button
            v-for="(bridge, idx) in crossLanguageBridges"
            :key="idx"
            type="button"
            class="flex items-center justify-between gap-2 rounded-[8px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] px-3 py-2 text-left transition-colors duration-150 hover:border-[var(--vg-accent-border)] hover:bg-[var(--vg-surface-3)] cursor-pointer"
            @click="inspectBridgeNode(bridge.src.id)"
          >
            <div class="flex min-w-0 items-center gap-2">
              <span
                class="inline-flex shrink-0 items-center gap-1 rounded-[4px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] px-1.5 py-0.5 font-mono text-[9px] font-semibold text-[var(--vg-ink-primary)]"
              >
                <span
                  class="h-1.5 w-1.5 rounded-full"
                  :style="{ backgroundColor: LANGUAGE_CATALOG[bridge.src.language]?.color }"
                />
                {{ LANGUAGE_CATALOG[bridge.src.language]?.badge }}
              </span>
              <span class="truncate text-[12px] font-medium text-[var(--vg-ink-secondary)]">
                {{ bridge.src.name }}
              </span>
              <ArrowRight class="h-3.5 w-3.5 shrink-0 text-[var(--vg-accent)]" />
              <span
                class="inline-flex shrink-0 items-center gap-1 rounded-[4px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] px-1.5 py-0.5 font-mono text-[9px] font-semibold text-[var(--vg-ink-primary)]"
              >
                <span
                  class="h-1.5 w-1.5 rounded-full"
                  :style="{ backgroundColor: LANGUAGE_CATALOG[bridge.dst.language]?.color }"
                />
                {{ LANGUAGE_CATALOG[bridge.dst.language]?.badge }}
              </span>
              <span class="truncate text-[12px] font-semibold text-[var(--vg-ink-primary)]">
                {{ bridge.dst.name }}
              </span>
            </div>

            <span class="shrink-0 rounded-[4px] border border-[var(--vg-success-border)] bg-[var(--vg-success-soft)] px-1.5 py-0.5 font-mono text-[9px] font-medium text-[var(--vg-success-text)] tabular-nums">
              {{ bridge.edge.kind }} · {{ Math.round(bridge.edge.confidence * 100) }}%
            </span>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
