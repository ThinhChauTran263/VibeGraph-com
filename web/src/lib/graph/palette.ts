/**
 * Calibrated semantic graph color palette & theme tokens.
 *
 * Aligned 1:1 with DESIGN_SPEC.md Section 2.3 (Obsidian Precision Darkroom `#090B10`
 * and Crisp Technical Paper `#F4F6F9`) so Legend, Filters, Node Detail, and WebGL2
 * canvas share one deterministic source of truth.
 */
import type { GraphEngineTheme } from './types'

export interface DualHexColor {
  dark: string
  light: string
}

export interface RgbTuple {
  r: number
  g: number
  b: number
}

export interface GraphThemeTokens {
  theme: GraphEngineTheme
  canvasBgHex: string
  canvasBgRgb: [number, number, number]
  dimMixWeight: number
  dimEdgeMixWeight: number
  defaultNodeHex: string
  defaultEdgeHex: string
  nodeLabelHex: string
  selectedLabelHex: string
  mutedLabelHex: string
  labelHaloRgba: string
  edgePillBgRgba: string
  edgePillBorderRgba: string
  edgeSepHex: string
  selectionRingInner: [number, number, number, number]
  selectionRingOuter: [number, number, number, number]
  hoverRingInner: [number, number, number, number]
  nodeRimDarken: number
  clusterFillAlpha: number
  clusterBorderAlpha: number
  clusterLabelHex: string
  impactColors: {
    d0: string
    d1: string
    d2: string
    d3: string
  }
  fontSans: string
  fontMono: string
}

const FONT_SANS =
  "'Inter', 'IBM Plex Sans', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
const FONT_MONO =
  "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"

/** Canonical Symbol / Node Kind Palette (DESIGN_SPEC.md §2.3). */
export const GRAPH_NODE_KIND_PALETTE: Record<string, DualHexColor> = {
  method: { dark: '#3B82F6', light: '#2563EB' },
  function: { dark: '#3B82F6', light: '#2563EB' },
  class: { dark: '#F59E0B', light: '#D97706' },
  struct: { dark: '#F59E0B', light: '#D97706' },
  record: { dark: '#A3E635', light: '#65A30D' },
  file: { dark: '#EF5350', light: '#DC2626' },
  interface: { dark: '#22C55E', light: '#16A34A' },
  trait: { dark: '#22C55E', light: '#16A34A' },
  route: { dark: '#EC4899', light: '#DB2777' },
  api_endpoint: { dark: '#EC4899', light: '#DB2777' },
  apiendpoint: { dark: '#EC4899', light: '#DB2777' },
  db_model: { dark: '#CA8A04', light: '#A16207' },
  dbmodel: { dark: '#CA8A04', light: '#A16207' },
  constructor: { dark: '#2DD4BF', light: '#0D9488' },
  enum: { dark: '#B794F6', light: '#7C3AED' },
  package: { dark: '#6366F1', light: '#4F46E5' },
  module: { dark: '#6366F1', light: '#4F46E5' },
  namespace: { dark: '#6366F1', light: '#4F46E5' },
  field: { dark: '#38BDF8', light: '#0284C7' },
  property: { dark: '#38BDF8', light: '#0284C7' },
  constant: { dark: '#A3E635', light: '#65A30D' },
  annotation: { dark: '#84CC16', light: '#4D7C0F' },
  variable: { dark: '#94A3B8', light: '#64748B' },
  localvariable: { dark: '#94A3B8', light: '#64748B' },
  project: { dark: '#818CF8', light: '#4338CA' },
  external: { dark: '#94A3B8', light: '#64748B' },
}

/** Canonical Relation / Edge Kind Palette (DESIGN_SPEC.md §2.3). */
export const GRAPH_EDGE_KIND_PALETTE: Record<string, DualHexColor> = {
  calls: { dark: '#F0646B', light: '#DC2626' },
  imports: { dark: '#4C9AFF', light: '#2563EB' },
  defines: { dark: '#34D399', light: '#059669' },
  contains: { dark: '#A3B847', light: '#65A30D' },
  has_method: { dark: '#20B28F', light: '#0D9488' },
  has_field: { dark: '#38BDF8', light: '#0284C7' },
  has_inner: { dark: '#EC4899', light: '#DB2777' },
  has_relation: { dark: '#F59E0B', light: '#D97706' },
  implements: { dark: '#F59E0B', light: '#D97706' },
  extends: { dark: '#FB923C', light: '#EA580C' },
  overrides: { dark: '#9B87F5', light: '#7C3AED' },
  handles_route: { dark: '#EC4899', light: '#DB2777' },
  injects: { dark: '#6EE7B7', light: '#10B981' },
  instantiates: { dark: '#E879A9', light: '#BE185D' },
  returns: { dark: '#5EEAD4', light: '#0F766E' },
  type_of: { dark: '#38BDF8', light: '#0284C7' },
  parameter_type: { dark: '#FBBF24', light: '#B45309' },
  reads: { dark: '#4ADE80', light: '#16A34A' },
  writes: { dark: '#F87171', light: '#B91C1C' },
  throws: { dark: '#FB7185', light: '#E11D48' },
  catches: { dark: '#C084FC', light: '#9333EA' },
  step_in_flow: { dark: '#38BDF8', light: '#0284C7' },
}

