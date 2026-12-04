<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, type Component } from 'vue'
import {
  Aperture,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Compass,
  Flame,
  Gem,
  GitBranch,
  Layers,
  Orbit,
  PanelLeftOpen,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Target,
  X,
} from 'lucide-vue-next'
import GraphSearchBar from '@/components/graph/GraphSearchBar.vue'
import CanvasSettingsPopover from '@/components/CanvasSettingsPopover.vue'
import { useStudioStore } from '@/stores/studioStore'
import {
  GRAPH_LAYOUT_MODES,
  type GraphLayoutGroup,
  type GraphLayoutMode,
  type GraphLayoutModeMeta,
} from '@/types/vibegraph'

const props = defineProps<{
  inspectorOpen: boolean
}>()

const emit = defineEmits<{
  recompute: []
  fit: []
}>()

const store = useStudioStore()
const showSettings = ref(false)
const showLayoutMenu = ref(false)
const layoutTriggerRef = ref<HTMLButtonElement | null>(null)
const layoutMenuRef = ref<HTMLDivElement | null>(null)
const layoutMenuPos = ref({ top: 56, left: 16, origin: 'top right' })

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

const activeLayoutMeta = computed(
  () => GRAPH_LAYOUT_MODES.find((m) => m.id === store.graphLayoutMode) ?? GRAPH_LAYOUT_MODES[0]!,
)

const availableKinds = computed(() => store.nodeTypeStats.map((item) => item.kind))

function updateLayoutMenuPosition() {
  const el = layoutTriggerRef.value
  if (!el || typeof window === 'undefined') return
  const rect = el.getBoundingClientRect()
  const vw = window.innerWidth || 1280
  const menuWidth = 312
  const left = Math.max(12, Math.min(rect.right - menuWidth, vw - menuWidth - 12))
  const top = rect.bottom + 6
  layoutMenuPos.value = { top, left, origin: 'top right' }
}

async function toggleLayoutMenu() {
  if (showLayoutMenu.value) {
    showLayoutMenu.value = false
    return
  }
  store.hoveredNodeId = null
  store.hoveredRelation = null
  showSettings.value = false
  showLayoutMenu.value = true
  updateLayoutMenuPosition()
  await nextTick()
  updateLayoutMenuPosition()
}

function toggleSettings() {
  if (!showSettings.value) {
    showLayoutMenu.value = false
  }
  showSettings.value = !showSettings.value
}

function selectLayoutMode(mode: GraphLayoutMode) {
  store.setGraphLayoutMode(mode)
  showLayoutMenu.value = false
}

const activeBanner = computed(() => {
  if (store.activeFlowItem) {
    return {
      kind: 'flow' as const,
      title: store.activeFlowItem.title,
      detail: `${store.activeFlowStepIndex + 1}/${store.activeFlowItem.stepCount} steps`,
      canStep: store.activeFlowItem.stepCount > 1,
    }
  }
  if (store.impactReport) {
    return {
      kind: 'impact' as const,
      title: `${store.impactReport.risk_level} blast radius`,
      detail:
        store.impactReport.blast_radius_count > 0
          ? `${store.impactReport.blast_radius_count} impacted`
          : '',
      canStep: false,
    }
  }
  if (store.activeCluster) {
    return {
      kind: 'cluster' as const,
      title: store.activeCluster.label,
      detail:
        store.activeCluster.member_ids.length > 0
          ? `${store.activeCluster.member_ids.length} symbols`
          : '',
      canStep: false,
    }
  }
  if (store.graphScope === 'local' && store.selectedNode) {
    return {
      kind: 'ego' as const,
      title: store.selectedNode.name,
      detail: `Ego ${store.localGraphHops}h`,
      canStep: false,
    }
  }
  return null
})

function onOutsidePopoverClick(e: PointerEvent) {
  const target = e.target as Element | null
  if (!target) return

  if (showLayoutMenu.value) {
    if (
      !layoutTriggerRef.value?.contains(target) &&
      !layoutMenuRef.value?.contains(target)
    ) {
      showLayoutMenu.value = false
    }
  }

  if (showSettings.value) {
    if (
      target.closest('[data-testid="canvas-settings-popover"]') ||
      target.closest('[data-testid="graph-settings-toggle"]') ||
      target.closest('[role="listbox"]')
    ) {
      return
    }
    showSettings.value = false
  }
}

