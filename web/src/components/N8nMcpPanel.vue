<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Bot,
  Check,
  Copy,
  GitBranch,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  Terminal,
  Workflow,
  Zap,
} from 'lucide-vue-next'
import { useStudioStore } from '@/stores/studioStore'
import {
  MCP_TOOLS_CATALOG,
  N8N_WORKFLOW_BLUEPRINTS,
  type McpCatalogTool,
  type N8nWorkflowBlueprint,
} from '@/data/demoWorkspace'
import { RISK_PALETTE, type TaskStatus } from '@/types/vibegraph'

const store = useStudioStore()

// ── Section Sub-Nav & Ops State ──────────────────────────────────────────────
const opsSection = ref<'all' | 'mcp' | 'dag' | 'n8n'>('all')
const copiedMcpOutput = ref(false)

async function copyMcpOutput() {
  if (!mcpOutputJson.value) return
  try {
    await navigator.clipboard.writeText(mcpOutputJson.value)
    copiedMcpOutput.value = true
    setTimeout(() => {
      copiedMcpOutput.value = false
    }, 1800)
  } catch {
    // ignore clipboard restrictions
  }
}

function formatToolArgs() {
  try {
    const parsed = JSON.parse(toolArgsJson.value || '{}') as unknown
    toolArgsJson.value = JSON.stringify(parsed, null, 2)
    mcpLastMeta.value = null
  } catch (err) {
    mcpLastMeta.value = {
      mode: store.connectionMode === 'live' ? 'live' : 'demo',
      durationMs: 0,
      error: `Invalid JSON arguments: ${err instanceof Error ? err.message : String(err)}`,
    }
  }
}

// ── n8n Automation State ─────────────────────────────────────────────────────
const runningWorkflowId = ref<string | null>(null)
const activeStepHighlight = ref<number>(0)
const lastRunResult = ref<Record<string, string>>({})

async function simulateWorkflow(wf: N8nWorkflowBlueprint) {
  runningWorkflowId.value = wf.id
  for (let i = 0; i < wf.steps.length; i++) {
    activeStepHighlight.value = i
    await new Promise((r) => setTimeout(r, 120))
  }

  const targetFile =
    wf.id === 'wf-01'
      ? 'native/crc-c/src/fast_math.c'
      : wf.id === 'wf-03'
        ? 'services/risk-kotlin/src/main/kotlin/com/vibegraph/fin/risk/RiskPolicyGuard.kt'
        : 'crates/vg-graph/src/impact.rs'

  const outcome = await store.triggerN8nWorkflowSimulation(wf.title, targetFile)
  lastRunResult.value = {
    ...lastRunResult.value,
    [wf.id]: `${outcome.riskLevel} · ${outcome.blastCount} impacted symbols routed to SSE`,
  }
  runningWorkflowId.value = null
}

// ── 29-Tool MCP Inspector ────────────────────────────────────────────────────
const toolCategory = ref<'all' | 'core' | 'legacy'>('all')
const toolSearch = ref('')
const selectedMcpTool = ref<string>('vibegraph_impact')
const toolArgsJson = ref<string>(
  JSON.stringify(MCP_TOOLS_CATALOG[0]?.sampleArgs ?? {}, null, 2),
)
const mcpOutputJson = ref<string>('')
const mcpLastMeta = ref<{ mode: 'live' | 'demo'; durationMs: number; error?: string } | null>(null)
const isInvokingTool = ref(false)
const isSyncingMcp = ref(false)
const copiedSnippet = ref(false)

const coreCount = computed(() => MCP_TOOLS_CATALOG.filter((t) => t.category === 'core').length)
const legacyCount = computed(() => MCP_TOOLS_CATALOG.filter((t) => t.category === 'legacy').length)

const liveToolNameSet = computed(() => new Set(store.mcpLiveTools.map((t) => t.name)))

const mergedTools = computed<McpCatalogTool[]>(() => {
  const catalogNames = new Set(MCP_TOOLS_CATALOG.map((t) => t.name))
  const extraLive = store.mcpLiveTools
    .filter((live) => !catalogNames.has(live.name))
    .map<McpCatalogTool>((live) => ({
      name: live.name,
      category: live.name.startsWith('vibegraph_') ? 'core' : 'legacy',
      route: 'POST /mcp',
      summary: live.description || 'Discovered via live /mcp tools/list',
      sampleArg: 'live',
      sampleArgs: {},
    }))
  return [...MCP_TOOLS_CATALOG, ...extraLive]
})