export const GRAPH_CLUSTER_PALETTE: readonly string[] = [
  '#4C8DFF',
  '#34C77B',
  '#F59E0B',
  '#EC4899',
  '#2DD4BF',
  '#FB923C',
  '#B794F6',
  '#38BDF8',
  '#A3E635',
  '#F0646B',
  '#818CF8',
  '#20B28F',
]

const KIND_DISPLAY_LABELS: Record<string, string> = {
  method: 'Method',
  function: 'Function',
  class: 'Class',
  struct: 'Struct',
  record: 'Record',
  file: 'File',
  interface: 'Interface',
  trait: 'Trait',
  route: 'APIEndpoint',
  api_endpoint: 'APIEndpoint',
  apiendpoint: 'APIEndpoint',
  db_model: 'DBModel',
  dbmodel: 'DBModel',
  constructor: 'Constructor',
  enum: 'Enum',
  package: 'Package',
  module: 'Module',
  namespace: 'Namespace',
  field: 'Field',
  property: 'Property',
  constant: 'Constant',
  annotation: 'Annotation',
  variable: 'Variable',
  localvariable: 'Variable',
  project: 'Project',
  external: 'External',
}

const LANGUAGE_ACCENT_HEX: Record<string, string> = {
  java: '#EF5350',
  typescript: '#3B82F6',
  javascript: '#EAB308',
  rust: '#F97316',
  python: '#22C55E',
  go: '#06B6D4',
  cpp: '#8B5CF6',
  c: '#6366F1',
  csharp: '#A855F7',
  kotlin: '#EC4899',
  ruby: '#F43F5E',
  php: '#64748B',
  swift: '#FB923C',
  vue: '#34D399',
  sql: '#38BDF8',
}

export function normalizeKindKey(raw: string): string {
  return (raw || 'unknown').trim().toLowerCase().replace(/[\s-]+/g, '_')
}

export function formatNodeKindLabel(raw: string): string {
  const key = normalizeKindKey(raw)
  const known = KIND_DISPLAY_LABELS[key]
  if (known) return known
  if (!raw) return 'Symbol'
  return raw.charAt(0).toUpperCase() + raw.slice(1)
}

export function formatEdgeKindLabel(raw: string): string {
  return normalizeKindKey(raw).toUpperCase()
}

export function getNodeKindColor(kind: string, theme: GraphEngineTheme): string {
  const key = normalizeKindKey(kind)
  const entry = GRAPH_NODE_KIND_PALETTE[key]
  if (entry) return entry[theme]
  return theme === 'light' ? '#475569' : '#94A3B8'
}

export function getEdgeKindColor(kind: string, theme: GraphEngineTheme): string {
  const key = normalizeKindKey(kind)
  const entry = GRAPH_EDGE_KIND_PALETTE[key]
  if (entry) return entry[theme]
  return theme === 'light' ? '#64748B' : '#727E94'
}

export function getLanguageColor(language: string, theme: GraphEngineTheme): string {
  const key = (language || '').trim().toLowerCase()
  return LANGUAGE_ACCENT_HEX[key] ?? (theme === 'light' ? '#475569' : '#727E94')
}

export function getClusterColor(clusterIndex: number): string {
  const safe = Math.abs(clusterIndex) % GRAPH_CLUSTER_PALETTE.length
  return GRAPH_CLUSTER_PALETTE[safe] ?? '#4C8DFF'
}

