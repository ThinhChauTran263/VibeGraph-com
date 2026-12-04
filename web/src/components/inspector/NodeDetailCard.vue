<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Crosshair,
  ExternalLink,
  FileCode2,
  GitBranch,
  MessageSquareCode,
  Pin,
  X,
} from 'lucide-vue-next'
import { useStudioStore } from '@/stores/studioStore'
import {
  formatKindLabel,
  formatRelationLabel,
  getRelationKindColor,
  getSymbolKindColor,
  type SymbolNode,
} from '@/types/vibegraph'

const store = useStudioStore()
const copiedPath = ref(false)
const showIncoming = ref(true)
const showOutgoing = ref(true)
const expandIncoming = ref(false)
const expandOutgoing = ref(false)
const expandAllProps = ref(false)

// Keep symbol identity + "View source code" visible alongside Blast Radius results
watch(
  () => Boolean(store.impactReport),
  (hasImpact) => {
    if (hasImpact) {
      showIncoming.value = false
      showOutgoing.value = false
    } else {
      showIncoming.value = true
      showOutgoing.value = true
    }
  },
)

watch(
  () => store.selectedNodeId,
  () => {
    expandIncoming.value = false
    expandOutgoing.value = false
    expandAllProps.value = false
    if (!store.impactReport) {
      showIncoming.value = true
      showOutgoing.value = true
    }
  },
)

const SENSITIVE_META_KEYS = new Set([
  'source',
  'code',
  'snippet',
  'raw',
  'key',
  'token',
  'secret',
  'password',
  'apikey',
  'api_key',
  'authorization',
])

interface ConnectionRow {
  edgeId: string
  relationKind: string
  otherNode: SymbolNode
  line?: number | null
}

const node = computed(() => store.selectedNode)

const kindColor = computed(() =>
  node.value ? getSymbolKindColor(node.value.kind) : '#94A3B8',
)

const fqnSegments = computed(() => {
  const raw = node.value?.qualified_name || node.value?.name || ''
  if (!raw) return []
  return raw.split(/(?<=[./:])|(?<=::)/g).filter(Boolean)
})

const shortFilePath = computed(() => {
  const path = node.value?.file_path || ''
  if (!path) return ''
  const norm = path.replace(/\\/g, '/')
  if (norm.length <= 42) return norm
  const parts = norm.split('/')
  if (parts.length <= 2) return `...${norm.slice(-39)}`
  return `${parts[0]}/.../${parts.slice(-2).join('/')}`
})

const propertyEntries = computed<Array<{ key: string; value: string }>>(() => {
  const n = node.value
  if (!n) return []
  const rows: Array<{ key: string; value: string }> = []
  if (n.start_line > 0) rows.push({ key: 'startLine', value: String(n.start_line) })
  if (n.end_line > 0 && n.end_line >= n.start_line) rows.push({ key: 'endLine', value: String(n.end_line) })
  if (n.visibility && n.visibility.trim()) rows.push({ key: 'visibility', value: n.visibility.trim() })
  if (n.is_exported) rows.push({ key: 'exported', value: 'true' })
  if (n.signature && n.signature.trim()) {
    const sig = n.signature.trim()
    rows.push({
      key: 'signature',
      value: sig.length > 96 ? `${sig.slice(0, 96)}...` : sig,
    })
  }
  const meta = n.metadata ?? {}
  for (const [k, v] of Object.entries(meta)) {
    if (typeof v !== 'string') continue
    const trimmed = v.trim()
    if (!trimmed || trimmed === '0' || trimmed.toLowerCase() === 'false') continue
    if (SENSITIVE_META_KEYS.has(k.toLowerCase())) continue
    if (trimmed.length > 140) continue
    rows.push({ key: k, value: trimmed })
  }
  return rows
})

const participatingFlows = computed(() => {
  const current = node.value
  if (!current) return []
  return store.unifiedFlows.filter((flow) =>
    flow.steps.some((step) => step.nodeId === current.id),
  )
})

const visiblePropertyEntries = computed(() =>
  expandAllProps.value ? propertyEntries.value : propertyEntries.value.slice(0, 7),
)

