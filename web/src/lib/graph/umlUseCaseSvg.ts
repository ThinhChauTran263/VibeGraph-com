/**
 * Standards-correct OMG UML 2.5.1 As-Built Use Case SVG renderer.
 *
 * Ported directly from legacy-v1-java/vibegraph-web/src/lib/umlUseCaseSvg.ts
 * with theme awareness (Warm Carbon Dark & Warm Editorial Paper Light) and
 * client-side GraphSnapshot fallback synthesis for Demo/offline mode.
 */
import type {
  ArchitectureReport,
  GraphSnapshot,
  StudioTheme,
  UmlActor,
  UmlRelation,
  UmlUseCaseElement,
  UmlUseCaseModel,
  UmlUseCaseView,
} from '@/types/vibegraph'
import { classifyArchitecturalLayer } from './layerClassifier'

export interface UmlSvgRenderOptions {
  theme?: StudioTheme
}

interface UmlThemeTokens {
  ink: string
  mutedInk: string
  boundaryStroke: string
  fillSurface: string
  titleInk: string
}

function getUmlThemeTokens(theme: StudioTheme = 'light'): UmlThemeTokens {
  if (theme === 'dark') {
    return {
      ink: '#EAE6DF',
      mutedInk: '#A8A29E',
      boundaryStroke: '#78716C',
      fillSurface: '#1C1C19',
      titleInk: '#F2EFE9',
    }
  }
  return {
    ink: '#1C1917',
    mutedInk: '#57534E',
    boundaryStroke: '#57534E',
    fillSurface: '#FFFFFF',
    titleInk: '#1C1917',
  }
}

const PAD = 40
const ACTOR_W = 96
const ACTOR_H = 96
const ACTOR_GAP_Y = 132
const ACTOR_BODY_MID = 40
const ACTOR_BOUNDARY_GAP = 110
const UC_MIN_W = 140
const UC_H = 56
const UC_PAD_X = 26
const UC_GAP_Y = 26
const UC_COL_GAP = 56
const BOUNDARY_PAD = 44
const BOUNDARY_TITLE_H = 34
const MIN_BOUNDARY_W = 240
const EMPTY_BOUNDARY_W = 420
const CHAR_W = 7.3
const UC_MAX_CHARS = 28
const UC_LINE_H = 16
const ACTOR_MAX_CHARS = 18
const ACTOR_LINE_H = 15
const SYS_ACTOR_W = 128
const SYS_ACTOR_H = 64

const REL_ASSOCIATION = 'association'
const REL_INCLUDE = 'include'
const REL_EXTEND = 'extend'
const REL_GENERALIZATION = 'generalization'
const FAINT_THRESHOLD = 0.6

interface Box {
  cx: number
  cy: number
  w: number
  h: number
  ellipse: boolean
}

function isExternalSystem(name: string): boolean {
  return /\b(system|service|gateway|server|provider|platform|agent|webhook)\b/i.test(name ?? '')
}

function isFaint(rel: UmlRelation): boolean {
  return typeof rel.confidence === 'number' && rel.confidence < FAINT_THRESHOLD
}

function isFaintUseCase(uc: UmlUseCaseElement): boolean {
  return typeof uc.confidence === 'number' && uc.confidence < FAINT_THRESHOLD
}

function ellipseWidth(label: string): number {
  return Math.max(UC_MIN_W, Math.ceil(label.length * CHAR_W) + UC_PAD_X * 2)
}

function round(n: number): number {
  return Math.round(n * 100) / 100
}

function truncate(s: string, max: number): string {
  const v = s ?? ''
  return v.length > max ? `${v.slice(0, max - 1)}…` : v
}

function wrapLabel(s: string, perLine: number, maxLines: number): string[] {
  const text = (s ?? '').trim()
  if (text.length <= perLine) return [text]
  const words = text.split(/\s+/)
  const lines: string[] = []
  let cur = ''
  for (const w of words) {
    const candidate = cur ? `${cur} ${w}` : w
    if (candidate.length > perLine && cur) {
      lines.push(cur)
      cur = w
      if (lines.length === maxLines - 1) break
    } else {
      cur = candidate
    }
  }
  const consumed = lines.join(' ').split(/\s+/).filter(Boolean).length
  const rest = words.slice(consumed).join(' ') || cur
  lines.push(truncate(rest, perLine))
  return lines.slice(0, maxLines)
}

