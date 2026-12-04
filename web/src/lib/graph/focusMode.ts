import type Graph from 'graphology'
import type { RelationKind } from '@/types/vibegraph'
import { dimColor, GRAPH_BG_DARK } from './color'
import {
  RELATION_EDGE_COLORS,
  SIGMA_EDGE_LABEL_RATIO,
  SIGMA_MINIMAL_LABEL_RATIO,
} from './constants'

export interface FocusReducers {
  nodeReducer: (node: string, attributes: Record<string, unknown>) => Record<string, unknown>
  edgeReducer: (edge: string, attributes: Record<string, unknown>) => Record<string, unknown>
}

export type FocusLabelDensity = 'minimal' | 'nodes' | 'edges'

export function resolveFocusLabelDensity(cameraRatio: number): FocusLabelDensity {
  if (!Number.isFinite(cameraRatio)) return 'nodes'
  if (cameraRatio > SIGMA_MINIMAL_LABEL_RATIO) return 'minimal'
  if (cameraRatio > SIGMA_EDGE_LABEL_RATIO) return 'nodes'
  return 'edges'
}

export interface FocusPartition {
  foregroundNodes: Set<string>
  backgroundNodes: Set<string>
  foregroundEdges: Set<string>
  backgroundEdges: Set<string>
}

const GHOST_NODE_MIN_SIZE = 2
const GHOST_NODE_MIX_DARK = 0.62
const GHOST_NODE_MIX_LIGHT = 0.46
const GHOST_EDGE_MIX_DARK = 0.76
const GHOST_EDGE_MIX_LIGHT = 0.62
const RELATED_EDGE_SIZE_MULTIPLIER = 0.9
export const SELECTED_NODE_SIZE_MULTIPLIER = 1.08
export const NEIGHBOR_NODE_SIZE_MULTIPLIER = 1
export const GHOST_EDGE_PX = 0.8

const Z_SELECTED = 3
const Z_NEIGHBOR = 2
const Z_RELATED_EDGE = 2

function scaleNodeSize(size: unknown, multiplier: number): unknown {
  return typeof size === 'number' ? Math.round(size * multiplier * 100) / 100 : size
}

export function relatedEdgeLabelColor(attributes: Record<string, unknown>): string {
  const edgeType = attributes.edgeType
  if (typeof edgeType === 'string' && edgeType in RELATION_EDGE_COLORS) {
    return RELATION_EDGE_COLORS[edgeType as RelationKind]
  }
  if (typeof attributes.labelColor === 'string') return attributes.labelColor
  if (typeof attributes.color === 'string') return attributes.color
  return '#a8a29e'
}

export function ghostNodeSize(size: unknown): number {
  return typeof size === 'number' ? size : GHOST_NODE_MIN_SIZE
}

export function ghostNodeColor(
  color: unknown,
  backgroundHex: string = GRAPH_BG_DARK,
): string {
  const isLight = backgroundHex.toLowerCase() === '#f6f5f1'
  return dimColor(color, isLight ? GHOST_NODE_MIX_LIGHT : GHOST_NODE_MIX_DARK, backgroundHex)
}

export function ghostEdgeColor(
  color: unknown,
  backgroundHex: string = GRAPH_BG_DARK,
): string {
  const isLight = backgroundHex.toLowerCase() === '#f6f5f1'
  return dimColor(color, isLight ? GHOST_EDGE_MIX_LIGHT : GHOST_EDGE_MIX_DARK, backgroundHex)
}

export function getDirectNeighbors(graph: Graph, nodeId: string): Set<string> {
  if (!graph.hasNode(nodeId)) return new Set<string>()
  const neighbors = new Set<string>([nodeId])
  graph.forEachNeighbor(nodeId, (neighbor) => {
    neighbors.add(neighbor)
  })
  return neighbors
}

export interface HoveredRelation {
  edgeId: string
  counterpartNodeId: string
}

export interface SelectionFocusState {
  selectedId: string
  neighborIds: Set<string>
  activeHover: HoveredRelation | null
}

export function isNodeVisibleInFocus(nodeId: string, focusState: SelectionFocusState): boolean {
  if (focusState.activeHover) {
    return nodeId === focusState.selectedId || nodeId === focusState.activeHover.counterpartNodeId
  }
  return nodeId === focusState.selectedId || focusState.neighborIds.has(nodeId)
}

