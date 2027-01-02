import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import type { ScanSummary } from '../../../shared/ipc'
import { refreshScanQueries } from './refresh-scan-queries'

function populatedClient(): QueryClient {
  const client = new QueryClient()
  for (const key of [
    'skills',
    'projects',
    'plugins',
    'skill-files',
    'usage',
    'skill-history',
    'usage-skill-invocations',
    'mcp-servers',
    'mcp-detail',
    'health',
    'config',
    'agents',
    'agent-activity',
    'agent-run-detail',
    'agent-instructions'
  ]) {
    client.setQueryData([key], { available: true })
  }
  client.setQueryData(['usage', 'projects'], { available: true })
  return client
}

describe('scan query refresh scope', () => {
  it('refreshes live inventory without invalidating an open Usage or historical activity query', async () => {
    const client = populatedClient()
    const summary: ScanSummary = {
      outcome: 'complete',
      completedAt: '2026-11-05T00:00:00.000Z',
      sources: ['scanSkills', 'scanPluginRegistry', 'runLinter'].map((name) => ({
        name,
        status: 'complete'
      }))
    }

    await refreshScanQueries(client, false, summary)

    expect(client.getQueryState(['skills'])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['projects'])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['plugins'])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['skill-files'])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['health'])?.isInvalidated).toBe(true)
    // A changed file changes which agent a run belongs to.
    for (const key of ['agents', 'agent-activity', 'agent-run-detail', 'agent-instructions'])
      expect(client.getQueryState([key])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['usage'])?.isInvalidated).toBe(false)
    // A folder that came, went or was granted changes its project’s state.
    expect(client.getQueryState(['usage', 'projects'])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['skill-history'])?.isInvalidated).toBe(false)
    expect(client.getQueryState(['usage-skill-invocations'])?.isInvalidated).toBe(false)
    client.clear()
  })

  it('continues refreshing Usage after a full scan or an explicit manual refresh', async () => {
    for (const summary of [
      undefined,
      {
        outcome: 'complete' as const,
        completedAt: '2026-11-05T00:00:00.000Z',
        sources: [{ name: 'scanTranscripts', status: 'complete' as const }]
      }
    ]) {
      const client = populatedClient()
      await refreshScanQueries(client, false, summary)
      expect(client.getQueryState(['usage'])?.isInvalidated).toBe(true)
      expect(client.getQueryState(['skill-history'])?.isInvalidated).toBe(true)
      client.clear()
    }
  })

  // The MCP pass joined inventory scans in #40; a scan of only inventory sources stays inventory.
  it('treats an inventory scan with the MCP pass as inventory, and refreshes MCP views', async () => {
    const client = populatedClient()
    const summary: ScanSummary = {
      outcome: 'complete',
      completedAt: '2026-11-05T00:00:00.000Z',
      sources: [
        'scanSkills',
        'scanAgents',
        'scanPluginRegistry',
        'scanMcpDeclarations',
        'runLinter'
      ].map((name) => ({ name, status: 'complete' }))
    }

    await refreshScanQueries(client, false, summary)

    expect(client.getQueryState(['mcp-servers'])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['mcp-detail'])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['usage'])?.isInvalidated).toBe(false)
    client.clear()
  })

  // A changed Declaration can move calls to another server, so Usage's MCP panel follows the MCP
  // views; the rest of Usage stays put.
  it("refreshes Usage's MCP panel after an inventory scan without refreshing the overview", async () => {
    const client = populatedClient()
    client.setQueryData(['usage', 'mcp'], { available: true })
    const summary: ScanSummary = {
      outcome: 'complete',
      completedAt: '2026-11-05T00:00:00.000Z',
      sources: [{ name: 'scanMcpDeclarations', status: 'complete' }]
    }

    await refreshScanQueries(client, false, summary)

    expect(client.getQueryState(['usage', 'mcp'])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['usage'])?.isInvalidated).toBe(false)
    client.clear()
  })
})