function esc(s: string): string {
  return (s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function exitPoint(from: Box, to: Box): [number, number] {
  const dx = to.cx - from.cx
  const dy = to.cy - from.cy
  if (dx === 0 && dy === 0) return [from.cx, from.cy]
  if (from.ellipse) {
    const rx = from.w / 2
    const ry = from.h / 2
    const t = 1 / Math.sqrt((dx * dx) / (rx * rx) + (dy * dy) / (ry * ry))
    return [from.cx + dx * t, from.cy + dy * t]
  }
  const hw = from.w / 2
  const hh = from.h / 2
  const scale = Math.min(hw / Math.abs(dx || 1e-6), hh / Math.abs(dy || 1e-6))
  return [from.cx + dx * scale, from.cy + dy * scale]
}

function buildDefs(tokens: UmlThemeTokens): string {
  return (
    `<defs>` +
    `<marker id="uml-open-arrow" markerWidth="14" markerHeight="12" refX="11" refY="5" ` +
    `orient="auto-start-reverse" markerUnits="userSpaceOnUse">` +
    `<path d="M1,1 L11,5 L1,9" fill="none" stroke="${tokens.ink}" stroke-width="1.2"/></marker>` +
    `<marker id="uml-triangle" markerWidth="18" markerHeight="16" refX="15" refY="7" ` +
    `orient="auto-start-reverse" markerUnits="userSpaceOnUse">` +
    `<path d="M1,1 L15,7 L1,13 Z" fill="${tokens.fillSurface}" stroke="${tokens.ink}" stroke-width="1.2"/></marker>` +
    `</defs>`
  )
}

function systemActorSvg(x: number, yTop: number, name: string, tokens: UmlThemeTokens): string {
  const lines = wrapLabel(name, ACTOR_MAX_CHARS, 2)
  const boxW = SYS_ACTOR_W
  const boxH = SYS_ACTOR_H
  const cy = yTop + ACTOR_BODY_MID
  const bx = x - boxW / 2
  const by = cy - boxH / 2
  const stroke = `stroke="${tokens.ink}" stroke-width="1.5"`
  const stereoY = by + 16
  const nameStartY = stereoY + 18 - (lines.length - 1) * (ACTOR_LINE_H / 2)
  const nameSvg = lines
    .map(
      (ln, i) =>
        `<text x="${x}" y="${nameStartY + i * ACTOR_LINE_H}" text-anchor="middle" font-size="13" ` +
        `fill="${tokens.ink}">${esc(ln)}</text>`,
    )
    .join('')
  return (
    `<g><title>${esc(name)}</title>` +
    `<rect x="${round(bx)}" y="${round(by)}" width="${boxW}" height="${boxH}" rx="4" fill="${tokens.fillSurface}" ${stroke}/>` +
    `<text x="${x}" y="${round(stereoY)}" text-anchor="middle" font-size="11" font-style="italic" ` +
    `fill="${tokens.mutedInk}">«system»</text>` +
    nameSvg +
    `</g>`
  )
}

function actorSvg(
  x: number,
  yTop: number,
  name: string,
  external: boolean,
  tokens: UmlThemeTokens,
): string {
  if (external) return systemActorSvg(x, yTop, name, tokens)
  const headR = 11
  const cyHead = yTop + headR
  const bodyTop = cyHead + headR
  const bodyBot = bodyTop + 26
  const armY = bodyTop + 8
  const legY = bodyBot + 22
  const labelY = legY + 18
  const stroke = `stroke="${tokens.ink}" stroke-width="1.5"`
  const lines = wrapLabel(name, ACTOR_MAX_CHARS, 2)
  const labelSvg = lines
    .map(
      (ln, i) =>
        `<text x="${x}" y="${labelY + i * ACTOR_LINE_H}" text-anchor="middle" font-size="13" ` +
        `fill="${tokens.ink}">${esc(ln)}</text>`,
    )
    .join('')
  return (
    `<g><title>${esc(name)}</title>` +
    `<circle cx="${x}" cy="${cyHead}" r="${headR}" fill="${tokens.fillSurface}" ${stroke}/>` +
    `<line x1="${x}" y1="${bodyTop}" x2="${x}" y2="${bodyBot}" ${stroke}/>` +
    `<line x1="${x - 16}" y1="${armY}" x2="${x + 16}" y2="${armY}" ${stroke}/>` +
    `<line x1="${x}" y1="${bodyBot}" x2="${x - 13}" y2="${legY}" ${stroke}/>` +
    `<line x1="${x}" y1="${bodyBot}" x2="${x + 13}" y2="${legY}" ${stroke}/>` +
    labelSvg +
    `</g>`
  )
}

function useCaseSvg(
  cx: number,
  cy: number,
  w: number,
  full: string,
  faint: boolean,
  tokens: UmlThemeTokens,
): string {
  const rx = w / 2
  const ry = UC_H / 2
  const lines = wrapLabel(full, UC_MAX_CHARS, 2)
  const startY = lines.length === 1 ? cy + 4 : cy - 4
  const ellipseExtra = faint ? ' stroke-dasharray="5 4" opacity="0.72"' : ''
  const labelFill = faint ? tokens.mutedInk : tokens.ink
  const labelSvg = lines
    .map(
      (ln, i) =>
        `<text x="${cx}" y="${startY + i * UC_LINE_H}" text-anchor="middle" font-size="13.5" ` +
        `fill="${labelFill}">${esc(ln)}</text>`,
    )
    .join('')
  return (
    `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${tokens.fillSurface}" stroke="${tokens.ink}" stroke-width="1.5"${ellipseExtra}>` +
    `<title>${esc(full)}</title></ellipse>` +
    labelSvg
  )
}

function edgeSvg(rel: UmlRelation, boxes: Map<string, Box>, tokens: UmlThemeTokens): string {
  const a = boxes.get(rel.from)
  const b = boxes.get(rel.to)
  if (!a || !b) return ''
  const [x1, y1] = exitPoint(a, b)
  const [x2, y2] = exitPoint(b, a)
  const mx = (x1 + x2) / 2
  const my = (y1 + y2) / 2
  const base = `x1="${round(x1)}" y1="${round(y1)}" x2="${round(x2)}" y2="${round(y2)}" stroke="${tokens.ink}" stroke-width="1.3"`
  switch (rel.type) {
    case REL_INCLUDE:
    case REL_EXTEND: {
      const stereo = rel.type === REL_INCLUDE ? '«include»' : '«extend»'
      const nearVertical = Math.abs(x2 - x1) < 40
      const lx = nearVertical ? mx + 8 : mx
      const ly = nearVertical ? my : my - 4
      const anchor = nearVertical ? 'start' : 'middle'
      return (
        `<line ${base} stroke-dasharray="6 4" marker-end="url(#uml-open-arrow)"/>` +
        `<text x="${round(lx)}" y="${round(ly)}" text-anchor="${anchor}" font-size="11" ` +
        `font-style="italic" fill="${tokens.mutedInk}">${stereo}</text>`
      )
    }
    case REL_GENERALIZATION:
      return `<line ${base} marker-end="url(#uml-triangle)"/>`
    case REL_ASSOCIATION:
    default: {
      const faint = isFaint(rel) ? ' stroke-dasharray="2 3" opacity="0.6"' : ''
      return `<line ${base}${faint}/>`
    }
  }
}

export function renderUmlUseCaseSvg(
  model: UmlUseCaseModel,
  options: UmlSvgRenderOptions = {},
): string {
  const tokens = getUmlThemeTokens(options.theme ?? 'light')
  const actors = model.actors ?? []
  const useCases = model.useCases ?? []
  const relations = model.relations ?? []

  const left = actors.filter((a) => !isExternalSystem(a.name))
  const right = actors.filter((a) => isExternalSystem(a.name))
  const actorOrder = [...left, ...right]
  const actorIdx = new Map(actorOrder.map((a, i) => [a.id, i]))

  const primaryOf = (ucId: string): number => {
    let best = Number.POSITIVE_INFINITY
    for (const r of relations) {
      if (r.type === REL_ASSOCIATION && r.to === ucId) {
        const idx = actorIdx.get(r.from)
        if (idx !== undefined && idx < best) best = idx
      }
    }
    return best
  }

  const actorSorted = useCases
    .map((uc, i) => ({ uc, i, p: primaryOf(uc.id) }))
    .sort((a, b) => (a.p !== b.p ? a.p - b.p : a.i - b.i))
    .map((e) => e.uc)

  const depTargets = new Map<string, string[]>()
  for (const r of relations) {
    if (r.type === REL_INCLUDE || r.type === REL_EXTEND) {
      const list = depTargets.get(r.from) ?? []
      list.push(r.to)
      depTargets.set(r.from, list)
    }
  }
  const byId = new Map(actorSorted.map((uc) => [uc.id, uc]))
  const emitted = new Set<string>()
  const ordered: UmlUseCaseElement[] = []
  const emit = (uc: UmlUseCaseElement): void => {
    if (emitted.has(uc.id)) return
    emitted.add(uc.id)
    ordered.push(uc)
    for (const targetId of depTargets.get(uc.id) ?? []) {
      const target = byId.get(targetId)
      if (target) emit(target)
    }
  }
  for (const uc of actorSorted) emit(uc)

  const count = ordered.length
  const numCols = count > 18 ? 3 : count > 8 ? 2 : 1
  const rows = Math.max(1, Math.ceil(count / numCols))
  const colW: number[] = Array.from({ length: numCols }, () => UC_MIN_W)
  for (let k = 0; k < count; k += 1) {
    const colIdx = Math.min(numCols - 1, Math.floor(k / rows))
    const longest = wrapLabel(ordered[k]!.name, UC_MAX_CHARS, 2).reduce(
      (m, ln) => Math.max(m, ln.length),
      0,
    )
    colW[colIdx] = Math.max(colW[colIdx]!, ellipseWidth('x'.repeat(longest)))
  }

  const bx0 = PAD + ACTOR_W + ACTOR_BOUNDARY_GAP
  const by0 = PAD
  const innerH = rows * UC_H + (rows - 1) * UC_GAP_Y
  const boundaryH = BOUNDARY_TITLE_H + BOUNDARY_PAD * 2 + innerH
  const innerW =
    colW.reduce((sum, w) => sum + w, 0) + Math.max(0, numCols - 1) * UC_COL_GAP
  const isEmpty = count === 0 && actors.length === 0
  const minBoundaryW = isEmpty ? EMPTY_BOUNDARY_W : MIN_BOUNDARY_W
  const boundaryW = Math.max(minBoundaryW, BOUNDARY_PAD * 2 + innerW)
  const boundaryRight = bx0 + boundaryW
  const boundaryBottom = by0 + boundaryH

  const colX: number[] = []
  let curX = bx0 + BOUNDARY_PAD
  for (let c = 0; c < numCols; c += 1) {
    colX.push(curX)
    curX += colW[c]! + UC_COL_GAP
  }
  const boxes = new Map<string, Box>()
  const ucParts: string[] = []
  for (let k = 0; k < count; k += 1) {
    const uc = ordered[k]!
    const colIdx = Math.min(numCols - 1, Math.floor(k / rows))
    const rowIdx = k - colIdx * rows
    const w = colW[colIdx]!
    const cx = colX[colIdx]! + w / 2
    const cy = by0 + BOUNDARY_TITLE_H + BOUNDARY_PAD + UC_H / 2 + rowIdx * (UC_H + UC_GAP_Y)
    boxes.set(uc.id, { cx, cy, w, h: UC_H, ellipse: true })
    ucParts.push(useCaseSvg(cx, cy, w, uc.name, isFaintUseCase(uc), tokens))
  }

  const actorParts: string[] = []
  const centroidY = (actorId: string): number => {
    const ys: number[] = []
    for (const r of relations) {
      if (r.from === actorId) {
        const target = boxes.get(r.to)
        if (target) ys.push(target.cy)
      }
    }
    if (ys.length === 0) return by0 + boundaryH / 2
    return ys.reduce((s, v) => s + v, 0) / ys.length
  }

  const placeColumn = (group: UmlActor[], x: number) => {
    const desired = group.map((a) => ({ a, y: centroidY(a.id) })).sort((p, q) => p.y - q.y)
    for (let i = 1; i < desired.length; i += 1) {
      const minY = desired[i - 1]!.y + ACTOR_GAP_Y
      if (desired[i]!.y < minY) desired[i]!.y = minY
    }
    for (const { a, y } of desired) {
      const top = y - ACTOR_BODY_MID
      const external = isExternalSystem(a.name)
      const w = external ? SYS_ACTOR_W : ACTOR_W
      boxes.set(a.id, { cx: x, cy: y, w, h: ACTOR_H, ellipse: false })
      actorParts.push(actorSvg(x, top, a.name, external, tokens))
    }
  }

  placeColumn(left, PAD + ACTOR_W / 2)
  const rightX = boundaryRight + ACTOR_BOUNDARY_GAP + ACTOR_W / 2
  placeColumn(right, rightX)

  const edgeParts: string[] = []
  for (const r of relations) {
    const part = edgeSvg(r, boxes, tokens)
    if (part) edgeParts.push(part)
  }

  const rightmost = right.length > 0 ? rightX + ACTOR_W / 2 : boundaryRight
  const totalW = rightmost + PAD
  let lowestActor = boundaryBottom
  for (const a of [...left, ...right]) {
    const box = boxes.get(a.id)
    if (box) lowestActor = Math.max(lowestActor, box.cy - ACTOR_BODY_MID + ACTOR_H)
  }
  const totalH = Math.max(boundaryBottom, lowestActor) + PAD

  const boundary =
    `<rect x="${bx0}" y="${by0}" width="${boundaryW}" height="${boundaryH}" rx="6" ` +
    `fill="none" stroke="${tokens.boundaryStroke}" stroke-width="1.5"/>` +
    `<text x="${bx0 + 14}" y="${by0 + 24}" font-size="15" font-weight="600" fill="${tokens.titleInk}">` +
    `${esc(model.systemName || 'System')}</text>`

  const emptyNote =
    count === 0 && actorOrder.length === 0
      ? `<text x="${round(bx0 + boundaryW / 2)}" y="${round(by0 + boundaryH / 2 - 8)}" ` +
        `text-anchor="middle" font-size="14" fill="${tokens.mutedInk}">No business use cases detected</text>` +
        `<text x="${round(bx0 + boundaryW / 2)}" y="${round(by0 + boundaryH / 2 + 14)}" ` +
        `text-anchor="middle" font-size="12" fill="${tokens.mutedInk}">` +
        `This project exposes no API endpoints to infer use cases from</text>`
      : ''

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(totalW)}" height="${Math.ceil(totalH)}" ` +
    `viewBox="0 0 ${Math.ceil(totalW)} ${Math.ceil(totalH)}" role="img" data-test="uml-usecase-svg" ` +
    `font-family="'IBM Plex Sans', system-ui, sans-serif">` +
    buildDefs(tokens) +
    boundary +
    emptyNote +
    edgeParts.join('') +
    ucParts.join('') +
    actorParts.join('') +
    `</svg>`
  )
}

