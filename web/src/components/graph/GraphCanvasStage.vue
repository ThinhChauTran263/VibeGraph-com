<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useGraphEngine } from '@/lib/graph/useGraphEngine'
import type { CameraState, GraphVisualState } from '@/lib/graph/types'
import { useStudioStore } from '@/stores/studioStore'
import { GRAPH_LAYOUT_MODES } from '@/types/vibegraph'

const props = defineProps<{
  inspectorOpen: boolean
}>()

const emit = defineEmits<{
  viewportChange: [payload: { zoomPercent: number; visibleNodes: number; visibleEdges: number }]
  layoutStateChange: [payload: { running: boolean; algorithm: string; elapsedMs?: number }]
}>()

const store = useStudioStore()
const stageRef = ref<HTMLDivElement | null>(null)
const zoomPercent = ref(100)
const stageRevealed = ref(false)

function buildHiddenNodeIds(): Set<string> | undefined {
  const hasSecondaryFilter =
    store.languageFilter !== 'all' ||
    store.kindFilter !== 'all' ||
    store.graphFilterText.trim().length > 0 ||
    store.graphScope === 'local'
  if (!hasSecondaryFilter) return undefined

  const allowed = store.filteredNodeIds
  const hidden = new Set<string>()
  const cap =
    store.viewportMaxNodes > 0 ? store.viewportMaxNodes : store.snapshot.nodes.length
  const total = Math.min(cap, store.snapshot.nodes.length)
  for (let i = 0; i < total; i += 1) {
    const id = store.snapshot.nodes[i]!.id
    if (!allowed.has(id)) hidden.add(id)
  }
  return hidden
}

function buildFlowVisualMaps(): {
  flowStepByNodeId: Map<string, number> | undefined
  flowEdgeKeys: Set<string> | undefined
} {
  const flow = store.activeFlowItem
  if (!flow || flow.steps.length === 0) {
    return { flowStepByNodeId: undefined, flowEdgeKeys: undefined }
  }
  const stepMap = new Map<string, number>()
  for (let i = 0; i < flow.steps.length; i += 1) {
    const step = flow.steps[i]!
    if (!stepMap.has(step.nodeId)) {
      stepMap.set(step.nodeId, i + 1)
    }
  }
  const edgeKeys = new Set<string>()
  for (const key of flow.edgeIds) edgeKeys.add(key)
  for (let i = 0; i < flow.steps.length - 1; i += 1) {
    const a = flow.steps[i]!.nodeId
    const b = flow.steps[i + 1]!.nodeId
    edgeKeys.add(`${a}->${b}`)
  }
  return { flowStepByNodeId: stepMap, flowEdgeKeys: edgeKeys }
}

function buildImpactDepthMap(): Map<string, number> | undefined {
  if (store.highlightedImpactMap.size === 0) return undefined
  const out = new Map<string, number>()
  for (const [id, meta] of store.highlightedImpactMap.entries()) {
    out.set(id, meta.depth)
  }
  return out
}

function collectVisualState(): GraphVisualState {
  const { flowStepByNodeId, flowEdgeKeys } = buildFlowVisualMaps()
  return {
    theme: store.theme,
    colorMode: store.colorMode,
    selectedNodeId: store.selectedNodeId,
    hoveredNodeId: store.hoveredNodeId,
    hoveredRelation: store.hoveredRelation,
    pinnedRelation: store.pinnedRelation,
    hideIsolatedNodes: store.hideIsolatedNodes,
    hiddenNodeKinds: store.hiddenNodeTypes,
    hiddenEdgeKinds: store.hiddenEdgeTypes,
    hiddenNodeIds: buildHiddenNodeIds(),
    activeClusterId: store.activeClusterId,
    flowStepByNodeId,
    flowEdgeKeys,
    impactDepthByNodeId: buildImpactDepthMap(),
    showEdgeLabels: store.showEdgeLabels,
    showNodeKindOnEdges: store.showNodeKindOnEdges,
    showCurvedEdges: store.showCurvedEdges,
    showArrows: store.showArrows,
    showClusterHulls: store.showClusterHulls,
    alwaysShowNodeLabels: store.alwaysShowLabels,
    flowPulseEnabled: store.flowPulseEnabled,
    nodeSizeScale: store.nodeSizeScale,
  }
}

function syncViewportTelemetry(cam?: CameraState) {
  const z = cam?.zoom ?? engine.getCamera().zoom
  const pct = Math.max(1, Math.round(z * 100))
  zoomPercent.value = pct
  const m = engine.metrics.value
  emit('viewportChange', {
    zoomPercent: pct,
    visibleNodes: m.visibleNodes || store.filteredNodes.length,
    visibleEdges: m.visibleEdges || store.filteredEdges.length,
  })
}

