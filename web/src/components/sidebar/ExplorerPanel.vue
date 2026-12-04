<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Search, X } from 'lucide-vue-next'
import ExplorerTreeNode from '@/components/sidebar/ExplorerTreeNode.vue'
import LegendSection from '@/components/sidebar/LegendSection.vue'
import {
  buildFileTreeFromNodes,
  collectFolderPaths,
  countTreeFiles,
  filterFileTree,
  type FileTreeNode,
} from '@/lib/fileTree'
import { useStudioStore } from '@/stores/studioStore'

const store = useStudioStore()
const query = ref('')
const expanded = ref<Set<string>>(new Set())

const fullTree = computed(() =>
  buildFileTreeFromNodes(
    store.snapshot.nodes,
    store.explorerData?.files ?? null,
    false,
    store.snapshot.repo_id,
  ),
)

const allFolders = computed(() => collectFolderPaths(fullTree.value))
const filtered = computed(() => filterFileTree(fullTree.value, query.value))
const tree = computed(() => filtered.value.tree)
const visibleFileCount = computed(() => countTreeFiles(tree.value))
const hasFiles = computed(() => fullTree.value.length > 0)

watch(
  allFolders,
  (paths) => {
    // Auto-expand folders for small/medium repos; expand root + top 2 levels on huge 10k+ repos
    if (paths.length <= 160) {
      expanded.value = new Set(paths)
    } else {
      expanded.value = new Set(
        paths.filter((p) => p.startsWith('__root__/') || p.split('/').length <= 2),
      )
    }
  },
  { immediate: true },
)

watch(
  () => filtered.value.expand,
  (toExpand) => {
    if (toExpand.size === 0) return
    const next = new Set(expanded.value)
    for (const p of toExpand) next.add(p)
    expanded.value = next
  },
)

function toggleFolder(path: string) {
  const next = new Set(expanded.value)
  if (next.has(path)) next.delete(path)
  else next.add(path)
  expanded.value = next
}

function expandAll() {
  expanded.value = new Set(allFolders.value)
}

function collapseAll() {
  expanded.value = new Set()
}

function onSelectFile(fileNode: FileTreeNode) {
  if (fileNode.primaryNodeId) {
    const exists = store.snapshot.nodes.some((n) => n.id === fileNode.primaryNodeId)
    if (exists) {
      void store.selectNode(fileNode.primaryNodeId, false, { panToNode: true })
      return
    }
  }
  const norm = fileNode.fullPath
  const match = store.snapshot.nodes.find(
    (n) => n.file_path.replace(/\\/g, '/').replace(/^\/+/, '') === norm,
  )
  if (match) {
    void store.selectNode(match.id, false, { panToNode: true })
  }
}
</script>

<template>
  <section class="flex min-h-0 flex-1 flex-col px-3 pb-2.5 pt-3" aria-label="File explorer">
    <header class="flex items-center justify-between gap-2">
      <h2 class="m-0 text-[13px] font-semibold tracking-[-0.01em] text-[var(--vg-ink-primary)]">
        Explorer
      </h2>
      <div class="flex items-center gap-1">
        <button
          type="button"
          :disabled="!hasFiles"
          class="vg-btn-ghost h-6 rounded-[5px] px-2 text-[11px] font-medium disabled:opacity-40 cursor-pointer"
          @click="expandAll"
        >
          Expand
        </button>
        <button
          type="button"
          :disabled="!hasFiles"
          class="vg-btn-ghost h-6 rounded-[5px] px-2 text-[11px] font-medium disabled:opacity-40 cursor-pointer"
          @click="collapseAll"
        >
          Collapse
        </button>
      </div>
    </header>

    <div class="relative mt-2.5" role="search">
      <Search class="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--vg-ink-muted)]" />
      <input
        v-model="query"
        data-testid="explorer-search-input"
        type="text"
        placeholder="Search files..."
        aria-label="Search files"
        autocomplete="off"
        spellcheck="false"
        class="vg-input h-8 w-full rounded-[6px] pl-8 pr-7 text-[12px]"
      />
      <button
        v-if="query"
        type="button"
        class="absolute right-2 top-2 text-[var(--vg-ink-muted)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
        aria-label="Clear file search"
        @click="query = ''"
      >
        <X class="h-3.5 w-3.5" />
      </button>
    </div>

    <div class="studio-scroll mt-2 min-h-0 flex-1 overflow-y-auto pr-0.5">
      <ul v-if="tree.length > 0" role="tree" aria-label="Source files" class="m-0 list-none space-y-0.5 p-0">
        <ExplorerTreeNode
          v-for="node in tree"
          :key="node.path"
          :node="node"
          :depth="0"
          :expanded="expanded"
          :selected-node-id="store.selectedNodeId"
          :selected-file-path="store.selectedNode?.file_path ?? null"
          @toggle="toggleFolder"
          @select-file="onSelectFile"
        />
      </ul>
      <p v-else-if="!hasFiles" class="py-6 text-center text-[12px] text-[var(--vg-ink-muted)]">
        No source files in this graph.
      </p>
      <p v-else class="py-6 text-center text-[12px] text-[var(--vg-ink-muted)]">
        No files match "{{ query }}".
      </p>
    </div>

    <LegendSection v-if="store.nodeTypeStats.length > 0" class="mt-2" />

    <footer
      v-if="visibleFileCount > 0 || store.snapshot.nodes.length > 0"
      class="mt-2 flex shrink-0 items-center justify-between border-t border-[var(--vg-border-hairline)] pt-2 font-mono text-[11px] text-[var(--vg-ink-muted)] tabular-nums"
    >
      <span v-if="visibleFileCount > 0">
        {{ visibleFileCount.toLocaleString() }} {{ visibleFileCount === 1 ? 'file' : 'files' }}
      </span>
      <span v-if="store.snapshot.nodes.length > 0">
        {{ store.snapshot.nodes.length.toLocaleString() }} {{ store.snapshot.nodes.length === 1 ? 'symbol' : 'symbols' }}
      </span>
    </footer>
  </section>
</template>