/**
 * Synthesizes an OMG UML 2.5.1 Use Case model client-side from GraphSnapshot
 * when in standalone Demo mode or when `/api/v1/architecture` is unavailable.
 */
export function buildClientUmlUseCaseModel(
  snapshot: GraphSnapshot,
  architecture?: ArchitectureReport | null,
): UmlUseCaseModel {
  if (
    architecture?.umlUseCase &&
    (architecture.umlUseCase.useCases.length > 0 || architecture.umlUseCase.actors.length > 0)
  ) {
    const existingViews = architecture.umlUseCase.views ?? []
    return {
      ...architecture.umlUseCase,
      views:
        existingViews.length > 0
          ? existingViews
          : synthesizeViews(architecture.umlUseCase.actors, architecture.umlUseCase.useCases, architecture.umlUseCase.relations),
    }
  }

  const nodes = snapshot.nodes
  const edges = snapshot.edges
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const actors: UmlActor[] = []
  const actorSeen = new Set<string>()
  const useCases: UmlUseCaseElement[] = []
  const ucSeen = new Set<string>()
  const relations: UmlRelation[] = []
  const warnings: string[] = []

  const ensureActor = (id: string, name: string) => {
    if (actorSeen.has(id)) return
    actorSeen.add(id)
    actors.push({ id, name, confidence: 0.9 })
  }

  const routeNodes = nodes.filter((n) => n.kind === 'route').slice(0, 16)
  if (routeNodes.length > 0) {
    for (const rnode of routeNodes) {
      const lower = rnode.name.toLowerCase()
      const actor = lower.includes('mcp')
        ? { id: 'actor_ai_agent', name: 'AI Coding Agent' }
        : lower.includes('webhook')
          ? { id: 'actor_webhook', name: 'External Webhook System' }
          : { id: 'actor_api_consumer', name: 'API Consumer' }
      ensureActor(actor.id, actor.name)

      const ucId = `uc_${rnode.id}`
      if (!ucSeen.has(ucId)) {
        ucSeen.add(ucId)
        useCases.push({
          id: ucId,
          name: rnode.name.split('.').pop() ?? rnode.name,
          domain: classifyArchitecturalLayer(rnode),
          source: rnode.qualified_name,
          confidence: 0.94,
        })
      }
      relations.push({ from: actor.id, to: ucId, type: 'association', confidence: 0.92 })

      for (const edge of edges) {
        if (edge.source_id === rnode.id && edge.kind === 'calls') {
          const callee = byId.get(edge.target_id)
          if (!callee) continue
          const svcId = `uc_svc_${callee.id}`
          if (!ucSeen.has(svcId) && useCases.length < 20) {
            ucSeen.add(svcId)
            useCases.push({
              id: svcId,
              name: callee.name.split('.').pop() ?? callee.name,
              domain: classifyArchitecturalLayer(callee),
              source: callee.qualified_name,
              confidence: 0.56,
            })
            relations.push({ from: ucId, to: svcId, type: 'include', confidence: 0.58 })
          }
        }
      }
    }
  }

  for (const proc of snapshot.processes.slice(0, 6)) {
    const entryNode = byId.get(proc.entry_point_id)
    const entryKind = proc.entry_kind.toLowerCase()
    const actor = entryKind.includes('mcp')
      ? { id: 'actor_ai_agent', name: 'AI Coding Agent' }
      : entryKind.includes('webhook') || entryKind.includes('n8n')
        ? { id: 'actor_n8n', name: 'n8n Automation Gateway' }
        : entryKind.includes('payment') || entryKind.includes('partner')
          ? { id: 'actor_client', name: 'Wallet User' }
          : { id: 'actor_operator', name: 'Platform Engineer' }
    ensureActor(actor.id, actor.name)

    const ucId = `uc_proc_${proc.process_id}`
    if (!ucSeen.has(ucId)) {
      ucSeen.add(ucId)
      useCases.push({
        id: ucId,
        name: proc.label,
        domain: entryNode ? classifyArchitecturalLayer(entryNode) : 'FLOW',
        source: entryNode?.qualified_name ?? proc.process_id,
        confidence: 0.88,
      })
    }
    relations.push({ from: actor.id, to: ucId, type: 'association', confidence: 0.88 })
  }

  if (useCases.length === 0) {
    warnings.push(
      'No HTTP endpoints were found; inferred use cases from exported controller/service entrypoints.',
    )
    ensureActor('actor_operator', 'System Operator')
    for (const n of nodes.filter((item) => item.is_exported && item.kind !== 'file').slice(0, 12)) {
      const ucId = `uc_sym_${n.id}`
      ucSeen.add(ucId)
      useCases.push({
        id: ucId,
        name: n.name,
        domain: classifyArchitecturalLayer(n),
        source: n.qualified_name,
        confidence: 0.7,
      })
      relations.push({ from: 'actor_operator', to: ucId, type: 'association', confidence: 0.7 })
    }
  }

  const views = synthesizeViews(actors, useCases, relations)
  return {
    systemName: snapshot.repo_id,
    actors,
    useCases,
    relations,
    views,
    warnings,
    mermaidSyntax: `flowchart LR\n  %% Synthesized ${useCases.length} use cases across ${actors.length} actors`,
  }
}

