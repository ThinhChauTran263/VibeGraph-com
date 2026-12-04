<script setup lang="ts">
import type { Component } from 'vue'
import {
  Aperture,
  Gem,
  Layers,
  Orbit,
  RotateCcw,
  Share2,
  Sparkles,
  Sun,
  Target,
  X,
} from 'lucide-vue-next'
import { useStudioStore } from '@/stores/studioStore'
import {
  GRAPH_LAYOUT_MODES,
  type CanvasColorMode,
  type GraphLayoutGroup,
  type GraphLayoutMode,
  type GraphLayoutModeMeta,
} from '@/types/vibegraph'

defineProps<{
  availableKinds?: string[]
}>()

const emit = defineEmits<{
  close: []
  recompute: []
  fit: []
}>()

const store = useStudioStore()

const layoutIcons: Record<GraphLayoutMode, Component> = {
  galaxy: Orbit,
  obsidian: Gem,
  cosmograph: Sparkles,
  organic: Share2,
  chord: Aperture,
  radial: Sun,
  concentric: Target,
  layered: Layers,
}

const layoutGroups: Array<{ id: GraphLayoutGroup; heading: string; items: GraphLayoutModeMeta[] }> = [
  {
    id: 'organic-physics',
    heading: 'Organic & Physics',
    items: GRAPH_LAYOUT_MODES.filter((m) => m.group === 'organic-physics'),
  },
  {
    id: 'structural-geometric',
    heading: 'Structural & Geometric',
    items: GRAPH_LAYOUT_MODES.filter((m) => m.group === 'structural-geometric'),
  },
]

const colorModes: Array<{ id: CanvasColorMode; label: string }> = [
  { id: 'kind', label: 'Symbol kind' },
  { id: 'cluster', label: 'Cluster' },
  { id: 'language', label: 'Language' },
  { id: 'risk', label: 'Blast risk' },
]
</script>

