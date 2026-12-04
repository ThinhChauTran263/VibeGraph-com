/**
 * Pure zero-dependency architectural layer classifier for VibeGraph symbols.
 * Extracted from `graphAdapter.ts` so `studioStore` and `elkArchitectureLayout`
 * never pull `graphology` (`vendor-sigma`) into the initial entry bundle.
 */
import type { SymbolNode } from '@/types/vibegraph'

export type LayerClassifiableNode = Pick<
  SymbolNode,
  'kind' | 'name' | 'qualified_name' | 'file_path' | 'language'
> & { metadata?: SymbolNode['metadata'] }

export function classifyArchitecturalLayer(node: LayerClassifiableNode): string {
  if (node.kind === 'route') return 'ROUTE'
  const springLayer = node.metadata?.springLayer
  if (springLayer) {
    const up = springLayer.toUpperCase()
    if (up.includes('CONTROLLER')) return 'CONTROLLER'
    if (up.includes('SERVICE')) return 'SERVICE'
    if (up.includes('REPOSITORY')) return 'REPOSITORY'
  }

  const fp = node.file_path.toLowerCase()
  const nm = node.name.toLowerCase()
  const qn = node.qualified_name.toLowerCase()

  if (
    fp.includes('/test/') ||
    fp.includes('/tests/') ||
    fp.includes('__tests__') ||
    nm.startsWith('test_') ||
    nm.endsWith('test')
  ) {
    return 'TEST'
  }
  if (
    nm.includes('controller') ||
    nm.includes('handler') ||
    nm.includes('router') ||
    fp.includes('/controller') ||
    fp.includes('/routes') ||
    fp.includes('/api/') ||
    qn.includes('controller')
  ) {
    return 'CONTROLLER'
  }
  if (
    nm.includes('service') ||
    nm.includes('engine') ||
    nm.includes('guard') ||
    nm.includes('analyzer') ||
    nm.includes('scorer') ||
    fp.includes('/service') ||
    fp.includes('/engine')
  ) {
    return 'SERVICE'
  }
  if (
    nm.includes('repository') ||
    nm.includes('store') ||
    nm.includes('dao') ||
    nm.includes('ledger') ||
    nm.includes('sink') ||
    fp.includes('/repository') ||
    fp.includes('/storage')
  ) {
    return 'REPOSITORY'
  }
  if (
    fp.includes('web/') ||
    fp.endsWith('.vue') ||
    fp.endsWith('.svelte') ||
    fp.endsWith('.tsx') ||
    fp.includes('/components/') ||
    fp.includes('clients/')
  ) {
    return 'UI'
  }
  if (
    ['json', 'yaml', 'toml', 'hcl', 'dockerfile', 'make', 'cmake'].includes(node.language) ||
    nm.includes('config') ||
    fp.includes('/config')
  ) {
    return 'CONFIG'
  }
  if (['class', 'interface', 'struct', 'enum', 'trait'].includes(node.kind)) {
    return 'DOMAIN'
  }
  return 'CORE'
}
