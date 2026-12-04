<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Code2, Flame, Loader2, X } from 'lucide-vue-next'
import VgSelect, { type VgSelectOption } from '@/components/ui/VgSelect.vue'
import { useStudioStore } from '@/stores/studioStore'
import {
  formatKindLabel,
  formatRelationLabel,
  getSymbolKindColor,
  RISK_PALETTE,
  type ImpactDirection,
  type ImpactedSymbol,
  type ImpactProfile,
  type SymbolNode,
} from '@/types/vibegraph'

const store = useStudioStore()
const resultsAnchor = ref<HTMLElement | null>(null)

const profileOptions: VgSelectOption[] = [
  { value: 'dependency', label: 'Dependency' },
  { value: 'structural', label: 'Structural' },
  { value: 'call_graph', label: 'Call graph' },
  { value: 'type_data_flow', label: 'Type & data' },
]

const depthOptions: VgSelectOption[] = [
  { value: 1, label: '1' },
  { value: 2, label: '2' },
  { value: 3, label: '3' },
  { value: 4, label: '4' },
  { value: 5, label: '5' },
]

const directionChoices: Array<{ id: ImpactDirection; label: string }> = [
  { id: 'upstream', label: 'Upstream' },
  { id: 'downstream', label: 'Downstream' },
  { id: 'both', label: 'Both' },
]

const profileHint = computed<string>(() => {
  switch (store.impactProfile) {
    case 'structural':
      return 'Follows imports, file containment, and package dependencies.'
    case 'call_graph':
      return 'Traces direct and transitive function/method call chains.'
    case 'type_data_flow':
      return 'Traces type references, field reads/writes, and data flow.'
    default:
      return 'Combines call chains, inheritance, and dependency links.'
  }
})

const node = computed(() => store.selectedNode)
const report = computed(() => store.impactReport)

const riskStyle = computed(() => {
  if (!report.value) return null
  return RISK_PALETTE[report.value.risk_level] ?? RISK_PALETTE.LOW
})

interface DepthTier {
  depth: number
  label: string
  tone: string
  items: ImpactedSymbol[]
}

const depthTiers = computed<DepthTier[]>(() => {
  const rep = report.value
  if (!rep) return []
  const byDepth = new Map<number, ImpactedSymbol[]>()
  for (const [key, list] of Object.entries(rep.by_depth ?? {})) {
    if (!Array.isArray(list) || list.length === 0) continue
    const d = Number(key) || list[0]?.depth || 1
    const bucket = byDepth.get(d) ?? []
    bucket.push(...list)
    byDepth.set(d, bucket)
  }
  return Array.from(byDepth.entries())
    .filter(([, items]) => items.length > 0)
    .sort((a, b) => a[0] - b[0])
    .map(([depth, items]) => ({
      depth,
      label:
        depth === 1
          ? 'd=1 · Will break'
          : depth === 2
            ? 'd=2 · Likely affected'
            : `d=${depth} · May need testing`,
      tone:
        depth === 1
          ? 'var(--vg-danger)'
          : depth === 2
            ? 'var(--vg-warning)'
            : 'var(--vg-accent)',
      items,
    }))
})

const directCount = computed(() => {
  const tier1 = depthTiers.value.find((t) => t.depth === 1)
  return tier1 ? tier1.items.length : 0
})

const summaryMetrics = computed<Array<{ label: string; value: number }>>(() => {
  const rep = report.value
  if (!rep) return []
  const out: Array<{ label: string; value: number }> = []
  if (directCount.value > 0) out.push({ label: 'Direct', value: directCount.value })
  if (rep.blast_radius_count > 0) out.push({ label: 'Total', value: rep.blast_radius_count })
  if (rep.affected_files.length > 0) out.push({ label: 'Files', value: rep.affected_files.length })
  return out
})

