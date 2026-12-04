/**
 * Authentic project directory/file tree builder for the Explorer panel.
 *
 * Pure & framework-free. Mirrors the real nested project directory hierarchy
 * (starting from the project root folder when provided) without silently
 * unwrapping top-level directories, while preserving exact node selection
 * and instant path filtering.
 */
import type { ExplorerFileEntry, LanguageId, SymbolNode } from '@/types/vibegraph'

export interface FileTreeNode {
  kind: 'folder' | 'file'
  isRoot?: boolean
  name: string
  path: string
  fullPath: string
  language?: LanguageId
  primaryNodeId?: string
  symbolCount: number
  children: FileTreeNode[]
}

interface RawDir {
  name: string
  path: string
  folders: Map<string, RawDir>
  files: FileTreeNode[]
}

function normalizePath(p: string | null | undefined): string {
  if (typeof p !== 'string' || !p) return ''
  return p.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+/g, '/')
}

/** Pick the most informative representative symbol for a file when clicked in Explorer. */
function pickPrimarySymbol(symbols: SymbolNode[]): SymbolNode {
  const rank = (kind: string): number => {
    switch (kind) {
      case 'class':
      case 'interface':
      case 'struct':
      case 'trait':
        return 0
      case 'route':
        return 1
      case 'enum':
        return 2
      case 'function':
      case 'method':
        return 3
      case 'file':
        return 4
      default:
        return 5
    }
  }
  return [...symbols].sort((a, b) => rank(a.kind) - rank(b.kind) || a.start_line - b.start_line)[0]!
}

function insertPath(
  root: RawDir,
  rawFilePath: string,
  language: LanguageId,
  primaryNodeId: string,
  symbolCount: number,
): void {
  const norm = normalizePath(rawFilePath)
  if (!norm) return
  const parts = norm.split('/').filter(Boolean)
  if (parts.length === 0) return

  let dir = root
  let acc = ''
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i]!
    acc = acc ? `${acc}/${seg}` : seg
    let next = dir.folders.get(seg)
    if (!next) {
      next = { name: seg, path: acc, folders: new Map(), files: [] }
      dir.folders.set(seg, next)
    }
    dir = next
  }

  const fileName = parts[parts.length - 1]!
  const fullPath = norm
  if (!dir.files.some((f) => f.fullPath === fullPath)) {
    dir.files.push({
      kind: 'file',
      name: fileName,
      path: fullPath,
      fullPath,
      language,
      primaryNodeId,
      symbolCount,
      children: [],
    })
  }
}

/** Compact chains where a folder contains only one child folder and zero files. */
function finalizeDir(dir: RawDir, compactChains: boolean): FileTreeNode[] {
  const folderNodes: FileTreeNode[] = []
  for (const child of dir.folders.values()) {
    let curr = child
    let label = child.name
    if (compactChains) {
      while (curr.files.length === 0 && curr.folders.size === 1) {
        const only = curr.folders.values().next().value as RawDir
        // Cap compaction at 3 segments so labels fit cleanly inside 280px rail
        if (label.split('/').length >= 3) break
        label = `${label}/${only.name}`
        curr = only
      }
    }
    const children = finalizeDir(curr, compactChains)
    const symbolCount = children.reduce((acc, c) => acc + c.symbolCount, 0)
    folderNodes.push({
      kind: 'folder',
      name: label,
      path: curr.path,
      fullPath: curr.path,
      symbolCount,
      children,
    })
  }

  folderNodes.sort((a, b) => a.name.localeCompare(b.name))
  const sortedFiles = [...dir.files].sort((a, b) => a.name.localeCompare(b.name))
  return [...folderNodes, ...sortedFiles]
}

export function buildFileTreeFromNodes(
  nodes: SymbolNode[],
  explorerFiles?: ExplorerFileEntry[] | null,
  compactChains = false,
  rootFolderName?: string | null,
): FileTreeNode[] {
  const root: RawDir = { name: '', path: '', folders: new Map(), files: [] }

  // Group graph nodes by normalized file path
  const byFile = new Map<string, SymbolNode[]>()
  for (const node of nodes) {
    if (!node.file_path) continue
    const key = normalizePath(node.file_path)
    const list = byFile.get(key)
    if (list) list.push(node)
    else byFile.set(key, [node])
  }

  // Merge backend explorer file list (covers files even when graph is capped/filtered)
  const seen = new Set<string>()
  if (explorerFiles && explorerFiles.length > 0) {
    for (const entry of explorerFiles) {
      const rawPath = entry.file_path ?? entry.path ?? ''
      const key = normalizePath(rawPath)
      if (!key || seen.has(key)) continue
      seen.add(key)
      const matched = byFile.get(key)
      const primary = matched ? pickPrimarySymbol(matched) : null
      insertPath(
        root,
        key,
        (entry.language as LanguageId) || primary?.language || 'unknown',
        entry.primary_node_id || primary?.id || key,
        Math.max(entry.symbol_count ?? 0, matched?.filter((n) => n.kind !== 'file').length ?? 0),
      )
    }
  }

  for (const [key, list] of byFile) {
    if (seen.has(key)) continue
    seen.add(key)
    const primary = pickPrimarySymbol(list)
    const nonFileCount = list.filter((n) => n.kind !== 'file').length
    insertPath(root, key, primary.language, primary.id, nonFileCount)
  }

  const top = finalizeDir(root, compactChains)
  if (top.length === 0) return []

  const trimmedRoot = rootFolderName?.trim()
  if (!trimmedRoot) return top

  if (top.length === 1 && top[0]!.kind === 'folder' && top[0]!.name === trimmedRoot) {
    return [{ ...top[0]!, isRoot: true }]
  }

  const symbolCount = top.reduce((acc, c) => acc + c.symbolCount, 0)
  return [
    {
      kind: 'folder',
      isRoot: true,
      name: trimmedRoot,
      path: `__root__/${trimmedRoot}`,
      fullPath: trimmedRoot,
      symbolCount,
      children: top,
    },
  ]
}

export function collectFolderPaths(tree: FileTreeNode[]): string[] {
  const out: string[] = []
  const stack = [...tree]
  while (stack.length > 0) {
    const item = stack.pop()!
    if (item.kind === 'folder') {
      out.push(item.path)
      for (const child of item.children) stack.push(child)
    }
  }
  return out
}

export function countTreeFiles(tree: FileTreeNode[]): number {
  let count = 0
  const stack = [...tree]
  while (stack.length > 0) {
    const item = stack.pop()!
    if (item.kind === 'file') count += 1
    else for (const child of item.children) stack.push(child)
  }
  return count
}

export function filterFileTree(
  tree: FileTreeNode[],
  rawQuery: string,
): { tree: FileTreeNode[]; expand: Set<string> } {
  const q = rawQuery.trim().toLowerCase()
  if (!q) return { tree, expand: new Set() }

  const expand = new Set<string>()
  function walk(nodes: FileTreeNode[]): FileTreeNode[] {
    const result: FileTreeNode[] = []
    for (const node of nodes) {
      if (node.kind === 'file') {
        if (
          node.name.toLowerCase().includes(q) ||
          node.fullPath.toLowerCase().includes(q)
        ) {
          result.push(node)
        }
      } else {
        const folderSelfMatch = !node.isRoot && node.name.toLowerCase().includes(q)
        const matchingChildren = folderSelfMatch ? node.children : walk(node.children)
        if (matchingChildren.length > 0) {
          expand.add(node.path)
          result.push({ ...node, children: matchingChildren })
        }
      }
    }
    return result
  }

  return { tree: walk(tree), expand }
}