export function isEdgeRelatedToFocus(
  source: string,
  target: string,
  edgeId: string,
  focusState: SelectionFocusState,
): boolean {
  if (focusState.activeHover) {
    return edgeId === focusState.activeHover.edgeId
  }
  return source === focusState.selectedId || target === focusState.selectedId
}

function resolveActiveHover(graph: Graph, hovered: HoveredRelation | null): HoveredRelation | null {
  return hovered && graph.hasNode(hovered.counterpartNodeId) && graph.hasEdge(hovered.edgeId)
    ? hovered
    : null
}

export function partitionFocusGraph(
  selectedId: string | null,
  graph: Graph,
  hovered: HoveredRelation | null = null,
): FocusPartition {
  const empty: FocusPartition = {
    foregroundNodes: new Set<string>(),
    backgroundNodes: new Set<string>(),
    foregroundEdges: new Set<string>(),
    backgroundEdges: new Set<string>(),
  }

  if (!selectedId || !graph.hasNode(selectedId)) return empty

  const neighborIds = getDirectNeighbors(graph, selectedId)
  const activeHover = resolveActiveHover(graph, hovered)
  const focusState: SelectionFocusState = { selectedId, neighborIds, activeHover }

  const foregroundNodes = new Set<string>()
  const backgroundNodes = new Set<string>()
  graph.forEachNode((node) => {
    if (isNodeVisibleInFocus(node, focusState)) foregroundNodes.add(node)
    else backgroundNodes.add(node)
  })

  const foregroundEdges = new Set<string>()
  const backgroundEdges = new Set<string>()
  graph.forEachEdge((edge, _attributes, source, target) => {
    if (isEdgeRelatedToFocus(source, target, edge, focusState)) foregroundEdges.add(edge)
    else backgroundEdges.add(edge)
  })

  return { foregroundNodes, backgroundNodes, foregroundEdges, backgroundEdges }
}

export function createSelectionFocusReducers(
  selectedId: string | null,
  graph: Graph,
  hovered: HoveredRelation | null = null,
  labelDensity: FocusLabelDensity = 'edges',
  forceAllLabels = false,
): FocusReducers {
  if (!selectedId || !graph.hasNode(selectedId)) {
    return {
      nodeReducer: (_node, attributes) => attributes,
      edgeReducer: (_edge, attributes) => attributes,
    }
  }

  const neighborIds = getDirectNeighbors(graph, selectedId)
  const activeHover = resolveActiveHover(graph, hovered)
  const focusState: SelectionFocusState = { selectedId, neighborIds, activeHover }

  return {
    nodeReducer: (node, attributes) => {
      if (!isNodeVisibleInFocus(node, focusState)) {
        return { ...attributes, hidden: true }
      }

      if (node === selectedId || (activeHover && node === activeHover.counterpartNodeId)) {
        return {
          ...attributes,
          hidden: false,
          size: scaleNodeSize(attributes.size, SELECTED_NODE_SIZE_MULTIPLIER),
          highlighted: true,
          forceLabel: true,
          zIndex: Z_SELECTED,
        }
      }

      return {
        ...attributes,
        hidden: false,
        forceLabel: forceAllLabels || labelDensity !== 'minimal',
        size: scaleNodeSize(attributes.size, NEIGHBOR_NODE_SIZE_MULTIPLIER),
        zIndex: Z_NEIGHBOR,
      }
    },
    edgeReducer: (edge, attributes) => {
      const source = graph.source(edge)
      const target = graph.target(edge)

      if (isEdgeRelatedToFocus(source, target, edge, focusState)) {
        const showEdgeLabel = labelDensity === 'edges'
        return {
          ...attributes,
          hidden: false,
          size:
            typeof attributes.size === 'number'
              ? attributes.size * RELATED_EDGE_SIZE_MULTIPLIER
              : attributes.size,
          forceLabel: showEdgeLabel,
          label: showEdgeLabel ? attributes.label : '',
          labelColor: relatedEdgeLabelColor(attributes),
          zIndex: Z_RELATED_EDGE,
        }
      }

      return { ...attributes, hidden: true }
    },
  }
}

