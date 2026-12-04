<script setup lang="ts">
import { Maximize2, RefreshCw, ZoomIn, ZoomOut } from 'lucide-vue-next'

const props = defineProps<{
  zoomPercent: number
  visibleNodes: number
  visibleEdges: number
  layoutRunning: boolean
  inspectorOpen: boolean
}>()

const emit = defineEmits<{
  zoomIn: []
  zoomOut: []
  fit: []
  relayout: []
}>()
</script>

<template>
  <div
    class="pointer-events-auto absolute bottom-3 z-20 flex items-center gap-1 rounded-[10px] p-1 vg-glass select-none transition-[right] duration-150"
    :class="props.inspectorOpen ? 'right-3 lg:right-[356px]' : 'right-3'"
    aria-label="Viewport controls"
  >
    <button
      type="button"
      data-testid="canvas-zoom-out"
      class="flex h-7 w-7 items-center justify-center rounded-[6px] text-[var(--vg-ink-secondary)] hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
      title="Zoom out (-)"
      aria-label="Zoom out"
      @click="emit('zoomOut')"
    >
      <ZoomOut class="h-3.5 w-3.5" />
    </button>

    <button
      type="button"
      class="flex h-7 min-w-[44px] items-center justify-center rounded-[6px] px-1.5 font-mono text-[11px] font-medium text-[var(--vg-ink-primary)] hover:bg-[var(--vg-surface-3)] tabular-nums cursor-pointer"
      title="Fit graph to view (F)"
      @click="emit('fit')"
    >
      {{ props.zoomPercent }}%
    </button>

    <button
      type="button"
      data-testid="canvas-zoom-in"
      class="flex h-7 w-7 items-center justify-center rounded-[6px] text-[var(--vg-ink-secondary)] hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
      title="Zoom in (+)"
      aria-label="Zoom in"
      @click="emit('zoomIn')"
    >
      <ZoomIn class="h-3.5 w-3.5" />
    </button>

    <span class="h-4 w-px bg-[var(--vg-border-hairline)]" aria-hidden="true" />

    <button
      type="button"
      data-testid="canvas-fit-button"
      class="flex h-7 items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium text-[var(--vg-ink-secondary)] hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
      title="Fit graph (F)"
      @click="emit('fit')"
    >
      <Maximize2 class="h-3 w-3" />
      <span class="hidden sm:inline">Fit</span>
    </button>

    <button
      type="button"
      data-testid="canvas-relayout-button"
      class="flex h-7 w-7 items-center justify-center rounded-[6px] text-[var(--vg-ink-secondary)] hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
      title="Recompute deterministic layout"
      aria-label="Recompute layout"
      @click="emit('relayout')"
    >
      <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin text-[var(--vg-accent)]': props.layoutRunning }" />
    </button>

    <template v-if="props.visibleNodes > 0 || props.visibleEdges > 0">
      <span class="hidden md:inline-block h-4 w-px bg-[var(--vg-border-hairline)]" aria-hidden="true" />

      <span
        class="hidden md:inline-block px-2 font-mono text-[10.5px] text-[var(--vg-ink-muted)] tabular-nums"
        title="Visible nodes and edges"
      >
        {{ props.visibleNodes.toLocaleString() }}<template v-if="props.visibleEdges > 0"> · {{ props.visibleEdges.toLocaleString() }}</template>
      </span>
    </template>
  </div>
</template>
