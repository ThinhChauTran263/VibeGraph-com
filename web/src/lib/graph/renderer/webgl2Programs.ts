/**
 * WebGL2 shader compilation, VAO layout setup, dynamic bufferSubData uploader,
 * and Canvas2D fallback renderer for VibeGraph's 6-pass instanced graph engine.
 */
import { computeScreenRadius, type GraphCamera } from '../camera'
import { getGraphThemeTokens } from '../palette'
import type { GraphVisualState } from '../types'
import {
  ARROW_FRAG_SHADER,
  ARROW_VERT_SHADER,
  CLUSTER_FRAG_SHADER,
  CLUSTER_VERT_SHADER,
  EDGE_FRAG_SHADER,
  EDGE_VERT_SHADER,
  NODE_FRAG_SHADER,
  NODE_GLOW_FRAG_SHADER,
  NODE_GLOW_VERT_SHADER,
  NODE_VERT_SHADER,
} from './shaders'

export const CURVE_SEGMENTS = 12
export const STRAIGHT_SEGMENTS = 1
export const NODE_STRIDE = 9
export const EDGE_STRIDE = 14
export const CLUSTER_STRIDE = 7

export interface ProgramUniforms {
  camCenter: WebGLUniformLocation | null
  zoom: WebGLUniformLocation | null
  viewport: WebGLUniformLocation | null
  fade?: WebGLUniformLocation | null
  fillAlpha?: WebGLUniformLocation | null
  borderAlpha?: WebGLUniformLocation | null
  nodeScale?: WebGLUniformLocation | null
  minNodeR?: WebGLUniformLocation | null
  maxNodeR?: WebGLUniformLocation | null
  curveStrength?: WebGLUniformLocation | null
  arrowTrimScale?: WebGLUniformLocation | null
  time?: WebGLUniformLocation | null
  ringInner?: WebGLUniformLocation | null
  ringOuter?: WebGLUniformLocation | null
  hoverRing?: WebGLUniformLocation | null
  rimDarken?: WebGLUniformLocation | null
  dimBlend?: WebGLUniformLocation | null
  dimTargetRgb?: WebGLUniformLocation | null
  alphaScale?: WebGLUniformLocation | null
}

export interface DynamicGlBuffer {
  buf: WebGLBuffer
  capacityFloats: number
}

export interface GlResources {
  gl: WebGL2RenderingContext
  quadVbo: WebGLBuffer
  ribbonCurvedVbo: WebGLBuffer
  ribbonStraightVbo: WebGLBuffer
  clusterProg: WebGLProgram
  edgeProg: WebGLProgram
  arrowProg: WebGLProgram
  nodeProg: WebGLProgram
  nodeGlowProg: WebGLProgram
  clusterU: ProgramUniforms
  edgeU: ProgramUniforms
  arrowU: ProgramUniforms
  nodeU: ProgramUniforms
  nodeGlowU: ProgramUniforms
  clusterVao: WebGLVertexArrayObject
  clusterBuf: DynamicGlBuffer
  bgEdgeCurvedVao: WebGLVertexArrayObject
  bgEdgeStraightVao: WebGLVertexArrayObject
  bgEdgeBuf: DynamicGlBuffer
  bgParallelEdgeCurvedVao: WebGLVertexArrayObject
  bgParallelEdgeBuf: DynamicGlBuffer
  fgEdgeCurvedVao: WebGLVertexArrayObject
  fgEdgeStraightVao: WebGLVertexArrayObject
  fgEdgeBuf: DynamicGlBuffer
  fgParallelEdgeCurvedVao: WebGLVertexArrayObject
  fgParallelEdgeBuf: DynamicGlBuffer
  fgArrowVao: WebGLVertexArrayObject
  fgParallelArrowVao: WebGLVertexArrayObject
  bgNodeVao: WebGLVertexArrayObject
  bgNodeBuf: DynamicGlBuffer
  fgNodeVao: WebGLVertexArrayObject
  fgNodeGlowVao: WebGLVertexArrayObject
  fgNodeBuf: DynamicGlBuffer
}

export function isJsdomRuntime(): boolean {
  return typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent || '')
}

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const shader = gl.createShader(type)
  if (!shader) throw new Error('WebGL2 failed to allocate shader')
  gl.shaderSource(shader, src)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || 'unknown shader error'
    gl.deleteShader(shader)
    throw new Error(`WebGL2 shader compile failed: ${log}`)
  }
  return shader
}