/** Partition graph for Blast-Radius or Cluster spotlighting. */
export function partitionNodeSetGraph(
  foregroundNodeIds: Set<string>,
  graph: Graph,
): FocusPartition {
  const foregroundNodes = new Set<string>()
  const backgroundNodes = new Set<string>()
  graph.forEachNode((node) => {
    if (foregroundNodeIds.has(node)) foregroundNodes.add(node)
    else backgroundNodes.add(node)
  })

  const foregroundEdges = new Set<string>()
  const backgroundEdges = new Set<string>()
  graph.forEachEdge((edge, _attrs, source, target) => {
    if (foregroundNodeIds.has(source) && foregroundNodeIds.has(target)) {
      foregroundEdges.add(edge)
    } else {
      backgroundEdges.add(edge)
    }
  })

  return { foregroundNodes, backgroundNodes, foregroundEdges, backgroundEdges }
}

export function createNodeSetFocusReducers(
  foregroundNodeIds: Set<string>,
  graph: Graph,
  primaryId: string | null = null,
  showEdgeLabels = true,
  forceAllLabels = false,
): FocusReducers {
  return {
    nodeReducer: (node, attributes) => {
      if (!foregroundNodeIds.has(node)) {
        return { ...attributes, hidden: true }
      }
      const isPrimary = node === primaryId
      return {
        ...attributes,
        hidden: false,
        highlighted: isPrimary,
        forceLabel: isPrimary || forceAllLabels,
        size: scaleNodeSize(attributes.size, isPrimary ? 1.15 : 1.02),
        zIndex: isPrimary ? Z_SELECTED : Z_NEIGHBOR,
      }
    },
    edgeReducer: (edge, attributes) => {
      const source = graph.source(edge)
      const target = graph.target(edge)
      if (!foregroundNodeIds.has(source) || !foregroundNodeIds.has(target)) {
        return { ...attributes, hidden: true }
      }
      return {
        ...attributes,
        hidden: false,
        forceLabel: showEdgeLabels,
        labelColor: relatedEdgeLabelColor(attributes),
        zIndex: Z_RELATED_EDGE,
      }
    },
  }
}

export function createGlobalOverviewReducers(options: {
  graph: Graph
  forceNodeLabels: boolean
  forceEdgeLabels: boolean
  hoveredNodeId?: string | null
  theme?: 'dark' | 'light'
}): FocusReducers {
  const { graph, forceNodeLabels, forceEdgeLabels, hoveredNodeId, theme = 'dark' } = options
  const bgHex = theme === 'light' ? '#F6F5F1' : GRAPH_BG_DARK
  const hoverId = hoveredNodeId && graph.hasNode(hoveredNodeId) ? hoveredNodeId : null
  const hoverNeighbors = hoverId ? getDirectNeighbors(graph, hoverId) : null

  return {
    nodeReducer: (node, attributes) => {
      if (!hoverId || !hoverNeighbors) {
        return forceNodeLabels ? { ...attributes, forceLabel: true } : attributes
      }
      if (node === hoverId) {
        return {
          ...attributes,
          highlighted: true,
          forceLabel: true,
          size: scaleNodeSize(attributes.size, SELECTED_NODE_SIZE_MULTIPLIER),
          zIndex: Z_SELECTED,
        }
      }
      if (hoverNeighbors.has(node)) {
        return {
          ...attributes,
          forceLabel: true,
          zIndex: Z_NEIGHBOR,
        }
      }
      return {
        ...attributes,
        color: dimColor(attributes.color, theme === 'light' ? 0.36 : 0.48, bgHex),
        forceLabel: false,
      }
    },
    edgeReducer: (edge, attributes) => {
      if (!hoverId) {
        return forceEdgeLabels
          ? { ...attributes, forceLabel: true, labelColor: relatedEdgeLabelColor(attributes) }
          : attributes
      }
      const source = graph.source(edge)
      const target = graph.target(edge)
      const connected = source === hoverId || target === hoverId
      if (connected) {
        return {
          ...attributes,
          forceLabel: forceEdgeLabels,
          labelColor: relatedEdgeLabelColor(attributes),
          size: typeof attributes.size === 'number' ? attributes.size * 1.15 : attributes.size,
          zIndex: Z_RELATED_EDGE,
        }
      }
      return {
        ...attributes,
        color: dimColor(attributes.color, theme === 'light' ? 0.62 : 0.72, bgHex),
        forceLabel: false,
      }
    },
  }
}
