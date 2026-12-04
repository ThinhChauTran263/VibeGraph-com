/**
 * Dedicated Web Worker executing VibeGraph's 3-mode non-FA2 layout engine
 * ('organic' Yifan Hu Multilevel | 'concentric' | 'layered').
 * Transfers Float32Array coordinates & radii back zero-copy via postMessage transferables.
 */
import type { ClusterTerritory, GraphLayoutMode, LayoutMetrics } from '../types'
import {
  computeHierarchicalLayout,
  type LayoutClusterInput,
  type LayoutEdgeInput,
  type LayoutNodeInput,
} from './hierarchicalLayout'

export interface GraphLayoutWorkerRequest {
  type: 'layout'
  requestId: number
  layoutMode?: GraphLayoutMode
  nodes: LayoutNodeInput[]
  edges: LayoutEdgeInput[]
  clusters: LayoutClusterInput[]
}

export interface GraphLayoutWorkerCancel {
  type: 'cancel'
}

export interface GraphLayoutWorkerResponse {
  type: 'done'
  requestId: number
  xs: Float32Array
  ys: Float32Array
  radii: Float32Array
  clusterTerritories: ClusterTerritory[]
  metrics: LayoutMetrics
  bundledEdgeSegments?: Float32Array
}

const workerGlobalCtor = (globalThis as Record<string, unknown>).WorkerGlobalScope
const isDedicatedWorker =
  typeof self !== 'undefined' &&
  typeof workerGlobalCtor === 'function' &&
  self instanceof (workerGlobalCtor as new () => unknown)

if (isDedicatedWorker) {
  const scope = self as unknown as {
    onmessage: ((e: MessageEvent<GraphLayoutWorkerRequest | GraphLayoutWorkerCancel>) => void) | null
    postMessage: (msg: unknown, transfer?: Transferable[]) => void
  }

  scope.onmessage = (event) => {
    const msg = event.data
    if (!msg || msg.type !== 'layout') return
    const result = computeHierarchicalLayout({
      nodes: msg.nodes,
      edges: msg.edges,
      clusters: msg.clusters,
      mode: msg.layoutMode ?? 'obsidian',
    })
    const response: GraphLayoutWorkerResponse = {
      type: 'done',
      requestId: msg.requestId,
      xs: result.xs,
      ys: result.ys,
      radii: result.radii,
      clusterTerritories: result.clusterTerritories,
      metrics: result.metrics,
      bundledEdgeSegments: result.bundledEdgeSegments,
    }
    const transfers: Transferable[] = [result.xs.buffer, result.ys.buffer, result.radii.buffer]
    if (result.bundledEdgeSegments) {
      transfers.push(result.bundledEdgeSegments.buffer)
    }
    scope.postMessage(response, transfers)
  }
}
