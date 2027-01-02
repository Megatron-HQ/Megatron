import type { QueryClient } from '@tanstack/react-query'
import type { ScanSummary } from '../../../shared/ipc'
import { MCP_USAGE_QUERY_KEY } from './mcp-usage-query'
import { USAGE_PROJECTS_QUERY_KEY } from './use-usage-projects'

const SCAN_QUERY_KEYS = [
  'skills',
  'folders',
  'projects',
  'skill-meta',
  'skill-files',
  'agents',
  'agent-activity',
  'agent-run-detail',
  'agent-instructions',
  'plugins',
  'plugin-detail',
  // MCP rows hold call counts too, so they refresh after every scan, not only full ones.
  'mcp-servers',
  'mcp-detail',
  'health',
  'config'
]
const USAGE_QUERY_KEYS = ['usage', 'skill-history', 'usage-skill-invocations']
const INVENTORY_SOURCE_NAMES = new Set([
  'scanSkills',
  'scanAgents',
  'scanPluginRegistry',
  'scanMcpDeclarations',
  'runLinter'
])

export async function refreshScanQueries(
  client: QueryClient,
  throwOnError = false,
  summary?: ScanSummary
): Promise<void> {
  const inventoryOnly =
    summary !== undefined &&
    summary.sources.length > 0 &&
    summary.sources.every((source) => INVENTORY_SOURCE_NAMES.has(source.name))
  const queryKeys: ReadonlyArray<readonly string[]> = [
    ...(inventoryOnly ? SCAN_QUERY_KEYS : [...SCAN_QUERY_KEYS, ...USAGE_QUERY_KEYS]).map((key) => [
      key
    ]),
    // The first credits calls by the Declarations an inventory scan rereads (docs/mcp-servers.md);
    // the second says which project folders are there and can be read.
    ...(inventoryOnly ? [MCP_USAGE_QUERY_KEY, USAGE_PROJECTS_QUERY_KEY] : [])
  ]
  await Promise.all(
    queryKeys.map((queryKey) => client.invalidateQueries({ queryKey }, { throwOnError }))
  )
}
