import type Database from 'better-sqlite3'
import { describe, expect, it, vi } from 'vitest'
import { runAllScans, selectScanTasks, type ScanTask } from './scan-all'
import type { ScanWorkerProgress } from '../../shared/ipc'

const database = {} as Database.Database

describe('runAllScans', () => {
  it.each(['complete', 'partial'])(
    'carries repo findings through %s and later failure',
    (status) => {
      const findings = {
        worktrees: [{ path: '/wt', canonical: '/a' }],
        canonicalCheckouts: [{ path: '/a', repository: '1:2:3' }]
      }
      const progress: ScanWorkerProgress[] = []
      const result = runAllScans(
        database,
        [
          () => ({ status, findings }),
          () => {
            throw new Error('later')
          }
        ],
        undefined,
        (entry) => progress.push(entry)
      )
      expect(result.findings).toEqual(findings)
      expect(progress[1]).toMatchObject({ findings })
      expect(runAllScans(database, [() => undefined]).findings).toBeUndefined()
    }
  )
  it('limits live inventory refreshes to inventory and linting sources', () => {
    const tasks = [
      'scanTranscripts',
      'archiveTokens',
      'scanPromptHistory',
      'archivePrompts',
      'scanSkills',
      'scanAgents',
      'scanPluginRegistry',
      'scanMcpDeclarations',
      'runLinter'
    ].map((name) => ({ name, run: () => undefined }))
    expect(selectScanTasks('inventory', tasks).map((task) => task.name)).toEqual([
      'scanSkills',
      'scanAgents',
      'scanPluginRegistry',
      'scanMcpDeclarations',
      'runLinter'
    ])
    // A plugin change moves which plugin MCP servers duplicate a Declaration.
    expect(selectScanTasks('plugins', tasks).map((task) => task.name)).toEqual([
      'scanPluginRegistry',
      'scanMcpDeclarations'
    ])
    expect(selectScanTasks('all', tasks)).toEqual(tasks)
  })
  it('keeps source identifiers stable when the bundle renames its callback functions', () => {
    const result = runAllScans(database, [
      { name: 'scanTranscripts', run: () => ({ status: 'complete' }) }
    ])
    expect(result.sources).toMatchObject([{ name: 'scanTranscripts', status: 'complete' }])
  })
  it('publishes committed source results before beginning the next source', () => {
    const progress: unknown[] = []
    let beforeSkills: unknown[] = []
    function transcripts(): unknown {
      return { status: 'complete' }
    }
    function skills(): never {
      beforeSkills = [...progress]
      throw new Error('Skills unavailable')
    }
    const result = runAllScans(database, [transcripts, skills], undefined, (event) =>
      progress.push(event)
    )
    expect(beforeSkills).toMatchObject([
      { type: 'source-started', name: 'transcripts' },
      { type: 'source-complete', source: { name: 'transcripts', status: 'complete' } },
      { type: 'source-started', name: 'skills' }
    ])
    expect(result).toMatchObject({
      outcome: 'partial',
      sources: [
        { name: 'transcripts', status: 'complete' },
        { name: 'skills', status: 'failed', failureReason: 'scan_error' }
      ]
    })
    expect(progress.at(-1)).toMatchObject({
      type: 'source-complete',
      source: { name: 'skills', status: 'failed', failureReason: 'scan_error' }
    })
  })
  it('times every source, failed ones included', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000)
    try {
      const result = runAllScans(database, [
        () => void clock.mockReturnValue(1_040),
        () => {
          clock.mockReturnValue(1_100)
          throw new Error('later')
        }
      ])
      expect(result.sources.map((source) => source.durationMs)).toEqual([40, 60])
    } finally {
      clock.mockRestore()
    }
  })
  it('carries discovered empty projects through the worker summary', () => {
    const projects = [{ path: '/HQ/empty', kind: 'repository', status: 'available' }]
    expect(runAllScans(database, [() => ({ status: 'complete', projects })])).toMatchObject({
      projects
    })
  })
  it('keeps the word that nothing went unread', () => {
    const { sources } = runAllScans(database, [
      { name: 'scanSkills', run: () => ({ status: 'partial', unreadFolders: [] }) }
    ])
    expect(sources[0].unreadFolders).toEqual([])
  })

  it('passes source diagnostics through to the renderer summary', () => {
    function plugins(): unknown {
      return {
        status: 'partial',
        issues: [{ code: 'permission_required', path: 'C:\\HQ\\repo' }],
        unreadFolders: ['C:\\HQ\\blocked']
      }
    }
    expect(runAllScans(database, [plugins])).toMatchObject({
      sources: [
        {
          name: 'plugins',
          status: 'partial',
          issues: [{ code: 'permission_required', path: 'C:\\HQ\\repo' }],
          unreadFolders: ['C:\\HQ\\blocked']
        }
      ]
    })
  })

  it('reports partial success when a source is unavailable', () => {
    expect(runAllScans(database, [() => ({ status: 'partial' }), () => undefined])).toMatchObject({
      outcome: 'partial'
    })
  })
  it('reports complete, partial and failed attempts distinctly', () => {
    const failure = (): never => {
      throw new Error('failed')
    }
    expect(runAllScans(database, [() => undefined])).toMatchObject({ outcome: 'complete' })
    expect(runAllScans(database, [failure, () => undefined])).toMatchObject({ outcome: 'partial' })
    expect(runAllScans(database, [failure])).toMatchObject({ outcome: 'failed' })
  })
  it('runs every scan task in order', () => {
    const calls: string[] = []
    const scans: ScanTask[] = [
      () => calls.push('skills'),
      () => calls.push('plugins'),
      () => calls.push('transcripts'),
      () => calls.push('linter')
    ]

    runAllScans(database, scans)

    expect(calls).toEqual(['skills', 'plugins', 'transcripts', 'linter'])
  })

  it('continues scanning after one task fails and reports that failure', () => {
    const error = new Error('unreadable source')
    const reportError = vi.fn()
    const succeedingScan = vi.fn()
    const scans: ScanTask[] = [
      () => {
        throw error
      },
      succeedingScan
    ]

    runAllScans(database, scans, reportError)

    expect(reportError).toHaveBeenCalledWith(error)
    expect(succeedingScan).toHaveBeenCalledWith(database)
  })
})