const humanizedSummary = computed(() => {
  const raw = report.value?.summary ?? ''
  if (!raw) return ''
  // Replace raw internal symbol IDs like 'repo::src/a/b/Foo.java::Foo' with clean symbol names
  return raw
    .replace(/'[^']*::([^':]+)'/g, (_, sym: string) => `'${sym}'`)
    .replace(/\b[a-zA-Z0-9_-]+::[^\s,;()]+::([^\s,;()]+)/g, '$1')
})

watch(
  () => store.impactReport,
  async (next) => {
    if (!next) return
    await nextTick()
    resultsAnchor.value?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  },
)

function onProfileChange(val: string | number) {
  store.impactProfile = String(val) as ImpactProfile
}

function onDepthChange(val: string | number) {
  store.impactMaxDepth = Number(val) || 1
}

function runAnalysis() {
  if (!node.value) return
  void store.runImpactSimulation(node.value.id)
}

function focusImpacted(target: SymbolNode) {
  void store.selectNode(target.id, false, { panToNode: true, preserveOverlays: true })
}

function openImpactedSource(target: SymbolNode) {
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
</script>

<template>
  <section
    v-if="node"
    data-testid="impact-analysis-card"
    aria-label="Impact analysis"
    class="vg-glass-dense flex flex-col rounded-[10px] p-3.5"
  >
    <!-- Header -->
    <header class="flex items-center justify-between gap-2">
      <div class="flex items-center gap-1.5">
        <Flame class="h-3.5 w-3.5 text-[var(--vg-danger)]" />
        <h2 class="m-0 text-[13px] font-semibold tracking-[-0.01em] text-[var(--vg-ink-primary)]">
          Blast radius
        </h2>
      </div>

      <div class="flex items-center gap-1.5">
        <span
          v-if="report && riskStyle"
          data-testid="impact-risk-badge"
          class="rounded-[5px] border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase"
          :style="{
            borderColor: riskStyle.border,
            backgroundColor: riskStyle.bg,
            color: riskStyle.color,
          }"
        >
          {{ report.risk_level }}
        </span>
        <button
          v-if="report"
          type="button"
          class="vg-btn-ghost flex h-6 items-center gap-1 rounded-[5px] px-1.5 text-[11px] font-medium cursor-pointer"
          title="Clear blast radius overlay"
          @click="store.clearImpactOverlay()"
        >
          <X class="h-3 w-3" />
          Clear
        </button>
      </div>
    </header>

    <!-- Target symbol box -->
    <div
      class="mt-2.5 flex items-center justify-between gap-2 rounded-[7px] border border-[var(--vg-border-hairline)] bg-[var(--vg-bg-canvas)]/70 px-2.5 py-2"
    >
      <div class="flex min-w-0 items-center gap-2">
        <span
          class="h-2 w-2 shrink-0 rounded-full"
          :style="{ backgroundColor: getSymbolKindColor(node.kind) }"
        />
        <span class="truncate text-[12.5px] font-medium text-[var(--vg-ink-primary)]" :title="node.qualified_name">
          {{ node.name }}
        </span>
      </div>
      <span
        class="shrink-0 rounded-[4px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-[var(--vg-ink-muted)]"
      >
        {{ formatKindLabel(node.kind) }}
      </span>
    </div>

    <!-- Profile + Depth -->
    <div class="mt-2.5 grid grid-cols-[minmax(0,1fr)_76px] gap-2">
      <div>
        <label class="mb-1 block text-[11px] font-medium text-[var(--vg-ink-secondary)]">
          Profile
        </label>
        <VgSelect
          :model-value="store.impactProfile"
          :options="profileOptions"
          size="sm"
          aria-label="Impact profile"
          @update:model-value="onProfileChange"
        />
      </div>
      <div>
        <label class="mb-1 block text-[11px] font-medium text-[var(--vg-ink-secondary)]">
          Depth
        </label>
        <VgSelect
          :model-value="store.impactMaxDepth"
          :options="depthOptions"
          size="sm"
          aria-label="Max traversal depth"
          @update:model-value="onDepthChange"
        />
      </div>
    </div>

    <!-- Direction segmented toggle -->
    <div
      role="group"
      aria-label="Impact direction"
      class="mt-2 grid grid-cols-3 gap-0.5 rounded-[7px] border border-[var(--vg-border-hairline)] bg-[var(--vg-bg-canvas)] p-[2px]"
    >
      <button
        v-for="dir in directionChoices"
        :key="dir.id"
        type="button"
        class="flex h-6 items-center justify-center rounded-[5px] border text-[11px] font-medium cursor-pointer"
        :class="
          store.impactDirection === dir.id
            ? 'border-[var(--vg-border-default)] bg-[var(--vg-surface-2)] text-[var(--vg-ink-primary)]'
            : 'border-transparent text-[var(--vg-ink-muted)] hover:text-[var(--vg-ink-primary)]'
        "
        @click="store.impactDirection = dir.id"
      >
        {{ dir.label }}
      </button>
    </div>

    <!-- Analyze CTA (restrained vermilion, zero neon glow) -->
    <button
      type="button"
      data-testid="impact-analyze-btn"
      :disabled="store.isLoadingImpact"
      class="vg-btn-danger mt-2.5 flex h-9 w-full items-center justify-center gap-2 rounded-[7px] text-[12.5px] font-medium disabled:opacity-60 cursor-pointer"
      @click="runAnalysis"
    >
      <Loader2 v-if="store.isLoadingImpact" class="h-3.5 w-3.5 animate-spin" />
      <span>{{ store.isLoadingImpact ? 'Analyzing...' : 'Analyze' }}</span>
    </button>

    <p class="mt-1.5 m-0 text-[11px] leading-snug text-[var(--vg-ink-muted)]">
      {{ profileHint }}
    </p>

    <!-- Results -->
    <div
      v-if="report"
      ref="resultsAnchor"
      data-testid="impact-results-body"
      class="mt-3 space-y-2.5 border-t border-[var(--vg-border-hairline)] pt-2.5"
    >
      <!-- Summary counters (non-zero only) -->
      <div
        v-if="summaryMetrics.length > 0"
        class="grid grid-flow-col auto-cols-fr gap-1.5"
      >
        <div
          v-for="metric in summaryMetrics"
          :key="metric.label"
          class="rounded-[6px] border border-[var(--vg-border-hairline)] bg-[var(--vg-bg-canvas)]/70 px-2 py-1.5"
        >
          <div class="text-[10px] text-[var(--vg-ink-muted)]">{{ metric.label }}</div>
          <div class="font-mono text-[13px] font-semibold text-[var(--vg-ink-primary)] tabular-nums">
            {{ metric.value }}
          </div>
        </div>
      </div>

      <p
        v-if="humanizedSummary"
        data-testid="impact-summary-text"
        class="m-0 break-words [overflow-wrap:anywhere] text-[11.5px] leading-relaxed text-[var(--vg-ink-secondary)]"
      >
        {{ humanizedSummary }}
      </p>

      <!-- Depth-grouped tiers -->
      <div v-if="depthTiers.length > 0" class="space-y-2">
        <div v-for="tier in depthTiers" :key="tier.depth">
          <div class="mb-1 flex items-center justify-between text-[11px] font-semibold">
            <span :style="{ color: tier.tone }">{{ tier.label }}</span>
            <span class="font-mono text-[10.5px] font-normal text-[var(--vg-ink-muted)] tabular-nums">
              {{ tier.items.length }}
            </span>
          </div>
          <ul class="m-0 list-none space-y-0.5 p-0">
            <li
              v-for="item in tier.items.slice(0, 12)"
              :key="`${tier.depth}-${item.node.id}`"
              class="group flex items-center gap-1.5 rounded-[5px] px-1.5 py-1 hover:bg-[var(--vg-surface-2)]"
            >
              <button
                type="button"
                class="flex min-w-0 flex-1 items-center gap-1.5 text-left cursor-pointer"
                @click="focusImpacted(item.node)"
              >
                <span
                  class="h-1.5 w-1.5 shrink-0 rounded-full"
                  :style="{ backgroundColor: getSymbolKindColor(item.node.kind) }"
                />
                <span class="min-w-0 flex-1 truncate text-[11.5px] font-medium text-[var(--vg-ink-primary)]">
                  {{ item.node.name }}
                </span>
                <span class="shrink-0 font-mono text-[9.5px] uppercase text-[var(--vg-ink-muted)]">
                  {{ formatRelationLabel(item.via_edge) }}
                </span>
              </button>
              <button
                v-if="item.node.file_path"
                type="button"
                class="flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] text-[var(--vg-ink-muted)] opacity-0 group-hover:opacity-100 hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
                title="View source code"
                aria-label="View source code"
                @click.stop="openImpactedSource(item.node)"
              >
                <Code2 class="h-3 w-3" />
              </button>
            </li>
          </ul>
          <p
            v-if="tier.items.length > 12"
            class="mt-1 m-0 pl-1.5 font-mono text-[10.5px] text-[var(--vg-ink-muted)] tabular-nums"
          >
            +{{ tier.items.length - 12 }} more at depth {{ tier.depth }}
          </p>
        </div>
      </div>

      <p
        v-else
        class="m-0 rounded-[6px] border border-[var(--vg-border-hairline)] bg-[var(--vg-bg-canvas)]/60 px-2.5 py-2 text-[11.5px] text-[var(--vg-ink-muted)]"
      >
        No impacted symbols found for this profile and direction. Try Structural or Both.
      </p>
    </div>
  </section>
</template>
