<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import {
  AlertTriangle,
  ArrowUpRight,
  Bug,
  CheckCircle2,
  Flame,
  GitBranch,
  GitPullRequest,
  Play,
  ShieldAlert,
  ShieldCheck,
  Workflow,
  Zap,
} from 'lucide-vue-next'
import VgSelect, { type VgSelectOption } from '@/components/ui/VgSelect.vue'
import { pickPreferredHubId, useStudioStore } from '@/stores/studioStore'
import {
  LANGUAGE_CATALOG,
  RISK_PALETTE,
  type ImpactDirection,
  type PdgQueryMode,
  type SinkKind,
} from '@/types/vibegraph'

const store = useStudioStore()

function defaultTargetForRepo() {
  return (
    store.selectedNodeId ??
    pickPreferredHubId(store.snapshot.nodes, store.snapshot.edges) ??
    store.snapshot.nodes[0]?.id ??
    ''
  )
}

function defaultFilesForRepo(): string {
  if (store.connectionMode !== 'live') {
    return 'native/crc-c/src/fast_math.c\nservices/ledger-java/src/main/java/com/vibegraph/fin/LedgerEngine.java'
  }
  const uniqueFiles = Array.from(
    new Set(store.snapshot.nodes.filter((n) => n.kind !== 'file').map((n) => n.file_path)),
  ).slice(0, 2)
  return uniqueFiles.join('\n') || store.snapshot.nodes[0]?.file_path || ''
}

const selectedTargetId = ref<string>(defaultTargetForRepo())
const changedFilesInput = ref<string>(defaultFilesForRepo())
const baseRef = ref('main')
const headRef = ref('HEAD')
const errorHeadline = ref('HighRiskExposureException: Velocity score 0.93 exceeds threshold')

const pdgTargetInput = ref<string>('')
const pdgMode = ref<PdgQueryMode>('all')
const pdgSeedLine = ref<string>('')
const taintFilterSink = ref<SinkKind | 'all'>('all')

const targetOptions = computed<VgSelectOption[]>(() => {
  const nonFile = store.snapshot.nodes.filter((n) => n.kind !== 'file')
  const fileNodes = store.snapshot.nodes.filter((n) => n.kind === 'file')
  return [...nonFile, ...fileNodes].map((n) => ({
    value: n.id,
    label: n.name,
    badge: LANGUAGE_CATALOG[n.language]?.badge ?? n.language,
    badgeColor: LANGUAGE_CATALOG[n.language]?.color ?? '#6488A6',
    meta: n.kind,
    hint: `${n.file_path}:${n.start_line}`,
  }))
})

const uniqueAffectedProcesses = computed(() =>
  Array.from(new Set(store.impactReport?.affected_processes ?? [])),
)

const pdgModeOptions: Array<{ id: PdgQueryMode; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'controls', label: 'CDG' },
  { id: 'flows', label: 'DFG' },
  { id: 'cfg', label: 'CFG' },
]

const taintSinkOptions: VgSelectOption[] = [
  { value: 'all', label: 'All Sinks' },
  { value: 'sql-injection', label: 'SQL Injection' },
  { value: 'command-injection', label: 'Command Injection' },
  { value: 'code-injection', label: 'Code Injection' },
  { value: 'path-traversal', label: 'Path Traversal' },
  { value: 'xss', label: 'XSS' },
]

const directions: Array<{ id: ImpactDirection; label: string }> = [
  { id: 'upstream', label: 'Upstream' },
  { id: 'downstream', label: 'Downstream' },
  { id: 'both', label: 'Both' },
]

const depthBuckets = computed(() => {
  const rep = store.impactReport
  if (!rep) return []
  return Object.entries(rep.by_depth)
    .filter(([, items]) => Array.isArray(items) && items.length > 0)
    .map(([d, items]) => ({ depth: Number(d), items }))
    .sort((a, b) => a.depth - b.depth)
})

const impactMetricTiles = computed<Array<{ label: string; value: number }>>(() => {
  const rep = store.impactReport
  if (!rep) return []
  const tiles: Array<{ label: string; value: number }> = []
  if (rep.blast_radius_count > 0) {
    tiles.push({ label: 'Impacted symbols', value: rep.blast_radius_count })
  }
  if (rep.affected_processes.length > 0) {
    tiles.push({ label: 'Execution flows', value: rep.affected_processes.length })
  }
  if (rep.affected_files.length > 0) {
    tiles.push({ label: 'Touched files', value: rep.affected_files.length })
  }
  if (rep.affected_clusters.length > 0) {
    tiles.push({ label: 'Clusters crossed', value: rep.affected_clusters.length })
  }
  return tiles
})

