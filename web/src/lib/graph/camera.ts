/**
 * Smooth 2D world-to-viewport camera with cursor-anchored exponential zoom,
 * cubic-out animations, safe viewport framing, and bounded screen-space node sizing.
 */
import type { CameraState, SafeViewportInsets } from './types'

export const MIN_CAMERA_ZOOM = 0.012
export const MAX_CAMERA_ZOOM = 6.0
export const MIN_NODE_SCREEN_RADIUS_PX = 1.8
export const MAX_NODE_SCREEN_RADIUS_PX = 28.0

/**
 * Bounded screen-space node radius:
 * - Upper cap (28px * scale) prevents deep-zoom giant pancake bloat while strictly
 *   preserving zero-overlap (nodes shrink relative to world gaps on deep zoom).
 * - Lower floor (1.6px) keeps 20k-node overview crisp without vanishing to subpixels.
 */
export function computeScreenRadius(
  worldRadius: number,
  zoom: number,
  nodeSizeScale = 1.0,
): number {
  const safeScale = Number.isFinite(nodeSizeScale) && nodeSizeScale > 0 ? nodeSizeScale : 1.0
  const raw = worldRadius * safeScale * zoom
  const maxPx = MAX_NODE_SCREEN_RADIUS_PX * Math.min(1.5, Math.max(0.6, safeScale))
  return Math.min(maxPx, Math.max(MIN_NODE_SCREEN_RADIUS_PX, raw))
}

/** Emil Kowalski ease-out-quart approximation (`cubic-bezier(0.23, 1, 0.32, 1)`). */
export function easeOutQuart(t: number): number {
  const clamped = Math.max(0, Math.min(1, t))
  const inv = 1 - clamped
  return 1 - inv * inv * inv * inv
}

export interface WorldBounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

interface CameraAnimation {
  fromX: number
  fromY: number
  fromZoom: number
  toX: number
  toY: number
  toZoom: number
  startMs: number
  durationMs: number
}

export class GraphCamera {
  x = 0
  y = 0
  zoom = 1
  width = 800
  height = 600

  private animation: CameraAnimation | null = null
  private velX = 0
  private velY = 0
  private readonly clipMatrix = new Float32Array(9)

  setViewportSize(width: number, height: number): void {
    this.width = Math.max(1, width)
    this.height = Math.max(1, height)
  }

  getState(): CameraState {
    return { x: this.x, y: this.y, zoom: this.zoom }
  }

  setState(next: Partial<CameraState>): void {
    this.cancelMotion()
    if (typeof next.x === 'number' && Number.isFinite(next.x)) this.x = next.x
    if (typeof next.y === 'number' && Number.isFinite(next.y)) this.y = next.y
    if (typeof next.zoom === 'number' && Number.isFinite(next.zoom)) {
      this.zoom = Math.min(MAX_CAMERA_ZOOM, Math.max(MIN_CAMERA_ZOOM, next.zoom))
    }
  }

  cancelMotion(): void {
    this.animation = null
    this.velX = 0
    this.velY = 0
  }

  isMoving(): boolean {
    return this.animation !== null || Math.abs(this.velX) > 0.05 || Math.abs(this.velY) > 0.05
  }

  worldToScreen(wx: number, wy: number): { x: number; y: number } {
    return {
      x: (wx - this.x) * this.zoom + this.width * 0.5,
      y: (wy - this.y) * this.zoom + this.height * 0.5,
    }
  }

  screenToWorld(sx: number, sy: number): { x: number; y: number } {
    return {
      x: (sx - this.width * 0.5) / this.zoom + this.x,
      y: (sy - this.height * 0.5) / this.zoom + this.y,
    }
  }

  getVisibleWorldBounds(marginPx = 48): WorldBounds {
    const halfW = (this.width * 0.5 + marginPx) / this.zoom
    const halfH = (this.height * 0.5 + marginPx) / this.zoom
    return {
      minX: this.x - halfW,
      maxX: this.x + halfW,
      minY: this.y - halfH,
      maxY: this.y + halfH,
    }
  }

  /**
   * 3x3 column-major WebGL clip-space projection matrix mapping world (wx, wy, 1) -> NDC [-1, 1].
   * Screen Y grows downward; WebGL NDC Y grows upward, so Y is inverted cleanly.
   */
  getClipMatrix(): Float32Array {
    const sx = (2 * this.zoom) / this.width
    const sy = (-2 * this.zoom) / this.height
    const tx = -this.x * sx
    const ty = -this.y * sy
    const m = this.clipMatrix
    m[0] = sx
    m[1] = 0
    m[2] = 0
    m[3] = 0
    m[4] = sy
    m[5] = 0
    m[6] = tx
    m[7] = ty
    m[8] = 1
    return m
  }

  /** Pan by CSS pixel delta while keeping pointer locked to grabbed world point. */
  panByPixels(dxPx: number, dyPx: number): void {
    this.animation = null
    this.x -= dxPx / this.zoom
    this.y -= dyPx / this.zoom
  }

