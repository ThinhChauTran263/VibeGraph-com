<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  Code2,
  Copy,
  Crosshair,
  Download,
  FileText,
  FolderGit2,
  Layers,
  Maximize2,
  Minimize2,
  RefreshCw,
  Sun,
  Tag,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-vue-next'
import VgSelect, { type VgSelectOption } from '@/components/ui/VgSelect.vue'
import {
  computeElkArchitectureLayout,
  type ElkArchitectureScene,
  type ElkPositionedGroup,
} from '@/lib/graph/elkArchitectureLayout'
import {
  buildClientUmlUseCaseModel,
  renderUmlUseCaseSvg,
  synthesizeViews,
} from '@/lib/graph/umlUseCaseSvg'
import { useStudioStore } from '@/stores/studioStore'
import type {
  StudioTheme,
  SymbolNode,
  UmlActor,
  UmlRelation,
  UmlUseCaseElement,
  UmlUseCaseModel,
  UmlUseCaseView,
} from '@/types/vibegraph'

const store = useStudioStore()

type DiagramStudioMode = 'uml' | 'elk'

const diagramMode = ref<DiagramStudioMode>('uml')
const isFullscreen = ref(false)
const paperBg = ref(false)
const showNotes = ref(false)

const copiedPlantUml = ref(false)
const copiedMermaid = ref(false)

const umlStageRef = ref<HTMLDivElement | null>(null)
const umlFullscreenStageRef = ref<HTMLDivElement | null>(null)
const elkStageRef = ref<HTMLDivElement | null>(null)
const elkFullscreenStageRef = ref<HTMLDivElement | null>(null)

// ── UML Use Case State & Projection ──────────────────────────────────────────
const umlSelectedViewIndex = ref<number>(-1)
const umlZoom = ref<number>(1)
const umlPan = ref({ x: 0, y: 0 })
const isPanningUml = ref(false)
let umlPanOrigin = { px: 0, py: 0, sx: 0, sy: 0 }

type RawUmlView = Partial<UmlUseCaseView> & {
  id?: string
  kind?: string
  name?: string
  actorIds?: string[]
  useCaseIds?: string[]
  relationCount?: number
}

function resolveUmlView(
  raw: RawUmlView,
  parentActors: UmlActor[],
  parentUseCases: UmlUseCaseElement[],
  parentRelations: UmlRelation[],
): UmlUseCaseView {
  const actorById = new Map(parentActors.map((a) => [a.id, a]))
  const ucById = new Map(parentUseCases.map((u) => [u.id, u]))

  const hasObjectUseCases = Array.isArray(raw.useCases) && raw.useCases.length > 0
  const useCases: UmlUseCaseElement[] = hasObjectUseCases
    ? raw.useCases!
    : Array.isArray(raw.useCaseIds)
      ? raw.useCaseIds
          .map((id) => ucById.get(id))
          .filter((u): u is UmlUseCaseElement => Boolean(u))
      : Array.isArray(raw.useCases)
        ? raw.useCases
        : []

  const ucIdSet = new Set(useCases.map((u) => u.id))

  const hasObjectActors = Array.isArray(raw.actors) && raw.actors.length > 0
  let actors: UmlActor[] = hasObjectActors
    ? raw.actors!
    : Array.isArray(raw.actorIds)
      ? raw.actorIds
          .map((id) => actorById.get(id))
          .filter((a): a is UmlActor => Boolean(a))
      : Array.isArray(raw.actors)
        ? raw.actors
        : []

  if (actors.length === 0 && ucIdSet.size > 0) {
    const inferredActorIds = new Set<string>()
    for (const rel of parentRelations) {
      if (ucIdSet.has(rel.to) && actorById.has(rel.from)) {
        inferredActorIds.add(rel.from)
      }
    }
    actors = Array.from(inferredActorIds)
      .map((id) => actorById.get(id))
      .filter((a): a is UmlActor => Boolean(a))
  }

  const actorIdSet = new Set(actors.map((a) => a.id))

  const relations: UmlRelation[] = Array.isArray(raw.relations)
    ? raw.relations
    : parentRelations.filter(
        (r) =>
          (actorIdSet.has(r.from) && ucIdSet.has(r.to)) ||
          (ucIdSet.has(r.from) && ucIdSet.has(r.to)) ||
          (actorIdSet.has(r.from) && actorIdSet.has(r.to)),
      )

  return {
    viewType: raw.viewType ?? raw.kind ?? 'domain',
    title: raw.title ?? raw.name ?? raw.id ?? 'Projection',
    actors,
    useCases,
    relations,
  }
}

const umlModel = computed<UmlUseCaseModel>(() => {
  const fromDiagram = store.umlDiagramModel
  const fromArch = store.architectureReport?.umlUseCase
  const base =
    fromDiagram &&
    ((fromDiagram.useCases?.length ?? 0) > 0 || (fromDiagram.actors?.length ?? 0) > 0)
      ? fromDiagram
      : fromArch && ((fromArch.useCases?.length ?? 0) > 0 || (fromArch.actors?.length ?? 0) > 0)
        ? fromArch
        : buildClientUmlUseCaseModel(store.snapshot, store.architectureReport)

  const actors = Array.isArray(base.actors) ? base.actors : []
  const useCases = Array.isArray(base.useCases) ? base.useCases : []
  const relations = Array.isArray(base.relations) ? base.relations : []
  const rawViews = Array.isArray(base.views) ? (base.views as RawUmlView[]) : []

  const normalizedViews: UmlUseCaseView[] =
    rawViews.length > 0
      ? rawViews.map((v) => resolveUmlView(v, actors, useCases, relations))
      : actors.length > 0 || useCases.length > 0
        ? synthesizeViews(actors, useCases, relations)
        : []

  return {
    ...base,
    actors,
    useCases,
    relations,
    views: normalizedViews,
  }
})

const umlViewOptions = computed<VgSelectOption[]>(() => {
  const totalUc = umlModel.value.useCases?.length ?? 0
  return [
    {
      value: -1,
      label: 'Full diagram',
      meta: totalUc > 0 ? `${totalUc} UC` : undefined,
    },
    ...(umlModel.value.views ?? []).map((v, idx) => {
      const raw = v as RawUmlView
      const kind = (v.viewType ?? raw.kind ?? 'domain').toLowerCase()
      const ucCount = v.useCases?.length ?? raw.useCaseIds?.length ?? 0
      return {
        value: idx,
        label: v.title ?? raw.name ?? raw.id ?? `View ${idx + 1}`,
        badge: kind === 'actor' ? 'ACTOR' : kind === 'overview' ? 'OVERVIEW' : 'DOMAIN',
        meta: ucCount > 0 ? `${ucCount} UC` : undefined,
      }
    }),
  ]
})

const activeUmlProjection = computed<UmlUseCaseModel>(() => {
  const model = umlModel.value
  const views = model.views ?? []
  if (umlSelectedViewIndex.value >= 0 && views[umlSelectedViewIndex.value]) {
    const view = resolveUmlView(
      views[umlSelectedViewIndex.value] as RawUmlView,
      model.actors ?? [],
      model.useCases ?? [],
      model.relations ?? [],
    )
    return {
      ...model,
      systemName: view.title,
      actors: view.actors,
      useCases: view.useCases,
      relations: view.relations,
    }
  }
  return model
})

const effectiveUmlTheme = computed<StudioTheme>(() => (paperBg.value ? 'light' : store.theme))

const renderedUmlSvg = computed<string>(() =>
  renderUmlUseCaseSvg(activeUmlProjection.value, { theme: effectiveUmlTheme.value }),
)

const deduplicatedWarnings = computed<string[]>(() => {
  const all = [
    ...(umlModel.value.warnings ?? []),
    ...(store.architectureReport?.warnings ?? []),
  ]
  return Array.from(new Set(all.map((w) => w.trim()).filter(Boolean)))
})

const diagramTelemetryItems = computed<string[]>(() => {
  const out: string[] = []
  if (diagramMode.value === 'uml') {
    const proj = activeUmlProjection.value
    if (proj.actors.length > 0) {
      out.push(`${proj.actors.length} ${proj.actors.length === 1 ? 'actor' : 'actors'}`)
    }
    if (proj.useCases.length > 0) {
      out.push(`${proj.useCases.length} ${proj.useCases.length === 1 ? 'use case' : 'use cases'}`)
    }
    if (proj.relations.length > 0) {
      out.push(`${proj.relations.length} ${proj.relations.length === 1 ? 'relation' : 'relations'}`)
    }
  } else if (elkScene.value) {
    const scene = elkScene.value
    if (scene.groups.length > 0) {
      out.push(`${scene.groups.length} ${scene.groups.length === 1 ? 'group' : 'groups'}`)
    }
    if (scene.cards.length > 0) {
      out.push(`${scene.cards.length} ${scene.cards.length === 1 ? 'symbol' : 'symbols'}`)
    }
    if (scene.edges.length > 0) {
      out.push(`${scene.edges.length} ${scene.edges.length === 1 ? 'edge' : 'edges'}`)
    }
  }
  return out
})

