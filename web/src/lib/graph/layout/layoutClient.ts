/**
 * Client wrapper for the non-FA2 hierarchical layout Web Worker.
 * Automatically falls back to microtask synchronous execution in jsdom / workerless runtimes.
 */
import type { ClusterTerritory, GraphLayoutMode, LayoutMetrics } from '../types'
import {
  computeHierarchicalLayout,
  type LayoutClusterInput,
  type LayoutEdgeInput,
  type LayoutNodeInput,
} from './hierarchicalLayout'
import type { GraphLayoutWorkerRequest, GraphLayoutWorkerResponse } from './layoutWorker'

export interface LayoutRunResult {
  xs: Float32Array
  ys: Float32Array
  radii: Float32Array
  clusterTerritories: ClusterTerritory[]
  metrics: LayoutMetrics
  bundledEdgeSegments?: Float32Array
}

export interface HierarchicalLayoutRunner {
  run(
    nodes: LayoutNodeInput[],
    edges: LayoutEdgeInput[],
    clusters: LayoutClusterInput[],
    layoutMode?: GraphLayoutMode,
  ): Promise<LayoutRunResult | null>
  cancel(): void
  dispose(): void
}

export function createHierarchicalLayoutRunner(): HierarchicalLayoutRunner {
  let worker: Worker | null = null
  let latestRequestId = 0
  let pendingResolve: ((res: LayoutRunResult | null) => void) | null = null

  function settlePending(res: LayoutRunResult | null): void {
    const fn = pendingResolve
    pendingResolve = null
    fn?.(res)
  }

  function terminateWorker(): void {
    if (!worker) return
    try {
      worker.terminate()
    } catch {
      // ignore termination failure
    }
    worker = null
  }

  function ensureWorker(): Worker | null {
    if (worker) return worker
    if (typeof Worker === 'undefined') return null
    try {
      worker = new Worker(new URL('./layoutWorker.ts', import.meta.url), { type: 'module' })
      return worker
    } catch {
      worker = null
      return null
    }
  }

  return {
    run(nodes, edges, clusters, layoutMode = 'obsidian') {
      const requestId = ++latestRequestId
      settlePending(null)

      return new Promise<LayoutRunResult | null>((resolve) => {
        pendingResolve = resolve

        const runSyncFallback = () => {
          queueMicrotask(() => {
            if (requestId !== latestRequestId) {
              settlePending(null)
              return
            }
            const out = computeHierarchicalLayout({ nodes, edges, clusters, mode: layoutMode })
            if (requestId !== latestRequestId) {
              settlePending(null)
              return
            }
            settlePending(out)
          })
        }

        const w = ensureWorker()
        if (!w) {
          runSyncFallback()
          return
        }

        w.onmessage = (event: MessageEvent<GraphLayoutWorkerResponse>) => {
          const msg = event.data
          if (!msg || msg.type !== 'done' || msg.requestId !== latestRequestId) return
          settlePending({
            xs: msg.xs,
            ys: msg.ys,
            radii: msg.radii,
            clusterTerritories: msg.clusterTerritories,
            metrics: msg.metrics,
            bundledEdgeSegments: msg.bundledEdgeSegments,
          })
        }

        w.onerror = () => {
          terminateWorker()
          if (requestId === latestRequestId) {
            runSyncFallback()
          }
        }

        const payload: GraphLayoutWorkerRequest = {
          type: 'layout',
          requestId,
          layoutMode,
          nodes,
          edges,
          clusters,
        }
        try {
          w.postMessage(payload)
        } catch {
          terminateWorker()
          runSyncFallback()
        }
      })
    },

    cancel() {
      latestRequestId += 1
      settlePending(null)
    },

    dispose() {
      latestRequestId += 1
      settlePending(null)
      terminateWorker()
    },
  }
}
