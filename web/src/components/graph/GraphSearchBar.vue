<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { GitBranch, Search, X } from 'lucide-vue-next'
import { useStudioStore } from '@/stores/studioStore'
import {
  formatKindLabel,
  getHttpMethodStyle,
  getSymbolKindColor,
  LANGUAGE_CATALOG,
  type SymbolNode,
} from '@/types/vibegraph'
import type { UnifiedFlowItem } from '@/lib/flowTracer'

const store = useStudioStore()

const inputRef = ref<HTMLInputElement | null>(null)
const containerRef = ref<HTMLDivElement | null>(null)
const query = ref('')
const debouncedQuery = ref('')
const isOpen = ref(false)
const activeIdx = ref(0)

let debounceTimer: ReturnType<typeof setTimeout> | null = null

watch(query, (val) => {
  if (debounceTimer) clearTimeout(debounceTimer)
  if (!val.trim()) {
    debouncedQuery.value = ''
    return
  }
  debounceTimer = setTimeout(() => {
    debouncedQuery.value = val
    if (store.connectionMode === 'live' && val.trim().length >= 2) {
      void store.executeHybridQuery(val.trim())
    }
  }, 120)
})

function rankNode(node: SymbolNode, term: string): number {
  const name = node.name.toLowerCase()
  const fqn = node.qualified_name.toLowerCase()
  const fp = node.file_path.toLowerCase()
  const base = fp.split('/').pop() ?? ''
  if (name === term || base === term) return 0
  if (name.startsWith(term) || base.startsWith(term)) return 1
  if (name.includes(term)) return 2
  if (fqn.includes(term)) return 3
  if (fp.includes(term)) return 4
  return -1
}

const symbolHits = computed<SymbolNode[]>(() => {
  const term = debouncedQuery.value.trim().toLowerCase()
  if (!term) return []

  const scored: Array<{ node: SymbolNode; rank: number }> = []
  for (const node of store.snapshot.nodes) {
    const rank = rankNode(node, term)
    if (rank >= 0) scored.push({ node, rank })
  }
  scored.sort((a, b) => a.rank - b.rank || a.node.name.localeCompare(b.node.name))
  const seen = new Set<string>()
  const out: SymbolNode[] = []
  for (const item of scored) {
    if (out.length >= 8) break
    seen.add(item.node.id)
    out.push(item.node)
  }

  // Append high-ranking server RRF hits if not already in local matches
  if (store.queryResponse && store.queryResponse.query.toLowerCase() === term) {
    for (const hit of store.queryResponse.hits) {
      if (out.length >= 10) break
      if (!seen.has(hit.node.id)) {
        seen.add(hit.node.id)
        out.push(hit.node)
      }
    }
  }
  return out
})

const flowHits = computed<UnifiedFlowItem[]>(() => {
  const term = debouncedQuery.value.trim().toLowerCase()
  if (!term) return []
  return store.unifiedFlows
    .filter(
      (f) =>
        f.title.toLowerCase().includes(term) ||
        f.routePath.toLowerCase().includes(term) ||
        f.domain.toLowerCase().includes(term),
    )
    .slice(0, 3)
})

const showDropdown = computed(() => isOpen.value && query.value.trim().length > 0)

function onFocusOrInput() {
  isOpen.value = true
  activeIdx.value = 0
}

function selectSymbol(node: SymbolNode) {
  query.value = node.name
  isOpen.value = false
  store.activeView = 'graph'
  void store.selectNode(node.id, false, { panToNode: true })
}

function selectFlow(flow: UnifiedFlowItem) {
  isOpen.value = false
  store.activeView = 'graph'
  store.activeSidebarTab = 'flows'
  store.selectFlow(flow)
}

function clearSearch() {
  query.value = ''
  debouncedQuery.value = ''
  isOpen.value = false
  inputRef.value?.focus({ preventScroll: true })
}

function onInputKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    isOpen.value = false
    inputRef.value?.blur()
    return
  }
  const hits = symbolHits.value
  if (!showDropdown.value || hits.length === 0) return
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    activeIdx.value = (activeIdx.value + 1) % hits.length
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    activeIdx.value = (activeIdx.value - 1 + hits.length) % hits.length
  } else if (e.key === 'Enter') {
    e.preventDefault()
    const picked = hits[activeIdx.value]
    if (picked) selectSymbol(picked)
  }
}

function onGlobalKeydown(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    inputRef.value?.focus({ preventScroll: true })
    if (query.value.trim()) isOpen.value = true
    return
  }
  if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const target = e.target as HTMLElement | null
    if (
      target &&
      (['input', 'textarea', 'select'].includes(target.tagName.toLowerCase()) ||
        target.isContentEditable)
    ) {
      return
    }
    e.preventDefault()
    inputRef.value?.focus({ preventScroll: true })
  }
}

function onOutsidePointerDown(e: PointerEvent) {
  if (!isOpen.value) return
  const target = e.target as Node | null
  if (target && containerRef.value?.contains(target)) return
  isOpen.value = false
}

onMounted(() => {
  window.addEventListener('keydown', onGlobalKeydown, true)
  window.addEventListener('pointerdown', onOutsidePointerDown, true)
})

onBeforeUnmount(() => {
  if (debounceTimer) clearTimeout(debounceTimer)
  window.removeEventListener('keydown', onGlobalKeydown, true)
  window.removeEventListener('pointerdown', onOutsidePointerDown, true)
})
</script>