function activeUmlStageEl(): HTMLDivElement | null {
  return isFullscreen.value ? umlFullscreenStageRef.value : umlStageRef.value
}

function fitUmlToStage() {
  const svg = renderedUmlSvg.value
  const wMatch = /width="(\d+)"/.exec(svg)
  const hMatch = /height="(\d+)"/.exec(svg)
  const svgW = wMatch ? Number(wMatch[1]) : 0
  const svgH = hMatch ? Number(hMatch[1]) : 0
  const box = activeUmlStageEl()?.getBoundingClientRect()
  if (box && box.width > 40 && box.height > 40 && svgW > 0 && svgH > 0) {
    const scale = Math.min(
      1.05,
      Math.max(0.2, Math.min((box.width - 56) / svgW, (box.height - 64) / svgH)),
    )
    umlZoom.value = Math.round(scale * 100) / 100
    umlPan.value = { x: 0, y: 0 }
    return
  }
  umlZoom.value = 1
  umlPan.value = { x: 0, y: 0 }
}

function setUmlZoom100() {
  umlZoom.value = 1
  umlPan.value = { x: 0, y: 0 }
}

function adjustUmlZoom(factor: number, clientX?: number, clientY?: number) {
  const nextZoom = Math.min(4.5, Math.max(0.2, Math.round(umlZoom.value * factor * 100) / 100))
  const box = activeUmlStageEl()?.getBoundingClientRect()
  if (box && clientX !== undefined && clientY !== undefined && umlZoom.value > 0) {
    const cx = box.left + box.width / 2
    const cy = box.top + box.height / 2
    const dx = clientX - cx - umlPan.value.x
    const dy = clientY - cy - umlPan.value.y
    const ratio = nextZoom / umlZoom.value
    umlPan.value = {
      x: Math.round((clientX - cx - dx * ratio) * 10) / 10,
      y: Math.round((clientY - cy - dy * ratio) * 10) / 10,
    }
  }
  umlZoom.value = nextZoom
}

function onUmlWheel(e: WheelEvent) {
  adjustUmlZoom(e.deltaY < 0 ? 1.15 : 0.87, e.clientX, e.clientY)
}

function onUmlPointerDown(e: PointerEvent) {
  if (e.button !== 0 && e.button !== 1) return
  isPanningUml.value = true
  ;(e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId)
  umlPanOrigin = {
    px: e.clientX,
    py: e.clientY,
    sx: umlPan.value.x,
    sy: umlPan.value.y,
  }
}

function onUmlPointerMove(e: PointerEvent) {
  if (!isPanningUml.value) return
  umlPan.value = {
    x: umlPanOrigin.sx + (e.clientX - umlPanOrigin.px),
    y: umlPanOrigin.sy + (e.clientY - umlPanOrigin.py),
  }
}

function onUmlPointerUp(e: PointerEvent) {
  if (!isPanningUml.value) return
  isPanningUml.value = false
  ;(e.currentTarget as HTMLElement | null)?.releasePointerCapture?.(e.pointerId)
}

function onUmlViewChange(val: string | number) {
  umlSelectedViewIndex.value = Number(val)
}

async function switchUmlMode(mode: 'detailed' | 'grouped') {
  umlSelectedViewIndex.value = -1
  await store.refreshUseCaseDiagram(mode)
  await nextTick()
  fitUmlToStage()
}

// ── PlantUML / Mermaid / SVG / PNG Export Helpers ────────────────────────────
function sanitizeId(raw: string, prefix: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_]/g, '_')
  return cleaned ? `${prefix}_${cleaned}` : `${prefix}_item`
}

function buildPlantUmlSyntax(model: UmlUseCaseModel): string {
  if (umlSelectedViewIndex.value === -1 && model.plantUmlSyntax?.trim()) {
    return model.plantUmlSyntax.trim()
  }
  const lines: string[] = ['@startuml', 'left to right direction']
  const idMap = new Map<string, string>()

  for (const actor of model.actors) {
    const alias = sanitizeId(actor.id, 'act')
    idMap.set(actor.id, alias)
    lines.push(`actor "${actor.name.replace(/"/g, '\\"')}" as ${alias}`)
  }

  lines.push(`rectangle "${(model.systemName || 'System').replace(/"/g, '\\"')}" {`)
  for (const uc of model.useCases) {
    const alias = sanitizeId(uc.id, 'uc')
    idMap.set(uc.id, alias)
    lines.push(`  usecase "${uc.name.replace(/"/g, '\\"')}" as ${alias}`)
  }
  lines.push('}')

  for (const rel of model.relations) {
    const from = idMap.get(rel.from)
    const to = idMap.get(rel.to)
    if (!from || !to) continue
    if (rel.type === 'include') {
      lines.push(`${from} ..> ${to} : <<include>>`)
    } else if (rel.type === 'extend') {
      lines.push(`${from} ..> ${to} : <<extend>>`)
    } else if (rel.type === 'generalization') {
      lines.push(`${from} --|> ${to}`)
    } else {
      lines.push(`${from} --> ${to}`)
    }
  }

  lines.push('@enduml')
  return lines.join('\n')
}

function buildMermaidSyntax(model: UmlUseCaseModel): string {
  if (
    umlSelectedViewIndex.value === -1 &&
    model.mermaidSyntax &&
    model.mermaidSyntax.trim().split('\n').length > 2
  ) {
    return model.mermaidSyntax.trim()
  }
  const escM = (s: string) => s.replace(/"/g, "'")
  const lines: string[] = ['flowchart LR']
  const idMap = new Map<string, string>()

  for (const actor of model.actors) {
    const alias = sanitizeId(actor.id, 'act')
    idMap.set(actor.id, alias)
    lines.push(`  ${alias}["${escM(actor.name)}"]`)
  }

  lines.push(`  subgraph sys["${escM(model.systemName || 'System')}"]`)
  for (const uc of model.useCases) {
    const alias = sanitizeId(uc.id, 'uc')
    idMap.set(uc.id, alias)
    lines.push(`    ${alias}(["${escM(uc.name)}"])`)
  }
  lines.push('  end')

  for (const rel of model.relations) {
    const from = idMap.get(rel.from)
    const to = idMap.get(rel.to)
    if (!from || !to) continue
    if (rel.type === 'include') {
      lines.push(`  ${from} -. include .-> ${to}`)
    } else if (rel.type === 'extend') {
      lines.push(`  ${from} -. extend .-> ${to}`)
    } else if (rel.type === 'generalization') {
      lines.push(`  ${from} ==> ${to}`)
    } else {
      lines.push(`  ${from} --> ${to}`)
    }
  }

  return lines.join('\n')
}

async function copyPlantUml() {
  const text = buildPlantUmlSyntax(activeUmlProjection.value)
  try {
    await navigator.clipboard.writeText(text)
    copiedPlantUml.value = true
    window.setTimeout(() => {
      copiedPlantUml.value = false
    }, 1800)
  } catch {
    // clipboard unavailable
  }
}

async function copyMermaid() {
  const text = buildMermaidSyntax(activeUmlProjection.value)
  try {
    await navigator.clipboard.writeText(text)
    copiedMermaid.value = true
    window.setTimeout(() => {
      copiedMermaid.value = false
    }, 1800)
  } catch {
    // clipboard unavailable
  }
}

function triggerFileDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.download = filename
  a.href = url
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function downloadUmlSvg() {
  const svgStr = renderedUmlSvg.value
  if (!svgStr) return
  const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' })
  triggerFileDownload(blob, `${store.snapshot.repo_id}-use-case-uml.svg`)
}

function downloadUmlPng() {
  const svgStr = renderedUmlSvg.value
  if (!svgStr || typeof Image === 'undefined') return
  const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const img = new Image()
  img.onload = () => {
    const scale = 2
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, img.width * scale)
    canvas.height = Math.max(1, img.height * scale)
    const ctx = canvas.getContext('2d')
    if (ctx) {
      ctx.fillStyle = paperBg.value
        ? '#ECEFF4'
        : store.theme === 'dark'
          ? '#090B10'
          : '#F4F6F9'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.scale(scale, scale)
      ctx.drawImage(img, 0, 0)
      const a = document.createElement('a')
      a.download = `${store.snapshot.repo_id}-use-case-uml.png`
      a.href = canvas.toDataURL('image/png')
      a.click()
    }
    URL.revokeObjectURL(url)
  }
  img.onerror = () => URL.revokeObjectURL(url)
  img.src = url
}