function classifyUmlSubsystem(uc: UmlUseCaseElement): string {
  if (uc.domain && uc.domain.trim() && !['ROUTE', 'CORE', 'FLOW'].includes(uc.domain.toUpperCase())) {
    return uc.domain.trim()
  }
  const src = (uc.source ?? uc.sourceEndpoint ?? uc.name ?? '').trim()
  const apiMatch = /\/api\/(?:v\d+\/)?([a-zA-Z0-9_-]+)/i.exec(src)
  if (apiMatch && apiMatch[1]) {
    const seg = apiMatch[1].toLowerCase()
    const langLabels: Record<string, string> = {
      c: 'C / Codec',
      cpp: 'C++ / Quotes',
      cs: 'C# / Tax',
      go: 'Go / Dispatch',
      java: 'Java / Orders',
      js: 'JS / Cart',
      kt: 'Kotlin / Risk',
      php: 'PHP / Fraud',
      py: 'Python / Ledger',
      rb: 'Ruby / Shipments',
      rs: 'Rust / Checkout',
      swift: 'Swift / Receipts',
      ts: 'TypeScript / Billing',
    }
    return langLabels[seg] ?? `${seg.charAt(0).toUpperCase()}${seg.slice(1)} Endpoints`
  }
  const tokens = src.split(/[.:/\s]+/).filter(Boolean)
  const meaningful = tokens.find(
    (t) => !['showcase', 'com', 'vibegraph', 'fin', 'api', 'http', 'get', 'post', 'put', 'delete', 'any'].includes(t.toLowerCase()),
  )
  return meaningful ? `${meaningful} Domain` : 'Core Services'
}