const filteredTools = computed(() => {
  const q = toolSearch.value.trim().toLowerCase()
  return mergedTools.value.filter((t) => {
    if (toolCategory.value !== 'all' && t.category !== toolCategory.value) return false
    if (!q) return true
    return (
      t.name.toLowerCase().includes(q) ||
      t.summary.toLowerCase().includes(q) ||
      t.route.toLowerCase().includes(q)
    )
  })
})

function selectMcpTool(tool: McpCatalogTool) {
  selectedMcpTool.value = tool.name
  toolArgsJson.value = JSON.stringify(tool.sampleArgs ?? {}, null, 2)
  void invokeSelectedTool(tool.name, tool.sampleArgs ?? {})
}

async function invokeSelectedTool(
  toolName: string = selectedMcpTool.value,
  explicitArgs?: Record<string, unknown>,
) {
  isInvokingTool.value = true
  try {
    let parsedArgs: Record<string, unknown> = explicitArgs ?? {}
    if (!explicitArgs) {
      try {
        const raw = JSON.parse(toolArgsJson.value || '{}') as unknown
        parsedArgs = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
      } catch (err) {
        mcpLastMeta.value = {
          mode: store.connectionMode === 'live' ? 'live' : 'demo',
          durationMs: 0,
          error: `Invalid JSON arguments: ${err instanceof Error ? err.message : String(err)}`,
        }
        return
      }
    }

    const res = await store.invokeMcpTool(toolName, parsedArgs)
    mcpLastMeta.value = { mode: res.mode, durationMs: res.durationMs }
    mcpOutputJson.value = JSON.stringify(
      {
        jsonrpc: '2.0',
        tool: res.tool,
        mode: res.mode,
        durationMs: res.durationMs,
        result: res.payload,
      },
      null,
      2,
    )
  } finally {
    isInvokingTool.value = false
  }
}

async function syncMcpCatalog() {
  isSyncingMcp.value = true
  try {
    await store.syncMcpTools()
  } finally {
    isSyncingMcp.value = false
  }
}

const mcpConfigSnippet = computed(
  () => `{
  "mcpServers": {
    "vibegraph": {
      "type": "streamable-http",
      "url": "${store.serverUrl}/mcp"
    }
  }
}`,
)

const mcpResources = [
  'vibegraph://repo/{name}/context',
  'vibegraph://repo/{name}/clusters',
  'vibegraph://repo/{name}/processes',
  'vibegraph://repo/{name}/pdg',
]
const copiedResourceUri = ref<string | null>(null)

async function copyResourceUri(uri: string) {
  try {
    await navigator.clipboard.writeText(uri.replace('{name}', store.snapshot.repo_id))
    copiedResourceUri.value = uri
    setTimeout(() => {
      if (copiedResourceUri.value === uri) copiedResourceUri.value = null
    }, 1500)
  } catch {
    // ignore clipboard restrictions
  }
}

async function copyMcpConfig() {
  try {
    await navigator.clipboard.writeText(mcpConfigSnippet.value)
    copiedSnippet.value = true
    setTimeout(() => {
      copiedSnippet.value = false
    }, 1800)
  } catch {
    // ignore clipboard restrictions
  }
}

// ── Agent Task DAG Manager (/api/v1/tasks) ───────────────────────────────────
const newTaskTitle = ref('')
const newTaskOwner = ref('worker-agent')
const newTaskRetries = ref(2)

async function registerNewTask() {
  const title = newTaskTitle.value.trim()
  if (!title) return
  const taskId = `task-${Date.now().toString(36)}`
  await store.runTaskDagAction({
    action: 'register',
    task_id: taskId,
    title,
    owner_agent: newTaskOwner.value.trim() || 'worker-agent',
    max_retries: newTaskRetries.value,
  })
  newTaskTitle.value = ''
}

function taskStatusBadgeClass(status: TaskStatus): string {
  switch (status) {
    case 'COMPLETED':
      return 'border-[var(--vg-success-border)] bg-[var(--vg-success-soft)] text-[var(--vg-success-text)]'
    case 'IN_PROGRESS':
      return 'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)] text-[var(--vg-accent)]'
    case 'BLOCKED_ESCALATED':
    case 'BLOCKED_UPSTREAM_ESCALATION':
      return 'border-[var(--vg-danger-border)] bg-[var(--vg-danger-soft)] text-[var(--vg-danger-text)]'
    case 'SUPERSEDED':
      return 'border-[var(--vg-border-hairline)] bg-[var(--vg-surface-3)] text-[var(--vg-ink-muted)]'
    default:
      return 'border-[var(--vg-warning-border)] bg-[var(--vg-warning-soft)] text-[var(--vg-warning-text)]'
  }
}

