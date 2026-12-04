/**
 * Ghost background layer for Sigma v3 focus mode.
 *
 * Inserts a 2D canvas via `createCanvasContext('ghost-graph', { beforeLayer: 'edges' })`
 * physically below the WebGL edges program so background nodes never occlude foreground edges.
 */
import type Sigma from 'sigma'
import type Graph from 'graphology'
import type { StudioTheme } from '@/types/vibegraph'
import { GRAPH_BG_DARK, GRAPH_BG_LIGHT } from './color'
import type { FocusPartition } from './focusMode'
import { GHOST_EDGE_PX, ghostEdgeColor, ghostNodeColor, ghostNodeSize } from './focusMode'
import { boxesOverlap, getPlacedNodeLabelBoxes } from './sigmaRenderers'

const GHOST_LAYER_ID = 'ghost-graph'

type CreateCanvasContext = (
  id: string,
  options: { style?: Partial<CSSStyleDeclaration>; beforeLayer?: string },
) => unknown

export interface GhostLabelOptions {
  alwaysShowLabels?: boolean
  textFadeThreshold?: number
}

export interface GhostLayerHandle {
  setPartition: (partition: FocusPartition | null) => void
  setTheme: (theme: StudioTheme) => void
  setLabelOptions: (opts: GhostLabelOptions) => void
  destroy: () => void
}