function linkProgram(gl: WebGL2RenderingContext, vertSrc: string, fragSrc: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc)
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc)
  const prog = gl.createProgram()
  if (!prog) throw new Error('WebGL2 failed to create program')
  gl.attachShader(prog, vs)
  gl.attachShader(prog, fs)
  gl.linkProgram(prog)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) || 'unknown link error'
    gl.deleteProgram(prog)
    throw new Error(`WebGL2 program link failed: ${log}`)
  }
  return prog
}

function createRibbonVertices(segments: number): Float32Array {
  const verts = new Float32Array((segments + 1) * 4)
  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments
    const off = i * 4
    verts[off] = t
    verts[off + 1] = -1
    verts[off + 2] = t
    verts[off + 3] = 1
  }
  return verts
}

function bindInstancedAttribs(
  gl: WebGL2RenderingContext,
  baseVbo: WebGLBuffer,
  instBuf: WebGLBuffer,
  strideFloats: number,
  attrs: ReadonlyArray<[number, number, number]>,
): WebGLVertexArrayObject {
  const vao = gl.createVertexArray()!
  gl.bindVertexArray(vao)
  gl.bindBuffer(gl.ARRAY_BUFFER, baseVbo)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)

  const strideBytes = strideFloats * 4
  gl.bindBuffer(gl.ARRAY_BUFFER, instBuf)
  for (const [loc, size, floatOffset] of attrs) {
    gl.enableVertexAttribArray(loc)
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, strideBytes, floatOffset * 4)
    gl.vertexAttribDivisor(loc, 1)
  }
  return vao
}