const nodeLookup = computed(() => {
  const map = new Map<string, SymbolNode>()
  for (const n of store.snapshot.nodes) map.set(n.id, n)
  return map
})

const incomingConnections = computed<ConnectionRow[]>(() => {
  const current = node.value
  if (!current) return []
  const ctx = store.symbolContext
  if (ctx?.symbol.id === current.id && ctx.incoming && ctx.incoming.length > 0) {
    return ctx.incoming.map((c, idx) => ({
      edgeId: c.edge_id ?? `in-${c.other_node.id}-${c.relation_kind}-${idx}`,
      relationKind: String(c.relation_kind),
      otherNode: c.other_node,
      line: c.line,
    }))
  }
  const rows: ConnectionRow[] = []
  const seen = new Set<string>()
  for (const e of store.snapshot.edges) {
    if (e.target_id !== current.id || e.source_id === current.id) continue
    const other = nodeLookup.value.get(e.source_id)
    if (!other) continue
    const sig = `${other.id}:${e.kind}`
    if (seen.has(sig)) continue
    seen.add(sig)
    rows.push({
      edgeId: e.id ?? `${e.source_id}->${e.target_id}:${e.kind}`,
      relationKind: e.kind,
      otherNode: other,
      line: e.line,
    })
  }
  return rows
})

const outgoingConnections = computed<ConnectionRow[]>(() => {
  const current = node.value
  if (!current) return []
  const ctx = store.symbolContext
  if (ctx?.symbol.id === current.id && ctx.outgoing && ctx.outgoing.length > 0) {
    return ctx.outgoing.map((c, idx) => ({
      edgeId: c.edge_id ?? `out-${c.other_node.id}-${c.relation_kind}-${idx}`,
      relationKind: String(c.relation_kind),
      otherNode: c.other_node,
      line: c.line,
    }))
  }
  const rows: ConnectionRow[] = []
  const seen = new Set<string>()
  for (const e of store.snapshot.edges) {
    if (e.source_id !== current.id || e.target_id === current.id) continue
    const other = nodeLookup.value.get(e.target_id)
    if (!other) continue
    const sig = `${other.id}:${e.kind}`
    if (seen.has(sig)) continue
    seen.add(sig)
    rows.push({
      edgeId: e.id ?? `${e.source_id}->${e.target_id}:${e.kind}`,
      relationKind: e.kind,
      otherNode: other,
      line: e.line,
    })
  }
  return rows
})

const visibleIncoming = computed(() =>
  expandIncoming.value ? incomingConnections.value : incomingConnections.value.slice(0, 6),
)

const visibleOutgoing = computed(() =>
  expandOutgoing.value ? outgoingConnections.value : outgoingConnections.value.slice(0, 6),
)

async function copyFilePath() {
  const n = node.value
  if (!n?.file_path) return
  const text = n.start_line > 0 ? `${n.file_path}:${n.start_line}` : n.file_path
  try {
    await navigator.clipboard.writeText(text)
    copiedPath.value = true
    setTimeout(() => {
      copiedPath.value = false
    }, 1600)
  } catch {
    // ignore clipboard errors
  }
}

function locateCurrentNode() {
  if (!node.value) return
  store.focusTriggerSeq += 1
}

function openNodeSource(target: SymbolNode) {
  if (!target.file_path) return
  store.openSourceViewer({
    id: target.id,
    name: target.name,
    file_path: target.file_path,
    start_line: target.start_line || 1,
    end_line: target.end_line || target.start_line || 1,
    language: target.language,
  })
}

function hoverConnection(row: ConnectionRow | null) {
  if (!row) {
    store.hoveredRelation = null
    return
  }
  store.hoveredRelation = {
    edgeId: row.edgeId,
    counterpartNodeId: row.otherNode.id,
  }
}

function togglePinConnection(row: ConnectionRow) {
  if (
    store.pinnedRelation?.edgeId === row.edgeId &&
    store.pinnedRelation?.counterpartNodeId === row.otherNode.id
  ) {
    store.pinnedRelation = null
  } else {
    store.pinnedRelation = {
      edgeId: row.edgeId,
      counterpartNodeId: row.otherNode.id,
    }
  }
}

