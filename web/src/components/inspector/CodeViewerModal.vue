<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { AlertCircle, Check, Code2, Copy, ExternalLink, Loader2, WrapText, X } from 'lucide-vue-next'
import { highlightCodeLine } from '@/lib/codeHighlight'
import { vgClient } from '@/services/vgApi'
import { useStudioStore } from '@/stores/studioStore'
import type { SourceFileResponse } from '@/types/vibegraph'

const store = useStudioStore()
const loading = ref(false)
const loadingMore = ref(false)
const copied = ref(false)
const wrapLines = ref(false)
const sourceDoc = ref<SourceFileResponse | null>(null)
const errorNotice = ref<string | null>(null)
const codeScrollEl = ref<HTMLElement | null>(null)

const target = computed(() => store.sourceViewerNode)
const isOpen = computed(() => Boolean(target.value))

const highlightStart = computed(() => target.value?.start_line ?? null)
const highlightEnd = computed(() => {
  const start = target.value?.start_line ?? null
  if (!start) return null
  const end = target.value?.end_line ?? start
  return Math.max(start, end)
})

const renderedLines = computed(() => {
  const doc = sourceDoc.value
  if (!doc || !doc.content) return []
  const rawLines = doc.content.split(/\r?\n/)
  const baseLine = Math.max(1, doc.start_line || 1)
  const lang = doc.language ?? target.value?.language ?? null
  return rawLines.map((text, idx) => {
    const lineNo = baseLine + idx
    const isTarget =
      highlightStart.value !== null &&
      highlightEnd.value !== null &&
      lineNo >= highlightStart.value &&
      lineNo <= highlightEnd.value
    return {
      lineNo,
      isTarget,
      isFirstTarget: highlightStart.value === lineNo,
      html: highlightCodeLine(text, lang),
    }
  })
})

const canLoadEarlier = computed(() => (sourceDoc.value?.start_line ?? 1) > 1)
const canLoadMore = computed(() => {
  const doc = sourceDoc.value
  if (!doc) return false
  return doc.total_lines > 0 && doc.end_line < doc.total_lines
})

function buildFallbackSource(): SourceFileResponse | null {
  const t = target.value
  if (!t) return null

  const ctx = store.symbolContext
  if (ctx && (ctx.symbol.id === t.id || ctx.symbol.file_path === t.file_path)) {
    const content = ctx.source_content || ctx.source_snippet
    if (content && content.trim().length > 0) {
      const lines = content.split(/\r?\n/)
      const start = ctx.source_content ? 1 : Math.max(1, (t.start_line ?? 1) - 2)
      return {
        repo_id: store.snapshot.repo_id,
        path: t.file_path,
        relative_path: t.file_path,
        language: t.language ?? ctx.symbol.language,
        content,
        start_line: start,
        end_line: start + lines.length - 1,
        total_lines: start + lines.length - 1,
        found: true,
        warnings: ['Showing indexed context snippet (full file API unavailable).'],
      }
    }
  }

  const snapNode = t.id
    ? store.snapshot.nodes.find((n) => n.id === t.id)
    : store.snapshot.nodes.find((n) => n.file_path === t.file_path)
  const metaSrc = snapNode?.metadata?.source
  if (metaSrc && metaSrc.trim().length > 0) {
    const lines = metaSrc.split(/\r?\n/)
    const start = Math.max(1, t.start_line ?? 1)
    return {
      repo_id: store.snapshot.repo_id,
      path: t.file_path,
      relative_path: t.file_path,
      language: t.language ?? snapNode?.language ?? null,
      content: metaSrc,
      start_line: start,
      end_line: start + lines.length - 1,
      total_lines: start + lines.length - 1,
      found: true,
    }
  }
  return null
}

async function scrollToTargetLine() {
  await nextTick()
  const host = codeScrollEl.value
  if (!host) return
  const targetEl = host.querySelector<HTMLElement>('[data-target-line="first"]')
  if (targetEl) {
    targetEl.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior })
  }
}