export function createGlResources(canvas: HTMLCanvasElement): GlResources | null {
  if (isJsdomRuntime() || typeof WebGL2RenderingContext === 'undefined') return null
  let gl: WebGL2RenderingContext | null = null
  try {
    gl = canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    })
  } catch {
    return null
  }
  if (!gl) return null

  try {
    const quadVbo = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)

    const ribbonCurvedVbo = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, ribbonCurvedVbo)
    gl.bufferData(gl.ARRAY_BUFFER, createRibbonVertices(CURVE_SEGMENTS), gl.STATIC_DRAW)

    const ribbonStraightVbo = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, ribbonStraightVbo)
    gl.bufferData(gl.ARRAY_BUFFER, createRibbonVertices(STRAIGHT_SEGMENTS), gl.STATIC_DRAW)

    const clusterProg = linkProgram(gl, CLUSTER_VERT_SHADER, CLUSTER_FRAG_SHADER)
    const edgeProg = linkProgram(gl, EDGE_VERT_SHADER, EDGE_FRAG_SHADER)
    const arrowProg = linkProgram(gl, ARROW_VERT_SHADER, ARROW_FRAG_SHADER)
    const nodeProg = linkProgram(gl, NODE_VERT_SHADER, NODE_FRAG_SHADER)
    const nodeGlowProg = linkProgram(gl, NODE_GLOW_VERT_SHADER, NODE_GLOW_FRAG_SHADER)

    const makeDyn = (): DynamicGlBuffer => ({ buf: gl!.createBuffer()!, capacityFloats: 0 })
    const clusterBuf = makeDyn()
    const bgEdgeBuf = makeDyn()
    const bgParallelEdgeBuf = makeDyn()
    const fgEdgeBuf = makeDyn()
    const fgParallelEdgeBuf = makeDyn()
    const bgNodeBuf = makeDyn()
    const fgNodeBuf = makeDyn()

    const clusterAttrs: ReadonlyArray<[number, number, number]> = [
      [1, 2, 0],
      [2, 2, 2],
      [3, 3, 4],
    ]
    const edgeAttrs: ReadonlyArray<[number, number, number]> = [
      [1, 2, 0],
      [2, 2, 2],
      [3, 4, 4],
      [4, 4, 8],
      [5, 2, 12],
    ]
    const arrowAttrs: ReadonlyArray<[number, number, number]> = [
      [1, 2, 0],
      [2, 2, 2],
      [3, 4, 4],
      [4, 4, 8],
    ]
    const nodeAttrs: ReadonlyArray<[number, number, number]> = [
      [1, 2, 0],
      [2, 1, 2],
      [3, 4, 3],
      [4, 2, 7],
    ]

    const clusterVao = bindInstancedAttribs(gl, quadVbo, clusterBuf.buf, CLUSTER_STRIDE, clusterAttrs)
    const bgEdgeCurvedVao = bindInstancedAttribs(gl, ribbonCurvedVbo, bgEdgeBuf.buf, EDGE_STRIDE, edgeAttrs)
    const bgEdgeStraightVao = bindInstancedAttribs(gl, ribbonStraightVbo, bgEdgeBuf.buf, EDGE_STRIDE, edgeAttrs)
    const bgParallelEdgeCurvedVao = bindInstancedAttribs(
      gl,
      ribbonCurvedVbo,
      bgParallelEdgeBuf.buf,
      EDGE_STRIDE,
      edgeAttrs,
    )
    const fgEdgeCurvedVao = bindInstancedAttribs(gl, ribbonCurvedVbo, fgEdgeBuf.buf, EDGE_STRIDE, edgeAttrs)
    const fgEdgeStraightVao = bindInstancedAttribs(gl, ribbonStraightVbo, fgEdgeBuf.buf, EDGE_STRIDE, edgeAttrs)
    const fgParallelEdgeCurvedVao = bindInstancedAttribs(
      gl,
      ribbonCurvedVbo,
      fgParallelEdgeBuf.buf,
      EDGE_STRIDE,
      edgeAttrs,
    )
    const fgArrowVao = bindInstancedAttribs(gl, quadVbo, fgEdgeBuf.buf, EDGE_STRIDE, arrowAttrs)
    const fgParallelArrowVao = bindInstancedAttribs(
      gl,
      quadVbo,
      fgParallelEdgeBuf.buf,
      EDGE_STRIDE,
      arrowAttrs,
    )
    const bgNodeVao = bindInstancedAttribs(gl, quadVbo, bgNodeBuf.buf, NODE_STRIDE, nodeAttrs)
    const fgNodeVao = bindInstancedAttribs(gl, quadVbo, fgNodeBuf.buf, NODE_STRIDE, nodeAttrs)
    const fgNodeGlowVao = bindInstancedAttribs(gl, quadVbo, fgNodeBuf.buf, NODE_STRIDE, nodeAttrs)

    const u = (prog: WebGLProgram, name: string) => gl!.getUniformLocation(prog, name)
    const clusterU: ProgramUniforms = {
      camCenter: u(clusterProg, 'u_camCenter'),
      zoom: u(clusterProg, 'u_zoom'),
      viewport: u(clusterProg, 'u_viewport'),
      fade: u(clusterProg, 'u_fade'),
      fillAlpha: u(clusterProg, 'u_fillAlpha'),
      borderAlpha: u(clusterProg, 'u_borderAlpha'),
    }
    const edgeU: ProgramUniforms = {
      camCenter: u(edgeProg, 'u_camCenter'),
      zoom: u(edgeProg, 'u_zoom'),
      viewport: u(edgeProg, 'u_viewport'),
      nodeScale: u(edgeProg, 'u_nodeScale'),
      minNodeR: u(edgeProg, 'u_minNodeR'),
      maxNodeR: u(edgeProg, 'u_maxNodeR'),
      curveStrength: u(edgeProg, 'u_curveStrength'),
      arrowTrimScale: u(edgeProg, 'u_arrowTrimScale'),
      time: u(edgeProg, 'u_time'),
      dimBlend: u(edgeProg, 'u_dimBlend'),
      dimTargetRgb: u(edgeProg, 'u_dimTargetRgb'),
      alphaScale: u(edgeProg, 'u_alphaScale'),
    }
    const arrowU: ProgramUniforms = {
      camCenter: u(arrowProg, 'u_camCenter'),
      zoom: u(arrowProg, 'u_zoom'),
      viewport: u(arrowProg, 'u_viewport'),
      nodeScale: u(arrowProg, 'u_nodeScale'),
      minNodeR: u(arrowProg, 'u_minNodeR'),
      maxNodeR: u(arrowProg, 'u_maxNodeR'),
      curveStrength: u(arrowProg, 'u_curveStrength'),
    }
    const nodeU: ProgramUniforms = {
      camCenter: u(nodeProg, 'u_camCenter'),
      zoom: u(nodeProg, 'u_zoom'),
      viewport: u(nodeProg, 'u_viewport'),
      nodeScale: u(nodeProg, 'u_nodeScale'),
      minNodeR: u(nodeProg, 'u_minNodeR'),
      maxNodeR: u(nodeProg, 'u_maxNodeR'),
      ringInner: u(nodeProg, 'u_ringInnerColor'),
      ringOuter: u(nodeProg, 'u_ringOuterColor'),
      hoverRing: u(nodeProg, 'u_hoverRingColor'),
      rimDarken: u(nodeProg, 'u_rimDarken'),
      dimBlend: u(nodeProg, 'u_dimBlend'),
      dimTargetRgb: u(nodeProg, 'u_dimTargetRgb'),
      alphaScale: u(nodeProg, 'u_alphaScale'),
    }
    const nodeGlowU: ProgramUniforms = {
      camCenter: u(nodeGlowProg, 'u_camCenter'),
      zoom: u(nodeGlowProg, 'u_zoom'),
      viewport: u(nodeGlowProg, 'u_viewport'),
      nodeScale: u(nodeGlowProg, 'u_nodeScale'),
      minNodeR: u(nodeGlowProg, 'u_minNodeR'),
      maxNodeR: u(nodeGlowProg, 'u_maxNodeR'),
    }

    gl.bindVertexArray(null)
    gl.enable(gl.BLEND)
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA)

    return {
      gl,
      quadVbo,
      ribbonCurvedVbo,
      ribbonStraightVbo,
      clusterProg,
      edgeProg,
      arrowProg,
      nodeProg,
      nodeGlowProg,
      clusterU,
      edgeU,
      arrowU,
      nodeU,
      nodeGlowU,
      clusterVao,
      clusterBuf,
      bgEdgeCurvedVao,
      bgEdgeStraightVao,
      bgEdgeBuf,
      bgParallelEdgeCurvedVao,
      bgParallelEdgeBuf,
      fgEdgeCurvedVao,
      fgEdgeStraightVao,
      fgEdgeBuf,
      fgParallelEdgeCurvedVao,
      fgParallelEdgeBuf,
      fgArrowVao,
      fgParallelArrowVao,
      bgNodeVao,
      bgNodeBuf,
      fgNodeVao,
      fgNodeGlowVao,
      fgNodeBuf,
    }
  } catch {
    return null
  }
}