// ── Architecture (ELK) State & Layout ────────────────────────────────────────
const ELK_NODE_CAP = 320
const elkScene = shallowRef<ElkArchitectureScene | null>(null)
const isComputingElk = ref(false)
const elkTransform = ref({ x: 32, y: 32, scale: 0.9 })
const isPanningElk = ref(false)
const hoveredElkCardId = ref<string | null>(null)
const selectedElkCardId = ref<string | null>(null)
let elkPanOrigin = { px: 0, py: 0, sx: 0, sy: 0, moved: false }
let elkSeq = 0

const elkInputSlice = computed(() => {
  const baseNodes = store.filteredNodes.filter((n) => n.kind !== 'file')
  const sourceNodes = baseNodes.length > 0 ? baseNodes : store.filteredNodes
  const totalAvailable = sourceNodes.length
  if (totalAvailable <= ELK_NODE_CAP) {
    return {
      nodes: sourceNodes,
      edges: store.filteredEdges,
      capped: false,
      totalAvailable,
    }
  }

  const degree = new Map<string, number>()
  for (const e of store.filteredEdges) {
    degree.set(e.source_id, (degree.get(e.source_id) ?? 0) + 1)
    degree.set(e.target_id, (degree.get(e.target_id) ?? 0) + 1)
  }

  const pinned = new Set<string>()
  if (store.selectedNodeId) pinned.add(store.selectedNodeId)
  if (store.activeProcess) {
    for (const s of store.activeProcess.steps) pinned.add(s.symbol_id)
  }
  for (const id of store.highlightedImpactMap.keys()) pinned.add(id)

  const ranked = [...sourceNodes].sort((a, b) => {
    const pinDiff = Number(pinned.has(b.id)) - Number(pinned.has(a.id))
    if (pinDiff !== 0) return pinDiff
    const degDiff = (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0)
    if (degDiff !== 0) return degDiff
    return a.name.localeCompare(b.name)
  })

  const nodes = ranked.slice(0, ELK_NODE_CAP)
  const idSet = new Set(nodes.map((n) => n.id))
  const edges = store.filteredEdges.filter((e) => idSet.has(e.source_id) && idSet.has(e.target_id))
  return { nodes, edges, capped: true, totalAvailable }
})

const selectedElkNode = computed<SymbolNode | null>(() => {
  const id = selectedElkCardId.value
  if (!id) return null
  return elkScene.value?.cards.find((c) => c.id === id)?.node ?? null
})

const activeElkFocusId = computed(() => hoveredElkCardId.value ?? selectedElkCardId.value)

const activeElkConnectedSet = computed(() => {
  const focus = activeElkFocusId.value
  const scene = elkScene.value
  const set = new Set<string>()
  if (!focus || !scene) return set
  set.add(focus)
  for (const edge of scene.edges) {
    if (edge.sourceId === focus || edge.targetId === focus) {
      set.add(edge.sourceId)
      set.add(edge.targetId)
    }
  }
  return set
})

function activeElkStageEl(): HTMLDivElement | null {
  return isFullscreen.value ? elkFullscreenStageRef.value : elkStageRef.value
}

function fitElkScene() {
  const scene = elkScene.value
  const box = activeElkStageEl()?.getBoundingClientRect()
  if (!scene || !box || box.width <= 0 || box.height <= 0) return
  const padX = 40
  const padY = 48
  const availW = Math.max(200, box.width - padX * 2)
  const availH = Math.max(180, box.height - padY * 2)
  const scale = Math.min(1.05, Math.max(0.08, Math.min(availW / scene.width, availH / scene.height)))
  const x = (box.width - scene.width * scale) / 2
  const y = (box.height - scene.height * scale) / 2
  elkTransform.value = { x, y, scale }
}

function setElkZoom100() {
  const scene = elkScene.value
  const box = activeElkStageEl()?.getBoundingClientRect()
  if (!scene || !box) {
    elkTransform.value = { x: 32, y: 32, scale: 1 }
    return
  }
  elkTransform.value = {
    scale: 1,
    x: Math.round((box.width - scene.width) / 2),
    y: Math.round((box.height - scene.height) / 2),
  }
}

function focusElkGroup(grp: ElkPositionedGroup) {
  const box = activeElkStageEl()?.getBoundingClientRect()
  if (!box || box.width <= 0 || box.height <= 0) return
  const availW = Math.max(200, box.width - 72)
  const availH = Math.max(180, box.height - 96)
  const nextScale = Math.min(1.3, Math.max(0.25, Math.min(availW / grp.width, availH / grp.height)))
  const cx = grp.x + grp.width / 2
  const cy = grp.y + grp.height / 2
  elkTransform.value = {
    scale: nextScale,
    x: box.width / 2 - cx * nextScale,
    y: box.height / 2 - cy * nextScale,
  }
}

function zoomElkAroundPoint(factor: number, clientX?: number, clientY?: number) {
  const box = activeElkStageEl()?.getBoundingClientRect()
  if (!box) return
  const nextScale = Math.min(3.2, Math.max(0.08, elkTransform.value.scale * factor))
  const mx = clientX !== undefined ? clientX - box.left : box.width / 2
  const my = clientY !== undefined ? clientY - box.top : box.height / 2
  const ratio = nextScale / elkTransform.value.scale
  elkTransform.value = {
    scale: nextScale,
    x: mx - (mx - elkTransform.value.x) * ratio,
    y: my - (my - elkTransform.value.y) * ratio,
  }
}

function onElkWheel(e: WheelEvent) {
  zoomElkAroundPoint(e.deltaY < 0 ? 1.15 : 0.87, e.clientX, e.clientY)
}

function onElkStagePointerDown(e: PointerEvent) {
  if (e.button !== 0 && e.button !== 1) return
  if ((e.target as HTMLElement)?.closest('[data-elk-card]')) return
  isPanningElk.value = true
  ;(e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId)
  elkPanOrigin = {
    px: e.clientX,
    py: e.clientY,
    sx: elkTransform.value.x,
    sy: elkTransform.value.y,
    moved: false,
  }
}

function onElkStagePointerMove(e: PointerEvent) {
  if (!isPanningElk.value) return
  const dx = e.clientX - elkPanOrigin.px
  const dy = e.clientY - elkPanOrigin.py
  if (Math.hypot(dx, dy) > 4) elkPanOrigin.moved = true
  elkTransform.value = {
    ...elkTransform.value,
    x: elkPanOrigin.sx + dx,
    y: elkPanOrigin.sy + dy,
  }
}

function onElkStagePointerUp(e: PointerEvent) {
  if (!isPanningElk.value) return
  const wasClick = !elkPanOrigin.moved
  isPanningElk.value = false
  ;(e.currentTarget as HTMLElement | null)?.releasePointerCapture?.(e.pointerId)
  if (wasClick) {
    selectedElkCardId.value = null
  }
}

async function recomputeElkScene() {
  if (diagramMode.value !== 'elk') return
  const seq = ++elkSeq
  isComputingElk.value = true
  try {
    const slice = elkInputSlice.value
    const scene = await computeElkArchitectureLayout({
      nodes: slice.nodes,
      edges: slice.edges,
      clusters: store.snapshot.clusters,
      activeProcess: store.activeProcess,
      impactMap: store.highlightedImpactMap,
      direction: store.elkDirection,
      groupBy: store.elkGroupBy,
      theme: store.theme,
    })
    if (seq !== elkSeq) return
    elkScene.value = scene
    await nextTick()
    fitElkScene()
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => fitElkScene())
    }
  } finally {
    if (seq === elkSeq) isComputingElk.value = false
  }
}

function escXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function downloadElkSvg() {
  const scene = elkScene.value
  if (!scene || scene.cards.length === 0) return
  const dark = store.theme === 'dark'
  const bg = dark ? '#090B10' : '#F4F6F9'
  const groupFill = dark ? '#10141D' : '#FFFFFF'
  const cardFill = dark ? '#161B26' : '#F7F9FC'
  const cardStroke = dark ? 'rgba(226,232,240,0.13)' : 'rgba(15,23,42,0.14)'
  const inkPrimary = dark ? '#F1F5F9' : '#0F172A'
  const inkMuted = dark ? '#727E94' : '#64748B'

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${scene.width}" height="${scene.height}" viewBox="0 0 ${scene.width} ${scene.height}" font-family="Inter, system-ui, sans-serif">`,
    `<rect width="${scene.width}" height="${scene.height}" fill="${bg}"/>`,
  ]

  for (const g of scene.groups) {
    parts.push(
      `<rect x="${g.x}" y="${g.y}" width="${g.width}" height="${g.height}" rx="10" fill="${groupFill}" stroke="${g.color}" stroke-opacity="0.38" stroke-width="1.2"/>`,
      `<circle cx="${g.x + 18}" cy="${g.y + 20}" r="4" fill="${g.color}"/>`,
      `<text x="${g.x + 28}" y="${g.y + 24}" fill="${inkPrimary}" font-size="12.5" font-weight="600">${escXml(g.label)}</text>`,
      `<text x="${g.x + g.width - 14}" y="${g.y + 24}" text-anchor="end" fill="${inkMuted}" font-size="10.5" font-family="JetBrains Mono, monospace">${g.nodeCount} syms</text>`,
    )
  }

  for (const e of scene.edges) {
    parts.push(
      `<path d="${e.pathD}" fill="none" stroke="${e.color}" stroke-width="1.3" stroke-opacity="0.55"/>`,
      `<polygon points="-7,-3.5 0,0 -7,3.5" fill="${e.color}" fill-opacity="0.72" transform="translate(${e.endX}, ${e.endY}) rotate(${e.angleDeg})"/>`,
    )
  }

  for (const c of scene.cards) {
    parts.push(
      `<rect x="${c.x}" y="${c.y}" width="${c.width}" height="${c.height}" rx="8" fill="${cardFill}" stroke="${cardStroke}" stroke-width="1"/>`,
      `<circle cx="${c.x + 14}" cy="${c.y + 18}" r="3.5" fill="${c.languageMeta.color}"/>`,
      `<text x="${c.x + 23}" y="${c.y + 21}" fill="${inkMuted}" font-size="10" font-family="JetBrains Mono, monospace">${escXml(c.languageMeta.badge)} · ${escXml(c.node.kind)}</text>`,
      `<text x="${c.x + 12}" y="${c.y + 42}" fill="${inkPrimary}" font-size="12" font-weight="600">${escXml(c.node.name.slice(0, 28))}</text>`,
      `<text x="${c.x + 12}" y="${c.y + 58}" fill="${inkMuted}" font-size="10" font-family="JetBrains Mono, monospace">${escXml(c.layer)}${c.node.start_line > 0 ? ` · L${c.node.start_line}` : ''}</text>`,
    )
  }

  parts.push('</svg>')
  const blob = new Blob([parts.join('')], { type: 'image/svg+xml;charset=utf-8' })
  triggerFileDownload(blob, `${store.snapshot.repo_id}-architecture-elk.svg`)
}

function inspectElkNodeInGraph(nodeId: string) {
  isFullscreen.value = false
  store.activeView = 'graph'
  void store.selectNode(nodeId, false, { panToNode: true })
}

function openElkNodeSource(node: SymbolNode) {
  store.openSourceViewer({
    id: node.id,
    name: node.name,
    file_path: node.file_path,
    start_line: node.start_line,
    end_line: node.end_line,
    language: node.language,
  })
}

// ── Unified Zoom / Fit / Refresh / Keyboard Controls ─────────────────────────
const zoomPercent = computed(() =>
  diagramMode.value === 'uml'
    ? Math.round(umlZoom.value * 100)
    : Math.round(elkTransform.value.scale * 100),
)

function zoomActive(factor: number) {
  if (diagramMode.value === 'uml') adjustUmlZoom(factor)
  else zoomElkAroundPoint(factor)
}

function fitActive() {
  if (diagramMode.value === 'uml') fitUmlToStage()
  else fitElkScene()
}

function reset100Active() {
  if (diagramMode.value === 'uml') setUmlZoom100()
  else setElkZoom100()
}

async function refreshActiveDiagram() {
  if (diagramMode.value === 'uml') {
    await Promise.allSettled([
      store.refreshUseCaseDiagram(store.umlDiagramMode),
      store.refreshArchitecture(),
    ])
    await nextTick()
    fitUmlToStage()
  } else {
    await recomputeElkScene()
  }
}

async function toggleFullscreen() {
  isFullscreen.value = !isFullscreen.value
  await nextTick()
  fitActive()
}

function handleKeydown(e: KeyboardEvent) {
  const target = e.target
  if (
    target instanceof HTMLElement &&
    (['input', 'textarea', 'select'].includes(target.tagName.toLowerCase()) ||
      target.isContentEditable)
  ) {
    return
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return
  const key = e.key.toLowerCase()
  if (key === 'escape') {
    if (isFullscreen.value) {
      e.preventDefault()
      isFullscreen.value = false
    } else if (selectedElkCardId.value) {
      selectedElkCardId.value = null
    }
  } else if (key === 'f' || e.key === '0') {
    e.preventDefault()
    fitActive()
  } else if (e.key === '1') {
    e.preventDefault()
    reset100Active()
  } else if (e.key === '+' || e.key === '=') {
    e.preventDefault()
    zoomActive(1.25)
  } else if (e.key === '-') {
    e.preventDefault()
    zoomActive(1 / 1.25)
  }
}

// ── Reactive Watchers ────────────────────────────────────────────────────────
watch(
  () => store.snapshot.repo_id,
  () => {
    umlSelectedViewIndex.value = -1
    selectedElkCardId.value = null
    if (diagramMode.value === 'uml') {
      void store.refreshUseCaseDiagram(store.umlDiagramMode)
    }
  },
)

watch(
  () => [diagramMode.value, umlSelectedViewIndex.value, store.umlDiagramModel, store.architectureReport],
  () => {
    if (diagramMode.value === 'uml') {
      void nextTick().then(() => fitUmlToStage())
    }
  },
  { flush: 'post' },
)

watch(
  () => [
    diagramMode.value,
    elkInputSlice.value,
    store.elkDirection,
    store.elkGroupBy,
    store.activeProcessId,
    store.highlightedImpactMap,
    store.theme,
  ],
  () => {
    if (diagramMode.value === 'elk') {
      void recomputeElkScene()
    }
  },
  { immediate: true, flush: 'post' },
)

onMounted(() => {
  window.addEventListener('keydown', handleKeydown)
  if (!store.architectureReport) {
    void store.refreshArchitecture()
  }
  if (!store.umlDiagramModel) {
    void store.refreshUseCaseDiagram(store.umlDiagramMode)
  }
  void nextTick().then(() => fitActive())
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown)
})
</script>

