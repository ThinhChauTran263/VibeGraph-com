<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue'
import TopNavBar from '@/components/TopNavBar.vue'
import GraphWorkspace from '@/components/graph/GraphWorkspace.vue'
import CodeViewerModal from '@/components/inspector/CodeViewerModal.vue'
import { useStudioStore } from '@/stores/studioStore'

const DashboardView = defineAsyncComponent(
  () => import('@/components/views/DashboardView.vue'),
)
const DiagramsView = defineAsyncComponent(
  () => import('@/components/views/DiagramsView.vue'),
)

const store = useStudioStore()
const isCompactViewport = ref(false)
let compactMediaQuery: MediaQueryList | null = null

const themeLabel = computed(() =>
  store.theme === 'dark' ? 'Obsidian Dark' : 'Precision Light',
)

const showTopBar = computed(
  () => !store.embedMode || store.embedChrome === 'minimal',
)

function syncCompactViewport(matches: boolean) {
  const becameCompact = matches && !isCompactViewport.value
  isCompactViewport.value = matches
  if (becameCompact) {
    store.leftRailOpen = false
    store.rightDockOpen = false
  }
}

function handleCompactMediaChange(e: MediaQueryListEvent) {
  syncCompactViewport(e.matches)
}

function handleWindowResize() {
  if (typeof window === 'undefined' || window.innerWidth <= 0) return
  syncCompactViewport(window.innerWidth < 1024)
}

watch(
  () => store.leftRailOpen,
  (open) => {
    if (open && isCompactViewport.value && store.rightDockOpen) {
      store.rightDockOpen = false
    }
  },
)

watch(
  () => store.rightDockOpen,
  (open) => {
    if (open && isCompactViewport.value && store.leftRailOpen) {
      store.leftRailOpen = false
    }
  },
)

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName.toLowerCase()
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true
  return target.isContentEditable
}

function handleAppKeydown(e: KeyboardEvent) {
  if (e.ctrlKey || e.metaKey || e.altKey) return
  if (store.sourceViewerNode || store.showIndexModal || store.showServerModal) return
  if (isTypingTarget(e.target)) return
  if (e.key.toLowerCase() === 't') {
    e.preventDefault()
    store.toggleTheme()
  }
}

onMounted(() => {
  store.initEmbedBridge()
  if (typeof window !== 'undefined') {
    if (typeof window.matchMedia === 'function') {
      compactMediaQuery = window.matchMedia('(max-width: 1023px)')
      compactMediaQuery.addEventListener?.('change', handleCompactMediaChange)
    }
    window.addEventListener('resize', handleWindowResize)
    if (window.innerWidth > 0 && window.innerWidth < 1024) {
      isCompactViewport.value = true
      store.leftRailOpen = false
      store.rightDockOpen = false
    }
  }
  window.addEventListener('keydown', handleAppKeydown)
  void store.bootstrap()
})

onUnmounted(() => {
  store.disposeEmbedBridge()
  compactMediaQuery?.removeEventListener?.('change', handleCompactMediaChange)
  window.removeEventListener('resize', handleWindowResize)
  window.removeEventListener('keydown', handleAppKeydown)
})
</script>

<template>
  <div
    class="flex h-[100dvh] w-screen flex-col overflow-hidden bg-[var(--vg-bg-canvas)] text-[var(--vg-ink-primary)]"
    :data-theme="store.theme"
    :data-embed="store.embedMode ? '1' : undefined"
  >
    <TopNavBar v-if="showTopBar" />

    <DashboardView v-if="store.activeView === 'dashboard'" />
    <GraphWorkspace v-else-if="store.activeView === 'graph'" />
    <DiagramsView v-else />

    <CodeViewerModal />

    <footer
      v-if="!store.embedMode"
      data-testid="studio-status-footer"
      class="flex h-6 shrink-0 items-center justify-between gap-3 border-t border-[var(--vg-border-hairline)] bg-[var(--vg-bg-chrome)] px-3 font-mono text-[10.5px] text-[var(--vg-ink-muted)]"
    >
      <div class="flex min-w-0 flex-1 items-center gap-2 truncate">
        <span class="shrink-0 font-semibold text-[var(--vg-ink-primary)]">VibeGraph</span>
        <span class="shrink-0 text-[var(--vg-ink-disabled)]">/</span>
        <span class="truncate text-[var(--vg-ink-secondary)]">{{ store.statusBanner }}</span>
      </div>
      <div class="hidden md:flex shrink-0 items-center gap-3 tabular-nums">
        <span v-if="store.snapshot.nodes.length > 0">
          {{ store.filteredNodes.length.toLocaleString() }}/{{ store.snapshot.nodes.length.toLocaleString() }}
          nodes
        </span>
        <span v-if="store.filteredEdges.length > 0">{{ store.filteredEdges.length.toLocaleString() }} edges</span>
        <span v-if="store.snapshot.clusters.length > 0" class="hidden lg:inline">
          {{ store.snapshot.clusters.length.toLocaleString() }} clusters
        </span>
        <span v-if="store.unifiedFlows.length > 0" class="hidden lg:inline">
          {{ store.unifiedFlows.length.toLocaleString() }} flows
        </span>
        <span class="text-[var(--vg-ink-secondary)]">{{ themeLabel }}</span>
      </div>
    </footer>
  </div>
</template>