export function synthesizeViews(
  actors: UmlActor[],
  useCases: UmlUseCaseElement[],
  relations: UmlRelation[],
): UmlUseCaseView[] {
  const ucMap = new Map(useCases.map((u) => [u.id, u]))
  const actorMap = new Map(actors.map((a) => [a.id, a]))
  const views: UmlUseCaseView[] = []

  const buildSliceView = (
    viewType: 'actor' | 'domain',
    title: string,
    seedIds: Set<string>,
  ): UmlUseCaseView | null => {
    const expandedIds = new Set(seedIds)
    for (const r of relations) {
      if ((r.type === 'include' || r.type === 'extend') && seedIds.has(r.from)) {
        expandedIds.add(r.to)
      }
    }
    const viewUcs = Array.from(expandedIds)
      .map((id) => ucMap.get(id))
      .filter((u): u is UmlUseCaseElement => Boolean(u))
    if (viewUcs.length === 0) return null

    const viewActorIds = new Set<string>()
    for (const r of relations) {
      if (r.type === 'association' && expandedIds.has(r.to) && actorMap.has(r.from)) {
        viewActorIds.add(r.from)
      }
    }
    const viewActors = Array.from(viewActorIds)
      .map((id) => actorMap.get(id))
      .filter((a): a is UmlActor => Boolean(a))
    const viewRels = relations.filter(
      (r) =>
        (viewActorIds.has(r.from) && expandedIds.has(r.to)) ||
        (expandedIds.has(r.from) && expandedIds.has(r.to)),
    )
    return {
      viewType,
      title,
      actors: viewActors,
      useCases: viewUcs,
      relations: viewRels,
    }
  }

  if (useCases.length > 6) {
    const includedOnlyIds = new Set(
      relations
        .filter((r) => r.type === 'include' || r.type === 'extend')
        .map((r) => r.to),
    )
    const associatedIds = new Set(
      relations.filter((r) => r.type === 'association').map((r) => r.to),
    )
    const primaryUcs = useCases.filter((u) => associatedIds.has(u.id) || !includedOnlyIds.has(u.id))
    const buckets = new Map<string, Set<string>>()
    for (const uc of primaryUcs) {
      const key = classifyUmlSubsystem(uc)
      if (!buckets.has(key)) buckets.set(key, new Set())
      buckets.get(key)!.add(uc.id)
    }

    const overflow = new Set<string>()
    for (const [title, ids] of buckets.entries()) {
      const slice = buildSliceView('domain', title, ids)
      if (!slice) continue
      if (slice.useCases.length >= 2 || buckets.size <= 6) {
        views.push(slice)
      } else {
        for (const id of ids) overflow.add(id)
      }
    }
    if (overflow.size > 0) {
      const extra = buildSliceView('domain', 'Additional Endpoints', overflow)
      if (extra) views.push(extra)
    }
  }

  if (actors.length > 1 || views.length === 0) {
    for (const actor of actors) {
      const directUcIds = new Set(
        relations
          .filter((r) => r.from === actor.id && r.type === 'association')
          .map((r) => r.to),
      )
      const actorView = buildSliceView('actor', `Actor: ${actor.name}`, directUcIds)
      if (actorView && actorView.useCases.length > 0) {
        views.push({ ...actorView, actors: [actor] })
      }
    }
  }

  return views
}
