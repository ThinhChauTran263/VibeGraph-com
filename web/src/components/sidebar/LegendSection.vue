<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronRight } from 'lucide-vue-next'
import { useStudioStore } from '@/stores/studioStore'
import { formatKindLabel, getSymbolKindColor } from '@/types/vibegraph'

const store = useStudioStore()
const isOpen = ref(true)
const visibleStats = computed(() => store.nodeTypeStats.filter((item) => item.count > 0))
</script>

<template>
  <section
    v-if="visibleStats.length > 0"
    class="shrink-0 border-t border-[var(--vg-border-hairline)] pt-2"
    aria-label="Node type legend"
  >
    <button
      type="button"
      class="flex w-full items-center justify-between px-1 py-1 text-[11px] font-semibold text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
      :aria-expanded="isOpen"
      @click="isOpen = !isOpen"
    >
      <span>Legend</span>
      <ChevronRight
        class="h-3.5 w-3.5 text-[var(--vg-ink-muted)] transition-transform duration-150"
        :class="{ 'rotate-90': isOpen }"
      />
    </button>

    <ul
      v-show="isOpen"
      class="mt-1.5 grid grid-cols-2 gap-x-2 gap-y-1 p-0 list-none"
    >
      <li v-for="item in visibleStats" :key="item.kind" class="min-w-0">
        <button
          type="button"
          class="flex h-6 w-full items-center gap-1.5 rounded-[5px] px-1.5 text-left transition-colors cursor-pointer"
          :class="[
            store.hiddenNodeTypes.has(item.kind)
              ? 'opacity-40 hover:bg-[var(--vg-surface-2)]'
              : store.highlightedNodeKinds.has(item.kind)
                ? 'bg-[var(--vg-surface-2)] ring-1 ring-[var(--vg-border-default)]'
                : 'hover:bg-[var(--vg-surface-2)]',
          ]"
          :title="`${formatKindLabel(item.kind)} (${item.count}) — click to toggle`"
          :aria-pressed="!store.hiddenNodeTypes.has(item.kind)"
          @click="store.toggleNodeType(item.kind)"
        >
          <span
            class="h-2 w-2 shrink-0 rounded-full"
            :style="
              store.hiddenNodeTypes.has(item.kind)
                ? {
                    backgroundColor: 'transparent',
                    border: `1.5px solid ${getSymbolKindColor(item.kind)}`,
                  }
                : {
                    backgroundColor: getSymbolKindColor(item.kind),
                    boxShadow: store.highlightedNodeKinds.has(item.kind)
                      ? '0 0 0 1px var(--vg-surface-2), 0 0 0 2.25px var(--vg-ink-primary)'
                      : undefined,
                  }
            "
            aria-hidden="true"
          />
          <span
            class="min-w-0 flex-1 truncate text-[11.5px]"
            :class="
              store.highlightedNodeKinds.has(item.kind)
                ? 'font-semibold text-[var(--vg-ink-primary)]'
                : 'text-[var(--vg-ink-secondary)]'
            "
          >
            {{ formatKindLabel(item.kind) }}
          </span>
          <span class="shrink-0 font-mono text-[10.5px] text-[var(--vg-ink-muted)] tabular-nums">
            {{ item.count }}
          </span>
        </button>
      </li>
    </ul>
  </section>
</template>