const engine = useGraphEngine(stageRef, {
  onNodeClick(nodeId) {
    void store.selectNode(nodeId, false, { panToNode: false, openDock: true })
  },
  onNodeDoubleClick(nodeId) {
    const matched = store.snapshot.nodes.find((n) => n.id === nodeId)
    if (!matched) return
    void store.selectNode(nodeId, false, { panToNode: false, openDock: true })
    if (matched.file_path) {
      store.openSourceViewer({
        id: matched.id,
        name: matched.name,
        file_path: matched.file_path,
        start_line: matched.start_line || 1,
        end_line: matched.end_line || matched.start_line || 1,
        language: matched.language,
      })
    }
  },
  onStageClick() {
    if (store.selectedNodeId) {
      store.clearSelection()
    } else if (store.activeFlowId) {
      store.clearFlow()
    }
  },
  onNodeHover(nodeId) {
    store.hoveredNodeId = engine.layoutRunning.value ? null : nodeId
  },
  onCameraChange(cam) {
    syncViewportTelemetry(cam)
  },
  onHighlightedKindsChange(kinds) {
    store.highlightedNodeKinds = kinds
  },
  onLayoutStateChange(state) {
    store.physicsSleeping = !state.running
    emit('layoutStateChange', {
      running: state.running,
      algorithm: state.algorithm,
      elapsedMs: state.elapsedMs,
    })
    if (!state.running) {
      stageRevealed.value = true
      syncViewportTelemetry()
    }
  },
  onLayoutSettled() {
    stageRevealed.value = true
    syncViewportTelemetry()
  },
  getSafeInsets() {
    const isDesktop = typeof window === 'undefined' || window.innerWidth >= 1024
    return {
      top: 68,
      bottom: 56,
      left: 24,
      right: props.inspectorOpen && isDesktop ? 364 : 24,
    }
  },
})

const graphSignature = computed(() => {
  const snap = store.snapshot
  return `${snap.repo_id}:${snap.nodes.length}:${snap.edges.length}:${snap.clusters.length}:${store.viewportMaxNodes}`
})

const activeLayoutLabel = computed(
  () => GRAPH_LAYOUT_MODES.find((m) => m.id === store.graphLayoutMode)?.label ?? 'Yifan Hu (sfdp)',
)

function uploadGraphSnapshot() {
  const snap = store.snapshot
  const cap = store.viewportMaxNodes > 0 ? store.viewportMaxNodes : snap.nodes.length
  const nodes = snap.nodes.length > cap ? snap.nodes.slice(0, cap) : snap.nodes
  let edges = snap.edges
  if (snap.nodes.length > cap) {
    const idSet = new Set(nodes.map((n) => n.id))
    edges = snap.edges.filter((e) => idSet.has(e.source_id) && idSet.has(e.target_id))
  }
  stageRevealed.value = nodes.length === 0
  engine.setVisualState(collectVisualState())
  engine.setGraph(nodes, edges, snap.clusters, {
    preserveCamera: false,
    useCache: true,
    layoutMode: store.graphLayoutMode,
  })
  if (!engine.layoutRunning.value) {
    stageRevealed.value = true
  }
  syncViewportTelemetry()
}

onMounted(() => {
  uploadGraphSnapshot()
})

watch(graphSignature, () => {
  uploadGraphSnapshot()
})

watch(
  () => store.graphLayoutMode,
  (mode) => {
    store.hoveredNodeId = null
    store.hoveredRelation = null
    engine.setVisualState({ hoveredNodeId: null, hoveredRelation: null })
    engine.setLayoutMode(mode)
  },
)

watch(
  () => [
    store.theme,
    store.colorMode,
    store.selectedNodeId,
    store.hoveredNodeId,
    store.hoveredRelation,
    store.pinnedRelation,
    store.hideIsolatedNodes,
    store.hiddenNodeTypes,
    store.hiddenEdgeTypes,
    store.languageFilter,
    store.kindFilter,
    store.graphFilterText,
    store.graphScope,
    store.localGraphHops,
    store.activeClusterId,
    store.activeFlowId,
    store.activeFlowStepIndex,
    store.impactReport,
    store.showEdgeLabels,
    store.showNodeKindOnEdges,
    store.showCurvedEdges,
    store.showArrows,
    store.showClusterHulls,
    store.alwaysShowLabels,
    store.flowPulseEnabled,
    store.nodeSizeScale,
  ],
  () => {
    engine.setVisualState(collectVisualState())
    syncViewportTelemetry()
  },
  { deep: false },
)

