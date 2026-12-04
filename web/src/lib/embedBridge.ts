/**
 * Typed same-origin `VIBEGRAPH_BRIDGE_V1` postMessage bridge & deep-link parser
 * for embedding VibeGraph inside host applications (e.g. GraphRAG Enterprise Shell).
 *
 * Security invariants:
 * - Strict same-origin only (`event.origin === window.location.origin && event.source === window.parent`)
 * - Never sends `"*"` as targetOrigin
 * - Never transmits secrets, tokens, or API keys
 * - Whitelists & sanitizes optional CSS variable overrides
 */
import { resolveSafeApiBaseParam } from '@/services/vgApi'
import type {
  ImpactDirection,
  ImpactProfile,
  StudioTheme,
  StudioViewTab,
} from '@/types/vibegraph'

export const VIBEGRAPH_BRIDGE_PROTOCOL = 'VIBEGRAPH_BRIDGE_V1' as const
export const VIBEGRAPH_BRIDGE_VERSION = '1.0.0' as const

export type EmbedChromeMode = 'minimal' | 'none'
export type EmbedDiagramMode = 'uml' | 'elk'
export type AllowedCssVarKey = '--vg-bg-canvas' | '--vg-surface-1' | '--vg-accent'
export type EmbedCssVarMap = Partial<Record<AllowedCssVarKey, string>>

export interface EmbedDeepLinkParams {
  embed: boolean
  chrome: EmbedChromeMode
  theme: StudioTheme | null
  apiBase: string | null
  repo: string | null
  view: StudioViewTab | null
  diagram: EmbedDiagramMode | null
  node: string | null
  file: string | null
  line: number | null
  flow: string | null
  impact: string | null
  depth: number | null
  direction: ImpactDirection | null
  profile: ImpactProfile | null
}

export interface EmbedNavigatePayload {
  view?: StudioViewTab
  diagramMode?: EmbedDiagramMode
  nodeId?: string | null
  symbol?: string | null
  filePath?: string | null
  line?: number | null
  flowId?: string | null
  runImpact?: {
    depth?: number
    direction?: ImpactDirection
    profile?: ImpactProfile
  } | null
}

export type HostToVibeGraphMessage =
  | {
      protocol: typeof VIBEGRAPH_BRIDGE_PROTOCOL
      version: string
      type: 'VIBEGRAPH_HANDSHAKE_INIT'
      payload: {
        theme: StudioTheme
        chrome?: EmbedChromeMode
        repoId?: string | null
        workspacePath?: string | null
        cssVars?: EmbedCssVarMap
      }
    }
  | {
      protocol: typeof VIBEGRAPH_BRIDGE_PROTOCOL
      version: string
      type: 'VIBEGRAPH_SET_THEME'
      payload: {
        theme: StudioTheme
        cssVars?: EmbedCssVarMap
      }
    }
  | {
      protocol: typeof VIBEGRAPH_BRIDGE_PROTOCOL
      version: string
      type: 'VIBEGRAPH_SET_VISIBILITY'
      payload: { visible: boolean }
    }
  | {
      protocol: typeof VIBEGRAPH_BRIDGE_PROTOCOL
      version: string
      type: 'VIBEGRAPH_SET_REPO'
      payload: {
        repoId: string
        workspacePath?: string | null
        autoAnalyzeIfMissing?: boolean
      }
    }
  | {
      protocol: typeof VIBEGRAPH_BRIDGE_PROTOCOL
      version: string
      type: 'VIBEGRAPH_NAVIGATE'
      payload: EmbedNavigatePayload
    }
  | {
      protocol: typeof VIBEGRAPH_BRIDGE_PROTOCOL
      version: string
      type: 'VIBEGRAPH_NOTIFY_FILES_CHANGED'
      payload: {
        repoId?: string
        changedFiles: string[]
        removedFiles?: string[]
      }
    }

