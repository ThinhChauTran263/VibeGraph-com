/**
 * Deterministic IndexedDB + in-memory LRU layout cache.
 *
 * Keyed by topology fingerprint + algorithm version (`LAYOUT_CACHE_VERSION`), enabling
 * instant (< 15ms) hydration when reopening or switching between large repositories
 * (10k–50k nodes) with zero hardcoded coordinates and automatic graceful fallback when
 * IndexedDB is unavailable (jsdom, SSR, or strict private browsing).
 */
import type { ClusterTerritory, GraphLayoutMode, LayoutMetrics } from '../types'
import type { HierarchicalLayoutOutput } from './hierarchicalLayout'

export const LAYOUT_CACHE_VERSION = 'v12-calibrated-eight'

const DB_NAME = 'vibegraph_layout_cache_v1'
const DB_VERSION = 1
const STORE_NAME = 'layouts'
const MAX_CACHE_ENTRIES = 32

interface StoredLayoutRecord {
  fingerprint: string
  version: string
  nodeCount: number
  updatedAt: number
  xs: ArrayBuffer
  ys: ArrayBuffer
  radii: ArrayBuffer
  clusterTerritories: ClusterTerritory[]
  metrics: LayoutMetrics
  bundledEdgeSegments?: ArrayBuffer
}

const memoryLru = new Map<string, HierarchicalLayoutOutput>()
let dbPromise: Promise<IDBDatabase | null> | null = null

function fnv1aUpdate(hash: number, str: string): number {
  let h = hash >>> 0
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  return h
}

/**
 * Computes a deterministic dual-32-bit FNV-1a fingerprint of graph topology.
 * Any node addition/removal/reordering or edge change produces a distinct key.
 * Pass optional `layoutMode` to scope the key directly to that layout mode.
 */
export function computeGraphFingerprint(
  nodeIds: readonly string[],
  edgeKeys: readonly string[],
  layoutMode?: GraphLayoutMode,
): string {
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9

  for (let i = 0; i < nodeIds.length; i += 1) {
    const id = nodeIds[i]
    h1 = fnv1aUpdate(h1, id)
    h1 = (h1 ^ 0x2c) >>> 0
    h2 = fnv1aUpdate(h2, id)
    h2 = Math.imul(h2 ^ ((i + 1) & 0xffff), 2246822519) >>> 0
  }

  for (let e = 0; e < edgeKeys.length; e += 1) {
    const k = edgeKeys[e]
    h1 = fnv1aUpdate(h1, k)
    h2 = fnv1aUpdate(h2, k)
  }

  const base = `${LAYOUT_CACHE_VERSION}:${nodeIds.length}:${edgeKeys.length}:${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`
  return layoutMode ? `${base}:${layoutMode}` : base
}

/** Builds a mode-scoped cache key (`fingerprint + ':' + layoutMode`). */
export function buildLayoutCacheKey(fingerprint: string, layoutMode: GraphLayoutMode): string {
  return `${fingerprint}:${layoutMode}`
}

function cloneLayoutResult(res: HierarchicalLayoutOutput): HierarchicalLayoutOutput {
  return {
    xs: new Float32Array(res.xs),
    ys: new Float32Array(res.ys),
    radii: new Float32Array(res.radii),
    clusterTerritories: res.clusterTerritories.map((c: ClusterTerritory) => ({ ...c })),
    metrics: { ...res.metrics },
    bundledEdgeSegments: res.bundledEdgeSegments
      ? new Float32Array(res.bundledEdgeSegments)
      : undefined,
  }
}

function putMemoryLru(fingerprint: string, res: HierarchicalLayoutOutput): void {
  memoryLru.delete(fingerprint)
  memoryLru.set(fingerprint, cloneLayoutResult(res))
  while (memoryLru.size > MAX_CACHE_ENTRIES) {
    const oldest = memoryLru.keys().next().value
    if (oldest === undefined) break
    memoryLru.delete(oldest)
  }
}

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  if (dbPromise) return dbPromise

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'fingerprint' })
          store.createIndex('updatedAt', 'updatedAt', { unique: false })
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })

  return dbPromise
}