async function loadWindow(startLine: number, endLine: number, appendMode: 'replace' | 'prepend' | 'append') {
  const t = target.value
  if (!t) return
  if (appendMode === 'replace') {
    loading.value = true
    errorNotice.value = null
  } else {
    loadingMore.value = true
  }

  try {
    if (store.connectionMode === 'live') {
      const res = await vgClient.fetchSource({
        repo_id: store.snapshot.repo_id,
        path: t.file_path,
        start_line: startLine,
        end_line: endLine,
      })
      if (res && res.found && res.content !== undefined) {
        if (appendMode === 'replace' || !sourceDoc.value) {
          sourceDoc.value = res
          await scrollToTargetLine()
        } else if (appendMode === 'append') {
          sourceDoc.value = {
            ...res,
            start_line: sourceDoc.value.start_line,
            content: `${sourceDoc.value.content}\n${res.content}`,
          }
        } else if (appendMode === 'prepend') {
          sourceDoc.value = {
            ...res,
            end_line: sourceDoc.value.end_line,
            content: `${res.content}\n${sourceDoc.value.content}`,
          }
        }
        return
      }
    }

    if (appendMode === 'replace') {
      const fallback = buildFallbackSource()
      if (fallback) {
        sourceDoc.value = fallback
        await scrollToTargetLine()
      } else {
        sourceDoc.value = null
        errorNotice.value =
          store.connectionMode === 'live'
            ? `Source file "${t.file_path}" could not be read on disk from vg-server.`
            : 'Full file source requires a live vg-server connection.'
      }
    }
  } finally {
    loading.value = false
    loadingMore.value = false
  }
}

function loadEarlierLines() {
  const doc = sourceDoc.value
  if (!doc || doc.start_line <= 1 || loadingMore.value) return
  const nextEnd = doc.start_line - 1
  const nextStart = Math.max(1, nextEnd - 199)
  void loadWindow(nextStart, nextEnd, 'prepend')
}

function loadMoreLines() {
  const doc = sourceDoc.value
  if (!doc || loadingMore.value) return
  const nextStart = doc.end_line + 1
  const nextEnd = Math.min(doc.total_lines || nextStart + 199, nextStart + 199)
  void loadWindow(nextStart, nextEnd, 'append')
}

async function copyCode() {
  if (!sourceDoc.value?.content) return
  try {
    await navigator.clipboard.writeText(sourceDoc.value.content)
    copied.value = true
    setTimeout(() => {
      copied.value = false
    }, 1800)
  } catch {
    // ignore
  }
}

function closeModal() {
  store.closeSourceViewer()
}

function onKeyDown(e: KeyboardEvent) {
  if (!isOpen.value) return
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    closeModal()
  }
}

watch(
  target,
  (next) => {
    if (!next) {
      sourceDoc.value = null
      errorNotice.value = null
      if (typeof document !== 'undefined') document.body.style.overflow = ''
      window.removeEventListener('keydown', onKeyDown, true)
      return
    }
    if (typeof document !== 'undefined') document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', onKeyDown, true)
    const start = next.start_line && next.start_line > 0 ? Math.max(1, next.start_line - 45) : 1
    const end =
      next.end_line && next.end_line > 0
        ? Math.max(start + 180, next.end_line + 90)
        : start + 220
    void loadWindow(start, end, 'replace')
  },
  { immediate: true },
)

onUnmounted(() => {
  if (typeof document !== 'undefined') document.body.style.overflow = ''
  window.removeEventListener('keydown', onKeyDown, true)
})
</script>

