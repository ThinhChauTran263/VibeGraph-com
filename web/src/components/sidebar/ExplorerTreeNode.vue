<script setup lang="ts">
import { computed } from 'vue'
import { ChevronRight, FileCode2, Folder, FolderOpen } from 'lucide-vue-next'
import type { FileTreeNode } from '@/lib/fileTree'
import { LANGUAGE_CATALOG } from '@/types/vibegraph'

const props = defineProps<{
  node: FileTreeNode
  depth: number
  expanded: Set<string>
  selectedNodeId: string | null
  selectedFilePath: string | null
}>()

const emit = defineEmits<{
  toggle: [path: string]
  selectFile: [node: FileTreeNode]
}>()

const isOpen = computed(() => props.expanded.has(props.node.path))

const isSelected = computed(() => {
  if (props.node.kind !== 'file') return false
  if (props.selectedNodeId && props.node.primaryNodeId === props.selectedNodeId) return true
  if (props.selectedFilePath) {
    const normSel = props.selectedFilePath.replace(/\\/g, '/').replace(/^\/+/, '')
    return normSel === props.node.fullPath
  }
  return false
})

const fileTint = computed(() => {
  if (!props.node.language) return '#94A3B8'
  return LANGUAGE_CATALOG[props.node.language]?.color ?? '#94A3B8'
})

const indentPx = computed(() => 8 + props.depth * 14)

function onClick() {
  if (props.node.kind === 'folder') {
    emit('toggle', props.node.path)
  } else {
    emit('selectFile', props.node)
  }
}
</script>

<template>
  <li role="treeitem" :aria-expanded="node.kind === 'folder' ? isOpen : undefined">
    <button
      type="button"
      class="group flex h-7 w-full items-center gap-1.5 rounded-[5px] pr-2 text-left text-[12px] cursor-pointer"
      :class="
        isSelected
          ? 'bg-[var(--vg-accent-soft)] text-[var(--vg-ink-primary)] font-medium'
          : 'text-[var(--vg-ink-secondary)] hover:bg-[var(--vg-surface-2)] hover:text-[var(--vg-ink-primary)]'
      "
      :style="{ paddingLeft: `${indentPx}px` }"
      :title="node.fullPath"
      @click="onClick"
    >
      <template v-if="node.kind === 'folder'">
        <ChevronRight
          class="h-3.5 w-3.5 shrink-0 text-[var(--vg-ink-muted)] transition-transform duration-150"
          :class="{ 'rotate-90': isOpen }"
        />
        <FolderOpen
          v-if="isOpen"
          class="h-3.5 w-3.5 shrink-0"
          :class="node.isRoot ? 'text-[var(--vg-accent)]' : 'text-[var(--vg-ink-muted)]'"
        />
        <Folder
          v-else
          class="h-3.5 w-3.5 shrink-0"
          :class="node.isRoot ? 'text-[var(--vg-accent)]' : 'text-[var(--vg-ink-muted)]'"
        />
        <span
          class="min-w-0 flex-1 truncate"
          :class="node.isRoot ? 'font-semibold text-[var(--vg-ink-primary)]' : ''"
        >
          {{ node.name }}
        </span>
      </template>

      <template v-else>
        <span class="w-3.5 shrink-0" aria-hidden="true" />
        <FileCode2 class="h-3.5 w-3.5 shrink-0" :style="{ color: fileTint }" />
        <span class="min-w-0 flex-1 truncate font-mono text-[11.5px]">{{ node.name }}</span>
        <span
          v-if="node.symbolCount > 0"
          class="shrink-0 font-mono text-[10px] text-[var(--vg-ink-muted)] tabular-nums"
        >
          {{ node.symbolCount }}
        </span>
      </template>
    </button>

    <ul
      v-if="node.kind === 'folder' && isOpen && node.children.length > 0"
      role="group"
      class="m-0 list-none p-0"
    >
      <ExplorerTreeNode
        v-for="child in node.children"
        :key="child.path"
        :node="child"
        :depth="depth + 1"
        :expanded="expanded"
        :selected-node-id="selectedNodeId"
        :selected-file-path="selectedFilePath"
        @toggle="emit('toggle', $event)"
        @select-file="emit('selectFile', $event)"
      />
    </ul>
  </li>
</template>