const pdgIsEnabled = computed(() => {
  if (store.pdgOverview) return store.pdgOverview.enabled
  if (store.pdgQueryReport) return store.pdgQueryReport.pdg_enabled
  if (store.taintReport) return store.taintReport.pdg_enabled
  return false
})

const pdgStatPills = computed<Array<{ id: string; label: string; tone: 'neutral' | 'accent' | 'danger' }>>(() => {
  const ov = store.pdgOverview
  if (!ov || !ov.enabled) return []
  const pills: Array<{ id: string; label: string; tone: 'neutral' | 'accent' | 'danger' }> = []
  if (ov.stats.functions_analyzed > 0) {
    pills.push({ id: 'funcs', label: `${ov.stats.functions_analyzed} funcs`, tone: 'neutral' })
  }
  if (ov.stats.cdg_edges > 0) {
    pills.push({ id: 'cdg', label: `${ov.stats.cdg_edges} CDG`, tone: 'neutral' })
  }
  if (ov.stats.reaching_def_edges > 0) {
    pills.push({ id: 'dfg', label: `${ov.stats.reaching_def_edges} DFG`, tone: 'accent' })
  }
  if (ov.stats.taint_findings > 0) {
    pills.push({
      id: 'taint',
      label: `${ov.stats.taint_findings} taint ${ov.stats.taint_findings === 1 ? 'finding' : 'findings'}`,
      tone: 'danger',
    })
  }
  return pills
})

const hasPdgQueryItems = computed(() => {
  const q = store.pdgQueryReport
  if (!q || !q.pdg_enabled) return false
  return q.controls.length > 0 || q.flows.length > 0 || q.blocks.length > 0
})

function runTargetBlast() {
  if (!selectedTargetId.value) return
  void store.runImpactSimulation(selectedTargetId.value)
}

function runGitDiffGate(applyImpactOverlay = true) {
  const files = changedFilesInput.value
    .split('\n')
    .map((f) => f.trim())
    .filter(Boolean)
  void store.evaluateGitChanges(files, baseRef.value, headRef.value, applyImpactOverlay)
}

function runFailureTriager(selectTopRoot = true) {
  void store.explainStacktrace(store.failureStacktrace, errorHeadline.value, selectTopRoot)
}

function inspectOnCanvas(nodeId: string) {
  store.activeView = 'graph'
  void store.selectNode(nodeId, false, { panToNode: true, preserveOverlays: true })
}

function viewActiveBlastOnCanvas() {
  store.activeView = 'graph'
  const seedId = store.impactReport?.target_symbols[0]?.id ?? selectedTargetId.value
  if (seedId) {
    void store.selectNode(seedId, false, { panToNode: true, preserveOverlays: true })
  }
}

function runPdgAnalysis() {
  const selected = store.snapshot.nodes.find((n) => n.id === selectedTargetId.value)
  const callable = store.snapshot.nodes.find((n) =>
    ['function', 'method', 'constructor'].includes(n.kind),
  )
  const fallbackName =
    pdgTargetInput.value.trim() ||
    (selected && selected.kind !== 'file' ? selected.name : '') ||
    callable?.name ||
    store.selectedNode?.name ||
    ''
  pdgTargetInput.value = fallbackName
  if (!fallbackName) return
  const parsedLine = pdgSeedLine.value.trim() ? Number(pdgSeedLine.value.trim()) : undefined
  void store.runPdgQuery(fallbackName, pdgMode.value)
  void store.runPdgImpact(fallbackName, Number.isFinite(parsedLine) ? parsedLine : undefined)
}

function applyTaintFilter() {
  const sink = taintFilterSink.value === 'all' ? undefined : taintFilterSink.value
  void store.runTaintExplain(pdgTargetInput.value.trim() || undefined, sink)
}

function onTargetChange(val: string | number) {
  selectedTargetId.value = String(val)
}

function onTaintSinkChange(val: string | number) {
  taintFilterSink.value = val as SinkKind | 'all'
  applyTaintFilter()
}

watch(
  () => store.snapshot.repo_id,
  () => {
    selectedTargetId.value = defaultTargetForRepo()
    changedFilesInput.value = defaultFilesForRepo()
    const fn = store.snapshot.nodes.find((n) =>
      ['function', 'method', 'constructor'].includes(n.kind),
    )
    pdgTargetInput.value = fn?.name ?? ''
    if (selectedTargetId.value) runTargetBlast()
    if (changedFilesInput.value.trim()) runGitDiffGate(false)
    if (pdgTargetInput.value) runPdgAnalysis()
    void store.refreshPdgAndTaint()
  },
)

