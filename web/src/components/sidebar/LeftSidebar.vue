<script setup lang="ts">
import { onUnmounted, ref } from 'vue'
import { PanelLeftClose } from 'lucide-vue-next'
import ExplorerPanel from '@/components/sidebar/ExplorerPanel.vue'
import FiltersPanel from '@/components/sidebar/FiltersPanel.vue'
import FlowsPanel from '@/components/sidebar/FlowsPanel.vue'
import { useStudioStore } from '@/stores/studioStore'
import type { SidebarTab } from '@/types/vibegraph'

const store = useStudioStore()
const isResizing = ref(false)
const sidebarEl = ref<HTMLElement | null>(null)
let resizeRafId: number | null = null
let pendingSidebarWidth: number | null = null

const tabs: Array<{ id: SidebarTab; label: string }> = [
  { id: 'explorer', label: 'Explorer' },
  { id: 'filters', label: 'Filters' },
  { id: 'flows', label: 'Flows' },
]

function flushPendingSidebarWidth() {
  resizeRafId = null
  if (pendingSidebarWidth !== null) {
    store.setSidebarWidth(pendingSidebarWidth, false)
    pendingSidebarWidth = null
  }
}

function onResizeStart(e: PointerEvent) {
  isResizing.value = true
  ;(e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId)
  window.addEventListener('pointermove', onResizeMove)
  window.addEventListener('pointerup', onResizeEnd)
  e.preventDefault()
}

function onResizeMove(e: PointerEvent) {
  if (!isResizing.value || !sidebarEl.value) return
  const left = sidebarEl.value.getBoundingClientRect().left
  pendingSidebarWidth = e.clientX - left
  if (typeof requestAnimationFrame === 'function') {
    if (resizeRafId === null) {
      resizeRafId = requestAnimationFrame(flushPendingSidebarWidth)
    }
  } else {
    flushPendingSidebarWidth()
  }
}

function onResizeEnd() {
  if (resizeRafId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(resizeRafId)
    resizeRafId = null
  }
  if (pendingSidebarWidth !== null) {
    store.setSidebarWidth(pendingSidebarWidth, true)
    pendingSidebarWidth = null
  } else {
    store.setSidebarWidth(store.sidebarWidth, true)
  }
  isResizing.value = false
  window.removeEventListener('pointermove', onResizeMove)
  window.removeEventListener('pointerup', onResizeEnd)
}

onUnmounted(() => {
  if (resizeRafId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(resizeRafId)
    resizeRafId = null
  }
  window.removeEventListener('pointermove', onResizeMove)
  window.removeEventListener('pointerup', onResizeEnd)
})
</script>

<template>
  <aside
    ref="sidebarEl"
    data-testid="left-sidebar"
    aria-label="Graph explorer sidebar"
    class="relative flex h-full shrink-0 flex-col border-r border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] select-none"
    :style="{ width: `${store.sidebarWidth}px` }"
  >
    <!-- 3-Tab Header (Explorer | Filters | Flows) + Collapse Toggle -->
    <div
      class="flex items-center gap-1.5 border-b border-[var(--vg-border-hairline)] bg-[var(--vg-bg-chrome)] px-2.5 py-2"
    >
      <div
        role="tablist"
        aria-label="Sidebar panels"
        class="grid min-w-0 flex-1 grid-cols-3 gap-0.5 rounded-[7px] border border-[var(--vg-border-hairline)] bg-[var(--vg-bg-canvas)] p-[2px]"
      >
        <button
          v-for="tab in tabs"
          :key="tab.id"
          type="button"
          role="tab"
          :data-testid="`sidebar-tab-${tab.id}`"
          :aria-selected="store.activeSidebarTab === tab.id"
          class="flex h-7 items-center justify-center rounded-[5px] border text-[12px] font-medium cursor-pointer"
          :class="
            store.activeSidebarTab === tab.id
              ? 'border-[var(--vg-border-default)] bg-[var(--vg-surface-2)] text-[var(--vg-ink-primary)]'
              : 'border-transparent text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)]'
          "
          @click="store.activeSidebarTab = tab.id"
        >
          {{ tab.label }}
        </button>
      </div>

      <button
        type="button"
        data-testid="sidebar-collapse-btn"
        class="vg-btn-ghost flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] cursor-pointer"
        title="Collapse sidebar ([)"
        aria-label="Collapse sidebar"
        @click="store.toggleLeftRail()"
      >
        <PanelLeftClose class="h-3.5 w-3.5" />
      </button>
    </div>

    <!-- Active Panel Body -->
    <ExplorerPanel v-if="store.activeSidebarTab === 'explorer'" />
    <FiltersPanel v-else-if="store.activeSidebarTab === 'filters'" />
    <FlowsPanel v-else />

    <!-- Drag Resize Handle (Desktop) -->
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      class="hidden lg:block absolute inset-y-0 -right-[2px] z-20 w-[5px] cursor-col-resize"
      :class="isResizing ? 'bg-[var(--vg-accent)]/60' : 'hover:bg-[var(--vg-accent)]/35'"
      @pointerdown="onResizeStart"
    />
  </aside>
</template>