function onEscapePopover(e: KeyboardEvent) {
  if ((!showSettings.value && !showLayoutMenu.value) || e.defaultPrevented) return
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopImmediatePropagation()
    showLayoutMenu.value = false
    showSettings.value = false
  }
}

function onViewportChange() {
  if (showLayoutMenu.value) updateLayoutMenuPosition()
}

onMounted(() => {
  window.addEventListener('pointerdown', onOutsidePopoverClick, true)
  window.addEventListener('keydown', onEscapePopover)
  window.addEventListener('resize', onViewportChange)
  window.addEventListener('scroll', onViewportChange, true)
})
onUnmounted(() => {
  window.removeEventListener('pointerdown', onOutsidePopoverClick, true)
  window.removeEventListener('keydown', onEscapePopover)
  window.removeEventListener('resize', onViewportChange)
  window.removeEventListener('scroll', onViewportChange, true)
})
</script>

<template>
  <div
    class="pointer-events-none absolute top-3 left-3 z-30 flex flex-col gap-2 transition-[right] duration-150"
    :class="props.inspectorOpen ? 'right-3 lg:right-[356px]' : 'right-3'"
  >
    <div class="flex flex-wrap items-center gap-2">
      <!-- Reopen Left Sidebar Button -->
      <button
        v-if="!store.leftRailOpen"
        type="button"
        data-testid="sidebar-reopen-btn"
        class="vg-glass pointer-events-auto flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
        title="Show sidebar ([)"
        aria-label="Show sidebar"
        @click="store.toggleLeftRail()"
      >
        <PanelLeftOpen class="h-4 w-4" />
      </button>

      <!-- Edge labels + Node kind independent toggles (fixed min-widths -> 0 shift) -->
      <div class="vg-glass pointer-events-auto flex h-9 shrink-0 items-center gap-1 rounded-[10px] p-1">
        <button
          type="button"
          data-testid="toggle-edge-labels"
          :aria-pressed="store.showEdgeLabels"
          class="flex h-7 min-w-[114px] items-center justify-center gap-1.5 rounded-[6px] border px-2.5 text-[12px] font-medium whitespace-nowrap cursor-pointer"
          :class="
            store.showEdgeLabels
              ? 'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)] text-[var(--vg-ink-primary)]'
              : 'border-transparent text-[var(--vg-ink-secondary)] hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)]'
          "
          @click="store.showEdgeLabels = !store.showEdgeLabels"
        >
          <span
            class="h-1.5 w-1.5 shrink-0 rounded-full"
            :class="store.showEdgeLabels ? 'bg-[var(--vg-accent)]' : 'border border-[var(--vg-ink-muted)]'"
            aria-hidden="true"
          />
          <span>Edge labels: {{ store.showEdgeLabels ? 'On' : 'Off' }}</span>
        </button>

        <button
          type="button"
          data-testid="toggle-node-kind"
          :aria-pressed="store.showNodeKindOnEdges"
          class="flex h-7 min-w-[104px] items-center justify-center gap-1.5 rounded-[6px] border px-2.5 text-[12px] font-medium whitespace-nowrap cursor-pointer"
          :class="
            store.showNodeKindOnEdges
              ? 'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)] text-[var(--vg-ink-primary)]'
              : 'border-transparent text-[var(--vg-ink-secondary)] hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)]'
          "
          @click="store.showNodeKindOnEdges = !store.showNodeKindOnEdges"
        >
          <span
            class="h-1.5 w-1.5 shrink-0 rounded-full"
            :class="store.showNodeKindOnEdges ? 'bg-[var(--vg-accent)]' : 'border border-[var(--vg-ink-muted)]'"
            aria-hidden="true"
          />
          <span>Node kind: {{ store.showNodeKindOnEdges ? 'On' : 'Off' }}</span>
        </button>
      </div>

      <!-- Unified Search Bar -->
      <GraphSearchBar />

      <!-- 1-Click Liquid Glass Layout Picker (8 Non-FA2 Modes) -->
      <div class="pointer-events-auto relative shrink-0">
        <button
          ref="layoutTriggerRef"
          type="button"
          data-testid="layout-picker-trigger"
          aria-haspopup="listbox"
          :aria-expanded="showLayoutMenu"
          aria-label="Graph layout"
          :title="`Graph layout: ${activeLayoutMeta.label} — ${activeLayoutMeta.subtitle} (Press L to cycle)`"
          class="vg-glass flex h-9 min-w-[132px] items-center justify-between gap-2 rounded-[10px] px-2.5 text-[12px] font-medium whitespace-nowrap cursor-pointer"
          :class="
            showLayoutMenu
              ? 'border-[var(--vg-accent-border)] text-[var(--vg-ink-primary)]'
              : 'text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)]'
          "
          @click="toggleLayoutMenu"
        >
          <span class="flex items-center gap-1.5">
            <component
              :is="layoutIcons[activeLayoutMeta.id]"
              class="h-3.5 w-3.5 shrink-0 text-[var(--vg-accent)]"
              aria-hidden="true"
            />
            <span class="text-[var(--vg-ink-primary)]">{{ activeLayoutMeta.shortLabel }}</span>
          </span>
          <ChevronDown
            class="h-3.5 w-3.5 shrink-0 text-[var(--vg-ink-muted)] transition-transform duration-150"
            :class="{ 'rotate-180 text-[var(--vg-accent)]': showLayoutMenu }"
            aria-hidden="true"
          />
        </button>

        <Teleport to="body">
          <Transition name="vg-panel">
            <div
              v-if="showLayoutMenu"
              ref="layoutMenuRef"
              data-testid="layout-picker-popover"
              role="listbox"
              aria-label="Select graph layout"
              class="vg-glass-dense studio-scroll fixed z-[90] max-h-[min(480px,calc(100dvh-84px))] w-[312px] overflow-y-auto rounded-[10px] p-1.5 text-[12px]"
              :style="{
                top: `${layoutMenuPos.top}px`,
                left: `${layoutMenuPos.left}px`,
                transformOrigin: layoutMenuPos.origin,
              }"
            >
              <div class="flex items-center justify-between px-2 pt-1 pb-1.5">
                <span class="text-[10.5px] font-semibold tracking-wide text-[var(--vg-ink-muted)] uppercase">
                  Graph layout
                </span>
                <span class="inline-flex items-center gap-1 text-[10px] text-[var(--vg-ink-muted)]">
                  <kbd
                    class="rounded-[4px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] px-1 py-0.5 font-mono text-[9.5px] text-[var(--vg-ink-secondary)]"
                  >
                    L
                  </kbd>
                  <span>cycle</span>
                </span>
              </div>

              <div
                v-for="(group, gIdx) in layoutGroups"
                :key="group.id"
                :class="gIdx > 0 ? 'mt-1.5 border-t border-[var(--vg-border-hairline)] pt-1.5' : ''"
              >
                <div class="px-2 pb-1 text-[10px] font-semibold tracking-wide text-[var(--vg-ink-muted)]">
                  {{ group.heading }}
                </div>
                <div class="space-y-0.5">
                  <button
                    v-for="lm in group.items"
                    :key="lm.id"
                    type="button"
                    role="option"
                    :data-testid="`layout-picker-option-${lm.id}`"
                    :aria-selected="store.graphLayoutMode === lm.id"
                    class="flex w-full items-center gap-2.5 rounded-[7px] px-2 py-1.5 text-left transition-colors cursor-pointer"
                    :class="
                      store.graphLayoutMode === lm.id
                        ? 'bg-[var(--vg-accent-soft)] text-[var(--vg-ink-primary)]'
                        : 'text-[var(--vg-ink-secondary)] hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)]'
                    "
                    @click="selectLayoutMode(lm.id)"
                  >
                    <span
                      class="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] border"
                      :class="
                        store.graphLayoutMode === lm.id
                          ? 'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)] text-[var(--vg-accent)]'
                          : 'border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] text-[var(--vg-ink-secondary)]'
                      "
                      aria-hidden="true"
                    >
                      <component :is="layoutIcons[lm.id]" class="h-3.5 w-3.5" />
                    </span>

                    <span class="min-w-0 flex-1">
                      <span class="block truncate text-[12px] font-semibold leading-tight text-[var(--vg-ink-primary)]">
                        {{ lm.label }}
                      </span>
                      <span class="block truncate text-[10.5px] leading-snug text-[var(--vg-ink-muted)]">
                        {{ lm.subtitle }}
                      </span>
                    </span>

                    <Check
                      v-if="store.graphLayoutMode === lm.id"
                      class="h-3.5 w-3.5 shrink-0 text-[var(--vg-accent)]"
                      aria-hidden="true"
                    />
                  </button>
                </div>
              </div>
            </div>
          </Transition>
        </Teleport>
      </div>

      <!-- Display Settings Popover Trigger -->
      <div class="pointer-events-auto relative shrink-0">
        <button
          type="button"
          data-testid="graph-settings-toggle"
          :aria-expanded="showSettings"
          aria-label="Canvas display settings"
          class="vg-glass flex h-9 items-center gap-1.5 rounded-[10px] px-3 text-[12px] font-medium cursor-pointer"
          :class="
            showSettings
              ? 'border-[var(--vg-accent-border)] text-[var(--vg-ink-primary)]'
              : 'text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)]'
          "
          @click="toggleSettings"
        >
          <SlidersHorizontal class="h-3.5 w-3.5" />
          <span class="hidden xl:inline">Display</span>
        </button>

        <Transition name="vg-panel">
          <CanvasSettingsPopover
            v-if="showSettings"
            :available-kinds="availableKinds"
            @close="showSettings = false"
            @recompute="emit('recompute')"
            @fit="emit('fit')"
          />
        </Transition>
      </div>
    </div>

    <!-- Conditional Active Overlay Pill (Flow / Blast Radius / Cluster / Ego) -->
    <Transition name="vg-panel">
      <div
        v-if="activeBanner"
        data-testid="active-focus-pill"
        class="vg-glass pointer-events-auto flex w-fit max-w-full items-center gap-2 rounded-[8px] px-2.5 py-1 text-[11.5px]"
      >
        <Flame v-if="activeBanner.kind === 'impact'" class="h-3.5 w-3.5 shrink-0 text-[var(--vg-danger)]" />
        <GitBranch v-else-if="activeBanner.kind === 'flow'" class="h-3.5 w-3.5 shrink-0 text-[var(--vg-accent)]" />
        <Compass v-else class="h-3.5 w-3.5 shrink-0 text-[var(--vg-accent)]" />

        <span class="max-w-[220px] truncate font-semibold text-[var(--vg-ink-primary)]">
          {{ activeBanner.title }}
        </span>
        <span
          v-if="activeBanner.detail"
          class="font-mono text-[10.5px] text-[var(--vg-ink-muted)] tabular-nums"
        >
          {{ activeBanner.detail }}
        </span>

        <div v-if="activeBanner.canStep" class="flex items-center gap-0.5">
          <button
            type="button"
            class="flex h-5 w-5 items-center justify-center rounded-[4px] text-[var(--vg-ink-secondary)] hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
            title="Previous step"
            aria-label="Previous step"
            @click="store.stepFlow(-1)"
          >
            <ChevronLeft class="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            class="flex h-5 w-5 items-center justify-center rounded-[4px] text-[var(--vg-ink-secondary)] hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
            title="Next step"
            aria-label="Next step"
            @click="store.stepFlow(1)"
          >
            <ChevronRight class="h-3.5 w-3.5" />
          </button>
        </div>

        <button
          type="button"
          data-testid="exit-focus-button"
          class="flex items-center gap-1 rounded-[5px] border border-[var(--vg-border-default)] bg-[var(--vg-surface-2)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--vg-ink-primary)] hover:border-[var(--vg-accent-border)] cursor-pointer"
          @click="store.clearAllFocus()"
        >
          <span>Exit</span>
          <X class="h-3 w-3" />
        </button>
      </div>
    </Transition>
  </div>
</template>