onMounted(() => {
  if (!store.impactReport && selectedTargetId.value) runTargetBlast()
  if (!store.changeReport && changedFilesInput.value.trim()) runGitDiffGate(false)
  if (!store.failureReport) runFailureTriager(false)
  if (!store.pdgQueryReport) runPdgAnalysis()
  if (!store.taintReport) applyTaintFilter()
})
</script>

<template>
  <div class="studio-scroll flex-1 overflow-y-auto bg-[var(--vg-bg-canvas)] px-4 py-5 sm:px-6">
    <div class="mx-auto max-w-6xl space-y-5">
      <!-- Top Control Panel -->
      <div
        class="flex flex-col gap-4 rounded-[10px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between"
      >
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <ShieldAlert class="h-4 w-4 shrink-0 text-[var(--vg-accent)]" />
            <h1 class="text-[18px] font-semibold leading-[24px] tracking-[-0.02em] text-[var(--vg-ink-primary)]">
              Blast-Radius Simulator, Git Diff Gate &amp; Stacktrace Triager
            </h1>
          </div>
          <p class="mt-1 text-[12px] text-[var(--vg-ink-secondary)]">
            Confidence-weighted CPG impact scoring (LOW / MEDIUM / HIGH / CRITICAL) across callers, execution flows, git diffs, and polyglot stacktraces.
          </p>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <div class="w-64 sm:w-72">
            <VgSelect
              :model-value="selectedTargetId"
              :options="targetOptions"
              aria-label="Target symbol for blast-radius simulation"
              searchable
              search-placeholder="Search symbol or file path..."
              size="sm"
              @update:model-value="onTargetChange"
            />
          </div>

          <div class="flex items-center rounded-[6px] border border-[var(--vg-border-hairline)] bg-[var(--vg-bg-chrome)] p-0.5 text-[11px]">
            <button
              v-for="dir in directions"
              :key="dir.id"
              type="button"
              class="h-7 rounded-[4px] px-2 font-medium transition-colors duration-150 cursor-pointer"
              :class="
                store.impactDirection === dir.id
                  ? 'bg-[var(--vg-accent-soft)] text-[var(--vg-accent)]'
                  : 'text-[var(--vg-ink-muted)] hover:text-[var(--vg-ink-primary)]'
              "
              @click="store.impactDirection = dir.id"
            >
              {{ dir.label }}
            </button>
          </div>

          <button
            type="button"
            class="vg-btn-danger flex h-8 items-center gap-1.5 rounded-[6px] px-3.5 text-[12px] font-semibold cursor-pointer"
            @click="runTargetBlast"
          >
            <Flame class="h-3.5 w-3.5" />
            <span>Simulate Blast Radius</span>
          </button>
        </div>
      </div>

      <!-- Current Impact Report Summary & Depth Waterfall -->
      <div v-if="store.impactReport" class="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <!-- Verdict Panel -->
        <div
          class="flex flex-col justify-between rounded-[10px] border bg-[var(--vg-surface-1)] p-4 sm:p-5"
          :style="{
            borderColor: RISK_PALETTE[store.impactReport.risk_level].border,
          }"
        >
          <div>
            <div class="flex items-center justify-between gap-2">
              <span
                class="rounded-[4px] border px-2 py-0.5 font-mono text-[11px] font-semibold"
                :style="{
                  color: RISK_PALETTE[store.impactReport.risk_level].color,
                  backgroundColor: RISK_PALETTE[store.impactReport.risk_level].bg,
                  borderColor: RISK_PALETTE[store.impactReport.risk_level].border,
                }"
              >
                {{ store.impactReport.risk_level }}
              </span>
              <span
                v-if="store.impactReport.risk_score > 0 || store.impactReport.blast_radius_count > 0"
                class="font-mono text-[22px] font-semibold leading-[26px] tracking-[-0.02em] text-[var(--vg-ink-primary)] tabular-nums"
              >
                {{ store.impactReport.risk_score }}<span class="text-[12px] font-normal text-[var(--vg-ink-muted)]">/100</span>
              </span>
            </div>

            <p class="mt-3 text-[12px] leading-relaxed text-[var(--vg-ink-secondary)]">
              {{ store.impactReport.summary }}
            </p>

            <!-- Hairline-Divided Metric Grid (Non-zero metrics only) -->
            <div
              v-if="impactMetricTiles.length > 0"
              class="mt-4 grid divide-x divide-y divide-[var(--vg-border-hairline)] overflow-hidden rounded-[8px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] font-mono tabular-nums"
              :class="impactMetricTiles.length === 1 ? 'grid-cols-1' : 'grid-cols-2'"
            >
              <div v-for="tile in impactMetricTiles" :key="tile.label" class="p-2.5">
                <div class="text-[16px] font-semibold text-[var(--vg-ink-primary)]">
                  {{ tile.value }}
                </div>
                <div class="text-[10px] text-[var(--vg-ink-muted)]">{{ tile.label }}</div>
              </div>
            </div>

            <div v-if="uniqueAffectedProcesses.length > 0" class="mt-4 space-y-1.5">
              <div class="text-[11px] font-semibold text-[var(--vg-ink-secondary)] tabular-nums">
                Affected execution flows ({{ uniqueAffectedProcesses.length }})
              </div>
              <div class="divide-y divide-[var(--vg-border-hairline)] overflow-hidden rounded-[6px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)]">
                <div
                  v-for="flowName in uniqueAffectedProcesses"
                  :key="flowName"
                  class="flex items-center gap-1.5 px-2.5 py-1.5 font-mono text-[11px] text-[var(--vg-ink-primary)]"
                >
                  <Zap class="h-3 w-3 shrink-0 text-[var(--vg-warning)]" />
                  <span class="truncate">{{ flowName }}</span>
                </div>
              </div>
            </div>
          </div>

          <button
            type="button"
            class="vg-btn-ghost mt-4 flex h-8 w-full items-center justify-center gap-1.5 rounded-[6px] text-[12px] font-medium text-[var(--vg-accent)] cursor-pointer"
            @click="viewActiveBlastOnCanvas"
          >
            <span>Inspect highlighted blast radius on graph</span>
            <ArrowUpRight class="h-3.5 w-3.5" />
          </button>
        </div>

        <!-- Hop-by-Hop Propagation Waterfall -->
        <div class="lg:col-span-2 rounded-[10px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] p-4 sm:p-5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h2 class="text-[14px] font-semibold tracking-[-0.01em] text-[var(--vg-ink-primary)]">
              Multi-Hop Propagation Waterfall
            </h2>
            <span class="font-mono text-[11px] text-[var(--vg-ink-muted)]">
              {{ store.impactReport.direction }} · {{ store.impactProfile }}
            </span>
          </div>

          <div v-if="depthBuckets.length === 0" class="py-10 text-center text-[12px] text-[var(--vg-ink-muted)]">
            Zero symbols impacted under current traversal filters.
          </div>

          <div v-else class="mt-4 space-y-3.5">
            <div v-for="bucket in depthBuckets" :key="bucket.depth" class="space-y-2">
              <div class="flex items-center gap-2">
                <span
                  class="rounded-[4px] border px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums"
                  :class="
                    bucket.depth === 1
                      ? 'border-[var(--vg-danger-border)] bg-[var(--vg-danger-soft)] text-[var(--vg-danger-text)]'
                      : bucket.depth === 2
                        ? 'border-[var(--vg-high-border)] bg-[var(--vg-high-soft)] text-[var(--vg-high)]'
                        : 'border-[var(--vg-warning-border)] bg-[var(--vg-warning-soft)] text-[var(--vg-warning-text)]'
                  "
                >
                  Hop d={{ bucket.depth }}
                </span>
                <span class="text-[11px] text-[var(--vg-ink-muted)] tabular-nums">
                  {{ bucket.items.length }} dependent symbols
                </span>
              </div>

              <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  v-for="imp in bucket.items"
                  :key="imp.node.id"
                  type="button"
                  class="group flex items-start justify-between gap-2 rounded-[8px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] p-2.5 text-left transition-colors duration-150 hover:border-[var(--vg-accent-border)] hover:bg-[var(--vg-surface-3)] cursor-pointer"
                  @click="inspectOnCanvas(imp.node.id)"
                >
                  <div class="min-w-0">
                    <div class="flex items-center gap-1.5">
                      <span
                        class="inline-flex items-center gap-1 rounded-[4px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] px-1.5 py-0.5 font-mono text-[9px] font-semibold text-[var(--vg-ink-primary)]"
                      >
                        <span
                          class="h-1.5 w-1.5 rounded-full"
                          :style="{ backgroundColor: LANGUAGE_CATALOG[imp.node.language]?.color ?? '#6488A6' }"
                        />
                        {{ LANGUAGE_CATALOG[imp.node.language]?.badge }}
                      </span>
                      <span class="truncate text-[12px] font-semibold text-[var(--vg-ink-primary)]">
                        {{ imp.node.name }}
                      </span>
                    </div>
                    <div class="mt-1 truncate font-mono text-[10px] text-[var(--vg-ink-muted)]">
                      {{ imp.path.join(' -> ') }}
                    </div>
                  </div>
                  <ArrowUpRight class="h-3.5 w-3.5 shrink-0 text-[var(--vg-ink-muted)] transition-colors duration-150 group-hover:text-[var(--vg-accent)]" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Bottom Split: Git PR Changes Gate + Stacktrace Failure Triager -->
      <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <!-- Git Diff Blast-Radius Gate -->
        <div class="rounded-[10px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] p-4 sm:p-5 space-y-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <GitPullRequest class="h-4 w-4 text-[var(--vg-accent)]" />
              <h2 class="text-[14px] font-semibold tracking-[-0.01em] text-[var(--vg-ink-primary)]">
                Git Diff Blast-Radius Gate
              </h2>
            </div>
            <span class="rounded-[4px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] px-2 py-0.5 font-mono text-[10px] text-[var(--vg-ink-muted)]">
              PR Policy Gate
            </span>
          </div>

          <div class="grid grid-cols-2 gap-2">
            <input
              v-model="baseRef"
              type="text"
              placeholder="base_ref (main)"
              class="vg-input h-8 rounded-[6px] px-2.5 font-mono text-[12px]"
            />
            <input
              v-model="headRef"
              type="text"
              placeholder="head_ref (HEAD)"
              class="vg-input h-8 rounded-[6px] px-2.5 font-mono text-[12px]"
            />
          </div>

          <textarea
            v-model="changedFilesInput"
            rows="3"
            placeholder="Modified file paths (one per line)..."
            class="vg-input w-full rounded-[6px] p-2.5 font-mono text-[11px]"
          />

          <button
            type="button"
            class="vg-btn-primary flex h-8 items-center gap-1.5 rounded-[6px] px-3.5 text-[12px] font-semibold cursor-pointer"
            @click="runGitDiffGate(true)"
          >
            <Play class="h-3.5 w-3.5" />
            <span>Evaluate PR Blast Radius</span>
          </button>

          <div
            v-if="store.changeReport"
            class="rounded-[8px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] p-3 space-y-2"
          >
            <div class="flex items-center justify-between gap-2">
              <span class="text-[12px] font-medium text-[var(--vg-ink-primary)] tabular-nums">
                <template v-if="store.changeReport.changed_symbols.length > 0">
                  {{ store.changeReport.changed_symbols.length }} modified symbols ·
                </template>
                Gate verdict
              </span>
              <span
                class="rounded-[4px] border px-2 py-0.5 font-mono text-[10px] font-semibold"
                :style="{
                  color: RISK_PALETTE[store.changeReport.impact.risk_level].color,
                  backgroundColor: RISK_PALETTE[store.changeReport.impact.risk_level].bg,
                  borderColor: RISK_PALETTE[store.changeReport.impact.risk_level].border,
                }"
              >
                {{ store.changeReport.impact.risk_level }}
              </span>
            </div>

            <div v-if="store.changeReport.affected_tests.length > 0" class="space-y-1.5">
              <div class="text-[11px] text-[var(--vg-ink-muted)]">Recommended regression tests</div>
              <div class="flex flex-wrap gap-1.5">
                <span
                  v-for="testPath in store.changeReport.affected_tests"
                  :key="testPath"
                  class="flex items-center gap-1 rounded-[4px] border border-[var(--vg-success-border)] bg-[var(--vg-success-soft)] px-2 py-0.5 font-mono text-[10px] text-[var(--vg-success-text)]"
                >
                  <CheckCircle2 class="h-3 w-3 shrink-0" />
                  {{ testPath }}
                </span>
              </div>
            </div>
          </div>
        </div>

        <!-- Stacktrace Root-Cause Failure Path Triager -->
        <div class="rounded-[10px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] p-4 sm:p-5 space-y-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <Bug class="h-4 w-4 text-[var(--vg-danger)]" />
              <h2 class="text-[14px] font-semibold tracking-[-0.01em] text-[var(--vg-ink-primary)]">
                Stacktrace Failure Path Triager
              </h2>
            </div>
            <span class="rounded-[4px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] px-2 py-0.5 font-mono text-[10px] text-[var(--vg-ink-muted)]">
              Root-Cause Graph
            </span>
          </div>

          <input
            v-model="errorHeadline"
            type="text"
            placeholder="Incident / exception message..."
            class="vg-input h-8 w-full rounded-[6px] px-2.5 font-mono text-[12px]"
          />

          <textarea
            v-model="store.failureStacktrace"
            rows="4"
            class="vg-input w-full rounded-[6px] p-2.5 font-mono text-[11px]"
          />

          <button
            type="button"
            class="vg-btn-danger flex h-8 items-center gap-1.5 rounded-[6px] px-3.5 text-[12px] font-semibold cursor-pointer"
            @click="runFailureTriager(true)"
          >
            <AlertTriangle class="h-3.5 w-3.5" />
            <span>Trace Failure Path on CPG</span>
          </button>

          <div
            v-if="store.failureReport"
            class="rounded-[8px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] p-3 space-y-2"
          >
            <p class="text-[12px] leading-relaxed text-[var(--vg-ink-primary)]">
              {{ store.failureReport.summary }}
            </p>
            <div v-if="store.failureReport.root_cause_candidates.length > 0" class="flex flex-wrap gap-1.5 pt-0.5">
              <button
                v-for="cand in store.failureReport.root_cause_candidates"
                :key="cand.id"
                type="button"
                class="flex items-center gap-1.5 rounded-[5px] border border-[var(--vg-danger-border)] bg-[var(--vg-danger-soft)] px-2 py-1 font-mono text-[10px] font-medium text-[var(--vg-danger-text)] transition-colors duration-150 hover:border-[var(--vg-danger)] cursor-pointer"
                @click="inspectOnCanvas(cand.id)"
              >
                <span>Root candidate: {{ cand.name }}</span>
                <ArrowUpRight class="h-3 w-3" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- PDG Control/Data-Flow & Security Taint Explorer (--pdg) -->
      <div class="rounded-[10px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] p-4 sm:p-5 space-y-4">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div class="flex items-center gap-2">
              <Workflow class="h-4 w-4 text-[var(--vg-warning)]" />
              <h2 class="text-[15px] font-semibold tracking-[-0.015em] text-[var(--vg-ink-primary)]">
                Program Dependence Graph (PDG) &amp; Security Taint Explorer (--pdg)
              </h2>
            </div>
            <p class="mt-0.5 text-[12px] text-[var(--vg-ink-secondary)]">
              Cooper-Harvey-Kennedy Post-Dominators, Ferrante CDG guards, throw-aware Reaching Definitions, and cross-function Taint Tracking.
            </p>
          </div>

          <div
            v-if="pdgStatPills.length > 0"
            class="flex flex-wrap items-center gap-1.5 font-mono text-[11px] tabular-nums"
          >
            <span
              v-for="pill in pdgStatPills"
              :key="pill.id"
              class="rounded-[5px] border px-2 py-0.5"
              :class="
                pill.tone === 'danger'
                  ? 'border-[var(--vg-danger-border)] bg-[var(--vg-danger-soft)] text-[var(--vg-danger-text)]'
                  : pill.tone === 'accent'
                    ? 'border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] text-[var(--vg-accent)]'
                    : 'border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] text-[var(--vg-ink-secondary)]'
              "
            >
              {{ pill.label }}
            </span>
          </div>
        </div>

        <p
          v-if="!pdgIsEnabled"
          data-testid="pdg-disabled-notice"
          class="m-0 text-[12px] text-[var(--vg-ink-muted)]"
        >
          PDG &amp; taint analysis is not enabled for this repository — re-index with
          <code class="rounded-[4px] bg-[var(--vg-surface-2)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--vg-ink-secondary)]">--pdg</code>
          to inspect control/data flow and security taint paths.
        </p>

        <div v-else class="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <!-- Left: PDG Query & Statement-Level Impact -->
          <div class="rounded-[8px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] p-4 space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <GitBranch class="h-4 w-4 text-[var(--vg-accent)]" />
                <span class="text-[12px] font-semibold text-[var(--vg-ink-primary)]">
                  CDG / Reaching-Defs / CFG Slice
                </span>
              </div>
              <div class="flex items-center gap-0.5 rounded-[6px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] p-0.5 font-mono text-[10px]">
                <button
                  v-for="m in pdgModeOptions"
                  :key="m.id"
                  type="button"
                  class="rounded-[4px] px-2 py-0.5 transition-colors duration-150 cursor-pointer"
                  :class="
                    pdgMode === m.id
                      ? 'bg-[var(--vg-accent-soft)] text-[var(--vg-accent)] font-semibold'
                      : 'text-[var(--vg-ink-muted)] hover:text-[var(--vg-ink-primary)]'
                  "
                  @click="
                    pdgMode = m.id;
                    runPdgAnalysis()
                  "
                >
                  {{ m.label }}
                </button>
              </div>
            </div>

            <div class="flex flex-wrap gap-2">
              <input
                v-model="pdgTargetInput"
                type="text"
                placeholder="Function name or file (e.g. commitAtomicJournal)"
                class="vg-input h-8 min-w-0 flex-1 rounded-[6px] px-2.5 font-mono text-[12px]"
                @keydown.enter="runPdgAnalysis"
              />
              <input
                v-model="pdgSeedLine"
                type="text"
                placeholder="Line #"
                class="vg-input h-8 w-20 rounded-[6px] px-2.5 font-mono text-[12px] tabular-nums"
                @keydown.enter="runPdgAnalysis"
              />
              <button
                type="button"
                class="vg-btn-primary h-8 rounded-[6px] px-3 text-[12px] font-semibold cursor-pointer"
                @click="runPdgAnalysis"
              >
                Run PDG
              </button>
            </div>

            <div
              v-if="hasPdgQueryItems && store.pdgQueryReport"
              class="studio-scroll max-h-60 divide-y divide-[var(--vg-border-hairline)] overflow-y-auto rounded-[6px] border border-[var(--vg-border-hairline)] bg-[var(--vg-bg-code)]"
            >
              <div
                v-for="(c, idx) in store.pdgQueryReport.controls"
                :key="'cdg-' + idx"
                class="px-3 py-2 font-mono text-[11px] tabular-nums"
              >
                <div class="flex items-center justify-between gap-2">
                  <span class="text-[var(--vg-ink-primary)]">
                    [CDG {{ c.label }}] L{{ c.controller_line }} -> L{{ c.dependent_line }}
                  </span>
                  <span
                    v-if="c.guard"
                    class="rounded-[4px] border border-[var(--vg-warning-border)] bg-[var(--vg-warning-soft)] px-1.5 py-0.5 text-[9px] text-[var(--vg-warning-text)]"
                  >
                    GUARD
                  </span>
                </div>
                <div class="mt-0.5 truncate text-[var(--vg-ink-secondary)]">
                  {{ c.controller_text }} =&gt; {{ c.dependent_text }}
                </div>
              </div>

              <div
                v-for="(f, idx) in store.pdgQueryReport.flows"
                :key="'df-' + idx"
                class="px-3 py-2 font-mono text-[11px] tabular-nums"
              >
                <div class="flex items-center justify-between gap-2">
                  <span class="text-[var(--vg-accent)]">
                    var {{ f.variable }} · L{{ f.def_line }} -> L{{ f.use_line }}
                  </span>
                  <span class="rounded-[4px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] px-1.5 py-0.5 text-[9px] text-[var(--vg-ink-secondary)]">
                    {{ f.reason }}
                  </span>
                </div>
                <div class="mt-0.5 truncate text-[10px] text-[var(--vg-ink-muted)]">
                  B#{{ f.from_block }} -> B#{{ f.to_block }} · {{ f.file_path }}
                </div>
              </div>

              <div
                v-for="b in store.pdgQueryReport.blocks"
                :key="'blk-' + b.index"
                class="px-3 py-2 font-mono text-[11px] tabular-nums"
              >
                <div class="flex items-center justify-between gap-2">
                  <span class="text-[var(--vg-success-text)]">
                    B#{{ b.index }} [{{ b.kind }}] L{{ b.start_line }}-L{{ b.end_line }}
                  </span>
                  <span
                    v-if="b.is_early_exit"
                    class="rounded-[4px] border border-[var(--vg-danger-border)] bg-[var(--vg-danger-soft)] px-1.5 py-0.5 text-[9px] text-[var(--vg-danger-text)]"
                  >
                    early-exit
                  </span>
                </div>
                <div class="mt-0.5 truncate text-[var(--vg-ink-secondary)]">{{ b.text }}</div>
              </div>
            </div>

            <p
              v-else-if="store.pdgQueryReport"
              class="m-0 text-[12px] text-[var(--vg-ink-muted)]"
            >
              No control or data-flow slices found for this target.
            </p>

            <div
              v-if="
                store.pdgImpactReport &&
                store.pdgImpactReport.pdg_enabled &&
                store.pdgImpactReport.affected_statement_count > 0
              "
              class="rounded-[6px] border border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)] p-3 space-y-1.5"
            >
              <div class="flex items-center justify-between font-mono text-[11px] tabular-nums">
                <span class="font-semibold text-[var(--vg-accent)]">
                  PDG statement impact: {{ store.pdgImpactReport.affected_statement_count }} slices
                </span>
                <span class="font-semibold text-[var(--vg-ink-primary)]">{{ store.pdgImpactReport.risk }}</span>
              </div>
              <div
                v-for="(stmt, idx) in store.pdgImpactReport.affected_statements.slice(0, 5)"
                :key="'imp-' + idx"
                class="truncate font-mono text-[10px] text-[var(--vg-ink-secondary)] tabular-nums"
              >
                [{{ stmt.reason }}] {{ stmt.file_path }}:{{ stmt.line }} · {{ stmt.text }}
              </div>
            </div>
          </div>

          <!-- Right: Security Taint Findings & Sanitizer Kills -->
          <div class="rounded-[8px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] p-4 space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <ShieldAlert class="h-4 w-4 text-[var(--vg-danger)]" />
                <span class="text-[12px] font-semibold text-[var(--vg-ink-primary)]">
                  Source -> Sink Taint &amp; Sanitizer Kills
                </span>
              </div>
              <div class="flex items-center gap-1.5">
                <div class="w-40">
                  <VgSelect
                    :model-value="taintFilterSink"
                    :options="taintSinkOptions"
                    aria-label="Filter taint findings by sink kind"
                    size="xs"
                    align="right"
                    @update:model-value="onTaintSinkChange"
                  />
                </div>
                <button
                  type="button"
                  class="vg-btn-danger h-7 rounded-[6px] px-2.5 text-[11px] font-semibold cursor-pointer"
                  @click="applyTaintFilter"
                >
                  Scan Taint
                </button>
              </div>
            </div>

            <div
              v-if="
                store.taintReport &&
                (store.taintReport.findings.length > 0 || store.taintReport.sanitizer_kills.length > 0)
              "
              class="studio-scroll max-h-72 space-y-2 overflow-y-auto pr-1"
            >
              <div
                v-for="finding in store.taintReport.findings"
                :key="finding.id"
                class="rounded-[6px] border border-[var(--vg-danger-border)] bg-[var(--vg-danger-soft)] p-2.5 space-y-1.5"
              >
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <span class="rounded-[4px] border border-[var(--vg-danger-border)] bg-[var(--vg-surface-1)] px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-[var(--vg-danger-text)]">
                    {{ finding.sink_kind }}
                  </span>
                  <span class="font-mono text-[10px] text-[var(--vg-ink-secondary)] tabular-nums">
                    {{ finding.interprocedural ? 'INTER-PROCEDURAL' : 'INTRA-PROCEDURAL' }} ·
                    {{ Math.round(finding.confidence * 100) }}%
                  </span>
                </div>
                <div class="font-mono text-[12px] font-semibold text-[var(--vg-ink-primary)]">
                  {{ finding.function_name }} -> {{ finding.sink_name }}
                </div>
                <div class="font-mono text-[10px] text-[var(--vg-ink-secondary)] tabular-nums">
                  {{ finding.file_path }}:{{ finding.sink_line }} (source
                  <code class="rounded-[4px] bg-[var(--vg-surface-1)] px-1 py-0.5 text-[var(--vg-ink-primary)]">{{ finding.source_name }}</code>
                  L{{ finding.source_line }})
                </div>
                <div class="rounded-[4px] border border-[var(--vg-border-hairline)] bg-[var(--vg-bg-code)] px-2.5 py-1.5 space-y-0.5 font-mono text-[10px] text-[var(--vg-ink-primary)] tabular-nums">
                  <div v-for="(hop, hIdx) in finding.hops" :key="hIdx">
                    L{{ hop.line }} · {{ hop.note }}
                  </div>
                </div>
              </div>

              <div
                v-for="(kill, kIdx) in store.taintReport.sanitizer_kills"
                :key="'kill-' + kIdx"
                class="flex items-start gap-2 rounded-[6px] border border-[var(--vg-success-border)] bg-[var(--vg-success-soft)] p-2.5 font-mono text-[10px] text-[var(--vg-success-text)] tabular-nums"
              >
                <ShieldCheck class="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <div>
                  <span class="font-semibold">{{ kill.sanitizer }}</span> neutralized
                  <span class="font-semibold text-[var(--vg-ink-primary)]">{{ kill.neutralizes.join(', ') }}</span> on
                  <code class="rounded-[4px] bg-[var(--vg-surface-1)] px-1 py-0.5 text-[var(--vg-ink-primary)]">{{ kill.variable }}</code> ({{ kill.file_path }}:{{ kill.line }})
                </div>
              </div>
            </div>

            <p
              v-else-if="store.taintReport"
              class="m-0 text-[12px] text-[var(--vg-ink-muted)]"
            >
              No unsanitized taint paths matched the current filter.
            </p>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
