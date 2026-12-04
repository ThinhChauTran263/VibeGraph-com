<script setup lang="ts">
withDefaults(
  defineProps<{
    size?: number
  }>(),
  { size: 22 },
)
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 28 28"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <rect
      x="0.75"
      y="0.75"
      width="26.5"
      height="26.5"
      rx="6.5"
      fill="var(--vg-surface-2)"
      stroke="var(--vg-border-default)"
      stroke-width="1.2"
    />
    <path
      d="M8.5 14 L18.5 8.8 M8.5 14 L18.5 19.2 M18.5 8.8 L18.5 19.2"
      stroke="var(--vg-accent)"
      stroke-width="1.6"
      stroke-linecap="round"
      stroke-opacity="0.72"
    />
    <circle cx="8.5" cy="14" r="3" fill="var(--vg-accent)" />
    <circle cx="18.5" cy="8.8" r="2.6" fill="#F59E0B" />
    <circle cx="18.5" cy="19.2" r="2.6" fill="#22C55E" />
  </svg>
</template>