watch(
  () => store.focusTriggerSeq,
  () => {
    if (store.selectedNodeId) {
      engine.focusNode(store.selectedNodeId, 280)
    }
  },
)

watch(
  () => store.relayoutTriggerSeq,
  () => {
    engine.recomputeLayout()
  },
)

watch(
  () => store.activeFlowId,
  () => {
    const flow = store.activeFlowItem
    if (flow && flow.steps.length > 0) {
      engine.focusNodes(
        flow.steps.map((s) => s.nodeId),
        280,
      )
    }
  },
)

watch(
  () => !store.embedVisible,
  (paused) => {
    engine.setPaused(paused)
  },
  { immediate: true },
)

watch(
  () => store.impactReport,
  (rep) => {
    if (!rep || store.highlightedImpactMap.size === 0) return
    engine.focusNodes(Array.from(store.highlightedImpactMap.keys()), 280)
  },
)

function zoomIn() {
  engine.zoomBy(1.28, 180)
}

function zoomOut() {
  engine.zoomBy(1 / 1.28, 180)
}

function fitView() {
  engine.zoomToFit(240)
}

function relayout() {
  engine.recomputeLayout()
}

function focusNode(nodeId: string) {
  engine.focusNode(nodeId, 280)
}

defineExpose({
  zoomIn,
  zoomOut,
  fitView,
  relayout,
  focusNode,
  engine,
})
</script>

<template>
  <div
    data-testid="graph-canvas-stage"
    class="relative h-full w-full overflow-hidden bg-[var(--vg-bg-canvas)] select-none"
    style="touch-action: none"
  >
    <!-- WebGL2 + HiDPI Label Host (hidden until initial layout settles -> zero (0,0) dot flash) -->
    <div
      ref="stageRef"
      class="absolute inset-0 h-full w-full transition-opacity duration-200 ease-out"
      :class="stageRevealed ? 'opacity-100' : 'opacity-0'"
    />

    <!-- Empty Graph State -->
    <div
      v-if="store.snapshot.nodes.length === 0 && !store.isLoadingGraph"
      class="pointer-events-auto absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 px-6 text-center"
    >
      <p class="m-0 text-[14px] font-semibold text-[var(--vg-ink-primary)]">
        No symbols indexed yet
      </p>
      <p class="m-0 max-w-sm text-[12.5px] text-[var(--vg-ink-muted)]">
        Index a local repository from the top bar to render its dependency graph, call chains, and blast radius.
      </p>
      <button
        type="button"
        class="vg-btn-primary mt-2 h-8 rounded-[7px] px-3.5 text-[12px] font-medium cursor-pointer"
        @click="store.showIndexModal = true"
      >
        Index repository
      </button>
    </div>

    <!-- Filtered-out State -->
    <div
      v-else-if="store.filteredNodes.length === 0 && !store.isLoadingGraph"
      class="pointer-events-auto absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 px-6 text-center"
    >
      <p class="m-0 text-[13.5px] font-semibold text-[var(--vg-ink-primary)]">
        All nodes are filtered out
      </p>
      <button
        type="button"
        class="vg-btn-ghost mt-1 h-8 rounded-[7px] border border-[var(--vg-border-default)] px-3 text-[12px] font-medium cursor-pointer"
        @click="store.resetFilters()"
      >
        Reset filters
      </button>
    </div>

    <!-- Refined Obsidian Layout / Loading Indicator -->
    <Transition name="vg-fade">
      <div
        v-if="!stageRevealed || engine.layoutRunning.value || store.isLoadingGraph"
        class="vg-glass pointer-events-none absolute z-20 flex items-center gap-2.5 rounded-full px-3.5 py-1.5 text-[12px] font-medium text-[var(--vg-ink-secondary)] tabular-nums"
        :class="
          !stageRevealed
            ? 'top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2'
            : 'top-16 left-1/2 -translate-x-1/2'
        "
      >
        <span class="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--vg-accent)]" />
        <span v-if="store.isLoadingGraph">Loading graph...</span>
        <span v-else>
          Arranging {{ activeLayoutLabel }} · {{ store.snapshot.nodes.length.toLocaleString() }} symbols<template v-if="store.snapshot.edges.length > 0"> · {{ store.snapshot.edges.length.toLocaleString() }} edges</template>...
        </span>
      </div>
    </Transition>
  </div>
</template>