export function attachGhostLayer(
  sigma: Sigma,
  graph: Graph,
  initialTheme: StudioTheme = 'dark',
): GhostLayerHandle {
  let theme: StudioTheme = initialTheme
  let alwaysShowLabels = false
  let textFadeThreshold = 0.55
  ;(sigma.createCanvasContext as unknown as CreateCanvasContext)(GHOST_LAYER_ID, {
    beforeLayer: 'edges',
    style: { pointerEvents: 'none' },
  })
  sigma.resize(true)

  const canvas = sigma.getCanvases()[GHOST_LAYER_ID]
  const context = canvas ? canvas.getContext('2d') : null

  let partition: FocusPartition | null = null

  function clear(): void {
    if (!context) return
    const dims = sigma.getDimensions()
    context.clearRect(0, 0, dims.width, dims.height)
  }

  function draw(): void {
    if (!context) return
    if (!partition || partition.backgroundNodes.size === 0) return
    clear()

    const bgHex = theme === 'light' ? GRAPH_BG_LIGHT : GRAPH_BG_DARK
    const cameraRatio = sigma.getCamera().ratio
    const { width, height } = sigma.getDimensions()
    const viewportMargin = 24

    const isOutsideViewport = (x: number, y: number, radius: number): boolean =>
      x < -radius - viewportMargin ||
      x > width + radius + viewportMargin ||
      y < -radius - viewportMargin ||
      y > height + radius + viewportMargin

    context.lineCap = 'round'
    partition.backgroundEdges.forEach((edge) => {
      if (!graph.hasEdge(edge)) return
      if (graph.getEdgeAttribute(edge, 'filterHidden') === true) return
      const source = graph.source(edge)
      const target = graph.target(edge)
      if (!graph.hasNode(source) || !graph.hasNode(target)) return
      if (
        graph.getNodeAttribute(source, 'filterHidden') === true ||
        graph.getNodeAttribute(target, 'filterHidden') === true
      ) {
        return
      }

      const start = sigma.graphToViewport({
        x: graph.getNodeAttribute(source, 'x') as number,
        y: graph.getNodeAttribute(source, 'y') as number,
      })
      const end = sigma.graphToViewport({
        x: graph.getNodeAttribute(target, 'x') as number,
        y: graph.getNodeAttribute(target, 'y') as number,
      })

      if (
        (start.x < -viewportMargin && end.x < -viewportMargin) ||
        (start.x > width + viewportMargin && end.x > width + viewportMargin) ||
        (start.y < -viewportMargin && end.y < -viewportMargin) ||
        (start.y > height + viewportMargin && end.y > height + viewportMargin)
      ) {
        return
      }

      context.strokeStyle = ghostEdgeColor(graph.getEdgeAttribute(edge, 'color'), bgHex)
      context.lineWidth = GHOST_EDGE_PX
      context.beginPath()
      context.moveTo(start.x, start.y)
      context.lineTo(end.x, end.y)
      context.stroke()
    })

    const drawZoomLabels = alwaysShowLabels || cameraRatio <= textFadeThreshold
    let ghostLabelBudget = alwaysShowLabels ? 160 : 72
    const placedGhostBoxes: Array<{ x1: number; y1: number; x2: number; y2: number }> = []
    const foregroundBoxes = getPlacedNodeLabelBoxes()
    const fgPositions: Array<{ x: number; y: number; r: number }> = []
    if (drawZoomLabels) {
      partition.foregroundNodes.forEach((fgId) => {
        if (!graph.hasNode(fgId) || graph.getNodeAttribute(fgId, 'filterHidden') === true) return
        const pos = sigma.graphToViewport({
          x: graph.getNodeAttribute(fgId, 'x') as number,
          y: graph.getNodeAttribute(fgId, 'y') as number,
        })
        const r = sigma.scaleSize(
          ghostNodeSize(graph.getNodeAttribute(fgId, 'size')),
          cameraRatio,
        )
        fgPositions.push({ x: pos.x, y: pos.y, r })
      })
    }

    partition.backgroundNodes.forEach((node) => {
      if (!graph.hasNode(node)) return
      if (graph.getNodeAttribute(node, 'filterHidden') === true) return
      const position = sigma.graphToViewport({
        x: graph.getNodeAttribute(node, 'x') as number,
        y: graph.getNodeAttribute(node, 'y') as number,
      })
      const radius = sigma.scaleSize(
        ghostNodeSize(graph.getNodeAttribute(node, 'size')),
        cameraRatio,
      )
      if (isOutsideViewport(position.x, position.y, radius)) return
      context.fillStyle = ghostNodeColor(graph.getNodeAttribute(node, 'color'), bgHex)
      context.beginPath()
      context.arc(position.x, position.y, radius, 0, Math.PI * 2)
      context.fill()

      if (drawZoomLabels && ghostLabelBudget > 0 && (alwaysShowLabels || radius >= 2.2)) {
        const label = graph.getNodeAttribute(node, 'label')
        if (typeof label === 'string' && label.length > 0) {
          context.font = '500 10px "IBM Plex Sans", system-ui, sans-serif'
          const width = context.measureText(label).width
          const ty = position.y + radius + 3
          const box = {
            x1: position.x - width / 2 - 5,
            y1: ty - 2,
            x2: position.x + width / 2 + 5,
            y2: ty + 13,
          }
          const collidesForeground =
            foregroundBoxes.some((fg) => boxesOverlap(box, fg)) ||
            fgPositions.some(
              (fg) =>
                position.x + width / 2 > fg.x - fg.r - 4 &&
                position.x - width / 2 < fg.x + fg.r + 4 &&
                ty + 11 > fg.y - fg.r - 4 &&
                ty < fg.y + fg.r + 6,
            )
          const collidesGhost = placedGhostBoxes.some((other) => boxesOverlap(box, other))
          if (!collidesForeground && !collidesGhost) {
            placedGhostBoxes.push(box)
            ghostLabelBudget -= 1
            context.textAlign = 'center'
            context.textBaseline = 'top'
            context.lineJoin = 'round'
            context.lineWidth = 2.4
            context.strokeStyle =
              theme === 'light' ? 'rgba(246, 245, 241, 0.85)' : 'rgba(17, 17, 16, 0.85)'
            context.strokeText(label, position.x, ty)
            context.fillStyle =
              theme === 'light' ? 'rgba(28, 25, 23, 0.56)' : 'rgba(242, 239, 233, 0.54)'
            context.fillText(label, position.x, ty)
          }
        }
      }
    })
    context.textAlign = 'left'
    context.textBaseline = 'alphabetic'
  }

  sigma.on('afterRender', draw)

  return {
    setPartition(next: FocusPartition | null) {
      partition = next
      if (!next || next.backgroundNodes.size === 0) {
        clear()
        return
      }
      draw()
    },
    setTheme(nextTheme: StudioTheme) {
      theme = nextTheme
      if (partition && partition.backgroundNodes.size > 0) draw()
    },
    setLabelOptions(opts: GhostLabelOptions) {
      if (typeof opts.alwaysShowLabels === 'boolean') alwaysShowLabels = opts.alwaysShowLabels
      if (typeof opts.textFadeThreshold === 'number') textFadeThreshold = opts.textFadeThreshold
      if (partition && partition.backgroundNodes.size > 0) draw()
    },
    destroy() {
      sigma.removeListener('afterRender', draw)
      try {
        sigma.killLayer(GHOST_LAYER_ID)
      } catch {
        // ignore if Sigma already destroyed
      }
    },
  }
}