export type VibeGraphToHostMessage =
  | {
      protocol: typeof VIBEGRAPH_BRIDGE_PROTOCOL
      version: string
      type: 'VIBEGRAPH_READY'
      payload: {
        activeRepoId: string | null
        activeView: StudioViewTab
        nodeCount: number
        edgeCount: number
      }
    }
  | {
      protocol: typeof VIBEGRAPH_BRIDGE_PROTOCOL
      version: string
      type: 'VIBEGRAPH_HANDSHAKE_ACK'
      payload: {
        status: 'ready'
        activeRepoId: string | null
        activeView: StudioViewTab
        nodeCount: number
        edgeCount: number
      }
    }
  | {
      protocol: typeof VIBEGRAPH_BRIDGE_PROTOCOL
      version: string
      type: 'VIBEGRAPH_NODE_SELECTED'
      payload: {
        repoId: string
        nodeId: string | null
        name?: string
        qualifiedName?: string
        kind?: string
        filePath?: string
        startLine?: number
        endLine?: number
      }
    }
  | {
      protocol: typeof VIBEGRAPH_BRIDGE_PROTOCOL
      version: string
      type: 'VIBEGRAPH_OPEN_IN_EDITOR' | 'VIBEGRAPH_OPEN_SOURCE'
      payload: {
        repoId: string
        filePath: string
        startLine?: number
        endLine?: number
        symbolName?: string
      }
    }
  | {
      protocol: typeof VIBEGRAPH_BRIDGE_PROTOCOL
      version: string
      type: 'VIBEGRAPH_ASK_AI'
      payload: {
        repoId: string
        prompt: string
        context: {
          nodeId: string
          qualifiedName: string
          filePath: string
          startLine: number
          kind: string
          riskLevel?: string
          affectedCount?: number
        }
      }
    }
  | {
      protocol: typeof VIBEGRAPH_BRIDGE_PROTOCOL
      version: string
      type: 'VIBEGRAPH_IMPACT_COMPUTED'
      payload: {
        repoId: string
        target: string
        riskLevel: string
        riskScore: number
        affectedCount: number
        affectedFiles: string[]
      }
    }
  | {
      protocol: typeof VIBEGRAPH_BRIDGE_PROTOCOL
      version: string
      type: 'VIBEGRAPH_ERROR'
      payload: {
        code: string
        message: string
      }
    }

const ALLOWED_CSS_VARS: ReadonlySet<AllowedCssVarKey> = new Set([
  '--vg-bg-canvas',
  '--vg-surface-1',
  '--vg-accent',
])

