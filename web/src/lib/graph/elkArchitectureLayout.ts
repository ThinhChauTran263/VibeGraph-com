/**
 * Sugiyama Layered Architecture Card Layout via `elkjs`.
 *
 * Groups symbols by Architectural Layer (ROUTE, CONTROLLER, SERVICE, REPOSITORY,
 * DOMAIN, UI, CORE, CONFIG) or Louvain FunctionalCluster, computes zero-overlap
 * hierarchical card coordinates and smooth cubic Bezier connectors.
 */
import type { ELK as ElkInstance, ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk.bundled.js'
import {
  CLUSTER_COLORS,
  LANGUAGE_CATALOG,
  type ExecutionFlow,
  type FunctionalCluster,
  type LanguageMeta,
  type RelationEdge,
  type RelationKind,
  type StudioTheme,
  type SymbolNode,
} from '@/types/vibegraph'
import { RELATION_EDGE_COLORS } from './constants'
import { classifyArchitecturalLayer } from './layerClassifier'

export type ElkGroupBy = 'layer' | 'cluster'
export type ElkDirection = 'RIGHT' | 'DOWN'

export interface ElkPositionedGroup {
  id: string
  label: string
  subtitle: string
  color: string
  x: number
  y: number
  width: number
  height: number
  nodeCount: number
}

export interface ElkPositionedCard {
  id: string
  node: SymbolNode
  groupId: string
  layer: string
  languageMeta: LanguageMeta
  clusterLabel: string | null
  accentColor: string
  x: number
  y: number
  width: number
  height: number
  impactDepth: number | null
  flowStepIndex: number | null
}

export interface ElkPositionedEdge {
  id: string
  sourceId: string
  targetId: string
  kind: RelationKind
  confidence: number
  color: string
  pathD: string
  labelX: number
  labelY: number
  endX: number
  endY: number
  angleDeg: number
}

export interface ElkArchitectureScene {
  width: number
  height: number
  groups: ElkPositionedGroup[]
  cards: ElkPositionedCard[]
  edges: ElkPositionedEdge[]
}

export interface ElkLayoutInput {
  nodes: SymbolNode[]
  edges: RelationEdge[]
  clusters: FunctionalCluster[]
  activeProcess?: ExecutionFlow | null
  impactMap?: Map<string, { depth: number; confidence: number }>
  direction?: ElkDirection
  groupBy?: ElkGroupBy
  theme?: StudioTheme
}

const CARD_W = 220
const CARD_H = 74
const LAYER_ORDER = [
  'UI',
  'ROUTE',
  'CONTROLLER',
  'SERVICE',
  'DOMAIN',
  'REPOSITORY',
  'CORE',
  'CONFIG',
  'TEST',
]

const LAYER_META: Record<string, { title: string; color: string }> = {
  UI: { title: 'UI & Client Channels', color: '#6488A6' },
  ROUTE: { title: 'HTTP & RPC Entrypoints', color: '#C89B54' },
  CONTROLLER: { title: 'Controllers & Handlers', color: '#D97757' },
  SERVICE: { title: 'Domain Services & Engines', color: '#6E9F82' },
  DOMAIN: { title: 'Domain Models & Types', color: '#9B7894' },
  REPOSITORY: { title: 'Persistence & Ledgers', color: '#5C968F' },
  CORE: { title: 'Core Libraries & Kernels', color: '#B86B4B' },
  CONFIG: { title: 'Build & Configuration', color: '#7C96AB' },
  TEST: { title: 'Verification & Tests', color: '#82965B' },
}

let elkInstancePromise: Promise<ElkInstance> | null = null

async function getElkInstance(): Promise<ElkInstance> {
  if (!elkInstancePromise) {
    elkInstancePromise = import('elkjs/lib/elk.bundled.js').then(({ default: ElkCtor }) => new ElkCtor())
  }
  return elkInstancePromise
}

function buildCubicBezierPath(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  direction: ElkDirection,
  waypoints: Array<{ x: number; y: number }> = [],
): { pathD: string; labelX: number; labelY: number; angleDeg: number } {
  if (waypoints.length >= 2) {
    const pts = [{ x: sx, y: sy }, ...waypoints, { x: tx, y: ty }]
    let d = `M ${pts[0]!.x.toFixed(1)} ${pts[0]!.y.toFixed(1)}`
    for (let i = 1; i < pts.length; i += 1) {
      const p0 = pts[i - 1]!
      const p1 = pts[i]!
      const mx = (p0.x + p1.x) / 2
      const my = (p0.y + p1.y) / 2
      if (direction === 'RIGHT') {
        d += ` C ${mx.toFixed(1)} ${p0.y.toFixed(1)}, ${mx.toFixed(1)} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`
      } else {
        d += ` C ${p0.x.toFixed(1)} ${my.toFixed(1)}, ${p1.x.toFixed(1)} ${my.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`
      }
    }
    const mid = pts[Math.floor(pts.length / 2)]!
    const prev = pts[pts.length - 2]!
    const last = pts[pts.length - 1]!
    const angleDeg = (Math.atan2(last.y - prev.y, last.x - prev.x) * 180) / Math.PI
    return { pathD: d, labelX: mid.x, labelY: mid.y - 6, angleDeg }
  }

  const dx = tx - sx
  const dy = ty - sy
  const offset = direction === 'RIGHT' ? Math.max(48, Math.abs(dx) * 0.45) : Math.max(48, Math.abs(dy) * 0.45)

  let c1x: number
  let c1y: number
  let c2x: number
  let c2y: number
  if (direction === 'RIGHT') {
    c1x = sx + (dx >= 0 ? offset : -offset * 0.8)
    c1y = sy
    c2x = tx - (dx >= 0 ? offset : -offset * 0.8)
    c2y = ty
  } else {
    c1x = sx
    c1y = sy + (dy >= 0 ? offset : -offset * 0.8)
    c2x = tx
    c2y = ty - (dy >= 0 ? offset : -offset * 0.8)
  }

  const pathD = `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${tx.toFixed(1)} ${ty.toFixed(1)}`
  const labelX = 0.125 * sx + 0.375 * c1x + 0.375 * c2x + 0.125 * tx
  const labelY = 0.125 * sy + 0.375 * c1y + 0.375 * c2y + 0.125 * ty - 6
  const angleDeg = (Math.atan2(ty - c2y, tx - c2x) * 180) / Math.PI

  return { pathD, labelX, labelY, angleDeg }
}

export async function computeElkArchitectureLayout(
  input: ElkLayoutInput,
): Promise<ElkArchitectureScene> {
  const direction: ElkDirection = input.direction ?? 'RIGHT'
  const groupBy: ElkGroupBy = input.groupBy ?? 'layer'
  const nodes = input.nodes
  if (nodes.length === 0) {
    return { width: 800, height: 500, groups: [], cards: [], edges: [] }
  }

  const clusterById = new Map<string, { label: string; color: string }>()
  input.clusters.forEach((c, idx) => {
    clusterById.set(c.cluster_id, {
      label: c.label,
      color: CLUSTER_COLORS[idx % CLUSTER_COLORS.length] ?? '#D97757',
    })
  })

  const flowStepMap = new Map<string, number>()
  if (input.activeProcess) {
    for (const s of input.activeProcess.steps) {
      if (!flowStepMap.has(s.symbol_id)) flowStepMap.set(s.symbol_id, s.step_index)
    }
  }

  const grouped = new Map<
    string,
    { label: string; subtitle: string; color: string; order: number; nodes: SymbolNode[] }
  >()

  for (const node of nodes) {
    const layer = classifyArchitecturalLayer(node)
    if (groupBy === 'cluster') {
      const cid = node.cluster_id || 'cluster-unassigned'
      const cMeta = clusterById.get(cid)
      if (!grouped.has(cid)) {
        const cIdx = input.clusters.findIndex((c) => c.cluster_id === cid)
        grouped.set(cid, {
          label: cMeta?.label ?? 'Standalone Symbols',
          subtitle: cid === 'cluster-unassigned' ? 'Unclustered' : 'Louvain Community',
          color: cMeta?.color ?? '#7C96AB',
          order: cIdx >= 0 ? cIdx : 999,
          nodes: [],
        })
      }
      grouped.get(cid)!.nodes.push(node)
    } else {
      const gid = `layer-${layer}`
      if (!grouped.has(gid)) {
        const meta = LAYER_META[layer] ?? { title: layer, color: '#7C96AB' }
        const idx = LAYER_ORDER.indexOf(layer)
        grouped.set(gid, {
          label: layer,
          subtitle: meta.title,
          color: meta.color,
          order: idx >= 0 ? idx : 99,
          nodes: [],
        })
      }
      grouped.get(gid)!.nodes.push(node)
    }
  }

  const sortedGroups = Array.from(grouped.entries()).sort((a, b) => a[1].order - b[1].order)
  const nodeGroupMap = new Map<string, string>()
  for (const [gid, group] of sortedGroups) {
    for (const n of group.nodes) nodeGroupMap.set(n.id, gid)
  }

  const nodeIdSet = new Set(nodes.map((n) => n.id))
  const seenEdges = new Set<string>()
  const validEdges: RelationEdge[] = []
  for (const e of input.edges) {
    if (e.source_id === e.target_id) continue
    if (!nodeIdSet.has(e.source_id) || !nodeIdSet.has(e.target_id)) continue
    const key = `${e.source_id}->${e.target_id}`
    if (seenEdges.has(key)) continue
    seenEdges.add(key)
    validEdges.push(e)
  }

  const maxGroupNodes = Math.max(0, ...sortedGroups.map(([, g]) => g.nodes.length))
  const useBalancedGrid = nodes.length > 48 || maxGroupNodes > 12

  const groups: ElkPositionedGroup[] = []
  const cards: ElkPositionedCard[] = []
  const cardById = new Map<string, ElkPositionedCard>()
  const nodeById = new Map(nodes.map((n) => [n.id, n]))
  let laidOut: ElkNode

  const pushCard = (sym: SymbolNode, gid: string, x: number, y: number, w: number, h: number, fallbackColor: string) => {
    const cMeta = sym.cluster_id ? clusterById.get(sym.cluster_id) : undefined
    const impact = input.impactMap?.get(sym.id)
    const card: ElkPositionedCard = {
      id: sym.id,
      node: sym,
      groupId: gid,
      layer: classifyArchitecturalLayer(sym),
      languageMeta: LANGUAGE_CATALOG[sym.language] ?? LANGUAGE_CATALOG.unknown,
      clusterLabel: cMeta?.label ?? null,
      accentColor: groupBy === 'cluster' ? (cMeta?.color ?? fallbackColor) : fallbackColor,
      x,
      y,
      width: w,
      height: h,
      impactDepth: impact ? impact.depth : null,
      flowStepIndex: flowStepMap.get(sym.id) ?? null,
    }
    cards.push(card)
    cardById.set(sym.id, card)
  }

  if (useBalancedGrid) {
    const intraInDeg = new Map<string, number>()
    const totalDeg = new Map<string, number>()
    for (const e of validEdges) {
      totalDeg.set(e.source_id, (totalDeg.get(e.source_id) ?? 0) + 1)
      totalDeg.set(e.target_id, (totalDeg.get(e.target_id) ?? 0) + 1)
      if (nodeGroupMap.get(e.source_id) === nodeGroupMap.get(e.target_id)) {
        intraInDeg.set(e.target_id, (intraInDeg.get(e.target_id) ?? 0) + 1)
      }
    }

    const groupSlots = new Map<
      string,
      { width: number; height: number; items: Array<{ sym: SymbolNode; lx: number; ly: number }> }
    >()
    const padX = 16
    const padTop = 44
    const padBottom = 16
    const gapX = 14
    const gapY = 12

    for (const [gid, group] of sortedGroups) {
      const sortedNodes = [...group.nodes].sort((a, b) => {
        const inDiff = (intraInDeg.get(a.id) ?? 0) - (intraInDeg.get(b.id) ?? 0)
        if (inDiff !== 0) return inDiff
        const degDiff = (totalDeg.get(b.id) ?? 0) - (totalDeg.get(a.id) ?? 0)
        if (degDiff !== 0) return degDiff
        return a.name.localeCompare(b.name)
      })
      const count = sortedNodes.length
      const cols =
        direction === 'RIGHT'
          ? Math.min(7, Math.max(2, Math.ceil(Math.sqrt(count * 1.1))))
          : Math.min(7, Math.max(2, Math.ceil(Math.sqrt(count * 1.4))))
      const usedCols = Math.max(1, Math.min(cols, count))
      const rows = Math.max(1, Math.ceil(count / usedCols))
      const width = padX * 2 + usedCols * CARD_W + Math.max(0, usedCols - 1) * gapX
      const height = padTop + padBottom + rows * CARD_H + Math.max(0, rows - 1) * gapY
      const items = sortedNodes.map((sym, idx) => ({
        sym,
        lx: padX + (idx % usedCols) * (CARD_W + gapX),
        ly: padTop + Math.floor(idx / usedCols) * (CARD_H + gapY),
      }))
      groupSlots.set(gid, { width, height, items })
    }

    const crossEdges: ElkExtendedEdge[] = []
    const seenCross = new Set<string>()
    for (const e of validEdges) {
      const sg = nodeGroupMap.get(e.source_id)
      const tg = nodeGroupMap.get(e.target_id)
      if (!sg || !tg || sg === tg) continue
      const key = `${sg}->${tg}`
      if (seenCross.has(key)) continue
      seenCross.add(key)
      crossEdges.push({ id: `elk-grp-${key}`, sources: [sg], targets: [tg] })
    }

    const elkInstance = await getElkInstance()
    laidOut = await elkInstance.layout({
      id: 'root',
      layoutOptions: {
        'elk.algorithm': 'layered',
        'elk.direction': direction,
        'elk.layered.spacing.nodeNodeBetweenLayers': '88',
        'elk.spacing.nodeNode': '36',
        'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
        'elk.padding': '[top=36,left=36,bottom=36,right=36]',
      },
      children: sortedGroups.map(([gid]) => {
        const slot = groupSlots.get(gid)!
        return { id: gid, width: slot.width, height: slot.height }
      }),
      edges: crossEdges,
    })

    for (const gNode of laidOut.children ?? []) {
      const meta = grouped.get(gNode.id)
      const slot = groupSlots.get(gNode.id)
      if (!meta || !slot) continue
      const gx = gNode.x ?? 0
      const gy = gNode.y ?? 0
      groups.push({
        id: gNode.id,
        label: meta.label,
        subtitle: meta.subtitle,
        color: meta.color,
        x: gx,
        y: gy,
        width: gNode.width ?? slot.width,
        height: gNode.height ?? slot.height,
        nodeCount: slot.items.length,
      })
      for (const item of slot.items) {
        pushCard(item.sym, gNode.id, gx + item.lx, gy + item.ly, CARD_W, CARD_H, meta.color)
      }
    }
  } else {
    const elkChildren: ElkNode[] = sortedGroups.map(([gid, group]) => {
      const sortedNodes = [...group.nodes].sort((a, b) => a.name.localeCompare(b.name))
      return {
        id: gid,
        layoutOptions: {
          'elk.algorithm': 'layered',
          'elk.direction': direction,
          'elk.padding': '[top=44,left=16,bottom=16,right=16]',
          'elk.spacing.nodeNode': '14',
          'elk.layered.spacing.nodeNodeBetweenLayers': '34',
        },
        children: sortedNodes.map((n) => ({
          id: n.id,
          width: CARD_W,
          height: CARD_H,
        })),
      }
    })

    const elkEdges: ElkExtendedEdge[] = validEdges.map((e, idx) => ({
      id: `elk-e-${idx}-${e.source_id}-${e.target_id}`,
      sources: [e.source_id],
      targets: [e.target_id],
    }))

    const elkInstance = await getElkInstance()
    laidOut = await elkInstance.layout({
      id: 'root',
      layoutOptions: {
        'elk.algorithm': 'layered',
        'elk.direction': direction,
        'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
        'elk.layered.spacing.nodeNodeBetweenLayers': '72',
        'elk.spacing.nodeNode': '28',
        'elk.spacing.edgeNode': '24',
        'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
        'elk.padding': '[top=36,left=36,bottom=36,right=36]',
      },
      children: elkChildren,
      edges: elkEdges,
    })

    for (const gNode of laidOut.children ?? []) {
      const meta = grouped.get(gNode.id)
      if (!meta) continue
      const gx = gNode.x ?? 0
      const gy = gNode.y ?? 0
      groups.push({
        id: gNode.id,
        label: meta.label,
        subtitle: meta.subtitle,
        color: meta.color,
        x: gx,
        y: gy,
        width: gNode.width ?? CARD_W + 32,
        height: gNode.height ?? CARD_H + 60,
        nodeCount: gNode.children?.length ?? 0,
      })

      for (const cNode of gNode.children ?? []) {
        const sym = nodeById.get(cNode.id)
        if (!sym) continue
        pushCard(
          sym,
          gNode.id,
          gx + (cNode.x ?? 0),
          gy + (cNode.y ?? 0),
          cNode.width ?? CARD_W,
          cNode.height ?? CARD_H,
          meta.color,
        )
      }
    }
  }

  const positionedEdges: ElkPositionedEdge[] = validEdges
    .map((e, idx) => {
      const src = cardById.get(e.source_id)
      const dst = cardById.get(e.target_id)
      if (!src || !dst) return null

      let sx: number
      let sy: number
      let tx: number
      let ty: number

      if (direction === 'RIGHT') {
        const forward = src.x <= dst.x
        sx = forward ? src.x + src.width : src.x
        sy = src.y + src.height / 2
        tx = forward ? dst.x : dst.x + dst.width
        ty = dst.y + dst.height / 2
      } else {
        const downward = src.y <= dst.y
        sx = src.x + src.width / 2
        sy = downward ? src.y + src.height : src.y
        tx = dst.x + dst.width / 2
        ty = downward ? dst.y : dst.y + dst.height
      }

      const elkEdge = !useBalancedGrid ? (laidOut.edges ?? [])[idx] : undefined
      const rawSection = elkEdge?.sections?.[0]
      const bendPoints =
        rawSection?.bendPoints && src.groupId !== dst.groupId ? rawSection.bendPoints : []

      const { pathD, labelX, labelY, angleDeg } = buildCubicBezierPath(
        sx,
        sy,
        tx,
        ty,
        direction,
        bendPoints,
      )

      const defaultStroke = input.theme === 'light' ? '#78716C' : '#A8A29E'
      const color = RELATION_EDGE_COLORS[e.kind] ?? defaultStroke

      return {
        id: `elk-edge-${idx}-${e.source_id}-${e.target_id}`,
        sourceId: e.source_id,
        targetId: e.target_id,
        kind: e.kind,
        confidence: e.confidence,
        color,
        pathD,
        labelX,
        labelY,
        endX: tx,
        endY: ty,
        angleDeg,
      }
    })
    .filter((item): item is ElkPositionedEdge => item !== null)

  const maxX = Math.max(
    laidOut.width ?? 0,
    ...groups.map((g) => g.x + g.width + 36),
    720,
  )
  const maxY = Math.max(
    laidOut.height ?? 0,
    ...groups.map((g) => g.y + g.height + 36),
    480,
  )

  return {
    width: Math.ceil(maxX),
    height: Math.ceil(maxY),
    groups,
    cards,
    edges: positionedEdges,
  }
}