<template>
  <div
    data-testid="canvas-settings-popover"
    style="transform-origin: top right"
    class="vg-glass-dense studio-scroll pointer-events-auto absolute right-0 top-[calc(100%+6px)] z-50 max-h-[min(600px,calc(100dvh-120px))] w-72 overflow-y-auto rounded-[10px] p-3 space-y-3 text-[12px]"
  >
    <div class="flex items-center justify-between border-b border-[var(--vg-border-hairline)] pb-2">
      <span class="text-[13px] font-semibold text-[var(--vg-ink-primary)]">
        Display settings
      </span>
      <button
        type="button"
        class="flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--vg-ink-muted)] hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
        aria-label="Close display settings"
        @click="emit('close')"
      >
        <X class="h-3.5 w-3.5" />
      </button>
    </div>

    <!-- Layout Mode (8 presets grouped under Organic & Physics + Structural & Geometric) -->
    <div class="space-y-2">
      <div class="flex items-center justify-between">
        <span class="text-[11px] font-semibold text-[var(--vg-ink-secondary)]">Layout</span>
        <span class="text-[10px] text-[var(--vg-ink-muted)]">Press L to cycle</span>
      </div>
      <div v-for="group in layoutGroups" :key="group.id" class="space-y-1">
        <div class="text-[10px] font-medium text-[var(--vg-ink-muted)]">{{ group.heading }}</div>
        <div role="group" :aria-label="group.heading" class="grid grid-cols-2 gap-1">
          <button
            v-for="lm in group.items"
            :key="lm.id"
            type="button"
            :data-testid="`layout-mode-${lm.id}`"
            :aria-pressed="store.graphLayoutMode === lm.id"
            :title="`${lm.label} — ${lm.subtitle}`"
            class="flex h-7 items-center gap-1.5 rounded-[6px] border px-2 text-[11.5px] font-medium whitespace-nowrap cursor-pointer"
            :class="
              store.graphLayoutMode === lm.id
                ? 'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)] text-[var(--vg-ink-primary)]'
                : 'border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)]'
            "
            @click="store.setGraphLayoutMode(lm.id)"
          >
            <component
              :is="layoutIcons[lm.id]"
              class="h-3.5 w-3.5 shrink-0"
              :class="store.graphLayoutMode === lm.id ? 'text-[var(--vg-accent)]' : 'text-[var(--vg-ink-muted)]'"
              aria-hidden="true"
            />
            <span class="truncate">{{ lm.shortLabel }}</span>
          </button>
        </div>
      </div>
    </div>

    <!-- Color Mapping -->
    <div class="space-y-1.5 border-t border-[var(--vg-border-hairline)] pt-2.5">
      <div class="text-[11px] font-semibold text-[var(--vg-ink-secondary)]">Color nodes by</div>
      <div class="grid grid-cols-2 gap-1">
        <button
          v-for="cm in colorModes"
          :key="cm.id"
          type="button"
          class="h-7 rounded-[6px] border px-2 text-[11.5px] font-medium cursor-pointer"
          :class="
            store.colorMode === cm.id
              ? 'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)] text-[var(--vg-ink-primary)]'
              : 'border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)]'
          "
          @click="store.colorMode = cm.id"
        >
          {{ cm.label }}
        </button>
      </div>
    </div>

    <!-- Scope -->
    <div class="space-y-1.5 border-t border-[var(--vg-border-hairline)] pt-2.5">
      <div class="flex items-center justify-between">
        <span class="text-[11px] font-semibold text-[var(--vg-ink-secondary)]">Graph scope</span>
        <div v-if="store.graphScope === 'local'" class="flex items-center gap-1 font-mono text-[11px]">
          <button
            type="button"
            class="vg-btn-ghost flex h-5 w-5 items-center justify-center rounded-[4px] cursor-pointer"
            @click="store.localGraphHops = Math.max(1, store.localGraphHops - 1)"
          >
            -
          </button>
          <span class="min-w-[24px] text-center text-[var(--vg-ink-primary)] tabular-nums">
            {{ store.localGraphHops }}h
          </span>
          <button
            type="button"
            class="vg-btn-ghost flex h-5 w-5 items-center justify-center rounded-[4px] cursor-pointer"
            @click="store.localGraphHops = Math.min(5, store.localGraphHops + 1)"
          >
            +
          </button>
        </div>
      </div>
      <div class="grid grid-cols-2 gap-1">
        <button
          type="button"
          class="h-7 rounded-[6px] border text-[11.5px] font-medium cursor-pointer"
          :class="
            store.graphScope === 'global'
              ? 'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)] text-[var(--vg-ink-primary)]'
              : 'border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] text-[var(--vg-ink-secondary)]'
          "
          @click="store.setGraphScope('global')"
        >
          Full graph
        </button>
        <button
          type="button"
          class="h-7 rounded-[6px] border text-[11.5px] font-medium cursor-pointer"
          :class="
            store.graphScope === 'local'
              ? 'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)] text-[var(--vg-ink-primary)]'
              : 'border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] text-[var(--vg-ink-secondary)]'
          "
          @click="store.setGraphScope('local')"
        >
          Ego neighborhood
        </button>
      </div>
    </div>

    <!-- Labels & Edges -->
    <div class="space-y-2 border-t border-[var(--vg-border-hairline)] pt-2.5">
      <div class="text-[11px] font-semibold text-[var(--vg-ink-secondary)]">Rendering</div>

      <label class="flex items-center justify-between gap-2 text-[12px] text-[var(--vg-ink-secondary)] cursor-pointer">
        <span>Always show node names</span>
        <input v-model="store.alwaysShowLabels" type="checkbox" class="accent-[var(--vg-accent)]" />
      </label>

      <div class="space-y-1">
        <div class="text-[11.5px] text-[var(--vg-ink-secondary)]">Edge style</div>
        <div role="group" aria-label="Edge style" class="grid grid-cols-2 gap-1">
          <button
            type="button"
            data-testid="edge-style-straight"
            :aria-pressed="!store.showCurvedEdges"
            class="h-7 rounded-[6px] border text-[11.5px] font-medium cursor-pointer"
            :class="
              !store.showCurvedEdges
                ? 'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)] text-[var(--vg-ink-primary)]'
                : 'border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)]'
            "
            @click="store.showCurvedEdges = false"
          >
            Straight
          </button>
          <button
            type="button"
            data-testid="edge-style-curved"
            :aria-pressed="store.showCurvedEdges"
            class="h-7 rounded-[6px] border text-[11.5px] font-medium cursor-pointer"
            :class="
              store.showCurvedEdges
                ? 'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)] text-[var(--vg-ink-primary)]'
                : 'border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)]'
            "
            @click="store.showCurvedEdges = true"
          >
            Curved
          </button>
        </div>
      </div>

      <label class="flex items-center justify-between gap-2 text-[12px] text-[var(--vg-ink-secondary)] cursor-pointer">
        <span>Directional arrowheads</span>
        <input
          v-model="store.showArrows"
          data-testid="toggle-show-arrows"
          type="checkbox"
          class="accent-[var(--vg-accent)]"
        />
      </label>

      <div class="space-y-1 pt-0.5">
        <div class="flex items-center justify-between text-[11.5px] text-[var(--vg-ink-secondary)]">
          <span>Node size scale</span>
          <span class="font-mono text-[11px] text-[var(--vg-ink-primary)] tabular-nums">
            {{ store.nodeSizeScale.toFixed(1) }}×
          </span>
        </div>
        <input
          v-model.number="store.nodeSizeScale"
          type="range"
          min="0.7"
          max="1.6"
          step="0.1"
          class="w-full accent-[var(--vg-accent)] cursor-pointer"
        />
      </div>
    </div>

    <!-- Layout Actions -->
    <div class="flex items-center gap-2 border-t border-[var(--vg-border-hairline)] pt-2.5">
      <button
        type="button"
        class="vg-btn-primary flex h-7 flex-1 items-center justify-center gap-1.5 rounded-[6px] text-[11.5px] font-semibold cursor-pointer"
        @click="emit('recompute')"
      >
        <RotateCcw class="h-3 w-3" />
        <span>Re-layout</span>
      </button>
      <button
        type="button"
        class="vg-btn-ghost h-7 rounded-[6px] px-3 text-[11.5px] font-medium cursor-pointer"
        @click="emit('fit')"
      >
        Fit
      </button>
    </div>
  </div>
</template>