<template>
  <div
    ref="containerRef"
    role="search"
    class="pointer-events-auto relative min-w-[200px] flex-1 max-w-[440px]"
    @pointerdown.stop
  >
    <div
      class="vg-glass flex h-9 items-center gap-2 rounded-[10px] px-3 transition-colors"
      :class="isOpen ? 'border-[var(--vg-accent-border)]' : ''"
    >
      <Search class="h-3.5 w-3.5 shrink-0 text-[var(--vg-ink-muted)]" />
      <input
        ref="inputRef"
        v-model="query"
        data-testid="graph-search-input"
        type="text"
        placeholder="Search class, method, route..."
        aria-label="Search class, method, route"
        autocomplete="off"
        spellcheck="false"
        class="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--vg-ink-primary)] placeholder:text-[var(--vg-ink-muted)] focus:outline-none"
        @focus="onFocusOrInput"
        @input="onFocusOrInput"
        @keydown="onInputKeydown"
      />
      <button
        v-if="query"
        type="button"
        class="flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] text-[var(--vg-ink-muted)] hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
        aria-label="Clear search"
        @click="clearSearch"
      >
        <X class="h-3 w-3" />
      </button>
      <span v-else class="pointer-events-none hidden sm:inline-flex items-center gap-0.5 shrink-0">
        <kbd class="vg-kbd">Ctrl</kbd>
        <kbd class="vg-kbd">K</kbd>
      </span>
    </div>

    <!-- Live Search Results Dropdown -->
    <Transition name="vg-panel">
      <div
        v-if="showDropdown"
        data-testid="graph-search-dropdown"
        style="transform-origin: top center"
        class="vg-glass-dense studio-scroll absolute left-0 right-0 top-[calc(100%+6px)] z-50 max-h-[380px] overflow-y-auto rounded-[10px] p-1.5"
      >
        <template v-if="symbolHits.length > 0">
          <div class="px-2 py-1 text-[10.5px] font-semibold text-[var(--vg-ink-muted)]">
            Symbols ({{ symbolHits.length }})
          </div>
          <div class="space-y-0.5">
            <button
              v-for="(node, idx) in symbolHits"
              :key="node.id"
              type="button"
              class="flex w-full items-center justify-between gap-2 rounded-[6px] px-2.5 py-1.5 text-left cursor-pointer"
              :class="
                idx === activeIdx
                  ? 'bg-[var(--vg-surface-3)] text-[var(--vg-ink-primary)]'
                  : 'text-[var(--vg-ink-secondary)] hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)]'
              "
              @mouseenter="activeIdx = idx"
              @click="selectSymbol(node)"
            >
              <div class="flex min-w-0 flex-1 items-center gap-2">
                <span
                  class="h-2 w-2 shrink-0 rounded-full"
                  :style="{ backgroundColor: getSymbolKindColor(node.kind) }"
                />
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-1.5">
                    <span class="truncate text-[12.5px] font-semibold text-[var(--vg-ink-primary)]">
                      {{ node.name }}
                    </span>
                    <span
                      class="shrink-0 rounded-[4px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--vg-ink-secondary)]"
                    >
                      {{ formatKindLabel(node.kind) }}
                    </span>
                  </div>
                  <div class="truncate font-mono text-[10.5px] text-[var(--vg-ink-muted)]">
                    {{ node.file_path }}<template v-if="node.start_line > 0">:{{ node.start_line }}</template>
                  </div>
                </div>
              </div>

              <span
                class="shrink-0 rounded-[4px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-[var(--vg-ink-secondary)]"
              >
                {{ LANGUAGE_CATALOG[node.language]?.badge ?? node.language }}
              </span>
            </button>
          </div>
        </template>

        <template v-if="flowHits.length > 0">
          <div
            class="mt-1.5 border-t border-[var(--vg-border-hairline)] px-2 pb-1 pt-2 flex items-center gap-1 text-[10.5px] font-semibold text-[var(--vg-ink-muted)]"
          >
            <GitBranch class="h-3 w-3 text-[var(--vg-accent)]" />
            <span>Flows ({{ flowHits.length }})</span>
          </div>
          <div class="space-y-0.5">
            <button
              v-for="flow in flowHits"
              :key="flow.id"
              type="button"
              class="flex w-full items-center justify-between gap-2 rounded-[6px] px-2.5 py-1.5 text-left hover:bg-[var(--vg-surface-3)] cursor-pointer"
              @click="selectFlow(flow)"
            >
              <div class="flex min-w-0 items-center gap-1.5">
                <span
                  class="rounded-[4px] border px-1 py-0.5 font-mono text-[9.5px] font-semibold"
                  :style="{
                    color: getHttpMethodStyle(flow.httpMethod || 'FLOW').text,
                    backgroundColor: getHttpMethodStyle(flow.httpMethod || 'FLOW').bg,
                    borderColor: getHttpMethodStyle(flow.httpMethod || 'FLOW').border,
                  }"
                >
                  {{ flow.httpMethod || 'FLOW' }}
                </span>
                <span class="truncate text-[12px] font-medium text-[var(--vg-ink-primary)]">
                  {{ flow.routePath || flow.title }}
                </span>
              </div>
              <span class="shrink-0 font-mono text-[10px] text-[var(--vg-ink-muted)] tabular-nums">
                {{ flow.stepCount }} steps
              </span>
            </button>
          </div>
        </template>

        <p
          v-if="symbolHits.length === 0 && flowHits.length === 0"
          class="px-3 py-4 text-center text-[12px] text-[var(--vg-ink-muted)]"
        >
          No symbols or flows match "{{ query }}".
        </p>
      </div>
    </Transition>
  </div>
</template>