<template>
  <section
    data-testid="diagrams-view"
    class="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-[var(--vg-bg-canvas)]"
    aria-label="Architectural Diagrams Studio"
  >
    <!-- Header Toolbar -->
    <div
      class="flex min-h-[44px] shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] px-3 py-1.5 sm:px-4"
    >
      <!-- Left: Mode Switch & Mode-Specific Controls -->
      <div class="flex flex-wrap items-center gap-2">
        <!-- Segmented Switch: UML Use Case | Architecture (ELK) -->
        <div
          class="flex items-center gap-0.5 rounded-[8px] border border-[var(--vg-border-hairline)] bg-[var(--vg-bg-canvas)] p-[3px]"
          role="tablist"
          aria-label="Diagram engine"
        >
          <button
            type="button"
            role="tab"
            :aria-selected="diagramMode === 'uml'"
            data-testid="diagram-mode-uml"
            class="flex h-7 items-center gap-1.5 rounded-[6px] border px-2.5 text-[12px] font-medium whitespace-nowrap cursor-pointer"
            :class="
              diagramMode === 'uml'
                ? 'border-[var(--vg-border-default)] bg-[var(--vg-surface-2)] text-[var(--vg-ink-primary)]'
                : 'border-transparent text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)]'
            "
            @click="diagramMode = 'uml'"
          >
            <FileText
              class="h-3.5 w-3.5 shrink-0"
              :class="diagramMode === 'uml' ? 'text-[var(--vg-accent)]' : 'text-[var(--vg-ink-muted)]'"
            />
            <span>UML Use Case</span>
          </button>

          <button
            type="button"
            role="tab"
            :aria-selected="diagramMode === 'elk'"
            data-testid="diagram-mode-elk"
            class="flex h-7 items-center gap-1.5 rounded-[6px] border px-2.5 text-[12px] font-medium whitespace-nowrap cursor-pointer"
            :class="
              diagramMode === 'elk'
                ? 'border-[var(--vg-border-default)] bg-[var(--vg-surface-2)] text-[var(--vg-ink-primary)]'
                : 'border-transparent text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)]'
            "
            @click="diagramMode = 'elk'"
          >
            <Layers
              class="h-3.5 w-3.5 shrink-0"
              :class="diagramMode === 'elk' ? 'text-[var(--vg-accent)]' : 'text-[var(--vg-ink-muted)]'"
            />
            <span>Architecture (ELK)</span>
          </button>
        </div>

        <!-- UML-Specific Left Controls -->
        <template v-if="diagramMode === 'uml'">
          <!-- Detailed / Grouped Granularity Toggle -->
          <div
            class="flex items-center gap-0.5 rounded-[6px] border border-[var(--vg-border-hairline)] bg-[var(--vg-bg-canvas)] p-0.5"
            role="group"
            aria-label="Use case granularity"
          >
            <button
              type="button"
              data-testid="uml-mode-detailed"
              class="h-6 rounded-[4px] px-2 text-[11px] font-medium transition-colors duration-150 cursor-pointer"
              :class="
                store.umlDiagramMode === 'detailed'
                  ? 'bg-[var(--vg-accent-soft)] text-[var(--vg-accent)]'
                  : 'text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)]'
              "
              @click="switchUmlMode('detailed')"
            >
              Detailed
            </button>
            <button
              type="button"
              data-testid="uml-mode-grouped"
              class="h-6 rounded-[4px] px-2 text-[11px] font-medium transition-colors duration-150 cursor-pointer"
              :class="
                store.umlDiagramMode === 'grouped'
                  ? 'bg-[var(--vg-accent-soft)] text-[var(--vg-accent)]'
                  : 'text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)]'
              "
              @click="switchUmlMode('grouped')"
            >
              Grouped
            </button>
          </div>

          <!-- Actor / Domain Projection Selector (hidden when <= 1 view) -->
          <div
            v-if="(umlModel.views?.length ?? 0) > 1"
            data-testid="uml-views-selector"
            class="w-48 sm:w-56"
          >
            <VgSelect
              :model-value="umlSelectedViewIndex"
              :options="umlViewOptions"
              aria-label="UML actor or domain projection"
              size="xs"
              @update:model-value="onUmlViewChange"
            />
          </div>

          <button
            type="button"
            class="vg-btn-ghost flex h-7 items-center gap-1.5 rounded-[6px] px-2 text-[11px] font-medium cursor-pointer"
            :disabled="store.isLoadingDiagram || store.isLoadingArchitecture"
            @click="refreshActiveDiagram"
          >
            <RefreshCw
              class="h-3 w-3 shrink-0"
              :class="{ 'animate-spin': store.isLoadingDiagram || store.isLoadingArchitecture }"
            />
            <span class="hidden md:inline">Refresh</span>
          </button>

          <button
            v-if="deduplicatedWarnings.length > 0"
            type="button"
            data-testid="uml-notes-btn"
            class="flex h-7 items-center gap-1.5 rounded-[6px] border px-2 text-[11px] font-medium transition-colors duration-150 cursor-pointer"
            :class="
              showNotes
                ? 'border-[var(--vg-warning-border)] bg-[var(--vg-warning-soft)] text-[var(--vg-warning-text)]'
                : 'border-[var(--vg-border-hairline)] bg-transparent text-[var(--vg-ink-secondary)] hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)]'
            "
            @click="showNotes = !showNotes"
          >
            <AlertTriangle class="h-3 w-3 shrink-0 text-[var(--vg-warning)]" />
            <span class="font-mono tabular-nums">Notes ({{ deduplicatedWarnings.length }})</span>
          </button>
        </template>

        <!-- ELK-Specific Left Controls -->
        <template v-else>
          <div
            class="flex items-center gap-0.5 rounded-[6px] border border-[var(--vg-border-hairline)] bg-[var(--vg-bg-canvas)] p-0.5 font-mono text-[11px]"
            role="group"
            aria-label="ELK flow direction"
          >
            <button
              type="button"
              data-testid="elk-dir-right"
              class="h-6 rounded-[4px] px-2 font-medium transition-colors duration-150 cursor-pointer"
              :class="
                store.elkDirection === 'RIGHT'
                  ? 'bg-[var(--vg-accent-soft)] text-[var(--vg-accent)]'
                  : 'text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)]'
              "
              @click="store.elkDirection = 'RIGHT'"
            >
              LR
            </button>
            <button
              type="button"
              data-testid="elk-dir-down"
              class="h-6 rounded-[4px] px-2 font-medium transition-colors duration-150 cursor-pointer"
              :class="
                store.elkDirection === 'DOWN'
                  ? 'bg-[var(--vg-accent-soft)] text-[var(--vg-accent)]'
                  : 'text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)]'
              "
              @click="store.elkDirection = 'DOWN'"
            >
              TB
            </button>
          </div>

          <div
            class="flex items-center gap-0.5 rounded-[6px] border border-[var(--vg-border-hairline)] bg-[var(--vg-bg-canvas)] p-0.5 text-[11px]"
            role="group"
            aria-label="ELK grouping mode"
          >
            <button
              type="button"
              data-testid="elk-group-layer"
              class="h-6 rounded-[4px] px-2 font-medium transition-colors duration-150 cursor-pointer"
              :class="
                store.elkGroupBy === 'layer'
                  ? 'bg-[var(--vg-accent-soft)] text-[var(--vg-accent)]'
                  : 'text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)]'
              "
              @click="store.elkGroupBy = 'layer'"
            >
              By Layer
            </button>
            <button
              type="button"
              data-testid="elk-group-cluster"
              class="h-6 rounded-[4px] px-2 font-medium transition-colors duration-150 cursor-pointer"
              :class="
                store.elkGroupBy === 'cluster'
                  ? 'bg-[var(--vg-accent-soft)] text-[var(--vg-accent)]'
                  : 'text-[var(--vg-ink-secondary)] hover:text-[var(--vg-ink-primary)]'
              "
              @click="store.elkGroupBy = 'cluster'"
            >
              By Cluster
            </button>
          </div>

          <button
            type="button"
            class="flex h-7 items-center gap-1.5 rounded-[6px] border px-2 text-[11px] font-medium transition-colors duration-150 cursor-pointer"
            :class="
              store.showEdgeLabels
                ? 'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)] text-[var(--vg-ink-primary)]'
                : 'border-[var(--vg-border-hairline)] text-[var(--vg-ink-secondary)] hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)]'
            "
            :aria-pressed="store.showEdgeLabels"
            @click="store.showEdgeLabels = !store.showEdgeLabels"
          >
            <Tag class="h-3 w-3 shrink-0" />
            <span>Edge labels</span>
          </button>

          <button
            type="button"
            class="vg-btn-ghost flex h-7 items-center gap-1.5 rounded-[6px] px-2 text-[11px] font-medium cursor-pointer"
            :disabled="isComputingElk"
            @click="recomputeElkScene"
          >
            <RefreshCw class="h-3 w-3 shrink-0" :class="{ 'animate-spin': isComputingElk }" />
            <span class="hidden md:inline">Recompute</span>
          </button>
        </template>
      </div>

      <!-- Right: Export & Presentation Controls -->
      <div class="flex flex-wrap items-center gap-1.5">
        <template v-if="diagramMode === 'uml'">
          <button
            type="button"
            class="flex h-7 items-center gap-1.5 rounded-[6px] border px-2 text-[11px] font-medium transition-colors duration-150 cursor-pointer"
            :class="
              paperBg
                ? 'border-[var(--vg-accent-border)] bg-[var(--vg-accent-soft)] text-[var(--vg-ink-primary)]'
                : 'border-[var(--vg-border-hairline)] text-[var(--vg-ink-secondary)] hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)]'
            "
            :aria-pressed="paperBg"
            title="Toggle softened print-paper sheet background"
            @click="paperBg = !paperBg"
          >
            <Sun class="h-3 w-3 shrink-0" />
            <span class="hidden xl:inline">Paper bg</span>
          </button>

          <button
            type="button"
            data-testid="copy-plantuml-btn"
            class="vg-btn-ghost flex h-7 min-w-[96px] items-center justify-center gap-1.5 rounded-[6px] px-2 text-[11px] font-medium whitespace-nowrap cursor-pointer"
            @click="copyPlantUml"
          >
            <Check v-if="copiedPlantUml" class="h-3 w-3 shrink-0 text-[var(--vg-success)]" />
            <Copy v-else class="h-3 w-3 shrink-0" />
            <span>{{ copiedPlantUml ? 'Copied' : 'PlantUML' }}</span>
          </button>

          <button
            type="button"
            data-testid="copy-mermaid-btn"
            class="vg-btn-ghost flex h-7 min-w-[92px] items-center justify-center gap-1.5 rounded-[6px] px-2 text-[11px] font-medium whitespace-nowrap cursor-pointer"
            @click="copyMermaid"
          >
            <Check v-if="copiedMermaid" class="h-3 w-3 shrink-0 text-[var(--vg-success)]" />
            <Copy v-else class="h-3 w-3 shrink-0" />
            <span>{{ copiedMermaid ? 'Copied' : 'Mermaid' }}</span>
          </button>

          <button
            type="button"
            data-testid="download-uml-svg-btn"
            class="vg-btn-ghost flex h-7 items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium whitespace-nowrap cursor-pointer"
            @click="downloadUmlSvg"
          >
            <Download class="h-3 w-3 shrink-0" />
            <span>SVG</span>
          </button>

          <button
            type="button"
            data-testid="download-uml-png-btn"
            class="vg-btn-ghost flex h-7 items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium whitespace-nowrap cursor-pointer"
            @click="downloadUmlPng"
          >
            <Download class="h-3 w-3 shrink-0" />
            <span>PNG</span>
          </button>
        </template>

        <template v-else>
          <button
            type="button"
            data-testid="download-elk-svg-btn"
            class="vg-btn-ghost flex h-7 items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium whitespace-nowrap cursor-pointer"
            :disabled="!elkScene || elkScene.cards.length === 0"
            @click="downloadElkSvg"
          >
            <Download class="h-3 w-3 shrink-0" />
            <span>SVG</span>
          </button>
        </template>
      </div>
    </div>

    <!-- Collapsible Extraction Notes Banner (UML Mode) -->
    <div
      v-if="diagramMode === 'uml' && showNotes && deduplicatedWarnings.length > 0"
      class="shrink-0 border-b border-[var(--vg-warning-border)] bg-[var(--vg-warning-soft)] px-4 py-2.5 text-[12px] text-[var(--vg-ink-primary)]"
    >
      <div class="flex items-start justify-between gap-3">
        <div class="space-y-1">
          <div class="text-[11px] font-semibold text-[var(--vg-warning-text)]">
            As-built extraction notes · {{ activeUmlProjection.systemName || store.snapshot.repo_id }}
          </div>
          <ul class="list-disc space-y-0.5 pl-4 text-[11px] text-[var(--vg-ink-secondary)]">
            <li v-for="(warn, idx) in deduplicatedWarnings" :key="idx">{{ warn }}</li>
          </ul>
        </div>
        <button
          type="button"
          class="rounded-[4px] p-1 text-[var(--vg-ink-muted)] hover:bg-black/15 hover:text-[var(--vg-ink-primary)] cursor-pointer"
          aria-label="Close notes"
          @click="showNotes = false"
        >
          <X class="h-3.5 w-3.5" />
        </button>
      </div>
    </div>

    <!-- Empty Workspace State -->
    <div
      v-if="store.snapshot.nodes.length === 0"
      class="flex flex-1 flex-col items-center justify-center p-6 text-center"
    >
      <FolderGit2 class="h-7 w-7 text-[var(--vg-ink-muted)]" />
      <p class="mt-3 text-[14px] font-semibold text-[var(--vg-ink-primary)]">
        No repository graph loaded
      </p>
      <p class="mt-1 max-w-sm text-[12px] text-[var(--vg-ink-secondary)]">
        Index a local workspace to generate as-built OMG UML 2.5.1 use cases and ELK layered architecture diagrams.
      </p>
      <button
        type="button"
        class="vg-btn-primary mt-4 h-8 rounded-[6px] px-3.5 text-[12px] font-medium cursor-pointer"
        @click="store.showIndexModal = true"
      >
        Index repository
      </button>
    </div>

    <!-- Main Interactive Spatial Stage -->
    <div
      v-else
      class="vg-dot-grid relative flex-1 min-h-0 overflow-hidden select-none"
      :class="{ 'bg-[#ECEFF4]': diagramMode === 'uml' && paperBg }"
    >
      <!-- STAGE 1: OMG UML 2.5.1 Use Case SVG Stage -->
      <div
        v-if="diagramMode === 'uml'"
        ref="umlStageRef"
        data-testid="diagrams-uml-stage"
        class="relative h-full w-full overflow-hidden cursor-grab active:cursor-grabbing"
        @pointerdown="onUmlPointerDown"
        @pointermove="onUmlPointerMove"
        @pointerup="onUmlPointerUp"
        @pointercancel="onUmlPointerUp"
        @wheel.prevent="onUmlWheel"
      >
        <div
          v-if="store.isLoadingDiagram && activeUmlProjection.useCases.length === 0"
          class="flex h-full items-center justify-center gap-2 text-[12px] text-[var(--vg-ink-secondary)]"
        >
          <RefreshCw class="h-4 w-4 animate-spin text-[var(--vg-accent)]" />
          <span>Synthesizing UML use case diagram…</span>
        </div>

        <div
          v-else
          class="flex h-full w-full items-center justify-center p-6 [&_svg]:block [&_svg]:shrink-0"
          :style="{
            transform: `translate(${umlPan.x}px, ${umlPan.y}px) scale(${umlZoom})`,
            transformOrigin: 'center center',
          }"
          v-html="renderedUmlSvg"
        />
      </div>

      <!-- STAGE 2: ELK Sugiyama Layered Architecture Stage -->
      <div
        v-else
        ref="elkStageRef"
        data-testid="diagrams-elk-stage"
        class="relative h-full w-full overflow-hidden cursor-grab active:cursor-grabbing"
        @pointerdown="onElkStagePointerDown"
        @pointermove="onElkStagePointerMove"
        @pointerup="onElkStagePointerUp"
        @pointercancel="onElkStagePointerUp"
        @wheel.prevent="onElkWheel"
      >
        <div
          v-if="elkScene && elkScene.cards.length > 0"
          class="relative origin-top-left"
          :style="{
            width: `${elkScene.width}px`,
            height: `${elkScene.height}px`,
            transform: `translate(${elkTransform.x}px, ${elkTransform.y}px) scale(${elkTransform.scale})`,
          }"
        >
          <svg
            :width="elkScene.width"
            :height="elkScene.height"
            class="pointer-events-none absolute inset-0 overflow-visible"
          >
            <!-- Layer / Cluster Groups -->
            <g v-for="grp in elkScene.groups" :key="grp.id">
              <rect
                :x="grp.x"
                :y="grp.y"
                :width="grp.width"
                :height="grp.height"
                rx="10"
                fill="var(--vg-surface-1)"
                fill-opacity="0.88"
                :stroke="grp.color"
                stroke-opacity="0.34"
                stroke-width="1"
              />
              <circle :cx="grp.x + 18" :cy="grp.y + 21" r="4" :fill="grp.color" />
              <text
                :x="grp.x + 28"
                :y="grp.y + 25"
                fill="var(--vg-ink-primary)"
                font-size="12.5"
                font-weight="600"
                font-family="Inter, system-ui, sans-serif"
              >
                {{ grp.label }}
              </text>
              <text
                :x="grp.x + grp.width - 14"
                :y="grp.y + 25"
                text-anchor="end"
                fill="var(--vg-ink-muted)"
                font-size="10.5"
                font-family="JetBrains Mono, monospace"
              >
                {{ grp.nodeCount }} syms
              </text>
              <rect
                :x="grp.x"
                :y="grp.y"
                :width="grp.width"
                height="38"
                rx="10"
                fill="transparent"
                class="pointer-events-auto cursor-pointer"
                @pointerdown.stop
                @click.stop="focusElkGroup(grp)"
              >
                <title>Zoom to {{ grp.label }} ({{ grp.nodeCount }} symbols)</title>
              </rect>
            </g>

            <!-- Cubic Bezier Connectors -->
            <g v-for="edge in elkScene.edges" :key="edge.id">
              <path
                :d="edge.pathD"
                fill="none"
                :stroke="edge.color"
                :stroke-width="
                  activeElkFocusId &&
                  (edge.sourceId === activeElkFocusId || edge.targetId === activeElkFocusId)
                    ? 2.1
                    : 1.25
                "
                :stroke-opacity="
                  activeElkFocusId
                    ? edge.sourceId === activeElkFocusId || edge.targetId === activeElkFocusId
                      ? 0.94
                      : 0.12
                    : elkScene.edges.length > 120
                      ? 0.24
                      : 0.54
                "
              />
              <polygon
                points="-7,-3.5 0,0 -7,3.5"
                :fill="edge.color"
                :fill-opacity="
                  activeElkFocusId
                    ? edge.sourceId === activeElkFocusId || edge.targetId === activeElkFocusId
                      ? 0.96
                      : 0.14
                    : elkScene.edges.length > 120
                      ? 0.36
                      : 0.72
                "
                :transform="`translate(${edge.endX}, ${edge.endY}) rotate(${edge.angleDeg})`"
              />
              <text
                v-if="
                  store.showEdgeLabels &&
                  (activeElkFocusId
                    ? edge.sourceId === activeElkFocusId || edge.targetId === activeElkFocusId
                    : elkScene.edges.length <= 28)
                "
                :x="edge.labelX"
                :y="edge.labelY - 3"
                text-anchor="middle"
                fill="var(--vg-ink-secondary)"
                font-size="9"
                font-family="JetBrains Mono, monospace"
              >
                {{ edge.kind }}
              </text>
            </g>
          </svg>

          <!-- Architecture Symbol Cards (Crisp 1px full border, ZERO one-sided bar) -->
          <button
            v-for="card in elkScene.cards"
            :key="card.id"
            type="button"
            data-elk-card
            class="absolute flex flex-col justify-between rounded-[8px] border bg-[var(--vg-surface-2)] px-3 py-2 text-left transition-opacity duration-150 cursor-pointer hover:border-[var(--vg-border-strong)]"
            :class="[
              selectedElkCardId === card.id
                ? 'border-[var(--vg-accent)] bg-[var(--vg-surface-3)]'
                : 'border-[var(--vg-border-hairline)]',
              activeElkFocusId && !activeElkConnectedSet.has(card.id) ? 'opacity-30' : 'opacity-100',
            ]"
            :style="{
              left: `${card.x}px`,
              top: `${card.y}px`,
              width: `${card.width}px`,
              height: `${card.height}px`,
            }"
            @mouseenter="hoveredElkCardId = card.id"
            @mouseleave="hoveredElkCardId = null"
            @click.stop="selectedElkCardId = selectedElkCardId === card.id ? null : card.id"
            @dblclick.stop="inspectElkNodeInGraph(card.id)"
          >
            <div class="flex items-center justify-between gap-1.5">
              <span class="inline-flex items-center gap-1 rounded-[4px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] px-1.5 py-0.5 font-mono text-[9px] font-semibold text-[var(--vg-ink-primary)]">
                <span
                  class="h-1.5 w-1.5 rounded-full"
                  :style="{ backgroundColor: card.languageMeta.color }"
                />
                {{ card.languageMeta.badge }}
              </span>

              <div class="flex items-center gap-1">
                <span
                  v-if="card.flowStepIndex !== null"
                  class="rounded-[4px] border border-[var(--vg-success-border)] bg-[var(--vg-success-soft)] px-1 py-0.5 font-mono text-[9px] font-semibold text-[var(--vg-success-text)] tabular-nums"
                >
                  #{{ card.flowStepIndex }}
                </span>
                <span
                  v-if="card.impactDepth !== null"
                  class="rounded-[4px] border border-[var(--vg-danger-border)] bg-[var(--vg-danger-soft)] px-1 py-0.5 font-mono text-[9px] font-semibold text-[var(--vg-danger-text)] tabular-nums"
                >
                  d={{ card.impactDepth }}
                </span>
                <span class="font-mono text-[9px] text-[var(--vg-ink-muted)]">
                  {{ card.node.kind }}
                </span>
              </div>
            </div>

            <div class="min-w-0">
              <div class="truncate text-[12px] font-semibold text-[var(--vg-ink-primary)]">
                {{ card.node.name }}
              </div>
              <div class="truncate font-mono text-[10px] text-[var(--vg-ink-muted)] tabular-nums">
                {{ card.layer }}<template v-if="card.node.start_line > 0"> · L{{ card.node.start_line }}</template>
              </div>
            </div>
          </button>
        </div>

        <div
          v-else
          class="flex h-full items-center justify-center gap-2 text-[12px] text-[var(--vg-ink-secondary)]"
        >
          <RefreshCw v-if="isComputingElk" class="h-4 w-4 animate-spin text-[var(--vg-accent)]" />
          <span>
            {{
              isComputingElk
                ? 'Computing Sugiyama layered architecture…'
                : 'No symbols match current graph filters.'
            }}
          </span>
        </div>

        <!-- Floating Selected ELK Symbol Action Pill -->
        <Transition name="vg-panel">
          <div
            v-if="selectedElkNode"
            class="vg-glass pointer-events-auto absolute left-3 top-3 z-20 flex max-w-[calc(100%-24px)] flex-wrap items-center gap-2 rounded-[10px] px-3 py-1.5 text-[12px]"
          >
            <span class="max-w-[220px] truncate font-semibold text-[var(--vg-ink-primary)]">
              {{ selectedElkNode.name }}
            </span>
            <span class="hidden sm:inline font-mono text-[10px] text-[var(--vg-ink-muted)]">
              {{ selectedElkNode.file_path }}:{{ selectedElkNode.start_line }}
            </span>
            <button
              type="button"
              class="vg-btn-ghost flex h-6 items-center gap-1 rounded-[5px] px-2 text-[11px] font-medium cursor-pointer"
              @click="openElkNodeSource(selectedElkNode)"
            >
              <Code2 class="h-3 w-3 text-[var(--vg-accent)]" />
              <span>Source</span>
            </button>
            <button
              type="button"
              class="vg-btn-primary flex h-6 items-center gap-1 rounded-[5px] px-2 text-[11px] font-medium cursor-pointer"
              @click="inspectElkNodeInGraph(selectedElkNode.id)"
            >
              <span>Inspect in Graph</span>
              <ArrowUpRight class="h-3 w-3" />
            </button>
            <button
              type="button"
              class="flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--vg-ink-muted)] hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
              aria-label="Clear selection"
              @click="selectedElkCardId = null"
            >
              <X class="h-3.5 w-3.5" />
            </button>
          </div>
        </Transition>
      </div>

      <!-- Bottom-Left Floating Telemetry Pill (Non-zero stats only) -->
      <div
        v-if="diagramTelemetryItems.length > 0 || (diagramMode === 'elk' && elkInputSlice.capped)"
        class="vg-glass pointer-events-auto absolute bottom-3 left-3 z-20 hidden sm:flex h-8 items-center gap-2 rounded-[10px] px-3 font-mono text-[11px] text-[var(--vg-ink-secondary)] tabular-nums"
      >
        <template v-for="(item, idx) in diagramTelemetryItems" :key="item">
          <span v-if="idx > 0" class="text-[var(--vg-border-strong)]">·</span>
          <span>{{ item }}</span>
        </template>
        <template v-if="diagramMode === 'elk' && elkInputSlice.capped">
          <span v-if="diagramTelemetryItems.length > 0" class="text-[var(--vg-border-strong)]">·</span>
          <span class="text-[var(--vg-warning-text)]">
            top {{ ELK_NODE_CAP }} of {{ elkInputSlice.totalAvailable.toLocaleString() }}
          </span>
        </template>
      </div>

      <!-- Bottom-Right Floating Zoom Controls (-, 100%, +, Fit, Fullscreen) -->
      <div
        data-testid="diagrams-zoom-controls"
        class="vg-glass pointer-events-auto absolute bottom-3 right-3 z-20 flex h-8 items-center gap-0.5 rounded-[10px] p-1"
      >
        <button
          type="button"
          data-testid="diagram-zoom-out"
          class="flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--vg-ink-secondary)] transition-colors duration-150 hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
          title="Zoom out (-)"
          aria-label="Zoom out"
          @click="zoomActive(1 / 1.25)"
        >
          <ZoomOut class="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          data-testid="diagram-zoom-100"
          class="flex h-6 min-w-[46px] items-center justify-center rounded-[6px] px-1.5 font-mono text-[11px] font-medium text-[var(--vg-ink-primary)] tabular-nums transition-colors duration-150 hover:bg-[var(--vg-surface-3)] cursor-pointer"
          title="Reset to 100% (1)"
          @click="reset100Active"
        >
          {{ zoomPercent }}%
        </button>

        <button
          type="button"
          data-testid="diagram-zoom-in"
          class="flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--vg-ink-secondary)] transition-colors duration-150 hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
          title="Zoom in (+)"
          aria-label="Zoom in"
          @click="zoomActive(1.25)"
        >
          <ZoomIn class="h-3.5 w-3.5" />
        </button>

        <span class="mx-0.5 h-3.5 w-px bg-[var(--vg-border-hairline)]" aria-hidden="true" />

        <button
          type="button"
          data-testid="diagram-zoom-fit"
          class="flex h-6 items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium text-[var(--vg-ink-secondary)] transition-colors duration-150 hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
          title="Fit diagram to viewport (F)"
          @click="fitActive"
        >
          <Crosshair class="h-3 w-3" />
          <span>Fit</span>
        </button>

        <button
          type="button"
          data-testid="diagram-fullscreen-btn"
          class="flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--vg-ink-secondary)] transition-colors duration-150 hover:bg-[var(--vg-surface-3)] hover:text-[var(--vg-ink-primary)] cursor-pointer"
          title="Open fullscreen viewer"
          aria-label="Fullscreen"
          @click="toggleFullscreen"
        >
          <Maximize2 class="h-3.5 w-3.5" />
        </button>
      </div>
    </div>

    <!-- Fullscreen Diagram Viewer Modal -->
    <Teleport to="body">
      <Transition name="vg-fade">
        <div
          v-if="isFullscreen"
          data-testid="diagrams-fullscreen-modal"
          class="fixed inset-0 z-50 flex flex-col bg-[var(--vg-bg-canvas)]"
          role="dialog"
          aria-modal="true"
          :aria-label="diagramMode === 'uml' ? 'UML Use Case Fullscreen' : 'Architecture ELK Fullscreen'"
        >
          <!-- Fullscreen Header Bar -->
          <div class="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--vg-border-hairline)] bg-[var(--vg-bg-chrome)] px-4">
            <div class="flex min-w-0 items-center gap-2">
              <FileText v-if="diagramMode === 'uml'" class="h-4 w-4 shrink-0 text-[var(--vg-accent)]" />
              <Layers v-else class="h-4 w-4 shrink-0 text-[var(--vg-accent)]" />
              <span class="truncate text-[14px] font-semibold tracking-[-0.015em] text-[var(--vg-ink-primary)]">
                {{
                  diagramMode === 'uml'
                    ? `${activeUmlProjection.systemName || store.snapshot.repo_id} · OMG UML 2.5.1`
                    : `${store.snapshot.repo_id} · Architecture (ELK)`
                }}
              </span>
            </div>

            <div class="flex items-center gap-1.5">
              <button
                type="button"
                class="vg-btn-ghost flex h-7 w-7 items-center justify-center rounded-[6px] cursor-pointer"
                aria-label="Zoom out"
                @click="zoomActive(1 / 1.25)"
              >
                <ZoomOut class="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                class="vg-btn-ghost flex h-7 min-w-[48px] items-center justify-center rounded-[6px] px-2 font-mono text-[11px] tabular-nums cursor-pointer"
                @click="reset100Active"
              >
                {{ zoomPercent }}%
              </button>
              <button
                type="button"
                class="vg-btn-ghost flex h-7 w-7 items-center justify-center rounded-[6px] cursor-pointer"
                aria-label="Zoom in"
                @click="zoomActive(1.25)"
              >
                <ZoomIn class="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                class="vg-btn-ghost flex h-7 items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium cursor-pointer"
                @click="fitActive"
              >
                <Crosshair class="h-3 w-3" />
                <span>Fit</span>
              </button>

              <template v-if="diagramMode === 'uml'">
                <button
                  type="button"
                  class="vg-btn-ghost flex h-7 items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium cursor-pointer"
                  @click="downloadUmlSvg"
                >
                  <Download class="h-3 w-3" />
                  <span>SVG</span>
                </button>
                <button
                  type="button"
                  class="vg-btn-ghost flex h-7 items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium cursor-pointer"
                  @click="downloadUmlPng"
                >
                  <Download class="h-3 w-3" />
                  <span>PNG</span>
                </button>
              </template>
              <button
                v-else
                type="button"
                class="vg-btn-ghost flex h-7 items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium cursor-pointer"
                @click="downloadElkSvg"
              >
                <Download class="h-3 w-3" />
                <span>SVG</span>
              </button>

              <button
                type="button"
                class="vg-btn-ghost flex h-7 items-center gap-1.5 rounded-[6px] px-2.5 text-[11px] font-medium cursor-pointer"
                @click="isFullscreen = false"
              >
                <Minimize2 class="h-3.5 w-3.5" />
                <span>Close</span>
                <kbd class="vg-kbd">Esc</kbd>
              </button>
            </div>
          </div>

          <!-- Fullscreen Spatial Stage -->
          <div
            v-if="diagramMode === 'uml'"
            ref="umlFullscreenStageRef"
            class="vg-dot-grid relative flex-1 overflow-hidden select-none cursor-grab active:cursor-grabbing"
            :class="{ 'bg-[#ECEFF4]': paperBg }"
            @pointerdown="onUmlPointerDown"
            @pointermove="onUmlPointerMove"
            @pointerup="onUmlPointerUp"
            @pointercancel="onUmlPointerUp"
            @wheel.prevent="onUmlWheel"
          >
            <div
              class="flex h-full w-full items-center justify-center p-8 [&_svg]:block [&_svg]:shrink-0"
              :style="{
                transform: `translate(${umlPan.x}px, ${umlPan.y}px) scale(${umlZoom})`,
                transformOrigin: 'center center',
              }"
              v-html="renderedUmlSvg"
            />
          </div>

          <div
            v-else
            ref="elkFullscreenStageRef"
            class="vg-dot-grid relative flex-1 overflow-hidden select-none cursor-grab active:cursor-grabbing"
            @pointerdown="onElkStagePointerDown"
            @pointermove="onElkStagePointerMove"
            @pointerup="onElkStagePointerUp"
            @pointercancel="onElkStagePointerUp"
            @wheel.prevent="onElkWheel"
          >
            <div
              v-if="elkScene && elkScene.cards.length > 0"
              class="relative origin-top-left"
              :style="{
                width: `${elkScene.width}px`,
                height: `${elkScene.height}px`,
                transform: `translate(${elkTransform.x}px, ${elkTransform.y}px) scale(${elkTransform.scale})`,
              }"
            >
              <svg
                :width="elkScene.width"
                :height="elkScene.height"
                class="pointer-events-none absolute inset-0 overflow-visible"
              >
                <g v-for="grp in elkScene.groups" :key="grp.id">
                  <rect
                    :x="grp.x"
                    :y="grp.y"
                    :width="grp.width"
                    :height="grp.height"
                    rx="10"
                    fill="var(--vg-surface-1)"
                    fill-opacity="0.88"
                    :stroke="grp.color"
                    stroke-opacity="0.34"
                    stroke-width="1"
                  />
                  <circle :cx="grp.x + 18" :cy="grp.y + 21" r="4" :fill="grp.color" />
                  <text
                    :x="grp.x + 28"
                    :y="grp.y + 25"
                    fill="var(--vg-ink-primary)"
                    font-size="12.5"
                    font-weight="600"
                    font-family="Inter, system-ui, sans-serif"
                  >
                    {{ grp.label }}
                  </text>
                  <text
                    :x="grp.x + grp.width - 14"
                    :y="grp.y + 25"
                    text-anchor="end"
                    fill="var(--vg-ink-muted)"
                    font-size="10.5"
                    font-family="JetBrains Mono, monospace"
                  >
                    {{ grp.nodeCount }} syms
                  </text>
                </g>

                <g v-for="edge in elkScene.edges" :key="edge.id">
                  <path
                    :d="edge.pathD"
                    fill="none"
                    :stroke="edge.color"
                    stroke-width="1.3"
                    :stroke-opacity="elkScene.edges.length > 120 ? 0.24 : 0.54"
                  />
                  <polygon
                    points="-7,-3.5 0,0 -7,3.5"
                    :fill="edge.color"
                    :fill-opacity="elkScene.edges.length > 120 ? 0.36 : 0.72"
                    :transform="`translate(${edge.endX}, ${edge.endY}) rotate(${edge.angleDeg})`"
                  />
                </g>
              </svg>

              <button
                v-for="card in elkScene.cards"
                :key="card.id"
                type="button"
                data-elk-card
                class="absolute flex flex-col justify-between rounded-[8px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-2)] px-3 py-2 text-left hover:border-[var(--vg-border-strong)] cursor-pointer"
                :style="{
                  left: `${card.x}px`,
                  top: `${card.y}px`,
                  width: `${card.width}px`,
                  height: `${card.height}px`,
                }"
                @click.stop="inspectElkNodeInGraph(card.id)"
              >
                <div class="flex items-center justify-between gap-1.5">
                  <span class="inline-flex items-center gap-1 rounded-[4px] border border-[var(--vg-border-hairline)] bg-[var(--vg-surface-1)] px-1.5 py-0.5 font-mono text-[9px] font-semibold text-[var(--vg-ink-primary)]">
                    <span
                      class="h-1.5 w-1.5 rounded-full"
                      :style="{ backgroundColor: card.languageMeta.color }"
                    />
                    {{ card.languageMeta.badge }}
                  </span>
                  <span class="font-mono text-[9px] text-[var(--vg-ink-muted)]">
                    {{ card.node.kind }}
                  </span>
                </div>
                <div class="min-w-0">
                  <div class="truncate text-[12px] font-semibold text-[var(--vg-ink-primary)]">
                    {{ card.node.name }}
                  </div>
                  <div class="truncate font-mono text-[10px] text-[var(--vg-ink-muted)] tabular-nums">
                    {{ card.layer }}<template v-if="card.node.start_line > 0"> · L{{ card.node.start_line }}</template>
                  </div>
                </div>
              </button>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>
  </section>
</template>
