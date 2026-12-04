<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { Check, ChevronDown, Search, X } from 'lucide-vue-next'

export interface VgSelectOption {
  value: string | number
  label: string
  badge?: string
  badgeColor?: string
  hint?: string
  meta?: string
}

const props = withDefaults(
  defineProps<{
    modelValue: string | number
    options: VgSelectOption[]
    placeholder?: string
    ariaLabel?: string
    searchable?: boolean
    searchPlaceholder?: string
    size?: 'xs' | 'sm' | 'md'
    align?: 'left' | 'right'
    menuWidthClass?: string
    disabled?: boolean
  }>(),
  {
    placeholder: 'Select...',
    ariaLabel: undefined,
    searchable: false,
    searchPlaceholder: 'Filter options...',
    size: 'sm',
    align: 'left',
    menuWidthClass: 'min-w-[180px]',
    disabled: false,
  },
)

const emit = defineEmits<{
  (e: 'update:modelValue', value: string | number): void
  (e: 'change', value: string | number): void
}>()

const triggerRef = ref<HTMLButtonElement | null>(null)
const menuRef = ref<HTMLDivElement | null>(null)
const searchInputRef = ref<HTMLInputElement | null>(null)
const isOpen = ref(false)
const searchQuery = ref('')
const highlightedIndex = ref(0)
const menuPosition = ref({ top: 0, left: 0, width: 200, maxHeight: 280, origin: 'top left' })

const showSearch = computed(() => props.searchable || props.options.length > 10)

const selectedOption = computed(
  () => props.options.find((opt) => opt.value === props.modelValue) ?? null,
)

const filteredOptions = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  if (!q) return props.options
  return props.options.filter(
    (opt) =>
      opt.label.toLowerCase().includes(q) ||
      (opt.badge && opt.badge.toLowerCase().includes(q)) ||
      (opt.hint && opt.hint.toLowerCase().includes(q)) ||
      (opt.meta && opt.meta.toLowerCase().includes(q)),
  )
})

const triggerPaddingClass = computed(() => {
  if (props.size === 'xs') return 'h-7 px-2 text-[11px] rounded-[6px] gap-1.5'
  if (props.size === 'md') return 'h-9 px-3 text-[13px] rounded-[6px] gap-2'
  return 'h-8 px-2.5 text-[12px] rounded-[6px] gap-1.5'
})

function updateMenuPosition() {
  const el = triggerRef.value
  if (!el || typeof window === 'undefined') return
  const rect = el.getBoundingClientRect()
  const vw = window.innerWidth || 1280
  const vh = window.innerHeight || 720
  const minW = Math.max(rect.width, showSearch.value ? 240 : 156)
  const desiredWidth = Math.min(vw - 24, Math.max(minW, rect.width))

  let left = props.align === 'right' ? rect.right - desiredWidth : rect.left
  left = Math.max(12, Math.min(left, vw - desiredWidth - 12))

  const spaceBelow = vh - rect.bottom - 14
  const spaceAbove = rect.top - 14
  const openUpward = spaceBelow < 200 && spaceAbove > spaceBelow
  const maxHeight = Math.max(150, Math.min(300, openUpward ? spaceAbove : spaceBelow))
  const top = openUpward
    ? Math.max(12, rect.top - Math.min(maxHeight, 260) - 6)
    : rect.bottom + 5
  const origin = `${openUpward ? 'bottom' : 'top'} ${props.align === 'right' ? 'right' : 'left'}`

  menuPosition.value = { top, left, width: desiredWidth, maxHeight, origin }
}

async function openMenu() {
  if (props.disabled) return
  isOpen.value = true
  searchQuery.value = ''
  const idx = props.options.findIndex((opt) => opt.value === props.modelValue)
  highlightedIndex.value = idx >= 0 ? idx : 0
  updateMenuPosition()
  await nextTick()
  updateMenuPosition()
  if (showSearch.value) {
    searchInputRef.value?.focus({ preventScroll: true })
  }
}

function closeMenu() {
  isOpen.value = false
  searchQuery.value = ''
}

function toggleMenu() {
  if (isOpen.value) closeMenu()
  else void openMenu()
}

function selectOption(opt: VgSelectOption) {
  emit('update:modelValue', opt.value)
  emit('change', opt.value)
  closeMenu()
  triggerRef.value?.focus({ preventScroll: true })
}

let triggerObserver: ResizeObserver | null = null

