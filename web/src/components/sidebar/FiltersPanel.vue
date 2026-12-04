<script setup lang="ts">
import { computed } from 'vue'
import VgSelect, { type VgSelectOption } from '@/components/ui/VgSelect.vue'
import { useStudioStore } from '@/stores/studioStore'
import {
  formatKindLabel,
  formatRelationLabel,
  getRelationKindColor,
  getSymbolKindColor,
  LANGUAGE_CATALOG,
  type LanguageId,
} from '@/types/vibegraph'

const store = useStudioStore()

const showLanguagePicker = computed(() => store.languageBreakdownSorted.length > 1)
const hasHiddenNodeTypes = computed(
  () => store.hiddenNodeTypes.size > 0 || store.kindFilter !== 'all',
)
const hasHiddenEdgeTypes = computed(() => store.hiddenEdgeTypes.size > 0)

const languageOptions = computed<VgSelectOption[]>(() => [
  {
    value: 'all',
    label: 'All languages',
    meta: String(store.snapshot.nodes.length),
  },
  ...store.languageBreakdownSorted.map((entry) => ({
    value: entry.language,
    label: LANGUAGE_CATALOG[entry.language]?.label ?? entry.language,
    badge: LANGUAGE_CATALOG[entry.language]?.badge ?? entry.language,
    badgeColor: LANGUAGE_CATALOG[entry.language]?.color ?? '#94A3B8',
    meta: String(entry.count),
  })),
])

function onLanguageChange(val: string | number) {
  store.languageFilter = val as LanguageId | 'all'
}
</script>

