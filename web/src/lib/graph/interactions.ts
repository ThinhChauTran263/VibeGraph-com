/**
 * Pointer, single-node drag, inertial stage pan, cursor-anchored wheel zoom,
 * hover hit-testing, and double-click interaction controller for the graph stage.
 */
import type { GraphCamera } from './camera'
import type { EvaluatedVisualBuffers } from './sceneBuilder'
import type { UniformSpatialGrid } from './spatialGrid'
import type { GraphEngineCallbacks, GraphSceneData, GraphVisualState } from './types'

export interface GraphInteractionHost {
  element: HTMLDivElement
  camera: GraphCamera
  spatialGrid: UniformSpatialGrid
  callbacks: GraphEngineCallbacks
  getScene: () => GraphSceneData | null
  getVisual: () => EvaluatedVisualBuffers | null
  getVisualState: () => GraphVisualState
  isLayoutRunning?: () => boolean
  onNodeMoved: (nodeIndex: number, worldX: number, worldY: number) => void
  requestRender: () => void
}

export interface GraphInteractionController {
  dispose: () => void
  resetHover: () => void
}

export function attachGraphInteractions(ctx: GraphInteractionHost): GraphInteractionController {
  const { element: host, camera, spatialGrid, callbacks } = ctx

  let mode: 'idle' | 'pan' | 'drag-node' = 'idle'
  let dragNodeIdx = -1
  let downX = 0
  let downY = 0
  let lastX = 0
  let lastY = 0
  let lastVelX = 0
  let lastVelY = 0
  let moved = false
  let hoveredIdx = -1
  let lastClickTime = 0
  let lastClickNodeIdx = -1

  const localCoords = (e: MouseEvent | PointerEvent | WheelEvent) => {
    const rect = host.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }

  const onContextMenu = (e: MouseEvent) => e.preventDefault()

  const clearHoverInternal = () => {
    if (hoveredIdx !== -1) {
      hoveredIdx = -1
      if (mode === 'idle') host.style.cursor = ''
      callbacks.onNodeHover?.(null)
    }
  }

  const onPointerDown = (e: PointerEvent) => {
    if (ctx.isLayoutRunning?.()) return
    const scene = ctx.getScene()
    const visual = ctx.getVisual()
    if (!scene || !visual) return

    const pt = localCoords(e)
    downX = pt.x
    downY = pt.y
    lastX = pt.x
    lastY = pt.y
    lastVelX = 0
    lastVelY = 0
    moved = false
    camera.cancelMotion()

    if (e.button === 1 || e.button === 2) {
      mode = 'pan'
      host.style.cursor = 'grabbing'
      host.setPointerCapture?.(e.pointerId)
      e.preventDefault()
      return
    }

    if (e.button !== 0) return
    const world = camera.screenToWorld(pt.x, pt.y)
    const hit = spatialGrid.hitTest(
      world.x,
      world.y,
      camera.zoom,
      ctx.getVisualState().nodeSizeScale,
      visual.nodeFlags,
    )
    if (hit >= 0) {
      mode = 'drag-node'
      dragNodeIdx = hit
      host.style.cursor = 'grabbing'
    } else {
      mode = 'pan'
      host.style.cursor = 'grabbing'
    }
    host.setPointerCapture?.(e.pointerId)
  }

  const onPointerMove = (e: PointerEvent) => {
    const scene = ctx.getScene()
    const visual = ctx.getVisual()
    if (!scene || !visual) return
    const pt = localCoords(e)

    if (mode === 'pan') {
      const dx = pt.x - lastX
      const dy = pt.y - lastY
      if (Math.hypot(pt.x - downX, pt.y - downY) > 4) moved = true
      camera.panByPixels(dx, dy)
      lastVelX = dx
      lastVelY = dy
      lastX = pt.x
      lastY = pt.y
      ctx.requestRender()
      return
    }

    if (mode === 'drag-node' && dragNodeIdx >= 0) {
      if (Math.hypot(pt.x - downX, pt.y - downY) > 4) moved = true
      if (moved) {
        const world = camera.screenToWorld(pt.x, pt.y)
        ctx.onNodeMoved(dragNodeIdx, world.x, world.y)
      }
      return
    }

    if (ctx.isLayoutRunning?.()) {
      clearHoverInternal()
      return
    }

    // Ignore hover hit-tests when pointer is over a floating popover, toolbar, or inspector
    const targetNode = e.target
    const isOverStage =
      targetNode === host ||
      (typeof Node !== 'undefined' && targetNode instanceof Node && host.contains(targetNode))
    if (!isOverStage) {
      clearHoverInternal()
      return
    }

    const world = camera.screenToWorld(pt.x, pt.y)
    const hit = spatialGrid.hitTest(
      world.x,
      world.y,
      camera.zoom,
      ctx.getVisualState().nodeSizeScale,
      visual.nodeFlags,
    )
    if (hit !== hoveredIdx) {
      hoveredIdx = hit
      host.style.cursor = hit >= 0 ? 'pointer' : ''
      callbacks.onNodeHover?.(hit >= 0 ? scene.nodeIds[hit] : null)
    }
  }

  const onPointerUp = (e: PointerEvent) => {
    const scene = ctx.getScene()
    if (!scene) return
    const prevMode = mode
    const prevDragIdx = dragNodeIdx
    mode = 'idle'
    dragNodeIdx = -1
    host.style.cursor = hoveredIdx >= 0 ? 'pointer' : ''
    try {
      host.releasePointerCapture?.(e.pointerId)
    } catch {
      // ignore if pointer was not captured
    }

    if (prevMode === 'pan') {
      if (moved) {
        camera.setInertiaVelocity(lastVelX, lastVelY)
        ctx.requestRender()
      } else if (e.button === 0) {
        callbacks.onStageClick?.()
      }
      return
    }

    if (prevMode === 'drag-node' && !moved && prevDragIdx >= 0) {
      const now = performance.now()
      const nodeId = scene.nodeIds[prevDragIdx]
      if (prevDragIdx === lastClickNodeIdx && now - lastClickTime < 320) {
        lastClickTime = 0
        lastClickNodeIdx = -1
        callbacks.onNodeDoubleClick?.(nodeId)
      } else {
        lastClickTime = now
        lastClickNodeIdx = prevDragIdx
        callbacks.onNodeClick?.(nodeId)
      }
    }
  }

  const onPointerLeave = () => {
    if (mode === 'idle' && hoveredIdx !== -1) {
      hoveredIdx = -1
      host.style.cursor = ''
      callbacks.onNodeHover?.(null)
    }
  }

  const onWheel = (e: WheelEvent) => {
    e.preventDefault()
    const pt = localCoords(e)
    const delta = Math.max(-140, Math.min(140, e.deltaY))
    camera.zoomAtScreenPoint(Math.exp(-delta * 0.0022), pt.x, pt.y)
    ctx.requestRender()
  }

  host.addEventListener('contextmenu', onContextMenu)
  host.addEventListener('pointerdown', onPointerDown)
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('pointercancel', onPointerUp)
  host.addEventListener('pointerleave', onPointerLeave)
  host.addEventListener('wheel', onWheel, { passive: false })

  return {
    resetHover: () => {
      hoveredIdx = -1
      if (mode === 'idle') host.style.cursor = ''
    },
    dispose: () => {
      host.removeEventListener('contextmenu', onContextMenu)
      host.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
      host.removeEventListener('pointerleave', onPointerLeave)
      host.removeEventListener('wheel', onWheel)
    },
  }
}
