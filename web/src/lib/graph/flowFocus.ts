/**
 * Multi-node focus for Execution Flows (Process Trace Explorer).
 *
 * Highlights an entire traced call spine while delegating unrelated nodes/edges
 * to the physically-layered ghost canvas below WebGL edges.
 */
import type Graph from 'graphology'
import type { FocusPartition, FocusReducers } from './focusMode'
import { relatedEdgeLabelColor } from './focusMode'

const FLOW_PRIMARY_SIZE_MULTIPLIER = 1.22
const FLOW_NODE_SIZE_MULTIPLIER = 1.08
const FLOW_EDGE_SIZE_MULTIPLIER = 1.35
const Z_FLOW_PRIMARY = 3
const Z_FLOW_NODE = 2
const Z_FLOW_EDGE = 2

function scaleSize(size: unknown, multiplier: number): unknown {
  return typeof size === 'number' ? Math.round(size * multiplier * 100) / 100 : size
}

export function partitionFlowGraph(
  nodeIds: Set<string>,
  edgeIds: Set<string>,
  graph: Graph,
): FocusPartition {
  const foregroundNodes = new Set<string>()
  const backgroundNodes = new Set<string>()
  graph.forEachNode((node) => {
    if (nodeIds.has(node)) foregroundNodes.add(node)
    else backgroundNodes.add(node)
  })

  const foregroundEdges = new Set<string>()
  const backgroundEdges = new Set<string>()
  graph.forEachEdge((edge, _attributes, source, target) => {
    if (edgeIds.has(edge) || (nodeIds.has(source) && nodeIds.has(target))) {
      foregroundEdges.add(edge)
    } else {
      backgroundEdges.add(edge)
    }
  })

  return { foregroundNodes, backgroundNodes, foregroundEdges, backgroundEdges }
}

export function createFlowFocusReducers(
  nodeIds: Set<string>,
  edgeIds: Set<string>,
  graph: Graph,
  primaryId: string | null = null,
): FocusReducers {
  return {
    nodeReducer: (node, attributes) => {
      if (!nodeIds.has(node)) {
        return { ...attributes, hidden: true }
      }
      const isPrimary = node === primaryId
      return {
        ...attributes,
        hidden: false,
        highlighted: isPrimary,
        forceLabel: true,
        size: scaleSize(
          attributes.size,
          isPrimary ? FLOW_PRIMARY_SIZE_MULTIPLIER : FLOW_NODE_SIZE_MULTIPLIER,
        ),
        zIndex: isPrimary ? Z_FLOW_PRIMARY : Z_FLOW_NODE,
      }
    },
    edgeReducer: (edge, attributes) => {
      const source = graph.source(edge)
      const target = graph.target(edge)
      const inFlow = edgeIds.has(edge) || (nodeIds.has(source) && nodeIds.has(target))
      if (!inFlow) {
        return { ...attributes, hidden: true }
      }
      return {
        ...attributes,
        hidden: false,
        forceLabel: true,
        size:
          typeof attributes.size === 'number'
            ? attributes.size * FLOW_EDGE_SIZE_MULTIPLIER
            : attributes.size,
        labelColor: relatedEdgeLabelColor(attributes),
        zIndex: Z_FLOW_EDGE,
      }
    },
  }
}
