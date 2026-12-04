<script setup lang="ts">
import { computed } from 'vue'
import { ChevronLeft, ChevronRight, Code2, GitBranch, X } from 'lucide-vue-next'
import { describeUnifiedFlow, type UnifiedFlowStep } from '@/lib/flowTracer'
import { useStudioStore } from '@/stores/studioStore'
import { getHttpMethodStyle, getSymbolKindColor } from '@/types/vibegraph'

const store = useStudioStore()
const flow = computed(() => store.activeFlowItem)
const summary = computed(() => (flow.value ? describeUnifiedFlow(flow.value) : ''))
const methodBadge = computed(() => (flow.value ? getHttpMethodStyle(flow.value.httpMethod) : null))

function openStepSource(step: UnifiedFlowStep) {
  if (!step.filePath) return
  store.openSourceViewer({
    id: step.nodeId,
    name: step.name,
    file_path: step.filePath,
    start_line: step.line || 1,
    end_line: step.line || 1,
  })
}

function shortPath(path: string): string {
  if (!path) return ''
  const norm = path.replace(/\\/g, '/')
  const parts = norm.split('/')
  return parts.length <= 2 ? norm : parts.slice(-2).join('/')
}
</script>

<template>
  <section
    v-if="flow"
    data-testid="flow-detail-card"
    aria-label="Execution flow detail"
    class="vg-glass-dense flex min-h-0 flex-1 flex-col rounded-[10px] p-3.5"
  >
    <!-- Header -->
    <header class="flex items-center justify-between gap-2">
      <div class="flex items-center gap-1.5">
        <GitBranch class="h-3.5 w-3.5 text-[var(--vg-accent)]" />
        <h2 class="m-0 text-[13px] font-semibold tracking-[-0.01em] text-[var(--vg-ink-primary)]">
          Data flow
        </h2>
      </div>
      <button
        type="button"
        data-testid="close-flow-detail-btn"
        class="vg-btn-ghost flex h-6 w-6 items-center justify-center rounded-[5px] cursor-pointer"
        title="Exit flow view (Esc)"
        aria-label="Exit flow view"
        @click="store.clearFlow()"
      >
        <X class="h-3.5 w-3.5" />
      </button>
    </header>

    <!-- Title + Method + Domain -->
    <div class="mt-2.5">
      <h3 class="m-0 break-words text-[14.5px] font-semibold leading-snug text-[var(--vg-ink-primary)]">
        {{ flow.title }}
      </h3>
      <div class="mt-1.5 flex flex-wrap items-center gap-1.5">
        <span
          v-if="methodBadge"
          class="inline-flex h-5 items-center rounded-[4px] border px-1.5 font-mono text-[10px] font-semibold uppercase"
          :style="{
            borderColor: methodBadge.border,
            backgroundColor: methodBadge.bg,
            color: methodBadge.text,
          }"
        >
          {{ flow.httpMethod || 'FLOW' }}
        </span>
        <span
          v-if="flow.domain"
          class="rounded-[4px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--vg-ink-secondary)]"
        >
          {{ flow.domain }}
        </span>
      </div>
    </div>

    <!-- Route box -->
    <div
      v-if="flow.routePath"
      class="mt-2 rounded-[6px] border border-[var(--vg-border-hairline)] bg-[var(--vg-bg-canvas)]/70 px-2.5 py-1.5 font-mono text-[11px] text-[var(--vg-ink-secondary)] break-all"
    >
      {{ flow.routePath }}
    </div>

    <p v-if="summary" class="mt-2 m-0 text-[11.5px] leading-relaxed text-[var(--vg-ink-secondary)]">
      {{ summary }}
    </p>

    <!-- Prev / Next Step Bar -->
    <div
      class="mt-2.5 flex items-center justify-between gap-2 rounded-[7px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)]/70 p-1"
    >
      <button
        type="button"
        class="vg-btn-ghost flex h-7 items-center gap-1 rounded-[5px] px-2 text-[11.5px] font-medium cursor-pointer"
        @click="store.stepFlow(-1)"
      >
        <ChevronLeft class="h-3.5 w-3.5" />
        Prev
      </button>
      <span class="font-mono text-[11px] font-medium text-[var(--vg-ink-primary)] tabular-nums">
        Step {{ store.activeFlowStepIndex + 1 }} / {{ flow.steps.length }}
      </span>
      <button
        type="button"
        class="vg-btn-ghost flex h-7 items-center gap-1 rounded-[5px] px-2 text-[11.5px] font-medium cursor-pointer"
        @click="store.stepFlow(1)"
      >
        Next
        <ChevronRight class="h-3.5 w-3.5" />
      </button>
    </div>

    <!-- Numbered Step List -->
    <ol class="studio-scroll mt-2.5 m-0 min-h-0 flex-1 list-none space-y-1 overflow-y-auto p-0 pr-0.5">
      <li
        v-for="(step, idx) in flow.steps"
        :key="`${step.nodeId}-${idx}`"
        class="group flex items-start gap-2 rounded-[7px] border px-2 py-1.5"
        :class="
          idx === store.activeFlowStepIndex
            ? 'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)]'
            : 'border-transparent hover:border-[var(--vg-border-hairline)] hover:bg-[var(--vg-surface-2)]'
        "
      >
        <button
          type="button"
          class="flex min-w-0 flex-1 items-start gap-2 text-left cursor-pointer"
          @click="store.focusFlowStep(step.nodeId, idx)"
        >
          <span
            class="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-semibold tabular-nums"
            :class="
              idx === store.activeFlowStepIndex
                ? 'bg-[var(--vg-accent)] text-[#090B10]'
                : 'bg-[var(--vg-surface-3)] text-[var(--vg-ink-secondary)]'
            "
          >
            {{ idx + 1 }}
          </span>
          <span class="min-w-0 flex-1">
            <span class="flex items-center gap-1.5">
              <span
                class="h-1.5 w-1.5 shrink-0 rounded-full"
                :style="{ backgroundColor: getSymbolKindColor(step.kind) }"
              />
              <span class="truncate text-[12px] font-medium text-[var(--vg-ink-primary)]">
                {{ step.name }}
              </span>
            </span>
            <span class="mt-0.5 flex items-center gap-1.5 text-[10.5px] text-[var(--vg-ink-muted)]">
              <span class="shrink-0 font-mono uppercase">{{ step.springLayer || step.kind }}</span>
              <span v-if="step.filePath" class="truncate font-mono">
                · {{ shortPath(step.filePath) }}
              </span>
            </span>
          </span>
        </button>

        <button
          v-if="step.filePath"
          type="button"
          class="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] text-[var(--vg-ink-muted)] opacity-0 group-hover:opacity-100 hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
          title="View source code"
          aria-label="View source code"
          @click.stop="openStepSource(step)"
        >
          <Code2 class="h-3 w-3" />
        </button>
      </li>
    </ol>

    <!-- Footer -->
    <footer
      v-if="flow.stepCount > 0 || flow.fileCount > 0"
      class="mt-2.5 flex shrink-0 items-center justify-between border-t border-[var(--vg-border-hairline)] pt-2 font-mono text-[11px] text-[var(--vg-ink-muted)] tabular-nums"
    >
      <span v-if="flow.stepCount > 0">{{ flow.stepCount }} {{ flow.stepCount === 1 ? 'step' : 'steps' }}</span>
      <span v-if="flow.fileCount > 0">{{ flow.fileCount }} {{ flow.fileCount === 1 ? 'file' : 'files' }}</span>
    </footer>
  </section>
</template>
