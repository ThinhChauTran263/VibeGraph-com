/**
 * Layout engine client factory.
 *
 * Spawns `layoutWorker.ts` in a Web Worker when available; falls back cleanly to
 * microtask synchronous `runLayoutAlgorithm` in test runners (jsdom) without Worker.
 */
import type Graph from 'graphology'
import {
  LAYOUT_COLLIDE_PAD,
  LAYOUT_DRAW_MIN,
  LAYOUT_DRAW_SCALE,
  LAYOUT_TICKS,
} from './constants'
import {
  runLayoutAlgorithm,
  type LayoutWorkerDoneMessage,
  type LayoutWorkerInitMessage,
  type WorkerLayoutMacro,
} from './layoutWorker'

export interface LayoutPosition {
  id: string
  x: number
  y: number
}

export interface LayoutEngineHandle {
  start(): void
  kill(): void
}

export interface LayoutEngineOptions {
  macro?: WorkerLayoutMacro
  drawScale?: number
  drawMin?: number
  collidePad?: number
  ticks?: number
  onDone?: (positions: LayoutPosition[], vals: number[]) => void
}

export function createLayoutEngine(
  graph: Graph,
  options: LayoutEngineOptions = {},
): LayoutEngineHandle {
  let worker: Worker | null = null
  let cancelled = false

  const macro: WorkerLayoutMacro = options.macro ?? 'd3-collide'
  const drawScale = options.drawScale ?? LAYOUT_DRAW_SCALE
  const drawMin = options.drawMin ?? LAYOUT_DRAW_MIN
  const collidePad = options.collidePad ?? LAYOUT_COLLIDE_PAD
  const ticks = options.ticks ?? LAYOUT_TICKS

  return {
    start() {
      cancelled = false
      const ids = graph.nodes()
      const nodes = ids.map((id) => ({
        id,
        x: Number(graph.getNodeAttribute(id, 'x')) || 0,
        y: Number(graph.getNodeAttribute(id, 'y')) || 0,
        targetX: Number(graph.getNodeAttribute(id, 'targetX')) || Number(graph.getNodeAttribute(id, 'x')) || 0,
        targetY: Number(graph.getNodeAttribute(id, 'targetY')) || Number(graph.getNodeAttribute(id, 'y')) || 0,
        val:
          Number(graph.getNodeAttribute(id, 'layoutVal')) ||
          Number(graph.getNodeAttribute(id, 'size')) ||
          8,
      }))
      const vals = nodes.map((n) => n.val)
      const links = graph.edges().map((edge) => {
        const [source, target] = graph.extremities(edge)
        return { source, target }
      })

      const initPayload: LayoutWorkerInitMessage = {
        type: 'init',
        nodes,
        links,
        macro,
        drawScale,
        drawMin,
        collidePad,
        ticks,
      }

      const emitDone = (msg: LayoutWorkerDoneMessage) => {
        if (cancelled) return
        const positions: LayoutPosition[] = msg.ids.map((id, i) => ({
          id,
          x: msg.xs[i] ?? 0,
          y: msg.ys[i] ?? 0,
        }))
        options.onDone?.(positions, vals)
      }

      if (typeof Worker !== 'undefined') {
        try {
          worker = new Worker(new URL('./layoutWorker.ts', import.meta.url), { type: 'module' })
          worker.onmessage = (event: MessageEvent<LayoutWorkerDoneMessage>) => {
            const msg = event.data
            if (!msg || msg.type !== 'done' || !msg.ids || !msg.xs || !msg.ys) return
            emitDone(msg)
          }
          worker.onerror = () => {
            worker?.terminate()
            worker = null
            emitDone(runLayoutAlgorithm(initPayload))
          }
          worker.postMessage(initPayload)
          return
        } catch {
          worker = null
        }
      }

      // Sync fallback (jsdom / Worker-less environments)
      queueMicrotask(() => {
        if (cancelled) return
        emitDone(runLayoutAlgorithm(initPayload))
      })
    },

    kill() {
      cancelled = true
      if (!worker) return
      try {
        worker.postMessage({ type: 'stop' })
      } catch {
        // ignore if already terminated
      }
      worker.terminate()
      worker = null
    },
  }
}