export function uploadDynamicBuffer(
  gl: WebGL2RenderingContext,
  target: DynamicGlBuffer,
  data: Float32Array,
  floatCount: number,
): void {
  if (floatCount <= 0) return
  gl.bindBuffer(gl.ARRAY_BUFFER, target.buf)
  if (floatCount > target.capacityFloats) {
    const nextCap = Math.max(floatCount, Math.ceil(target.capacityFloats * 1.5))
    gl.bufferData(gl.ARRAY_BUFFER, nextCap * 4, gl.DYNAMIC_DRAW)
    target.capacityFloats = nextCap
  }
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.subarray(0, floatCount))
}

export function destroyGlResources(res: GlResources): void {
  const { gl } = res
  gl.deleteBuffer(res.quadVbo)
  gl.deleteBuffer(res.ribbonCurvedVbo)
  gl.deleteBuffer(res.ribbonStraightVbo)
  gl.deleteBuffer(res.clusterBuf.buf)
  gl.deleteBuffer(res.bgEdgeBuf.buf)
  gl.deleteBuffer(res.bgParallelEdgeBuf.buf)
  gl.deleteBuffer(res.fgEdgeBuf.buf)
  gl.deleteBuffer(res.fgParallelEdgeBuf.buf)
  gl.deleteBuffer(res.bgNodeBuf.buf)
  gl.deleteBuffer(res.fgNodeBuf.buf)
  gl.deleteVertexArray(res.clusterVao)
  gl.deleteVertexArray(res.bgEdgeCurvedVao)
  gl.deleteVertexArray(res.bgEdgeStraightVao)
  gl.deleteVertexArray(res.bgParallelEdgeCurvedVao)
  gl.deleteVertexArray(res.fgEdgeCurvedVao)
  gl.deleteVertexArray(res.fgEdgeStraightVao)
  gl.deleteVertexArray(res.fgParallelEdgeCurvedVao)
  gl.deleteVertexArray(res.fgArrowVao)
  gl.deleteVertexArray(res.fgParallelArrowVao)
  gl.deleteVertexArray(res.bgNodeVao)
  gl.deleteVertexArray(res.fgNodeVao)
  gl.deleteVertexArray(res.fgNodeGlowVao)
  gl.deleteProgram(res.clusterProg)
  gl.deleteProgram(res.edgeProg)
  gl.deleteProgram(res.arrowProg)
  gl.deleteProgram(res.nodeProg)
  gl.deleteProgram(res.nodeGlowProg)
}

