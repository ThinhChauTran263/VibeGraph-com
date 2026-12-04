/**
 * Non-FA2 headless layout engine ported from legacy-v1-java/vibegraph-web/src/lib/layout/d3LayoutWorker.ts.
 *
 * Supports:
 * - 'd3-collide': forceManyBody(-3000, distanceMax 5000) + forceCollide(drawRadius + 100) +
 *   forceLink(150) + gentle forceCenter(0,0).strength(0.02), 300 ticks, pinned (fx/fy).
 * - 'ngraph-hybrid': ngraph.forcelayout Barnes-Hut macro skeleton (300 steps) followed sequentially
 *   by d3-force forceCollide(+100) refinement (300 ticks), pinned.
 *
 * Strictly zero ForceAtlas2 (FA2).
 */
import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
  type SimulationNodeDatum,
} from 'd3-force'
import createNgraphGraph from 'ngraph.graph'
import createNgraphLayout from 'ngraph.forcelayout'

export type WorkerLayoutMacro = 'd3-collide' | 'ngraph-hybrid'

export interface WorkerNodeInput {
  id: string
  x: number
  y: number
  targetX?: number
  targetY?: number
  val: number
}

export interface WorkerLinkInput {
  source: string
  target: string
}

export interface LayoutWorkerInitMessage {
  type: 'init'
  nodes: WorkerNodeInput[]
  links: WorkerLinkInput[]
  macro: WorkerLayoutMacro
  drawScale: number
  drawMin: number
  collidePad: number
  ticks?: number
}

export interface LayoutWorkerStopMessage {
  type: 'stop'
}

export interface LayoutWorkerDoneMessage {
  type: 'done'
  ids: string[]
  xs: number[]
  ys: number[]
}

interface SimNode extends SimulationNodeDatum {
  id: string
  val: number
  targetX?: number
  targetY?: number
}

const DEFAULT_TICKS = 300
const CHARGE_STRENGTH = -3000
const CHARGE_DISTANCE_MAX = 5000
const LINK_DISTANCE = 150
const ALPHA_DECAY = 0.02
const VELOCITY_DECAY = 0.3

function runCollidePhase(
  nodes: SimNode[],
  collideRadius: (n: SimNode) => number,
  ticks: number,
): void {
  const sim = forceSimulation<SimNode>(nodes)
    .force('collision', forceCollide<SimNode>(collideRadius))
    .alphaDecay(ALPHA_DECAY)
    .velocityDecay(VELOCITY_DECAY)
    .stop()
  for (let i = 0; i < ticks; i += 1) sim.tick()
}

function runNgraphMacro(
  nodes: SimNode[],
  links: WorkerLinkInput[],
  ticks: number,
): void {
  const ng = createNgraphGraph()
  for (const n of nodes) ng.addNode(n.id)
  for (const l of links) {
    if (ng.hasNode(l.source) && ng.hasNode(l.target) && l.source !== l.target) {
      ng.addLink(l.source, l.target)
    }
  }
  const layout = createNgraphLayout(ng, {
    timeStep: 0.08,
    springLength: LINK_DISTANCE,
    springCoefficient: 0.0008,
    dragCoefficient: 0.02,
    gravity: 0,
    theta: 0.8,
  })
  for (const n of nodes) layout.setNodePosition(n.id, n.x ?? 0, n.y ?? 0)
  for (let i = 0; i < ticks; i += 1) layout.step()
  for (const n of nodes) {
    const pos = layout.getNodePosition(n.id)
    n.x = Number.isFinite(pos.x) ? pos.x : n.x
    n.y = Number.isFinite(pos.y) ? pos.y : n.y
  }
  layout.dispose()
}

export function runLayoutAlgorithm(
  input: Omit<LayoutWorkerInitMessage, 'type'>,
): LayoutWorkerDoneMessage {
  const nodes: SimNode[] = input.nodes.map((n) => ({
    id: n.id,
    val: n.val,
    x: Number.isFinite(n.x) ? n.x : 0,
    y: Number.isFinite(n.y) ? n.y : 0,
    targetX: Number.isFinite(n.targetX) ? n.targetX : (Number.isFinite(n.x) ? n.x : 0),
    targetY: Number.isFinite(n.targetY) ? n.targetY : (Number.isFinite(n.y) ? n.y : 0),
  }))

  const drawScale = input.drawScale || 3
  const drawMin = input.drawMin || 10
  const collidePad = input.collidePad ?? 100
  const ticks = input.ticks && input.ticks > 0 ? input.ticks : DEFAULT_TICKS

  const drawRadius = (n: SimNode): number => Math.max(drawScale * (n.val || 8), drawMin)
  const collideRadius = (n: SimNode): number => drawRadius(n) + collidePad

  if (nodes.length > 0) {
    if (input.macro === 'ngraph-hybrid') {
      runNgraphMacro(nodes, input.links, ticks)
      runCollidePhase(nodes, collideRadius, ticks)
    } else {
      const nodeIds = new Set(nodes.map((n) => n.id))
      const validLinks = input.links
        .filter((l) => nodeIds.has(l.source) && nodeIds.has(l.target) && l.source !== l.target)
        .map((l) => ({ source: l.source, target: l.target }))

      const sim: Simulation<SimNode, undefined> = forceSimulation<SimNode>(nodes)
        .force(
          'charge',
          forceManyBody<SimNode>().strength(CHARGE_STRENGTH).distanceMax(CHARGE_DISTANCE_MAX),
        )
        .force('collision', forceCollide<SimNode>(collideRadius))
        .force(
          'link',
          forceLink<SimNode, { source: string; target: string } & { index?: number }>(
            validLinks as never,
          )
            .id((d) => d.id)
            .distance(LINK_DISTANCE),
        )
        .force(
          'x',
          forceX<SimNode>((d) => (typeof d.targetX === 'number' ? d.targetX : d.x ?? 0)).strength(0.06),
        )
        .force(
          'y',
          forceY<SimNode>((d) => (typeof d.targetY === 'number' ? d.targetY : d.y ?? 0)).strength(0.06),
        )
        .alphaDecay(ALPHA_DECAY)
        .velocityDecay(VELOCITY_DECAY)
        .stop()
      for (let i = 0; i < ticks; i += 1) sim.tick()
    }
  }

  // Pin every node after 300 ticks -> 0% idle CPU.
  const ids = Array.from({ length: nodes.length }, () => '')
  const xs = Array.from({ length: nodes.length }, () => 0)
  const ys = Array.from({ length: nodes.length }, () => 0)
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i]!
    n.fx = n.x
    n.fy = n.y
    ids[i] = n.id
    xs[i] = Number.isFinite(n.x) ? (n.x as number) : 0
    ys[i] = Number.isFinite(n.y) ? (n.y as number) : 0
  }

  return { type: 'done', ids, xs, ys }
}

const workerCtor = (globalThis as Record<string, unknown>).WorkerGlobalScope
const isDedicatedWorker =
  typeof self !== 'undefined' &&
  typeof workerCtor === 'function' &&
  self instanceof (workerCtor as new () => unknown)

if (isDedicatedWorker) {
  const scope = self as unknown as {
    onmessage: ((e: MessageEvent<LayoutWorkerInitMessage | LayoutWorkerStopMessage>) => void) | null
    postMessage: (msg: unknown) => void
  }
  scope.onmessage = (e) => {
    const msg = e.data
    if (!msg || msg.type === 'stop') return
    const result = runLayoutAlgorithm(msg)
    scope.postMessage(result)
  }
}