const SAFE_CSS_COLOR_RE =
  /^(#[0-9a-fA-F]{3,8}|(?:rgb|rgba|hsl|hsla|oklch|oklab)\([0-9a-zA-Z.,%\s/+-]+\))$/

export function applyEmbedCssVars(cssVars?: EmbedCssVarMap | null): void {
  if (!cssVars || typeof document === 'undefined') return
  const rootStyle = document.documentElement.style
  for (const [key, value] of Object.entries(cssVars)) {
    if (!ALLOWED_CSS_VARS.has(key as AllowedCssVarKey)) continue
    if (typeof value !== 'string') continue
    const trimmed = value.trim()
    if (!SAFE_CSS_COLOR_RE.test(trimmed)) continue
    rootStyle.setProperty(key, trimmed)
  }
}

export function parseEmbedDeepLink(search?: string): EmbedDeepLinkParams {
  const raw =
    typeof search === 'string'
      ? search
      : typeof window !== 'undefined'
        ? window.location.search
        : ''
  const params = new URLSearchParams(raw)

  const embedRaw = params.get('embed')
  const embed = embedRaw === '1' || embedRaw === 'true'
  const chromeRaw = params.get('chrome')
  const chrome: EmbedChromeMode = chromeRaw === 'none' ? 'none' : 'minimal'

  const themeRaw = params.get('theme')
  const theme: StudioTheme | null =
    themeRaw === 'dark' || themeRaw === 'light' ? themeRaw : null

  const viewRaw = params.get('view')
  const view: StudioViewTab | null =
    viewRaw === 'dashboard' || viewRaw === 'graph' || viewRaw === 'diagrams'
      ? viewRaw
      : null

  const diagramRaw = params.get('diagram')
  const diagram: EmbedDiagramMode | null =
    diagramRaw === 'uml' || diagramRaw === 'elk' ? diagramRaw : null

  const lineNum = Number(params.get('line'))
  const line = Number.isInteger(lineNum) && lineNum > 0 ? lineNum : null

  const depthNum = Number(params.get('depth'))
  const depth =
    Number.isInteger(depthNum) && depthNum >= 1 && depthNum <= 5 ? depthNum : null

  const dirRaw = params.get('direction')
  const direction: ImpactDirection | null =
    dirRaw === 'upstream' || dirRaw === 'downstream' || dirRaw === 'both'
      ? dirRaw
      : null

  const profRaw = params.get('profile')
  const profile: ImpactProfile | null =
    profRaw === 'dependency' ||
    profRaw === 'structural' ||
    profRaw === 'call_graph' ||
    profRaw === 'type_data_flow'
      ? profRaw
      : null

  const cleanStr = (key: string): string | null => {
    const v = params.get(key)?.trim()
    return v ? v : null
  }

  return {
    embed,
    chrome,
    theme,
    apiBase: resolveSafeApiBaseParam(params.get('api_base')),
    repo: cleanStr('repo'),
    view,
    diagram,
    node: cleanStr('node'),
    file: cleanStr('file'),
    line,
    flow: cleanStr('flow'),
    impact: cleanStr('impact'),
    depth,
    direction,
    profile,
  }
}

export interface EmbedBridgeHandlers {
  onHandshakeInit?: (payload: Extract<HostToVibeGraphMessage, { type: 'VIBEGRAPH_HANDSHAKE_INIT' }>['payload']) => void
  onSetTheme?: (payload: Extract<HostToVibeGraphMessage, { type: 'VIBEGRAPH_SET_THEME' }>['payload']) => void
  onSetVisibility?: (visible: boolean) => void
  onSetRepo?: (payload: Extract<HostToVibeGraphMessage, { type: 'VIBEGRAPH_SET_REPO' }>['payload']) => void
  onNavigate?: (payload: EmbedNavigatePayload) => void
  onFilesChanged?: (payload: Extract<HostToVibeGraphMessage, { type: 'VIBEGRAPH_NOTIFY_FILES_CHANGED' }>['payload']) => void
}

export function postToHost(
  type: VibeGraphToHostMessage['type'],
  payload: VibeGraphToHostMessage['payload'],
): boolean {
  if (typeof window === 'undefined') return false
  if (!window.parent || window.parent === window) return false
  const targetOrigin = window.location.origin
  if (!targetOrigin || targetOrigin === 'null') return false
  try {
    window.parent.postMessage(
      {
        protocol: VIBEGRAPH_BRIDGE_PROTOCOL,
        version: VIBEGRAPH_BRIDGE_VERSION,
        type,
        payload,
      },
      targetOrigin,
    )
    return true
  } catch {
    return false
  }
}

export function isValidHostMessage(event: MessageEvent): event is MessageEvent<HostToVibeGraphMessage> {
  if (typeof window === 'undefined') return false
  if (!window.location.origin || window.location.origin === 'null') return false
  if (event.origin !== window.location.origin) return false
  if (window.parent && window.parent !== window && event.source !== window.parent) return false
  const data = event.data as Partial<HostToVibeGraphMessage> | null
  return Boolean(
    data &&
      typeof data === 'object' &&
      data.protocol === VIBEGRAPH_BRIDGE_PROTOCOL &&
      typeof data.type === 'string' &&
      data.payload &&
      typeof data.payload === 'object',
  )
}

export function attachEmbedBridge(handlers: EmbedBridgeHandlers): () => void {
  if (typeof window === 'undefined') return () => {}

  const listener = (event: MessageEvent) => {
    if (!isValidHostMessage(event)) return
    const msg = event.data
    switch (msg.type) {
      case 'VIBEGRAPH_HANDSHAKE_INIT':
        applyEmbedCssVars(msg.payload.cssVars)
        handlers.onHandshakeInit?.(msg.payload)
        break
      case 'VIBEGRAPH_SET_THEME':
        applyEmbedCssVars(msg.payload.cssVars)
        handlers.onSetTheme?.(msg.payload)
        break
      case 'VIBEGRAPH_SET_VISIBILITY':
        handlers.onSetVisibility?.(Boolean(msg.payload.visible))
        break
      case 'VIBEGRAPH_SET_REPO':
        handlers.onSetRepo?.(msg.payload)
        break
      case 'VIBEGRAPH_NAVIGATE':
        handlers.onNavigate?.(msg.payload)
        break
      case 'VIBEGRAPH_NOTIFY_FILES_CHANGED':
        handlers.onFilesChanged?.(msg.payload)
        break
    }
  }

  window.addEventListener('message', listener)
  return () => {
    window.removeEventListener('message', listener)
  }
}
