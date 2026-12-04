/**
 * Public barrel exports for VibeGraph's custom WebGL2 + Non-FA2 8-Mode Graph Engine
 * ('organic' | 'obsidian' | 'cosmograph' | 'galaxy' | 'radial' | 'concentric' | 'layered' | 'chord').
 */
export * from './types'
export * from './palette'
export { classifyArchitecturalLayer } from './layerClassifier'
export { GraphCamera, computeScreenRadius, easeOutQuart } from './camera'
export { UniformSpatialGrid, auditNodeOverlaps } from './spatialGrid'
export {
  compileGraphScene,
  createVisualBuffers,
  evaluateGraphVisualState,
  resolveEdgeCurvature,
  computeChordBundledCurvature,
  computeObsidianNodeRadius,
  CHORD_INWARD_BUNDLING_FACTOR,
  SINGLE_CURVED_EDGE_CURVATURE,
  PARALLEL_CURVED_EDGE_CURVATURE,
  PARALLEL_STRAIGHT_EDGE_CURVATURE,
} from './sceneBuilder'
export { BarnesHutQuadtree } from './layout/barnesHut'
export {
  ALL_GRAPH_LAYOUT_MODES,
  computeHierarchicalLayout,
  computeYifanHuLayout,
  computeObsidianLayout,
  computeCosmographLayout,
  computeGalaxyLayout,
  computeRadialLayout,
  computeConcentricLayout,
  computeLayeredLayout,
  computeChordLayout,
  computeNodeWorldRadius,
  computeNodeClearanceRadius,
  getLayoutAlgorithmName,
} from './layout/hierarchicalLayout'
export { layoutMacroArchipelago } from './layout/archipelagoMacro'
export {
  packCirclesDeterministic,
  runSparseStressSgd,
  resolveGlobalOverlaps,
  resolveMacroCircleOverlaps,
} from './layout/overlapResolver'
export {
  LAYOUT_CACHE_VERSION,
  buildLayoutCacheKey,
  computeGraphFingerprint,
  loadCachedLayout,
  loadCachedLayoutSync,
  saveCachedLayout,
  deleteCachedLayout,
  clearAllCachedLayouts,
} from './layout/layoutCache'
export { createHierarchicalLayoutRunner } from './layout/layoutClient'
export { WebGL2GraphRenderer } from './renderer/webgl2Renderer'
export { HiDpiLabelOverlay, buildDualEdgeLabelSpec } from './renderer/labelOverlay'
export { DEFAULT_GRAPH_VISUAL_STATE, useGraphEngine } from './useGraphEngine'
