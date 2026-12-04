<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ChevronDown, HelpCircle } from 'lucide-vue-next'

const STORAGE_KEY = 'vibegraph.next.controlsOpen'
const isOpen = ref(true)

function toggle() {
  isOpen.value = !isOpen.value
  try {
    localStorage.setItem(STORAGE_KEY, isOpen.value ? '1' : '0')
  } catch {
    // ignore
  }
}

onMounted(() => {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved === '0') {
      isOpen.value = false
      return
    }
    if (saved === '1') {
      isOpen.value = true
      return
    }
  } catch {
    // ignore
  }
  if (typeof window !== 'undefined' && window.innerWidth < 1280) {
    isOpen.value = false
  }
})
</script>

<template>
  <div class="pointer-events-auto absolute bottom-3 left-3 z-20 select-none">
    <div
      v-if="isOpen"
      data-testid="controls-hint-card"
      class="vg-glass w-[196px] rounded-[10px] px-3 py-2.5"
    >
      <button
        type="button"
        class="flex w-full items-center justify-between text-[11px] font-semibold text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
        aria-expanded="true"
        @click="toggle"
      >
        <span>Controls</span>
        <ChevronDown class="h-3.5 w-3.5 text-[var(--vg-ink-muted)]" />
      </button>

      <ul class="mt-2 m-0 list-none space-y-1.5 p-0">
        <li class="flex items-center gap-2">
          <kbd class="vg-kbd w-5 shrink-0">L</kbd>
          <div class="min-w-0 leading-tight">
            <div class="text-[11px] font-medium text-[var(--vg-ink-primary)]">Left click</div>
            <div class="text-[10px] text-[var(--vg-ink-muted)]">Select / Drag</div>
          </div>
        </li>
        <li class="flex items-center gap-2">
          <kbd class="vg-kbd w-5 shrink-0">R</kbd>
          <div class="min-w-0 leading-tight">
            <div class="text-[11px] font-medium text-[var(--vg-ink-primary)]">Right / Mid</div>
            <div class="text-[10px] text-[var(--vg-ink-muted)]">Pan canvas</div>
          </div>
        </li>
        <li class="flex items-center gap-2">
          <kbd class="vg-kbd w-5 shrink-0">S</kbd>
          <div class="min-w-0 leading-tight">
            <div class="text-[11px] font-medium text-[var(--vg-ink-primary)]">Scroll wheel</div>
            <div class="text-[10px] text-[var(--vg-ink-muted)]">Zoom in / out</div>
          </div>
        </li>
      </ul>
    </div>

    <button
      v-else
      type="button"
      data-testid="controls-hint-toggle"
      class="vg-glass flex h-8 items-center gap-1.5 rounded-[8px] px-2.5 text-[11.5px] font-medium text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
      aria-expanded="false"
      @click="toggle"
    >
      <HelpCircle class="h-3.5 w-3.5 text-[var(--vg-ink-muted)]" />
      <span>Controls</span>
    </button>
  </div>
</template>