const opsSectionTabs: Array<{ id: 'all' | 'mcp' | 'dag' | 'n8n'; label: string }> = [
  { id: 'all', label: 'All Ops' },
  { id: 'mcp', label: '29-Tool MCP' },
  { id: 'dag', label: 'Agent Task DAG' },
  { id: 'n8n', label: 'n8n Pipelines' },
]

const opsActivitySummary = computed(() => {
  const parts: string[] = []
  if (store.sseEvents.length > 0) {
    parts.push(`${store.sseEvents.length} ${store.sseEvents.length === 1 ? 'EVENT' : 'EVENTS'}`)
  }
  if (store.tasksDag.tasks.length > 0) {
    parts.push(`${store.tasksDag.tasks.length} ${store.tasksDag.tasks.length === 1 ? 'TASK' : 'TASKS'}`)
  }
  return parts.join(' · ')
})
</script>

<template>
  <div class="studio-scroll flex-1 overflow-y-auto bg-[var(--vg-bg-canvas)] px-4 py-5 sm:px-6">
    <div class="mx-auto max-w-6xl space-y-5">
      <!-- Unified Telemetry Strip (Single hairline-divided container) -->
      <div class="grid grid-cols-1 divide-y divide-[var(--vg-border-hairline)] rounded-[10px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] sm:grid-flow-col sm:auto-cols-fr sm:divide-x sm:divide-y-0">
        <div class="px-4 py-3.5">
          <div class="flex items-center justify-between text-[11px] text-[var(--vg-ink-muted)]">
            <span>vg-server REST API</span>
            <Server class="h-3.5 w-3.5 text-[var(--vg-success)]" />
          </div>
          <div class="mt-1.5 font-mono text-[15px] font-semibold text-[var(--vg-ink-primary)]">
            {{ store.connectionMode === 'live' ? 'ONLINE' : 'DEMO READY' }}
          </div>
          <div class="mt-1 truncate font-mono text-[10px] text-[var(--vg-ink-muted)]">
            {{ store.serverUrl }}/api/v1/*
          </div>
        </div>

        <div class="px-4 py-3.5">
          <div class="flex items-center justify-between text-[11px] text-[var(--vg-ink-muted)]">
            <span>vg-mcp Streamable HTTP</span>
            <Bot class="h-3.5 w-3.5 text-[var(--vg-accent)]" />
          </div>
          <div class="mt-1.5 font-mono text-[15px] font-semibold text-[var(--vg-accent)] tabular-nums">
            {{
              store.mcpReachable
                ? `LIVE · ${store.mcpLatencyMs}ms`
                : `${mergedTools.length} TOOLS READY`
            }}
          </div>
          <div class="mt-1 truncate font-mono text-[10px] text-[var(--vg-ink-muted)]">
            POST {{ store.serverUrl }}/mcp · JSON-RPC 2.0
          </div>
        </div>

        <div v-if="N8N_WORKFLOW_BLUEPRINTS.length > 0" class="px-4 py-3.5">
          <div class="flex items-center justify-between text-[11px] text-[var(--vg-ink-muted)]">
            <span>n8n-nodes-vibegraph</span>
            <Workflow class="h-3.5 w-3.5 text-[var(--vg-warning)]" />
          </div>
          <div class="mt-1.5 font-mono text-[15px] font-semibold text-[var(--vg-warning-text)] tabular-nums">
            {{ N8N_WORKFLOW_BLUEPRINTS.length }} WORKFLOWS
          </div>
          <div class="mt-1 font-mono text-[10px] text-[var(--vg-ink-muted)]">
            Action Node + VibeGraphTrigger SSE
          </div>
        </div>

        <div v-if="opsActivitySummary" data-testid="ops-activity-tile" class="px-4 py-3.5">
          <div class="flex items-center justify-between text-[11px] text-[var(--vg-ink-muted)]">
            <span>SSE &amp; Task DAG</span>
            <Radio class="h-3.5 w-3.5 text-[var(--vg-ink-secondary)]" />
          </div>
          <div class="mt-1.5 font-mono text-[15px] font-semibold text-[var(--vg-ink-primary)] tabular-nums">
            {{ opsActivitySummary }}
          </div>
          <div class="mt-1 font-mono text-[10px] text-[var(--vg-ink-muted)]">
            /api/v1/events/stream &amp; /api/v1/tasks
          </div>
        </div>
      </div>

      <!-- Section Quick Filter Bar -->
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="inline-flex items-center gap-0.5 rounded-[8px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] p-[3px]">
          <button
            v-for="tab in opsSectionTabs"
            :key="tab.id"
            type="button"
            class="h-7 rounded-[6px] border px-2.5 text-[12px] font-medium transition-colors duration-150 cursor-pointer"
            :class="
              opsSection === tab.id
                ? 'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)] text-[var(--vg-ink-primary)]'
                : 'border-transparent text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)]'
            "
            @click="opsSection = tab.id"
          >
            {{ tab.label }}
          </button>
        </div>
        <span class="font-mono text-[11px] text-[var(--vg-ink-muted)]">
          {{ store.serverUrl }} · {{ store.connectionMode === 'live' ? 'Live endpoint' : 'Local simulation' }}
        </span>
      </div>

      <!-- 29-Tool MCP Inspector + Client Config / SSE Feed -->
      <div v-if="opsSection === 'all' || opsSection === 'mcp'" class="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <!-- Interactive 29-Tool Console -->
        <div
          data-testid="mcp-inspector-panel"
          class="lg:col-span-2 rounded-[10px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] p-4 sm:p-5 space-y-3.5"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <Terminal class="h-4 w-4 text-[var(--vg-accent)]" />
              <h2 class="text-[15px] font-semibold tracking-[-0.015em] text-[var(--vg-ink-primary)]">
                vg-mcp 29-Tool Interactive Inspector (POST /mcp &amp; stdio)
              </h2>
            </div>

            <button
              type="button"
              class="vg-btn-ghost flex h-7 items-center gap-1.5 rounded-[6px] px-2.5 text-[11px] font-medium cursor-pointer"
              @click="syncMcpCatalog"
            >
              <RefreshCw class="h-3 w-3" :class="{ 'animate-spin': isSyncingMcp }" />
              <span>Probe tools/list</span>
            </button>
          </div>

          <!-- Category Filter Pills & Tool Search -->
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-1">
              <button
                type="button"
                class="h-7 rounded-[6px] border px-2.5 text-[11px] font-medium transition-colors duration-150 tabular-nums cursor-pointer"
                :class="
                  toolCategory === 'all'
                    ? 'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)] text-[var(--vg-ink-primary)]'
                    : 'border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)]'
                "
                @click="toolCategory = 'all'"
              >
                All ({{ mergedTools.length }})
              </button>
              <button
                v-if="coreCount > 0"
                type="button"
                class="h-7 rounded-[6px] border px-2.5 text-[11px] font-medium transition-colors duration-150 tabular-nums cursor-pointer"
                :class="
                  toolCategory === 'core'
                    ? 'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)] text-[var(--vg-ink-primary)]'
                    : 'border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)]'
                "
                @click="toolCategory = 'core'"
              >
                VibeGraph 2.0 ({{ coreCount }})
              </button>
              <button
                v-if="legacyCount > 0"
                type="button"
                class="h-7 rounded-[6px] border px-2.5 text-[11px] font-medium transition-colors duration-150 tabular-nums cursor-pointer"
                :class="
                  toolCategory === 'legacy'
                    ? 'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)] text-[var(--vg-ink-primary)]'
                    : 'border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)]'
                "
                @click="toolCategory = 'legacy'"
              >
                Legacy Parity ({{ legacyCount }})
              </button>
            </div>

            <div class="relative">
              <Search class="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--vg-ink-muted)]" />
              <input
                v-model="toolSearch"
                type="search"
                placeholder="Filter 29 tools..."
                class="vg-input h-7 w-48 rounded-[6px] pl-8 pr-2.5 font-mono text-[11px]"
              />
            </div>
          </div>

          <!-- Tool Grid -->
          <div class="studio-scroll grid max-h-72 grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
            <button
              v-for="tool in filteredTools"
              :key="tool.name"
              type="button"
              :data-testid="`mcp-tool-${tool.name}`"
              class="rounded-[8px] border p-2.5 text-left transition-colors duration-150 cursor-pointer"
              :class="
                selectedMcpTool === tool.name
                  ? 'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)]'
                  : 'border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] hover:border-[var(--vg-border-default)] hover:bg-[var(--vg-surface-3)]'
              "
              @click="selectMcpTool(tool)"
            >
              <div class="flex items-center justify-between gap-2">
                <span class="truncate font-mono text-[12px] font-semibold text-[var(--vg-accent)]">
                  {{ tool.name }}
                </span>
                <span class="flex shrink-0 items-center gap-1 font-mono text-[9px] text-[var(--vg-ink-muted)]">
                  <span
                    v-if="liveToolNameSet.has(tool.name)"
                    class="h-1.5 w-1.5 rounded-full bg-[var(--vg-success)]"
                    title="Verified live on /mcp"
                  />
                  {{ tool.category === 'core' ? '2.0' : 'legacy' }}
                </span>
              </div>
              <p class="mt-1 line-clamp-2 text-[11px] text-[var(--vg-ink-secondary)]">
                {{ tool.summary }}
              </p>
            </button>
          </div>

          <!-- JSON Arguments & Execute Bar -->
          <div class="rounded-[8px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] p-3 space-y-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="font-mono text-[11px] font-medium text-[var(--vg-ink-primary)]">
                Selected: <span class="text-[var(--vg-accent)]">{{ selectedMcpTool }}</span>
              </span>
              <div class="flex items-center gap-1.5">
                <button
                  type="button"
                  class="vg-btn-ghost h-7 rounded-[6px] px-2 font-mono text-[10px] cursor-pointer"
                  @click="formatToolArgs"
                >
                  Format JSON
                </button>
                <button
                  type="button"
                  data-testid="mcp-invoke-button"
                  :disabled="isInvokingTool"
                  class="vg-btn-primary flex h-7 items-center gap-1.5 rounded-[6px] px-3 text-[11px] font-semibold disabled:opacity-50 cursor-pointer"
                  @click="invokeSelectedTool()"
                >
                  <RefreshCw v-if="isInvokingTool" class="h-3 w-3 animate-spin" />
                  <Play v-else class="h-3 w-3" />
                  <span>Invoke tools/call</span>
                </button>
              </div>
            </div>
            <textarea
              v-model="toolArgsJson"
              rows="3"
              aria-label="MCP JSON arguments"
              class="vg-input w-full rounded-[6px] p-2 font-mono text-[11px]"
            />
            <div
              v-if="mcpLastMeta?.error"
              class="rounded-[6px] border border-[var(--vg-danger-border)] bg-[var(--vg-danger-soft)] px-2.5 py-1.5 font-mono text-[10px] text-[var(--vg-danger-text)]"
            >
              {{ mcpLastMeta.error }}
            </div>
          </div>

          <!-- Formatted JSON-RPC Result -->
          <div
            v-if="mcpOutputJson"
            class="overflow-hidden rounded-[8px] border border-[var(--vg-border-hairline)] bg-[var(--vg-bg-code)]"
          >
            <div class="flex items-center justify-between border-b border-[var(--vg-border-hairline)] px-3 py-1.5 font-mono text-[10px] text-[var(--vg-ink-muted)] tabular-nums">
              <span>
                Response · {{ mcpLastMeta?.mode ?? 'demo' }} ({{ mcpLastMeta?.durationMs ?? 0 }}ms)
              </span>
              <button
                type="button"
                class="vg-btn-ghost flex h-6 min-w-[84px] items-center justify-center gap-1 rounded-[4px] px-2 text-[10px] cursor-pointer"
                @click="copyMcpOutput"
              >
                <Check v-if="copiedMcpOutput" class="h-3 w-3 text-[var(--vg-success)]" />
                <Copy v-else class="h-3 w-3" />
                <span>{{ copiedMcpOutput ? 'Copied' : 'Copy JSON' }}</span>
              </button>
            </div>
            <div class="studio-scroll max-h-60 overflow-auto p-3 font-mono text-[11px] text-[var(--vg-success-text)]">
              <pre class="m-0">{{ mcpOutputJson }}</pre>
            </div>
          </div>
        </div>

        <!-- MCP Client Config & Resource Templates -->
        <div class="rounded-[10px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] p-4 sm:p-5 space-y-4">
          <div>
            <div class="flex items-center justify-between gap-2">
              <span class="text-[13px] font-semibold text-[var(--vg-ink-primary)]">
                MCP Client / n8n Config
              </span>
              <button
                type="button"
                class="vg-btn-ghost flex h-6 min-w-[68px] items-center justify-center gap-1 rounded-[4px] px-2 font-mono text-[10px] cursor-pointer"
                @click="copyMcpConfig"
              >
                <Check v-if="copiedSnippet" class="h-3 w-3 text-[var(--vg-success)]" />
                <Copy v-else class="h-3 w-3" />
                <span>{{ copiedSnippet ? 'Copied' : 'Copy' }}</span>
              </button>
            </div>
            <pre
              class="mt-2 overflow-x-auto rounded-[8px] border border-[var(--vg-border-hairline)] bg-[var(--vg-bg-code)] p-3 font-mono text-[10px] text-[var(--vg-ink-primary)]"
            >{{ mcpConfigSnippet }}</pre>

            <div class="mt-2.5 space-y-1 font-mono text-[10px]">
              <button
                v-for="uri in mcpResources"
                :key="uri"
                type="button"
                class="flex w-full items-center justify-between gap-2 rounded-[6px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] px-2.5 py-1.5 text-left text-[var(--vg-ink-secondary)] transition-colors duration-150 hover:border-[var(--vg-border-default)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
                :title="`Copy ${uri.replace('{name}', store.snapshot.repo_id)}`"
                @click="copyResourceUri(uri)"
              >
                <span class="truncate">{{ uri }}</span>
                <Check v-if="copiedResourceUri === uri" class="h-3 w-3 shrink-0 text-[var(--vg-success)]" />
                <Copy v-else class="h-3 w-3 shrink-0 text-[var(--vg-ink-muted)]" />
              </button>
            </div>
          </div>

          <div
            v-if="store.sseEvents.length > 0"
            data-testid="sse-events-feed"
            class="border-t border-[var(--vg-border-hairline)] pt-3.5 space-y-2"
          >
            <div class="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--vg-ink-primary)]">
              <Activity class="h-3.5 w-3.5 text-[var(--vg-accent)]" />
              <span>Recent SSE Trigger Events</span>
            </div>
            <div class="studio-scroll max-h-60 divide-y divide-[var(--vg-border-hairline)] overflow-y-auto rounded-[8px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)]">
              <div
                v-for="evt in store.sseEvents.slice(0, 6)"
                :key="evt.id"
                class="p-2.5"
              >
                <div class="flex items-center justify-between font-mono text-[10px]">
                  <span class="text-[var(--vg-accent)]">{{ evt.event_type }}</span>
                  <span
                    v-if="evt.risk_level"
                    class="font-semibold"
                    :style="{ color: RISK_PALETTE[evt.risk_level].color }"
                  >
                    {{ evt.risk_level }}
                  </span>
                </div>
                <div class="mt-1 text-[11px] leading-snug text-[var(--vg-ink-secondary)]">
                  {{ evt.summary }}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Agent Task DAG Manager -->
      <div
        v-if="opsSection === 'all' || opsSection === 'dag'"
        data-testid="task-dag-panel"
        class="rounded-[10px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] p-4 sm:p-5 space-y-4"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div class="flex items-center gap-2">
              <GitBranch class="h-4 w-4 text-[var(--vg-accent)]" />
              <h2 class="text-[15px] font-semibold tracking-[-0.015em] text-[var(--vg-ink-primary)]">
                Agent Task DAG Manager (/api/v1/tasks)
              </h2>
            </div>
            <p class="mt-0.5 text-[12px] text-[var(--vg-ink-secondary)]">
              Deterministic retry spawning, escalation isolation, and downstream rescue orchestration across multi-agent pipelines.
            </p>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <input
              v-model="newTaskTitle"
              type="text"
              placeholder="New task title..."
              class="vg-input h-8 w-48 rounded-[6px] px-2.5 text-[12px]"
            />
            <input
              v-model="newTaskOwner"
              type="text"
              placeholder="Owner agent"
              class="vg-input h-8 w-28 rounded-[6px] px-2.5 font-mono text-[12px]"
            />
            <div
              role="group"
              aria-label="Max retries"
              class="flex items-center rounded-[6px] border border-[var(--vg-border-hairline)] bg-[var(--vg-bg-chrome)] p-0.5 font-mono text-[11px]"
            >
              <button
                v-for="r in [1, 2, 3]"
                :key="r"
                type="button"
                class="h-7 rounded-[4px] px-2 font-semibold transition-colors duration-150 tabular-nums cursor-pointer"
                :class="
                  newTaskRetries === r
                    ? 'bg-[var(--vg-accent-soft)] text-[var(--vg-accent)]'
                    : 'text-[var(--vg-ink-muted)] hover:text-[var(--vg-ink-primary)]'
                "
                @click="newTaskRetries = r"
              >
                {{ r }}x
              </button>
            </div>
            <button
              type="button"
              class="vg-btn-primary flex h-8 items-center gap-1 rounded-[6px] px-3 text-[12px] font-semibold cursor-pointer"
              @click="registerNewTask"
            >
              <Plus class="h-3.5 w-3.5" />
              <span>Register</span>
            </button>
          </div>
        </div>

        <p
          v-if="store.tasksDag.tasks.length === 0 && store.tasksDag.events.length === 0"
          class="m-0 text-[12px] text-[var(--vg-ink-muted)]"
        >
          No active tasks in the DAG queue. Register a task above to begin tracking.
        </p>

        <div v-else class="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div
            v-if="store.tasksDag.tasks.length > 0"
            class="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
            :class="store.tasksDag.events.length > 0 ? 'lg:col-span-2' : 'lg:col-span-3'"
          >
            <div
              v-for="task in store.tasksDag.tasks"
              :key="task.id"
              class="flex flex-col justify-between rounded-[8px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] p-3 space-y-2"
            >
              <div>
                <div class="flex items-center justify-between gap-2">
                  <span class="truncate font-mono text-[10px] text-[var(--vg-ink-muted)]">
                    {{ task.id }}
                  </span>
                  <span
                    class="rounded-[4px] border px-1.5 py-0.5 font-mono text-[9px] font-semibold"
                    :class="taskStatusBadgeClass(task.status)"
                  >
                    {{ task.status }}
                  </span>
                </div>
                <div class="mt-1 text-[12px] font-semibold text-[var(--vg-ink-primary)]">
                  {{ task.title }}
                </div>
                <div class="mt-1 flex flex-wrap gap-2 font-mono text-[10px] text-[var(--vg-ink-muted)] tabular-nums">
                  <span>agent: {{ task.owner_agent }}</span>
                  <span v-if="task.retry_count > 0">retries: {{ task.retry_count }}/{{ task.max_retries }}</span>
                </div>
                <div
                  v-if="task.depends_on.length > 0"
                  class="mt-1 truncate font-mono text-[10px] text-[var(--vg-ink-secondary)]"
                >
                  depends_on: {{ task.depends_on.join(', ') }}
                </div>
                <div
                  v-if="task.replacement_task_id"
                  class="mt-1 truncate font-mono text-[10px] text-[var(--vg-accent)]"
                >
                  replacement: {{ task.replacement_task_id }}
                </div>
              </div>

              <div class="flex flex-wrap gap-1.5 border-t border-[var(--vg-border-hairline)] pt-2">
                <button
                  v-if="task.status === 'PENDING' || task.status === 'IN_PROGRESS' || task.status === 'BLOCKED_ON_MERGE'"
                  type="button"
                  class="vg-btn-ghost flex h-6 items-center gap-1 rounded-[4px] px-2 font-mono text-[10px] text-[var(--vg-success-text)] cursor-pointer"
                  @click="store.runTaskDagAction({ action: 'complete', task_id: task.id })"
                >
                  <Check class="h-3 w-3" />
                  <span>Complete</span>
                </button>
                <button
                  v-if="task.status === 'PENDING' || task.status === 'IN_PROGRESS' || task.status === 'BLOCKED_ON_MERGE'"
                  type="button"
                  class="vg-btn-ghost flex h-6 items-center gap-1 rounded-[4px] px-2 font-mono text-[10px] text-[var(--vg-danger-text)] cursor-pointer"
                  @click="store.runTaskDagAction({ action: 'fail', task_id: task.id, reason: 'Triggered simulation failure' })"
                >
                  <AlertTriangle class="h-3 w-3" />
                  <span>Fail / Retry</span>
                </button>
                <button
                  v-if="task.status === 'BLOCKED_ESCALATED'"
                  type="button"
                  class="vg-btn-ghost flex h-6 items-center gap-1 rounded-[4px] px-2 font-mono text-[10px] text-[var(--vg-warning-text)] cursor-pointer"
                  @click="store.runTaskDagAction({ action: 'rescue', task_id: task.id })"
                >
                  <RotateCcw class="h-3 w-3" />
                  <span>Rescue</span>
                </button>
              </div>
            </div>
          </div>

          <div
            v-if="store.tasksDag.events.length > 0"
            data-testid="dag-audit-stream"
            class="rounded-[8px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] p-3 space-y-2"
            :class="store.tasksDag.tasks.length === 0 ? 'lg:col-span-3' : ''"
          >
            <div class="text-[11px] font-semibold text-[var(--vg-ink-secondary)] tabular-nums">
              DAG audit stream ({{ store.tasksDag.events.length }})
            </div>
            <div class="studio-scroll max-h-60 divide-y divide-[var(--vg-border-hairline)] overflow-y-auto rounded-[6px] border border-[var(--vg-border-hairline)] bg-[var(--vg-bg-code)]">
              <div
                v-for="(ev, idx) in store.tasksDag.events.slice(0, 10)"
                :key="'dag-ev-' + idx"
                class="p-2 font-mono text-[10px]"
              >
                <div class="flex justify-between gap-2 text-[var(--vg-accent)]">
                  <span>{{ ev.event_type }}</span>
                  <span class="truncate text-[var(--vg-ink-muted)]">{{ ev.task_id }}</span>
                </div>
                <div class="mt-0.5 text-[var(--vg-ink-secondary)]">{{ ev.details }}</div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- n8n Workflow Automation Suite -->
      <div
        v-if="opsSection === 'all' || opsSection === 'n8n'"
        class="rounded-[10px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] p-4 sm:p-5 space-y-4"
      >
        <div>
          <div class="flex items-center gap-2">
            <Workflow class="h-4 w-4 text-[var(--vg-warning)]" />
            <h2 class="text-[15px] font-semibold tracking-[-0.015em] text-[var(--vg-ink-primary)]">
              n8n AI Agent &amp; Blast-Radius Automation Pipelines (integrations/n8n/workflows/)
            </h2>
          </div>
          <p class="mt-0.5 text-[12px] text-[var(--vg-ink-secondary)]">
            Trigger any pipeline below to dispatch /api/v1/webhooks/git + /api/v1/impact and stream real-time alerts to SSE.
          </p>
        </div>

        <div class="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
          <div
            v-for="wf in N8N_WORKFLOW_BLUEPRINTS"
            :key="wf.id"
            class="flex flex-col justify-between rounded-[8px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] p-4 space-y-3"
          >
            <div>
              <div class="flex items-start justify-between gap-2">
                <div class="min-w-0">
                  <span class="font-mono text-[10px] text-[var(--vg-warning-text)]">{{ wf.filename }}</span>
                  <h3 class="mt-0.5 text-[13px] font-semibold text-[var(--vg-ink-primary)]">{{ wf.title }}</h3>
                </div>
                <button
                  type="button"
                  :disabled="runningWorkflowId === wf.id"
                  class="vg-btn-primary flex h-7 min-w-[100px] shrink-0 items-center justify-center gap-1 rounded-[6px] px-2.5 text-[11px] font-semibold disabled:opacity-50 cursor-pointer"
                  @click="simulateWorkflow(wf)"
                >
                  <Zap v-if="runningWorkflowId === wf.id" class="h-3.5 w-3.5" />
                  <Play v-else class="h-3.5 w-3.5" />
                  <span>{{ runningWorkflowId === wf.id ? 'Running…' : 'Trigger Run' }}</span>
                </button>
              </div>

              <p class="mt-1.5 text-[12px] leading-relaxed text-[var(--vg-ink-secondary)]">{{ wf.description }}</p>

              <!-- Visual n8n Node DAG Chain -->
              <div class="mt-3 flex flex-wrap items-center gap-1.5">
                <template v-for="(stepName, sIdx) in wf.steps" :key="stepName">
                  <span
                    class="rounded-[5px] border px-2 py-0.5 font-mono text-[10px] transition-colors duration-150"
                    :class="
                      runningWorkflowId === wf.id && activeStepHighlight === sIdx
                        ? 'border-[var(--vg-accent)] bg-[var(--vg-accent-soft)] text-[var(--vg-ink-primary)]'
                        : 'border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] text-[var(--vg-ink-secondary)]'
                    "
                  >
                    {{ stepName }}
                  </span>
                  <ArrowRight
                    v-if="sIdx < wf.steps.length - 1"
                    class="h-3 w-3 shrink-0 text-[var(--vg-ink-muted)]"
                  />
                </template>
              </div>
            </div>

            <div class="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--vg-border-hairline)] pt-2.5 font-mono text-[10px] tabular-nums">
              <div class="flex flex-wrap gap-1">
                <span
                  v-for="tool in wf.mcpToolsUsed"
                  :key="tool"
                  class="rounded-[4px] border border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)] px-1.5 py-0.5 text-[var(--vg-accent)]"
                >
                  {{ tool }}
                </span>
              </div>
              <span
                v-if="lastRunResult[wf.id]"
                class="flex items-center gap-1 font-semibold text-[var(--vg-success-text)]"
              >
                <Check class="h-3 w-3 shrink-0" />
                <span>{{ lastRunResult[wf.id] }}</span>
              </span>
              <span v-else-if="wf.avgLatencyMs > 0 || wf.runs24h > 0" class="text-[var(--vg-ink-muted)]">
                <template v-if="wf.avgLatencyMs > 0">avg {{ wf.avgLatencyMs }}ms</template>
                <template v-if="wf.avgLatencyMs > 0 && wf.runs24h > 0"> · </template>
                <template v-if="wf.runs24h > 0">{{ wf.runs24h }} runs/24h</template>
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