function isPinned(row: ConnectionRow): boolean {
  return (
    store.pinnedRelation?.edgeId === row.edgeId &&
    store.pinnedRelation?.counterpartNodeId === row.otherNode.id
  )
}

function navigateToNeighbor(targetId: string) {
  void store.selectNode(targetId, false, { panToNode: true })
}
</script>

<template>
  <section
    v-if="node"
    data-testid="node-detail-card"
    aria-label="Node detail"
    class="vg-glass-dense flex flex-col rounded-[10px] p-3.5"
  >
    <!-- Header -->
    <header class="flex items-center justify-between gap-2">
      <h2 class="m-0 text-[13px] font-semibold tracking-[-0.01em] text-[var(--vg-ink-primary)]">
        Node detail
      </h2>
      <div class="flex items-center gap-1">
        <button
          type="button"
          class="vg-btn-ghost flex h-6 w-6 items-center justify-center rounded-[5px] cursor-pointer"
          title="Center node on canvas"
          aria-label="Center node on canvas"
          @click="locateCurrentNode"
        >
          <Crosshair class="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          data-testid="close-inspector-btn"
          class="vg-btn-ghost flex h-6 w-6 items-center justify-center rounded-[5px] cursor-pointer"
          title="Close inspector (Esc)"
          aria-label="Close inspector"
          @click="store.clearSelection()"
        >
          <X class="h-3.5 w-3.5" />
        </button>
      </div>
    </header>

    <!-- Symbol identity -->
    <div class="mt-2.5">
      <h3
        data-testid="node-detail-name"
        class="m-0 break-words text-[15px] font-semibold leading-snug tracking-[-0.015em] text-[var(--vg-ink-primary)]"
      >
        {{ node.name }}
      </h3>

      <div class="mt-1.5 flex flex-wrap items-center gap-1.5">
        <span
          class="inline-flex items-center gap-1.5 rounded-[5px] border px-2 py-0.5 text-[11px] font-medium"
          :style="{
            borderColor: `${kindColor}44`,
            backgroundColor: `${kindColor}1A`,
            color: kindColor,
          }"
        >
          <span class="h-1.5 w-1.5 rounded-full" :style="{ backgroundColor: kindColor }" />
          {{ formatKindLabel(node.kind) }}
        </span>

        <span
          v-if="node.language && node.language !== 'unknown'"
          class="inline-flex items-center rounded-[5px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[var(--vg-ink-secondary)]"
        >
          {{ node.language }}
        </span>

        <span
          v-if="node.visibility"
          class="inline-flex items-center rounded-[5px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--vg-ink-muted)]"
        >
          {{ node.visibility }}
        </span>
      </div>
    </div>

    <!-- Qualified name (<wbr>-wrapped) -->
    <div
      v-if="node.qualified_name && node.qualified_name !== node.name"
      class="mt-2.5 rounded-[6px] border border-[var(--vg-border-hairline)] bg-[var(--vg-bg-canvas)]/70 px-2.5 py-1.5 font-mono text-[11px] leading-relaxed text-[var(--vg-ink-secondary)] select-text"
      :title="node.qualified_name"
    >
      <template v-for="(seg, idx) in fqnSegments" :key="idx">
        {{ seg }}<wbr />
      </template>
    </div>

    <!-- File path & line -->
    <div
      v-if="node.file_path"
      class="mt-2 flex items-center justify-between gap-2 rounded-[6px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)]/60 px-2.5 py-1.5"
    >
      <div class="flex min-w-0 items-center gap-1.5" :title="node.file_path">
        <FileCode2 class="h-3.5 w-3.5 shrink-0 text-[var(--vg-ink-muted)]" />
        <span class="truncate font-mono text-[11px] text-[var(--vg-ink-secondary)]">
          {{ shortFilePath }}
        </span>
        <span
          v-if="node.start_line > 0"
          class="shrink-0 font-mono text-[11px] text-[var(--vg-ink-muted)] tabular-nums"
        >
          :{{ node.start_line }}
        </span>
      </div>
      <button
        type="button"
        class="vg-btn-ghost flex h-6 w-6 shrink-0 items-center justify-center rounded-[5px] cursor-pointer"
        :title="copiedPath ? 'Copied path' : 'Copy file path'"
        aria-label="Copy file path"
        @click="copyFilePath"
      >
        <Check v-if="copiedPath" class="h-3 w-3 text-[var(--vg-success)]" />
        <Copy v-else class="h-3 w-3" />
      </button>
    </div>

    <!-- View Source Code Action -->
    <button
      type="button"
      data-testid="view-source-btn"
      :disabled="!node.file_path"
      class="mt-2.5 flex h-8 w-full items-center justify-center gap-2 rounded-[7px] border border-[var(--vg-border-strong)] bg-[var(--vg-surface-2)] px-3 text-[12px] font-medium text-[var(--vg-ink-primary)] hover:border-[var(--vg-accent-border)] hover:bg-[var(--vg-surface-3)] active:scale-[0.98] disabled:opacity-40 cursor-pointer"
      @click="openNodeSource(node)"
    >
      <Code2 class="h-3.5 w-3.5 text-[var(--vg-accent)]" />
      <span>View source code</span>
    </button>

    <!-- Host Bridge Actions (visible when embedded inside GraphRAG / parent IDE) -->
    <div
      v-if="store.embedMode || store.bridgeConnected"
      data-testid="embed-node-actions"
      class="mt-1.5 grid grid-cols-2 gap-1.5"
    >
      <button
        type="button"
        data-testid="embed-open-editor-btn"
        :disabled="!node.file_path"
        class="vg-btn-ghost flex h-7 items-center justify-center gap-1.5 rounded-[6px] border border-[var(--vg-border-hairline)] px-2 text-[11.5px] font-medium disabled:opacity-40 cursor-pointer"
        @click="store.emitOpenInEditor(node)"
      >
        <ExternalLink class="h-3 w-3 shrink-0 text-[var(--vg-ink-secondary)]" />
        <span class="truncate">Open in Editor</span>
      </button>
      <button
        type="button"
        data-testid="embed-ask-ai-btn"
        class="vg-btn-ghost flex h-7 items-center justify-center gap-1.5 rounded-[6px] border border-[var(--vg-border-hairline)] px-2 text-[11.5px] font-medium cursor-pointer"
        @click="store.emitAskAiAboutNode(node)"
      >
        <MessageSquareCode class="h-3 w-3 shrink-0 text-[var(--vg-accent)]" />
        <span class="truncate">Ask AI</span>
      </button>
    </div>

    <!-- Properties Table -->
    <div v-if="propertyEntries.length > 0" class="mt-3 border-t border-[var(--vg-border-hairline)] pt-2.5">
      <div class="flex items-center justify-between">
        <span class="text-[11px] font-semibold text-[var(--vg-ink-secondary)]">Properties</span>
        <button
          v-if="propertyEntries.length > 7"
          type="button"
          class="text-[11px] font-medium text-[var(--vg-accent)] hover:underline cursor-pointer"
          @click="expandAllProps = !expandAllProps"
        >
          {{ expandAllProps ? 'Show less' : `All ${propertyEntries.length}` }}
        </button>
      </div>
      <dl class="mt-1.5 m-0 space-y-1">
        <div
          v-for="row in visiblePropertyEntries"
          :key="row.key"
          class="grid grid-cols-[96px_minmax(0,1fr)] items-baseline gap-2 text-[11.5px]"
        >
          <dt class="truncate font-mono text-[var(--vg-ink-muted)]">{{ row.key }}</dt>
          <dd class="m-0 truncate text-right font-mono text-[var(--vg-ink-primary)] tabular-nums" :title="row.value">
            {{ row.value }}
          </dd>
        </div>
      </dl>
    </div>

    <!-- Incoming & Outgoing Connections -->
    <div
      v-if="incomingConnections.length > 0 || outgoingConnections.length > 0"
      class="mt-3 space-y-2 border-t border-[var(--vg-border-hairline)] pt-2.5"
    >
      <!-- Incoming -->
      <div v-if="incomingConnections.length > 0">
        <button
          type="button"
          class="flex w-full items-center justify-between rounded-[5px] py-0.5 text-[11px] font-semibold text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
          :aria-expanded="showIncoming"
          @click="showIncoming = !showIncoming"
        >
          <span class="flex items-center gap-1">
            <ChevronDown v-if="showIncoming" class="h-3 w-3 text-[var(--vg-ink-muted)]" />
            <ChevronRight v-else class="h-3 w-3 text-[var(--vg-ink-muted)]" />
            <ArrowDownLeft class="h-3 w-3 text-[var(--vg-ink-muted)]" />
            Incoming
          </span>
          <span class="font-mono text-[10.5px] font-normal text-[var(--vg-ink-muted)] tabular-nums">
            {{ incomingConnections.length }}
          </span>
        </button>

        <ul v-if="showIncoming" class="mt-1 m-0 list-none space-y-0.5 p-0">
          <li
            v-for="row in visibleIncoming"
            :key="row.edgeId"
            class="group flex items-center gap-1.5 rounded-[5px] border px-1.5 py-1 text-[11.5px]"
            :class="
              isPinned(row)
                ? 'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)]'
                : 'border-transparent hover:bg-[var(--vg-surface-2)]'
            "
            @mouseenter="hoverConnection(row)"
            @mouseleave="hoverConnection(null)"
          >
            <button
              type="button"
              class="flex min-w-0 flex-1 items-center gap-1.5 text-left cursor-pointer"
              @click="navigateToNeighbor(row.otherNode.id)"
            >
              <span
                class="h-1.5 w-1.5 shrink-0 rounded-full"
                :style="{ backgroundColor: getSymbolKindColor(row.otherNode.kind) }"
              />
              <span class="min-w-0 flex-1 truncate font-medium text-[var(--vg-ink-primary)]">
                {{ row.otherNode.name }}
              </span>
              <span
                class="shrink-0 font-mono text-[9.5px] uppercase"
                :style="{ color: getRelationKindColor(row.relationKind) }"
              >
                {{ formatRelationLabel(row.relationKind) }}
              </span>
            </button>
            <button
              type="button"
              class="flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] text-[var(--vg-ink-muted)] hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
              :class="isPinned(row) ? 'text-[var(--vg-accent)] opacity-100' : 'opacity-0 group-hover:opacity-100'"
              :title="isPinned(row) ? 'Unpin edge' : 'Pin edge highlight'"
              aria-label="Pin edge highlight"
              @click.stop="togglePinConnection(row)"
            >
              <Pin class="h-3 w-3" />
            </button>
            <button
              v-if="row.otherNode.file_path"
              type="button"
              class="flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] text-[var(--vg-ink-muted)] opacity-0 group-hover:opacity-100 hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
              title="View source code"
              aria-label="View source code"
              @click.stop="openNodeSource(row.otherNode)"
            >
              <Code2 class="h-3 w-3" />
            </button>
          </li>
        </ul>

        <button
          v-if="showIncoming && incomingConnections.length > 6"
          type="button"
          class="mt-1 pl-1 text-[11px] font-medium text-[var(--vg-accent)] hover:underline cursor-pointer"
          @click="expandIncoming = !expandIncoming"
        >
          {{ expandIncoming ? 'Show fewer' : `Show all ${incomingConnections.length} incoming` }}
        </button>
      </div>

      <!-- Outgoing -->
      <div v-if="outgoingConnections.length > 0">
        <button
          type="button"
          class="flex w-full items-center justify-between rounded-[5px] py-0.5 text-[11px] font-semibold text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
          :aria-expanded="showOutgoing"
          @click="showOutgoing = !showOutgoing"
        >
          <span class="flex items-center gap-1">
            <ChevronDown v-if="showOutgoing" class="h-3 w-3 text-[var(--vg-ink-muted)]" />
            <ChevronRight v-else class="h-3 w-3 text-[var(--vg-ink-muted)]" />
            <ArrowUpRight class="h-3 w-3 text-[var(--vg-ink-muted)]" />
            Outgoing
          </span>
          <span class="font-mono text-[10.5px] font-normal text-[var(--vg-ink-muted)] tabular-nums">
            {{ outgoingConnections.length }}
          </span>
        </button>

        <ul v-if="showOutgoing" class="mt-1 m-0 list-none space-y-0.5 p-0">
          <li
            v-for="row in visibleOutgoing"
            :key="row.edgeId"
            class="group flex items-center gap-1.5 rounded-[5px] border px-1.5 py-1 text-[11.5px]"
            :class="
              isPinned(row)
                ? 'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)]'
                : 'border-transparent hover:bg-[var(--vg-surface-2)]'
            "
            @mouseenter="hoverConnection(row)"
            @mouseleave="hoverConnection(null)"
          >
            <button
              type="button"
              class="flex min-w-0 flex-1 items-center gap-1.5 text-left cursor-pointer"
              @click="navigateToNeighbor(row.otherNode.id)"
            >
              <span
                class="h-1.5 w-1.5 shrink-0 rounded-full"
                :style="{ backgroundColor: getSymbolKindColor(row.otherNode.kind) }"
              />
              <span class="min-w-0 flex-1 truncate font-medium text-[var(--vg-ink-primary)]">
                {{ row.otherNode.name }}
              </span>
              <span
                class="shrink-0 font-mono text-[9.5px] uppercase"
                :style="{ color: getRelationKindColor(row.relationKind) }"
              >
                {{ formatRelationLabel(row.relationKind) }}
              </span>
            </button>
            <button
              type="button"
              class="flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] text-[var(--vg-ink-muted)] hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
              :class="isPinned(row) ? 'text-[var(--vg-accent)] opacity-100' : 'opacity-0 group-hover:opacity-100'"
              :title="isPinned(row) ? 'Unpin edge' : 'Pin edge highlight'"
              aria-label="Pin edge highlight"
              @click.stop="togglePinConnection(row)"
            >
              <Pin class="h-3 w-3" />
            </button>
            <button
              v-if="row.otherNode.file_path"
              type="button"
              class="flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] text-[var(--vg-ink-muted)] opacity-0 group-hover:opacity-100 hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
              title="View source code"
              aria-label="View source code"
              @click.stop="openNodeSource(row.otherNode)"
            >
              <Code2 class="h-3 w-3" />
            </button>
          </li>
        </ul>

        <button
          v-if="showOutgoing && outgoingConnections.length > 6"
          type="button"
          class="mt-1 pl-1 text-[11px] font-medium text-[var(--vg-accent)] hover:underline cursor-pointer"
          @click="expandOutgoing = !expandOutgoing"
        >
          {{ expandOutgoing ? 'Show fewer' : `Show all ${outgoingConnections.length} outgoing` }}
        </button>
      </div>
    </div>

    <!-- Participating Flows (Only rendered when > 0) -->
    <div
      v-if="participatingFlows.length > 0"
      data-testid="node-participating-flows"
      class="mt-3 border-t border-[var(--vg-border-hairline)] pt-2.5"
    >
      <div class="mb-1.5 flex items-center justify-between text-[11px] font-semibold text-[var(--vg-ink-secondary)]">
        <span class="flex items-center gap-1">
          <GitBranch class="h-3 w-3 text-[var(--vg-accent)]" />
          Participating flows
        </span>
        <span class="font-mono text-[10.5px] font-normal text-[var(--vg-ink-muted)] tabular-nums">
          {{ participatingFlows.length }}
        </span>
      </div>
      <ul class="m-0 list-none space-y-1 p-0">
        <li v-for="flow in participatingFlows.slice(0, 5)" :key="flow.id">
          <button
            type="button"
            class="flex w-full items-center justify-between gap-2 rounded-[5px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)]/70 px-2 py-1 text-left text-[11.5px] text-[var(--vg-ink-primary)] hover:border-[var(--vg-accent-border)] hover:bg-[var(--vg-surface-3)] cursor-pointer"
            @click="store.selectFlow(flow)"
          >
            <span class="min-w-0 flex-1 truncate font-medium">{{ flow.displayTitle || flow.title }}</span>
            <span v-if="flow.stepCount > 0" class="shrink-0 font-mono text-[10px] text-[var(--vg-ink-muted)] tabular-nums">
              {{ flow.stepCount }}s
            </span>
          </button>
        </li>
      </ul>
    </div>
  </section>
</template>