function scrollHighlightedIntoView() {
  void nextTick(() => {
    const optEl = menuRef.value?.querySelector(`[data-vg-opt-idx="${highlightedIndex.value}"]`)
    if (optEl instanceof HTMLElement && typeof optEl.scrollIntoView === 'function') {
      optEl.scrollIntoView({ block: 'nearest' })
    }
  })
}

function handleKeydown(e: KeyboardEvent) {
  if (!isOpen.value) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      void openMenu()
    }
    return
  }

  const list = filteredOptions.value
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    closeMenu()
    triggerRef.value?.focus({ preventScroll: true })
  } else if (e.key === 'ArrowDown') {
    e.preventDefault()
    if (list.length > 0) {
      highlightedIndex.value = (highlightedIndex.value + 1) % list.length
      scrollHighlightedIntoView()
    }
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    if (list.length > 0) {
      highlightedIndex.value = (highlightedIndex.value - 1 + list.length) % list.length
      scrollHighlightedIntoView()
    }
  } else if (e.key === 'Enter') {
    e.preventDefault()
    const picked = list[highlightedIndex.value]
    if (picked) selectOption(picked)
  } else if (e.key === 'Tab') {
    closeMenu()
  }
}

function handleOutsidePointerDown(e: PointerEvent) {
  if (!isOpen.value) return
  const target = e.target as Node | null
  if (!target) return
  if (triggerRef.value?.contains(target) || menuRef.value?.contains(target)) return
  closeMenu()
}

function handleWindowKeydown(e: KeyboardEvent) {
  if (!isOpen.value) return
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopImmediatePropagation()
    e.stopPropagation()
    closeMenu()
    triggerRef.value?.focus({ preventScroll: true })
  }
}

function handleViewportUpdate() {
  if (isOpen.value) updateMenuPosition()
}

watch(filteredOptions, (next) => {
  if (highlightedIndex.value >= next.length) {
    highlightedIndex.value = Math.max(0, next.length - 1)
  }
})

onMounted(() => {
  window.addEventListener('pointerdown', handleOutsidePointerDown, true)
  window.addEventListener('keydown', handleWindowKeydown, true)
  window.addEventListener('resize', handleViewportUpdate)
  window.addEventListener('scroll', handleViewportUpdate, true)
  if (triggerRef.value && typeof ResizeObserver !== 'undefined') {
    triggerObserver = new ResizeObserver(() => {
      if (isOpen.value) updateMenuPosition()
    })
    triggerObserver.observe(triggerRef.value)
  }
})

onUnmounted(() => {
  triggerObserver?.disconnect()
  triggerObserver = null
  window.removeEventListener('pointerdown', handleOutsidePointerDown, true)
  window.removeEventListener('keydown', handleWindowKeydown, true)
  window.removeEventListener('resize', handleViewportUpdate)
  window.removeEventListener('scroll', handleViewportUpdate, true)
})
</script>

