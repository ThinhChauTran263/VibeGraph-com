<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import ControlsHint from '@/components/graph/ControlsHint.vue'
import GraphCanvasStage from '@/components/graph/GraphCanvasStage.vue'
import GraphFloatingToolbar from '@/components/graph/GraphFloatingToolbar.vue'
import ViewportControls from '@/components/graph/ViewportControls.vue'
import RightInspectorStack from '@/components/inspector/RightInspectorStack.vue'
import LeftSidebar from '@/components/sidebar/LeftSidebar.vue'
import { useStudioStore } from '@/stores/studioStore'

const store = useStudioStore()
const stageRef = ref<InstanceType<typeof GraphCanvasStage> | null>(null)

const zoomPercent = ref(100)
const visibleNodes = ref(0)
const visibleEdges = ref(0)
const layoutRunning = ref(false)

const inspectorOpen = computed(
  () => store.rightDockOpen && (Boolean(store.activeFlowItem) || Boolean(store.selectedNode)),
)

const displayVisibleNodes = computed(() =>
  visibleNodes.value > 0 ? visibleNodes.value : store.filteredNodes.length,
)

const displayVisibleEdges = computed(() =>
  visibleEdges.value > 0 ? visibleEdges.value : store.filteredEdges.length,
)

function onViewportChange(payload: {
  zoomPercent: number
  visibleNodes: number
  visibleEdges: number
}) {
  zoomPercent.value = payload.zoomPercent
  visibleNodes.value = payload.visibleNodes
  visibleEdges.value = payload.visibleEdges
}

function onLayoutStateChange(payload: { running: boolean }) {
  layoutRunning.value = payload.running
}

function handleZoomIn() {
  stageRef.value?.zoomIn()
}

function handleZoomOut() {
  stageRef.value?.zoomOut()
}

function handleFit() {
  stageRef.value?.fitView()
}

function handleRelayout() {
  stageRef.value?.relayout()
}

function isEditableElement(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false
  const tag = el.tagName.toLowerCase()
  return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable
}

function onKeyDown(e: KeyboardEvent) {
  if (e.defaultPrevented) return
  if (store.sourceViewerNode || store.showIndexModal || store.showServerModal) return
  if (isEditableElement(e.target)) return
  if (e.metaKey || e.ctrlKey || e.altKey) return

  if (e.key === '[') {
    e.preventDefault()
    store.toggleLeftRail()
  } else if (e.key === ']') {
    e.preventDefault()
    store.toggleRightDock()
  } else if (e.key === 'f' || e.key === 'F' || e.key === '0') {
    e.preventDefault()
    handleFit()
  } else if (e.key === 'l' || e.key === 'L') {
    e.preventDefault()
    store.cycleGraphLayoutMode()
  } else if (e.key === '+' || e.key === '=') {
    e.preventDefault()
    handleZoomIn()
  } else if (e.key === '-' || e.key === '_') {
    e.preventDefault()
    handleZoomOut()
  } else if (e.key === 'ArrowLeft' && store.activeFlowItem) {
    e.preventDefault()
    store.stepFlow(-1)
  } else if (e.key === 'ArrowRight' && store.activeFlowItem) {
    e.preventDefault()
    store.stepFlow(1)
  } else if ((e.key === 'o' || e.key === 'O') && store.selectedNode?.file_path) {
    e.preventDefault()
    const node = store.selectedNode
    store.openSourceViewer({
      id: node.id,
      name: node.name,
      file_path: node.file_path,
      start_line: node.start_line || 1,
      end_line: node.end_line || node.start_line || 1,
      language: node.language,
    })
  } else if (e.key === 'Escape') {
    if (store.selectedNodeId) {
      e.preventDefault()
      store.clearSelection()
    } else if (store.activeFlowId) {
      e.preventDefault()
      store.clearFlow()
    } else if (store.impactReport) {
      e.preventDefault()
      store.clearImpactOverlay()
    }
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeyDown)
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKeyDown)
})
</script>

<template>
  <div
    data-testid="graph-workspace"
    class="relative flex min-h-0 flex-1 overflow-hidden bg-[var(--vg-bg-canvas)]"
  >
    <!-- Mobile Drawer Scrim for Left Sidebar -->
    <Transition name="vg-fade">
      <div
        v-if="store.leftRailOpen"
        class="fixed inset-0 z-30 bg-[#05070B]/55 backdrop-blur-[2px] lg:hidden"
        @click="store.toggleLeftRail()"
      />
    </Transition>

    <!-- Left Docked Sidebar (Desktop inline, Mobile drawer) -->
    <div
      v-show="store.leftRailOpen"
      class="fixed inset-y-12 left-0 z-40 flex h-[calc(100%-3rem)] lg:static lg:z-20 lg:h-full"
    >
      <LeftSidebar />
    </div>

    <!-- Full-Bleed Canvas Stage + Floating HUDs -->
    <main class="relative min-w-0 flex-1 overflow-hidden">
      <GraphCanvasStage
        ref="stageRef"
        :inspector-open="inspectorOpen"
        @viewport-change="onViewportChange"
        @layout-state-change="onLayoutStateChange"
      />

      <GraphFloatingToolbar
        :inspector-open="inspectorOpen"
        @fit="handleFit"
        @recompute="handleRelayout"
      />

      <ControlsHint />

      <ViewportControls
        :zoom-percent="zoomPercent"
        :visible-nodes="displayVisibleNodes"
        :visible-edges="displayVisibleEdges"
        :layout-running="layoutRunning"
        :inspector-open="inspectorOpen"
        @zoom-in="handleZoomIn"
        @zoom-out="handleZoomOut"
        @fit="handleFit"
        @relayout="handleRelayout"
      />

      <RightInspectorStack />
    </main>
  </div>
</template>