<template>
  <Teleport to="body">
    <Transition name="vg-modal">
      <div
        v-if="isOpen && target"
        data-testid="code-viewer-modal"
        role="dialog"
        aria-modal="true"
        :aria-label="`Source code for ${target.name}`"
        class="fixed inset-0 z-[100] flex items-center justify-center bg-transparent p-0 md:p-5"
        @click.self="closeModal"
      >
        <div
          class="flex h-full w-full flex-col overflow-hidden border-[var(--vg-border-strong)] bg-[var(--vg-surface-1)] md:h-[min(84vh,780px)] md:w-[min(980px,94vw)] md:rounded-[12px] md:border"
          style="box-shadow: 0 20px 60px rgba(0, 0, 0, 0.22), 0 0 0 1px var(--vg-border-default)"
        >
          <!-- Modal Header -->
          <header
            class="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--vg-border-hairline)] bg-[var(--vg-bg-chrome)] px-4 py-3"
          >
            <div class="flex min-w-0 items-center gap-2.5">
              <div
                class="flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)]"
              >
                <Code2 class="h-3.5 w-3.5 text-[var(--vg-accent)]" />
              </div>
              <div class="min-w-0">
                <div class="flex items-center gap-2">
                  <h2 class="m-0 truncate text-[13.5px] font-semibold text-[var(--vg-ink-primary)]">
                    {{ target.name }}
                  </h2>
                  <span
                    v-if="sourceDoc?.language || target.language"
                    class="shrink-0 rounded-[4px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[var(--vg-ink-secondary)]"
                  >
                    {{ sourceDoc?.language || target.language }}
                  </span>
                  <span
                    v-if="highlightStart"
                    class="shrink-0 font-mono text-[11px] text-[var(--vg-accent)] tabular-nums"
                  >
                    L{{ highlightStart
                    }}<template v-if="highlightEnd && highlightEnd !== highlightStart"
                      >–{{ highlightEnd }}</template
                    >
                  </span>
                </div>
                <p
                  class="m-0 truncate font-mono text-[11px] text-[var(--vg-ink-muted)]"
                  :title="sourceDoc?.relative_path || target.file_path"
                >
                  {{ sourceDoc?.relative_path || target.file_path }}
                </p>
              </div>
            </div>

            <div class="flex shrink-0 items-center gap-1.5">
              <button
                v-if="store.embedMode || store.bridgeConnected"
                type="button"
                data-testid="code-viewer-open-editor-btn"
                class="vg-btn-ghost flex h-8 items-center justify-center gap-1.5 rounded-[7px] border border-[var(--vg-border-default)] px-2.5 text-[12px] font-medium cursor-pointer"
                @click="store.emitOpenInEditor(target)"
              >
                <ExternalLink class="h-3.5 w-3.5" />
                <span class="hidden sm:inline">Editor</span>
              </button>
              <button
                type="button"
                data-testid="code-viewer-wrap-btn"
                :aria-pressed="wrapLines"
                class="vg-btn-ghost flex h-8 min-w-[82px] items-center justify-center gap-1.5 rounded-[7px] border px-2.5 text-[12px] font-medium cursor-pointer"
                :class="
                  wrapLines
                    ? 'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)] text-[var(--vg-ink-primary)]'
                    : 'border-[var(--vg-border-default)]'
                "
                @click="wrapLines = !wrapLines"
              >
                <WrapText class="h-3.5 w-3.5" />
                <span>{{ wrapLines ? 'Wrap: On' : 'Wrap: Off' }}</span>
              </button>
              <button
                type="button"
                data-testid="code-viewer-copy-btn"
                :disabled="!sourceDoc?.content"
                class="vg-btn-ghost flex h-8 min-w-[82px] items-center justify-center gap-1.5 rounded-[7px] border border-[var(--vg-border-default)] px-2.5 text-[12px] font-medium disabled:opacity-40 cursor-pointer"
                @click="copyCode"
              >
                <Check v-if="copied" class="h-3.5 w-3.5 text-[var(--vg-success)]" />
                <Copy v-else class="h-3.5 w-3.5" />
                <span>{{ copied ? 'Copied' : 'Copy' }}</span>
              </button>
              <button
                type="button"
                data-testid="code-viewer-close-btn"
                class="vg-btn-ghost flex h-8 w-8 items-center justify-center rounded-[7px] cursor-pointer"
                title="Close (Esc)"
                aria-label="Close source viewer"
                @click="closeModal"
              >
                <X class="h-4 w-4" />
              </button>
            </div>
          </header>

          <!-- Warning / Truncation Strip -->
          <div
            v-if="sourceDoc?.warnings?.length || sourceDoc?.truncated"
            class="flex shrink-0 items-center gap-2 border-b border-[var(--vg-border-hairline)] bg-[var(--vg-warning-soft)] px-4 py-1.5 text-[11.5px] text-[var(--vg-warning)]"
          >
            <AlertCircle class="h-3.5 w-3.5 shrink-0" />
            <span class="truncate">
              {{ sourceDoc?.warnings?.[0] || sourceDoc?.truncation_reason || 'Large file truncated to requested window.' }}
            </span>
          </div>

          <!-- Code Viewport -->
          <div
            ref="codeScrollEl"
            class="studio-scroll relative min-h-0 flex-1 overflow-auto bg-[var(--vg-bg-canvas)]"
          >
            <div v-if="loading" class="flex h-full items-center justify-center gap-2 text-[12.5px] text-[var(--vg-ink-muted)]">
              <Loader2 class="h-4 w-4 animate-spin text-[var(--vg-accent)]" />
              <span>Loading source code...</span>
            </div>

            <div
              v-else-if="errorNotice || renderedLines.length === 0"
              class="flex h-full flex-col items-center justify-center gap-2 px-6 text-center"
            >
              <AlertCircle class="h-5 w-5 text-[var(--vg-ink-muted)]" />
              <p class="m-0 max-w-md text-[12.5px] text-[var(--vg-ink-secondary)]">
                {{ errorNotice || 'No source lines available for this symbol.' }}
              </p>
            </div>

            <div v-else class="py-2">
              <div v-if="canLoadEarlier" class="mb-1.5 flex justify-center">
                <button
                  type="button"
                  :disabled="loadingMore"
                  class="vg-btn-ghost rounded-[6px] border border-[var(--vg-border-hairline)] px-3 py-1 font-mono text-[11px] cursor-pointer"
                  @click="loadEarlierLines"
                >
                  {{ loadingMore ? 'Loading...' : 'Load earlier lines' }}
                </button>
              </div>

              <table class="w-full border-collapse font-mono text-[12.5px] leading-[1.6]">
                <tbody>
                  <tr
                    v-for="row in renderedLines"
                    :key="row.lineNo"
                    :data-target-line="row.isFirstTarget ? 'first' : row.isTarget ? 'in-range' : undefined"
                    :style="row.isTarget ? { backgroundColor: 'var(--vg-line-highlight-bg)' } : undefined"
                  >
                    <td
                      class="sticky left-0 w-[56px] min-w-[56px] select-none border-r border-[var(--vg-border-hairline)] bg-[var(--vg-bg-canvas)] px-3 text-right text-[11px] tabular-nums"
                      :class="
                        row.isTarget
                          ? 'border-l-2 border-l-[var(--vg-accent)] text-[var(--vg-ink-primary)] font-medium'
                          : 'text-[var(--vg-ink-disabled)]'
                      "
                    >
                      {{ row.lineNo }}
                    </td>
                    <td
                      class="px-4 text-[var(--vg-ink-primary)]"
                      :class="wrapLines ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'"
                      v-html="row.html"
                    />
                  </tr>
                </tbody>
              </table>

              <div v-if="canLoadMore" class="mt-2 flex justify-center">
                <button
                  type="button"
                  :disabled="loadingMore"
                  class="vg-btn-ghost rounded-[6px] border border-[var(--vg-border-hairline)] px-3 py-1 font-mono text-[11px] cursor-pointer"
                  @click="loadMoreLines"
                >
                  {{ loadingMore ? 'Loading...' : 'Load more lines' }}
                </button>
              </div>
            </div>
          </div>

          <!-- Footer -->
          <footer
            class="flex shrink-0 items-center justify-between border-t border-[var(--vg-border-hairline)] bg-[var(--vg-bg-chrome)] px-4 py-2 font-mono text-[11px] text-[var(--vg-ink-muted)] tabular-nums"
          >
            <span v-if="sourceDoc">
              Lines {{ sourceDoc.start_line }}–{{ sourceDoc.end_line }}
              <template v-if="sourceDoc.total_lines > 0"> of {{ sourceDoc.total_lines }}</template>
            </span>
            <span v-else>{{ target.file_path }}</span>
            <span>Press Esc to close</span>
          </footer>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