  /** Seed gentle inertial pan velocity (CSS px/frame) upon releasing stage drag. */
  setInertiaVelocity(vxPx: number, vyPx: number): void {
    const speed = Math.hypot(vxPx, vyPx)
    if (speed < 1.2) {
      this.velX = 0
      this.velY = 0
      return
    }
    const maxSpeed = 36
    const scale = speed > maxSpeed ? maxSpeed / speed : 1
    this.velX = vxPx * scale
    this.velY = vyPx * scale
  }

  /** Cursor-anchored zoom keeping the world point under (sx, sy) pinned subpixel-exact. */
  zoomAtScreenPoint(factor: number, sx: number, sy: number): void {
    this.cancelMotion()
    const worldBefore = this.screenToWorld(sx, sy)
    const nextZoom = Math.min(MAX_CAMERA_ZOOM, Math.max(MIN_CAMERA_ZOOM, this.zoom * factor))
    this.zoom = nextZoom
    this.x = worldBefore.x - (sx - this.width * 0.5) / nextZoom
    this.y = worldBefore.y - (sy - this.height * 0.5) / nextZoom
  }

  animateTo(target: Partial<CameraState>, durationMs = 280, nowMs = performance.now()): void {
    this.velX = 0
    const toX = target.x !== undefined && Number.isFinite(target.x) ? target.x : this.x
    const toY = target.y !== undefined && Number.isFinite(target.y) ? target.y : this.y
    const toZoom =
      target.zoom !== undefined && Number.isFinite(target.zoom)
        ? Math.min(MAX_CAMERA_ZOOM, Math.max(MIN_CAMERA_ZOOM, target.zoom))
        : this.zoom

    if (durationMs <= 0) {
      this.animation = null
      this.x = toX
      this.y = toY
      this.zoom = toZoom
      return
    }

    this.animation = {
      fromX: this.x,
      fromY: this.y,
      fromZoom: this.zoom,
      toX,
      toY,
      toZoom,
      startMs: nowMs,
      durationMs,
    }
  }

  /** Compute target camera state framing world bounds inside floating HUD safe insets. */
  computeFitTarget(
    bounds: WorldBounds,
    insets: SafeViewportInsets = { top: 72, bottom: 56, left: 32, right: 32 },
    paddingFactor = 1.08,
    maxFitZoom = 1.4,
  ): CameraState {
    const safeLeft = Math.min(insets.left, this.width * 0.3)
    const safeRight = Math.min(insets.right, this.width * 0.35)
    const safeTop = Math.min(insets.top, this.height * 0.3)
    const safeBottom = Math.min(insets.bottom, this.height * 0.25)

    const availW = Math.max(120, this.width - safeLeft - safeRight)
    const availH = Math.max(120, this.height - safeTop - safeBottom)

    const spanX = Math.max(80, (bounds.maxX - bounds.minX) * paddingFactor)
    const spanY = Math.max(80, (bounds.maxY - bounds.minY) * paddingFactor)

    const zoom = Math.min(
      maxFitZoom,
      Math.max(MIN_CAMERA_ZOOM, Math.min(availW / spanX, availH / spanY)),
    )

    const cx = (bounds.minX + bounds.maxX) * 0.5
    const cy = (bounds.minY + bounds.maxY) * 0.5
    const safeCenterOffsetX = safeLeft + availW * 0.5 - this.width * 0.5
    const safeCenterOffsetY = safeTop + availH * 0.5 - this.height * 0.5

    return {
      x: cx - safeCenterOffsetX / zoom,
      y: cy - safeCenterOffsetY / zoom,
      zoom,
    }
  }

  /** Advance active camera animation or inertial damping; returns true if state changed. */
  tick(nowMs: number, reducedMotion = false): boolean {
    if (this.animation) {
      const anim = this.animation
      const rawT = reducedMotion ? 1 : (nowMs - anim.startMs) / anim.durationMs
      if (rawT >= 1) {
        this.x = anim.toX
        this.y = anim.toY
        this.zoom = anim.toZoom
        this.animation = null
        return true
      }
      const k = easeOutQuart(rawT)
      // Interpolate zoom logarithmically for perceptually constant zoom speed
      const logFrom = Math.log(anim.fromZoom)
      const logTo = Math.log(anim.toZoom)
      this.x = anim.fromX + (anim.toX - anim.fromX) * k
      this.y = anim.fromY + (anim.toY - anim.fromY) * k
      this.zoom = Math.exp(logFrom + (logTo - logFrom) * k)
      return true
    }

    if (!reducedMotion && (Math.abs(this.velX) > 0.05 || Math.abs(this.velY) > 0.05)) {
      this.x -= this.velX / this.zoom
      this.y -= this.velY / this.zoom
      this.velX *= 0.86
      this.velY *= 0.86
      if (Math.hypot(this.velX, this.velY) < 0.08) {
        this.velX = 0
        this.velY = 0
      }
      return true
    }

    return false
  }
}