export function getGraphThemeTokens(theme: GraphEngineTheme): GraphThemeTokens {
  if (theme === 'light') {
    return {
      theme: 'light',
      canvasBgHex: '#F4F6F9',
      canvasBgRgb: [244 / 255, 246 / 255, 249 / 255],
      dimMixWeight: 0.74,
      dimEdgeMixWeight: 0.84,
      defaultNodeHex: '#475569',
      defaultEdgeHex: '#94A3B8',
      nodeLabelHex: '#0F172A',
      selectedLabelHex: '#1D4ED8',
      mutedLabelHex: '#64748B',
      labelHaloRgba: 'rgba(244, 246, 249, 0.94)',
      edgePillBgRgba: 'rgba(255, 255, 255, 0.88)',
      edgePillBorderRgba: 'rgba(15, 23, 42, 0.12)',
      edgeSepHex: '#64748B',
      selectionRingInner: [15 / 255, 23 / 255, 42 / 255, 0.94],
      selectionRingOuter: [37 / 255, 99 / 255, 235 / 255, 0.48],
      hoverRingInner: [15 / 255, 23 / 255, 42 / 255, 0.72],
      nodeRimDarken: 0.22,
      clusterFillAlpha: 0.06,
      clusterBorderAlpha: 0.2,
      clusterLabelHex: '#475569',
      impactColors: {
        d0: '#2563EB',
        d1: '#C8282D',
        d2: '#C2410C',
        d3: '#B45309',
      },
      fontSans: FONT_SANS,
      fontMono: FONT_MONO,
    }
  }

  return {
    theme: 'dark',
    canvasBgHex: '#090B10',
    canvasBgRgb: [9 / 255, 11 / 255, 16 / 255],
    dimMixWeight: 0.74,
    dimEdgeMixWeight: 0.85,
    defaultNodeHex: '#94A3B8',
    defaultEdgeHex: '#475569',
    nodeLabelHex: '#F1F5F9',
    selectedLabelHex: '#FACC15',
    mutedLabelHex: '#727E94',
    labelHaloRgba: 'rgba(9, 11, 16, 0.92)',
    edgePillBgRgba: 'rgba(12, 15, 21, 0.84)',
    edgePillBorderRgba: 'rgba(226, 232, 240, 0.11)',
    edgeSepHex: '#727E94',
    selectionRingInner: [248 / 255, 250 / 255, 252 / 255, 0.96],
    selectionRingOuter: [76 / 255, 141 / 255, 255 / 255, 0.55],
    hoverRingInner: [241 / 255, 245 / 255, 249 / 255, 0.72],
    nodeRimDarken: 0.28,
    clusterFillAlpha: 0.055,
    clusterBorderAlpha: 0.18,
    clusterLabelHex: '#94A3B8',
    impactColors: {
      d0: '#4C8DFF',
      d1: '#E5484D',
      d2: '#F07C42',
      d3: '#E5A93C',
    },
    fontSans: FONT_SANS,
    fontMono: FONT_MONO,
  }
}

const rgbCache = new Map<string, RgbTuple>()

export function parseHexToRgb(hex: string): RgbTuple {
  const cached = rgbCache.get(hex)
  if (cached) return cached

  const clean = hex.trim().replace(/^#/, '')
  let r = 148
  let g = 163
  let b = 184

  if (clean.length === 6) {
    const num = Number.parseInt(clean, 16)
    if (Number.isFinite(num)) {
      r = (num >> 16) & 255
      g = (num >> 8) & 255
      b = num & 255
    }
  } else if (clean.length === 3) {
    const rH = Number.parseInt(clean[0] + clean[0], 16)
    const gH = Number.parseInt(clean[1] + clean[1], 16)
    const bH = Number.parseInt(clean[2] + clean[2], 16)
    if (Number.isFinite(rH) && Number.isFinite(gH) && Number.isFinite(bH)) {
      r = rH
      g = gH
      b = bH
    }
  }

  const tuple = { r, g, b }
  rgbCache.set(hex, tuple)
  return tuple
}

/** Mix source hex color toward canvas background (hue-preserving dimming, zero alpha mud). */
export function mixHexRgb(sourceHex: string, bgHex: string, weight: number): RgbTuple {
  const w = Math.max(0, Math.min(1, weight))
  const s = parseHexToRgb(sourceHex)
  const bg = parseHexToRgb(bgHex)
  return {
    r: Math.round(s.r * (1 - w) + bg.r * w),
    g: Math.round(s.g * (1 - w) + bg.g * w),
    b: Math.round(s.b * (1 - w) + bg.b * w),
  }
}

export function writeRgbaNormalized(
  target: Float32Array,
  offset: number,
  rgb: RgbTuple,
  alpha: number,
): void {
  target[offset] = rgb.r / 255
  target[offset + 1] = rgb.g / 255
  target[offset + 2] = rgb.b / 255
  target[offset + 3] = alpha
}
