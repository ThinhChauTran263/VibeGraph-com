<script setup lang="ts">
import { computed } from 'vue'
import FlowDetailCard from '@/components/inspector/FlowDetailCard.vue'
import ImpactAnalysisCard from '@/components/inspector/ImpactAnalysisCard.vue'
import NodeDetailCard from '@/components/inspector/NodeDetailCard.vue'
import { useStudioStore } from '@/stores/studioStore'

const store = useStudioStore()

const isVisible = computed(
  () => store.rightDockOpen && (Boolean(store.activeFlowItem) || Boolean(store.selectedNode)),
)
</script>

<template>
  <Transition name="vg-inspector">
    <aside
      v-if="isVisible"
      data-testid="right-inspector-stack"
      aria-label="Symbol and impact inspector"
      class="pointer-events-auto absolute top-3 right-3 bottom-3 z-30 flex w-[min(332px,calc(100vw-24px))] flex-col"
    >
      <FlowDetailCard v-if="store.activeFlowItem" />
      <div
        v-else-if="store.selectedNode"
        class="studio-scroll flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto pr-0.5"
      >
        <NodeDetailCard />
        <ImpactAnalysisCard />
      </div>
    </aside>
  </Transition>
</template>