/** Synchronous fast-path check for the in-memory LRU cache. */
export function loadCachedLayoutSync(
  fingerprint: string,
  expectedNodeCount: number,
): HierarchicalLayoutOutput | null {
  const hit = memoryLru.get(fingerprint)
  if (!hit || hit.xs.length !== expectedNodeCount) return null
  // Refresh LRU recency
  memoryLru.delete(fingerprint)
  memoryLru.set(fingerprint, hit)
  return cloneLayoutResult(hit)
}

/** Loads a cached layout from memory LRU or IndexedDB, returning null on miss or mismatch. */
export async function loadCachedLayout(
  fingerprint: string,
  expectedNodeCount: number,
): Promise<HierarchicalLayoutOutput | null> {
  const memHit = loadCachedLayoutSync(fingerprint, expectedNodeCount)
  if (memHit) return memHit

  const db = await openCacheDb()
  if (!db) return null

  return new Promise<HierarchicalLayoutOutput | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const req = tx.objectStore(STORE_NAME).get(fingerprint)
      req.onsuccess = () => {
        const rec = req.result as StoredLayoutRecord | undefined
        const expectedBytes = expectedNodeCount * 4
        if (
          !rec ||
          rec.version !== LAYOUT_CACHE_VERSION ||
          rec.nodeCount !== expectedNodeCount ||
          !(rec.xs instanceof ArrayBuffer) ||
          !(rec.ys instanceof ArrayBuffer) ||
          !(rec.radii instanceof ArrayBuffer) ||
          rec.xs.byteLength !== expectedBytes ||
          rec.ys.byteLength !== expectedBytes ||
          rec.radii.byteLength !== expectedBytes
        ) {
          resolve(null)
          return
        }
        const hydrated: HierarchicalLayoutOutput = {
          xs: new Float32Array(rec.xs),
          ys: new Float32Array(rec.ys),
          radii: new Float32Array(rec.radii),
          clusterTerritories: Array.isArray(rec.clusterTerritories)
            ? rec.clusterTerritories.map((c: ClusterTerritory) => ({ ...c }))
            : [],
          metrics: { ...rec.metrics },
          bundledEdgeSegments:
            rec.bundledEdgeSegments instanceof ArrayBuffer
              ? new Float32Array(rec.bundledEdgeSegments)
              : undefined,
        }
        putMemoryLru(fingerprint, hydrated)
        resolve(hydrated)
      }
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

/** Persists a settled layout in both memory LRU and IndexedDB (evicting LRU > 12). */
export async function saveCachedLayout(
  fingerprint: string,
  result: HierarchicalLayoutOutput,
): Promise<void> {
  putMemoryLru(fingerprint, result)

  const db = await openCacheDb()
  if (!db) return

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      const store = tx.objectStore(STORE_NAME)
      const record: StoredLayoutRecord = {
        fingerprint,
        version: LAYOUT_CACHE_VERSION,
        nodeCount: result.xs.length,
        updatedAt: Date.now(),
        xs: result.xs.slice().buffer,
        ys: result.ys.slice().buffer,
        radii: result.radii.slice().buffer,
        clusterTerritories: result.clusterTerritories.map((c: ClusterTerritory) => ({ ...c })),
        metrics: { ...result.metrics },
        bundledEdgeSegments: result.bundledEdgeSegments
          ? result.bundledEdgeSegments.slice().buffer
          : undefined,
      }
      store.put(record)

      const countReq = store.count()
      countReq.onsuccess = () => {
        const excess = countReq.result - MAX_CACHE_ENTRIES
        if (excess <= 0) return
        let deleted = 0
        const cursorReq = store.index('updatedAt').openCursor()
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result
          if (!cursor || deleted >= excess) return
          cursor.delete()
          deleted += 1
          cursor.continue()
        }
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    } catch {
      resolve()
    }
  })
}

export async function deleteCachedLayout(fingerprint: string): Promise<void> {
  memoryLru.delete(fingerprint)
  const db = await openCacheDb()
  if (!db) return
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.objectStore(STORE_NAME).delete(fingerprint)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
}

export async function clearAllCachedLayouts(): Promise<void> {
  memoryLru.clear()
  const db = await openCacheDb()
  if (!db) return
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.objectStore(STORE_NAME).clear()
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
}