<template>
  <div class="relative inline-flex w-full min-w-0 max-w-full">
    <button
      ref="triggerRef"
      type="button"
      role="combobox"
      :aria-label="ariaLabel"
      :aria-expanded="isOpen"
      :disabled="disabled"
      class="vg-input flex w-full min-w-0 items-center justify-between text-left cursor-pointer disabled:opacity-45"
      :class="[
        triggerPaddingClass,
        isOpen ? 'border-[var(--vg-accent)]' : 'hover:border-[var(--vg-border-strong)]',
      ]"
      @click="toggleMenu"
      @keydown="handleKeydown"
    >
      <span class="flex min-w-0 flex-1 items-center gap-1.5">
        <span
          v-if="selectedOption?.badge"
          class="inline-flex shrink-0 items-center gap-1 rounded-[4px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] px-1.5 py-0.5 font-mono text-[9px] font-semibold text-[var(--vg-ink-primary)]"
        >
          <span
            v-if="selectedOption.badgeColor"
            class="h-1.5 w-1.5 rounded-full"
            :style="{ backgroundColor: selectedOption.badgeColor }"
          />
          {{ selectedOption.badge }}
        </span>
        <span
          v-else-if="selectedOption?.badgeColor"
          class="h-2 w-2 shrink-0 rounded-full"
          :style="{ backgroundColor: selectedOption.badgeColor }"
        />
        <span class="truncate font-medium text-[var(--vg-ink-primary)]">
          {{ selectedOption?.label ?? placeholder }}
        </span>
        <span
          v-if="selectedOption?.meta"
          class="shrink-0 font-mono text-[10px] text-[var(--vg-ink-muted)] tabular-nums"
        >
          {{ selectedOption.meta }}
        </span>
      </span>
      <ChevronDown
        class="h-3.5 w-3.5 shrink-0 text-[var(--vg-ink-muted)] transition-transform duration-150"
        :class="{ 'rotate-180 text-[var(--vg-accent)]': isOpen }"
      />
    </button>

    <Teleport to="body">
      <Transition name="vg-panel">
        <div
          v-if="isOpen"
          ref="menuRef"
          role="listbox"
          class="vg-glass-dense fixed z-[90] flex flex-col overflow-hidden rounded-[10px]"
          :class="menuWidthClass"
          :style="{
            top: `${menuPosition.top}px`,
            left: `${menuPosition.left}px`,
            width: `${menuPosition.width}px`,
            maxHeight: `${menuPosition.maxHeight}px`,
            transformOrigin: menuPosition.origin,
          }"
          @keydown="handleKeydown"
        >
          <div
            v-if="showSearch"
            class="flex items-center gap-1.5 border-b border-[var(--vg-border-hairline)] bg-[var(--vg-bg-chrome)] px-2.5 py-2"
          >
            <Search class="h-3.5 w-3.5 shrink-0 text-[var(--vg-ink-muted)]" />
            <input
              ref="searchInputRef"
              v-model="searchQuery"
              type="text"
              :placeholder="searchPlaceholder"
              class="min-w-0 flex-1 bg-transparent text-[12px] text-[var(--vg-ink-primary)] placeholder:text-[var(--vg-ink-muted)] focus:outline-none"
            />
            <button
              v-if="searchQuery"
              type="button"
              class="rounded p-0.5 text-[var(--vg-ink-muted)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
              aria-label="Clear filter"
              @click="searchQuery = ''"
            >
              <X class="h-3 w-3" />
            </button>
          </div>

          <div class="studio-scroll flex-1 overflow-y-auto p-1 space-y-0.5">
            <button
              v-for="(opt, idx) in filteredOptions"
              :key="String(opt.value)"
              :data-vg-opt-idx="idx"
              type="button"
              role="option"
              :aria-selected="opt.value === modelValue"
              class="flex w-full items-center justify-between gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[12px] cursor-pointer"
              :class="[
                opt.value === modelValue
                  ? 'bg-[var(--vg-accent-soft)] text-[var(--vg-ink-primary)] font-medium'
                  : idx === highlightedIndex
                    ? 'bg-[var(--vg-surface-3)] text-[var(--vg-ink-primary)]'
                    : 'text-[var(--vg-ink-secondary)] hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)]',
              ]"
              @mouseenter="highlightedIndex = idx"
              @click="selectOption(opt)"
            >
              <div class="flex min-w-0 flex-1 items-center gap-2">
                <span
                  v-if="opt.badge"
                  class="inline-flex shrink-0 items-center gap-1 rounded-[4px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] px-1.5 py-0.5 font-mono text-[9px] font-semibold text-[var(--vg-ink-primary)]"
                >
                  <span
                    v-if="opt.badgeColor"
                    class="h-1.5 w-1.5 rounded-full"
                    :style="{ backgroundColor: opt.badgeColor }"
                  />
                  {{ opt.badge }}
                </span>
                <span
                  v-else-if="opt.badgeColor"
                  class="h-2 w-2 shrink-0 rounded-full"
                  :style="{ backgroundColor: opt.badgeColor }"
                />

                <div class="min-w-0 flex-1">
                  <div class="truncate">{{ opt.label }}</div>
                  <div
                    v-if="opt.hint"
                    class="truncate font-mono text-[10px] text-[var(--vg-ink-muted)]"
                  >
                    {{ opt.hint }}
                  </div>
                </div>
              </div>

              <div class="flex shrink-0 items-center gap-1.5">
                <span
                  v-if="opt.meta"
                  class="font-mono text-[10px] text-[var(--vg-ink-muted)] tabular-nums"
                >
                  {{ opt.meta }}
                </span>
                <Check
                  v-if="opt.value === modelValue"
                  class="h-3.5 w-3.5 text-[var(--vg-accent)]"
                />
              </div>
            </button>

            <div
              v-if="filteredOptions.length === 0"
              class="px-3 py-4 text-center text-[11px] text-[var(--vg-ink-muted)]"
            >
              No matching options.
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>
