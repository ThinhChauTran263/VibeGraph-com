/**
 * Unified 8-Mode Non-FA2 Deterministic Graph Layout Dispatcher
 * (scales cleanly from 1 to 50k+ nodes with provable `overlapPairs === 0`).
 *
 * Strictly ZERO ForceAtlas2 (FA2), ZERO hardcoding, 100% deterministic:
 * - Mode 1 ('organic' — DEFAULT): True Yifan Hu Multilevel (sfdp) + Flat TypedArray Barnes-Hut
 * - Mode 2 ('obsidian'):          Obsidian Graph View (Verlet 4-force Barnes-Hut constellation)
 * - Mode 3 ('cosmograph'):        Cosmograph / cosmos.gl Nebula (+ WebGL2 additive filaments)
 * - Mode 4 ('galaxy'):            Community Star-Systems & Halos (macro spring-electrical)
 * - Mode 5 ('radial'):            Hub-Rooted Radial Tree / Sunburst (BFS hop-depth wedges)
 * - Mode 6 ('concentric'):        Structural Concentric Rings (Package -> File -> Class -> Method)
 * - Mode 7 ('layered'):           Hierarchical Architectural Flow (top-down barycenter tiers)
 * - Mode 8 ('chord'):             Circular / Hierarchical Edge-Bundled Ring (inward bundled arcs)
 */
import type { ClusterTerritory, GraphLayoutMode, LayoutMetrics } from '../types'
import {
  computeNodeClearanceRadius,
  computeNodeWorldRadius,
  type LayoutClusterInput,
  type LayoutEdgeInput,
  type LayoutNodeInput,
} from './clusterPartition'
import { computeConcentricLayout } from './concentricLayout'
import { computeChordLayout, computeGalaxyLayout, computeRadialLayout } from './extraLayouts'
import { computeLayeredLayout } from './layeredLayout'
import { computeCosmographLayout, computeObsidianLayout } from './obsidianLayout'
import { computeYifanHuLayout } from './yifanHuLayout'

export {
  computeChordLayout,
  computeConcentricLayout,
  computeCosmographLayout,
  computeGalaxyLayout,
  computeLayeredLayout,
  computeNodeClearanceRadius,
  computeNodeWorldRadius,
  computeObsidianLayout,
  computeRadialLayout,
  computeYifanHuLayout,
  type LayoutClusterInput,
  type LayoutEdgeInput,
  type LayoutNodeInput,
}

export const ALL_GRAPH_LAYOUT_MODES: readonly GraphLayoutMode[] = [
  'organic',
  'obsidian',
  'cosmograph',
  'galaxy',
  'radial',
  'concentric',
  'layered',
  'chord',
]

export interface HierarchicalLayoutInput {
  nodes: readonly LayoutNodeInput[]
  edges: readonly LayoutEdgeInput[]
  clusters?: readonly LayoutClusterInput[]
  /** Layout mode (default: 'organic' = Yifan Hu Multilevel). */
  mode?: GraphLayoutMode
}

export interface HierarchicalLayoutOutput {
  xs: Float32Array
  ys: Float32Array
  radii: Float32Array
  clusterTerritories: ClusterTerritory[]
  metrics: LayoutMetrics
  /** Optional flat Holten B-spline polyline segments for 'chord' mode (`[x0,y0,x1,y1,edgeIdx]`). */
  bundledEdgeSegments?: Float32Array
}

export function getLayoutAlgorithmName(mode: GraphLayoutMode = 'organic'): string {
  switch (mode) {
    case 'obsidian':
      return 'obsidian-verlet-4force'
    case 'cosmograph':
      return 'cosmograph-nebula'
    case 'galaxy':
      return 'galaxy-star-systems'
    case 'radial':
      return 'radial-sunburst-tree'
    case 'concentric':
      return 'concentric-rings'
    case 'layered':
      return 'layered-hierarchy'
    case 'chord':
      return 'chord-bundled-ring'
    case 'organic':
    default:
      return 'yifan-hu-multilevel'
  }
}

/** Main entry point dispatching cleanly across all 8 Non-FA2 graph layout modes. */
export function computeHierarchicalLayout(
  input: HierarchicalLayoutInput,
): HierarchicalLayoutOutput {
  const mode: GraphLayoutMode = input.mode ?? 'organic'
  switch (mode) {
    case 'obsidian':
      return computeObsidianLayout(input)
    case 'cosmograph':
      return computeCosmographLayout(input)
    case 'galaxy':
      return computeGalaxyLayout(input)
    case 'radial':
      return computeRadialLayout(input)
    case 'concentric':
      return computeConcentricLayout(input)
    case 'layered':
      return computeLayeredLayout(input)
    case 'chord':
      return computeChordLayout(input)
    case 'organic':
    default:
      return computeYifanHuLayout(input)
  }
}