<template>
  <section
    class="studio-scroll flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pb-3 pt-3 space-y-4"
    aria-label="Graph filters"
  >
    <header class="flex items-start justify-between gap-2">
      <div>
        <h2 class="m-0 text-[13px] font-semibold tracking-[-0.01em] text-[var(--vg-ink-primary)]">
          Graph filters
        </h2>
        <p class="mt-0.5 text-[11.5px] text-[var(--vg-ink-muted)]">
          Toggle visible node and edge types.
        </p>
      </div>
      <button
        v-if="store.hasActiveFilters"
        type="button"
        data-testid="filters-reset-all"
        class="vg-btn-ghost h-6 shrink-0 rounded-[5px] px-2 text-[11px] font-medium cursor-pointer"
        @click="store.resetFilters()"
      >
        Reset all
      </button>
    </header>

    <!-- Optional Polyglot Language + Isolated Nodes controls -->
    <div class="space-y-2">
      <VgSelect
        v-if="showLanguagePicker"
        data-testid="filters-language-select"
        :model-value="store.languageFilter"
        :options="languageOptions"
        aria-label="Filter by programming language"
        searchable
        search-placeholder="Filter language..."
        size="xs"
        @update:model-value="onLanguageChange"
      />
      <label
        class="flex h-7 items-center justify-between rounded-[7px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)]/70 px-2.5 text-[12px] text-[var(--vg-ink-secondary)] cursor-pointer hover:border-[var(--vg-border-default)] hover:text-[var(--vg-ink-primary)]"
      >
        <span>Hide isolated nodes</span>
        <input
          v-model="store.hideIsolatedNodes"
          type="checkbox"
          class="accent-[var(--vg-accent)] cursor-pointer"
        />
      </label>
    </div>

    <!-- Node Types (present count > 0 only) -->
    <section v-if="store.nodeTypeStats.length > 0" aria-labelledby="filter-node-types-title">
      <div class="mb-1.5 flex items-center justify-between gap-2">
        <h3 id="filter-node-types-title" class="m-0 text-[11px] font-semibold text-[var(--vg-ink-secondary)]">
          Node types
        </h3>
        <button
          v-if="hasHiddenNodeTypes"
          type="button"
          data-testid="filters-show-all-nodes"
          class="vg-btn-ghost h-5 rounded-[4px] px-1.5 text-[11px] font-medium cursor-pointer"
          @click="store.showAllNodeTypes()"
        >
          Show all
        </button>
      </div>

      <ul
        class="m-0 list-none rounded-[8px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)]/55 p-1 space-y-0.5"
      >
        <li v-for="item in store.nodeTypeStats" :key="item.kind">
          <button
            type="button"
            :data-testid="`filter-node-${item.kind}`"
            :aria-pressed="!store.hiddenNodeTypes.has(item.kind)"
            class="flex h-7 w-full items-center gap-2 rounded-[5px] px-2 text-left text-[12px] transition-colors cursor-pointer"
            :class="
              store.hiddenNodeTypes.has(item.kind)
                ? 'text-[var(--vg-ink-muted)] opacity-50 hover:bg-[var(--vg-surface-3)]/50 hover:opacity-80'
                : 'text-[var(--vg-ink-primary)] hover:bg-[var(--vg-surface-3)]'
            "
            @click="store.toggleNodeType(item.kind)"
          >
            <span
              class="h-2.5 w-2.5 shrink-0 rounded-full"
              :style="
                store.hiddenNodeTypes.has(item.kind)
                  ? {
                      backgroundColor: 'transparent',
                      border: `1.5px solid ${getSymbolKindColor(item.kind)}`,
                    }
                  : { backgroundColor: getSymbolKindColor(item.kind) }
              "
              aria-hidden="true"
            />
            <span
              class="min-w-0 flex-1 truncate"
              :class="{ 'line-through': store.hiddenNodeTypes.has(item.kind) }"
            >
              {{ formatKindLabel(item.kind) }}
            </span>
            <span class="shrink-0 font-mono text-[11px] text-[var(--vg-ink-muted)] tabular-nums">
              {{ item.count.toLocaleString() }}
            </span>
          </button>
        </li>
      </ul>
    </section>

    <!-- Edge Types (present count > 0 only) -->
    <section v-if="store.edgeTypeStats.length > 0" aria-labelledby="filter-edge-types-title">
      <div class="mb-1.5 flex items-center justify-between gap-2">
        <h3 id="filter-edge-types-title" class="m-0 text-[11px] font-semibold text-[var(--vg-ink-secondary)]">
          Edge types
        </h3>
        <button
          v-if="hasHiddenEdgeTypes"
          type="button"
          data-testid="filters-show-all-edges"
          class="vg-btn-ghost h-5 rounded-[4px] px-1.5 text-[11px] font-medium cursor-pointer"
          @click="store.showAllEdgeTypes()"
        >
          Show all
        </button>
      </div>

      <ul
        class="m-0 list-none rounded-[8px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)]/55 p-1 space-y-0.5"
      >
        <li v-for="item in store.edgeTypeStats" :key="item.kind">
          <button
            type="button"
            :data-testid="`filter-edge-${item.kind}`"
            :aria-pressed="!store.hiddenEdgeTypes.has(item.kind)"
            class="flex h-7 w-full items-center gap-2 rounded-[5px] px-2 text-left text-[12px] transition-colors cursor-pointer"
            :class="
              store.hiddenEdgeTypes.has(item.kind)
                ? 'text-[var(--vg-ink-muted)] opacity-50 hover:bg-[var(--vg-surface-3)]/50 hover:opacity-80'
                : 'text-[var(--vg-ink-primary)] hover:bg-[var(--vg-surface-3)]'
            "
            @click="store.toggleEdgeType(item.kind)"
          >
            <span
              class="h-[2.5px] w-3.5 shrink-0 rounded-full"
              :style="{
                backgroundColor: getRelationKindColor(item.kind),
                opacity: store.hiddenEdgeTypes.has(item.kind) ? 0.35 : 1,
              }"
              aria-hidden="true"
            />
            <span
              class="min-w-0 flex-1 truncate font-mono text-[11px]"
              :class="{ 'line-through': store.hiddenEdgeTypes.has(item.kind) }"
            >
              {{ formatRelationLabel(item.kind) }}
            </span>
            <span class="shrink-0 font-mono text-[11px] text-[var(--vg-ink-muted)] tabular-nums">
              {{ item.count.toLocaleString() }}
            </span>
          </button>
        </li>
      </ul>
    </section>

    <p
      v-if="store.nodeTypeStats.length === 0 && store.edgeTypeStats.length === 0"
      class="py-4 text-center text-[12px] text-[var(--vg-ink-muted)]"
    >
      No node or edge types available in this graph.
    </p>
  </section>
</template>
