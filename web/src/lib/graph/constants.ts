import type { RelationKind, StudioTheme, SymbolKind } from '@/types/vibegraph'
import { GRAPH_BG_DARK, GRAPH_BG_LIGHT } from './color'

export const LAYOUT_DRAW_SCALE = 3.8
export const LAYOUT_DRAW_MIN = 12
export const LAYOUT_COLLIDE_PAD = 85
export const LAYOUT_TICKS = 300

export const SIGMA_MIN_SCREEN_SIZE = 7.5
export const SIGMA_MAX_SCREEN_SIZE = 20
export const SIGMA_EDGE_SIZE = 0.04
export const SIGMA_MIN_EDGE_THICKNESS = 1.5
export const SIGMA_BASE_NODE_LABEL_SIZE = 10
export const SIGMA_BASE_EDGE_LABEL_SIZE = 8.5
export const SIGMA_LABEL_RENDERED_SIZE_THRESHOLD = 9.5
export const SIGMA_LABEL_DENSITY = 2.4
export const SIGMA_LABEL_GRID_CELL_SIZE = 48
export const SIGMA_MIN_CAMERA_RATIO = 0.015
export const SIGMA_MAX_CAMERA_RATIO = 3.6
export const SIGMA_LABEL_GROW_ZOOM = 2.2
export const SIGMA_EDGE_LABEL_GROW_ZOOM = 6
export const SIGMA_MIN_LABEL_ZOOM_SCALE = 0.9
export const SIGMA_MAX_LABEL_ZOOM_SCALE = 1.55
export const SIGMA_MIN_EDGE_LABEL_ZOOM_SCALE = 0.9
export const SIGMA_MAX_EDGE_LABEL_ZOOM_SCALE = 2.6
export const SIGMA_MAX_EDGE_LABELS_PER_FRAME = 42
export const SIGMA_MINIMAL_LABEL_RATIO = 1.25
export const SIGMA_EDGE_LABEL_RATIO = 0.48
export const ZOOM_FIT_DURATION_MS = 280

export const RELATION_EDGE_COLORS: Record<RelationKind, string> = {
  calls: '#D97757', // terracotta
  handles_route: '#C89B54', // warm amber
  imports: '#6488A6', // slate cobalt
  extends: '#9B7894', // dusty plum
  implements: '#6E9F82', // sage mineral
  overrides: '#7E7A9E', // muted indigo
  defines: '#5C968F', // oxidized copper
  contains: '#82965B', // moss olive
  instantiates: '#B86B4B', // ochre sienna
  injects: '#6E9F82', // sage
  type_of: '#7C96AB', // steel slate
  returns: '#5C968F', // copper teal
  parameter_type: '#B8864D', // bronze
  reads: '#6E9F82', // sage
  writes: '#C95858', // clay crimson
  throws: '#C95858', // clay crimson
  catches: '#9B7894', // dusty plum
  step_in_flow: '#D97757', // terracotta
}

export const SYMBOL_LAYOUT_VAL: Record<SymbolKind, number> = {
  package: 13,
  module: 12,
  namespace: 12,
  file: 11,
  class: 10.5,
  interface: 10.5,
  struct: 10.5,
  trait: 10.5,
  enum: 9.5,
  route: 10,
  method: 8.5,
  function: 8.5,
  constructor: 8.5,
  annotation: 7,
  field: 6.5,
  property: 6.5,
  constant: 6.5,
  variable: 6,
}

export interface CanvasThemePalette {
  background: string
  defaultLabel: string
  highlightLabel: string
  haloStroke: string
  ringColor: string
  ringGlow: string
  defaultEdge: string
  edgeLabelFallback: string
  cardSurface: string
  cardBorder: string
}

export function getCanvasThemePalette(theme: StudioTheme): CanvasThemePalette {
  if (theme === 'light') {
    return {
      background: GRAPH_BG_LIGHT,
      defaultLabel: '#1C1917',
      highlightLabel: '#C45D3B',
      haloStroke: 'rgba(246, 245, 241, 0.94)',
      ringColor: 'rgba(196, 93, 59, 0.65)',
      ringGlow: 'rgba(196, 93, 59, 0.25)',
      defaultEdge: '#A8A29E',
      edgeLabelFallback: '#57534E',
      cardSurface: '#FFFFFF',
      cardBorder: '#E5E2DA',
    }
  }
  return {
    background: GRAPH_BG_DARK,
    defaultLabel: '#F2EFE9',
    highlightLabel: '#D97757',
    haloStroke: 'rgba(17, 17, 16, 0.92)',
    ringColor: 'rgba(217, 119, 87, 0.72)',
    ringGlow: 'rgba(217, 119, 87, 0.30)',
    defaultEdge: '#57534E',
    edgeLabelFallback: '#A8A29E',
    cardSurface: '#1C1C19',
    cardBorder: 'rgba(242, 239, 233, 0.12)',
  }
}
