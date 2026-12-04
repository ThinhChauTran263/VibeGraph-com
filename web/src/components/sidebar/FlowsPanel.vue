<script setup lang="ts">
import { computed, ref } from 'vue'
import { GitBranch, Search, X } from 'lucide-vue-next'
import { useStudioStore } from '@/stores/studioStore'
import { getHttpMethodStyle } from '@/types/vibegraph'

const store = useStudioStore()
const query = ref('')

const filteredFlows = computed(() => {
  const term = query.value.trim().toLowerCase()
  if (!term) return store.unifiedFlows
  return store.unifiedFlows.filter(
    (item) =>
      item.displayTitle.toLowerCase().includes(term) ||
      item.title.toLowerCase().includes(term) ||
      item.routePath.toLowerCase().includes(term) ||
      item.domain.toLowerCase().includes(term) ||
      item.httpMethod.toLowerCase().includes(term),
  )
})
</script>

<template>
  <section class="flex min-h-0 flex-1 flex-col px-3 pb-2.5 pt-3" aria-label="Execution flows">
    <header class="flex items-center justify-between gap-2">
      <div class="flex items-center gap-1.5">
        <GitBranch class="h-3.5 w-3.5 text-[var(--vg-accent)]" />
        <h2 class="m-0 text-[13px] font-semibold tracking-[-0.01em] text-[var(--vg-ink-primary)] tabular-nums">
          {{
            store.unifiedFlows.length > 0
              ? `${store.unifiedFlows.length} ${store.unifiedFlows.length === 1 ? 'flow' : 'flows'}`
              : 'Flows'
          }}
        </h2>
      </div>
      <button
        v-if="store.activeFlowId"
        type="button"
        class="text-[11px] font-medium text-[var(--vg-accent)] hover:underline cursor-pointer"
        @click="store.clearFlow()"
      >
        Clear
      </button>
    </header>

    <div v-if="store.unifiedFlows.length > 0" class="relative mt-2.5" role="search">
      <Search class="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--vg-ink-muted)]" />
      <input
        v-model="query"
        data-testid="flows-search-input"
        type="text"
        placeholder="Search flows..."
        aria-label="Search flows"
        autocomplete="off"
        spellcheck="false"
        class="vg-input h-8 w-full rounded-[6px] pl-8 pr-7 text-[12px]"
      />
      <button
        v-if="query"
        type="button"
        class="absolute right-2 top-2 text-[var(--vg-ink-muted)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
        aria-label="Clear flow search"
        @click="query = ''"
      >
        <X class="h-3.5 w-3.5" />
      </button>
    </div>

    <div class="studio-scroll mt-2.5 min-h-0 flex-1 overflow-y-auto pr-0.5">
      <ul v-if="filteredFlows.length > 0" class="m-0 list-none space-y-1.5 p-0">
        <li v-for="item in filteredFlows" :key="item.id">
          <button
            type="button"
            :data-testid="`flow-card-${item.id}`"
            :aria-pressed="store.activeFlowId === item.id"
            class="flex w-full flex-col gap-1 rounded-[8px] border px-2.5 py-2 text-left cursor-pointer"
            :class="
              store.activeFlowId === item.id
                ? 'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)]'
                : 'border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] hover:border-[var(--vg-border-default)] hover:bg-[var(--vg-surface-3)]'
            "
            @click="store.selectFlow(item)"
          >
            <div class="flex min-w-0 items-center gap-1.5">
              <span
                class="inline-flex min-w-[42px] shrink-0 items-center justify-center rounded-[4px] border px-1 py-0.5 font-mono text-[9.5px] font-semibold leading-none"
                :style="{
                  color: getHttpMethodStyle(item.httpMethod || 'FLOW').text,
                  backgroundColor: getHttpMethodStyle(item.httpMethod || 'FLOW').bg,
                  borderColor: getHttpMethodStyle(item.httpMethod || 'FLOW').border,
                }"
              >
                {{ item.httpMethod || 'FLOW' }}
              </span>
              <span
                class="min-w-0 flex-1 truncate text-[12px] font-semibold text-[var(--vg-ink-primary)]"
                :title="item.title"
              >
                {{ item.displayTitle || item.title }}
              </span>
            </div>

            <div
              v-if="item.routePath"
              class="truncate font-mono text-[11px] text-[var(--vg-ink-secondary)]"
              :title="item.routePath"
            >
              {{ item.routePath }}
            </div>

            <div
              v-if="item.domain || item.stepCount > 0"
              class="mt-0.5 flex items-center justify-between gap-2"
            >
              <span
                v-if="item.domain"
                class="truncate rounded-[4px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-3)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--vg-ink-secondary)]"
              >
                {{ item.domain }}
              </span>
              <span v-else />
              <span
                v-if="item.stepCount > 0"
                class="shrink-0 font-mono text-[10.5px] text-[var(--vg-ink-muted)] tabular-nums"
              >
                {{ item.stepCount }} {{ item.stepCount === 1 ? 'step' : 'steps' }}
              </span>
            </div>
          </button>
        </li>
      </ul>

      <p v-else-if="store.unifiedFlows.length === 0" class="py-8 text-center text-[12px] text-[var(--vg-ink-muted)]">
        No execution flows detected in this repository.
      </p>
      <p v-else class="py-8 text-center text-[12px] text-[var(--vg-ink-muted)]">
        No flows match "{{ query }}".
      </p>
    </div>
  </section>
</template>