/** Clean HiDPI Canvas2D fallback when WebGL2 is unavailable. */
export function drawCanvas2dFallback(
  ctx: CanvasRenderingContext2D,
  cssWidth: number,
  cssHeight: number,
  dpr: number,
  camera: GraphCamera,
  state: GraphVisualState,
  buffers: {
    bgEdges: Float32Array
    bgEdgeCount: number
    bgParallelEdges?: Float32Array
    bgParallelEdgeCount?: number
    bgNodes: Float32Array
    bgNodeCount: number
    fgEdges: Float32Array
    fgEdgeCount: number
    fgParallelEdges?: Float32Array
    fgParallelEdgeCount?: number
    fgNodes: Float32Array
    fgNodeCount: number
  },
): void {
  const tokens = getGraphThemeTokens(state.theme)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.fillStyle = tokens.canvasBgHex
  ctx.fillRect(0, 0, cssWidth, cssHeight)

  const drawEdges = (buf: Float32Array | undefined, count: number) => {
    if (!buf || count <= 0) return
    for (let i = 0; i < count; i += 1) {
      const o = i * EDGE_STRIDE
      const p0 = camera.worldToScreen(buf[o], buf[o + 1])
      const p2 = camera.worldToScreen(buf[o + 2], buf[o + 3])
      if (
        Math.max(p0.x, p2.x) < -24 ||
        Math.min(p0.x, p2.x) > cssWidth + 24 ||
        Math.max(p0.y, p2.y) < -24 ||
        Math.min(p0.y, p2.y) > cssHeight + 24
      ) {
        continue
      }
      ctx.strokeStyle = `rgba(${Math.round(buf[o + 8] * 255)},${Math.round(buf[o + 9] * 255)},${Math.round(buf[o + 10] * 255)},${buf[o + 11]})`
      ctx.lineWidth = buf[o + 7] * 2
      const curv = buf[o + 4]
      ctx.beginPath()
      ctx.moveTo(p0.x, p0.y)
      if (Math.abs(curv) > 1e-4) {
        ctx.quadraticCurveTo(
          (p0.x + p2.x) * 0.5 - (p2.y - p0.y) * curv,
          (p0.y + p2.y) * 0.5 + (p2.x - p0.x) * curv,
          p2.x,
          p2.y,
        )
      } else {
        ctx.lineTo(p2.x, p2.y)
      }
      ctx.stroke()
    }
  }

  const drawNodes = (buf: Float32Array, count: number) => {
    for (let i = 0; i < count; i += 1) {
      const o = i * NODE_STRIDE
      const s = camera.worldToScreen(buf[o], buf[o + 1])
      const r = computeScreenRadius(buf[o + 2], camera.zoom, state.nodeSizeScale) * buf[o + 8]
      if (s.x + r < 0 || s.x - r > cssWidth || s.y + r < 0 || s.y - r > cssHeight) continue
      ctx.fillStyle = `rgba(${Math.round(buf[o + 3] * 255)},${Math.round(buf[o + 4] * 255)},${Math.round(buf[o + 5] * 255)},${buf[o + 6]})`
      ctx.beginPath()
      ctx.arc(s.x, s.y, r, 0, Math.PI * 2)
      ctx.fill()
      if (buf[o + 7] > 0.01) {
        const strength = buf[o + 7]
        const ringW = Math.min(2.5, Math.max(1.1, 0.95 + r * 0.065)) * (0.76 + 0.24 * strength)
        ctx.strokeStyle = state.theme === 'dark' ? '#F8FAFC' : '#0F172A'
        ctx.lineWidth = ringW
        ctx.beginPath()
        ctx.arc(s.x, s.y, r + ringW * 0.5 - 0.25, 0, Math.PI * 2)
        ctx.stroke()
      }
    }
  }

  drawEdges(buffers.bgEdges, buffers.bgEdgeCount)
  drawEdges(buffers.bgParallelEdges, buffers.bgParallelEdgeCount ?? 0)
  drawNodes(buffers.bgNodes, buffers.bgNodeCount)
  drawEdges(buffers.fgEdges, buffers.fgEdgeCount)
  drawEdges(buffers.fgParallelEdges, buffers.fgParallelEdgeCount ?? 0)
  drawNodes(buffers.fgNodes, buffers.fgNodeCount)
}
