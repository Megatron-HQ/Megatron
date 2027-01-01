import { describe, expect, it } from 'vitest'
import type { ScanIssue } from '../shared/ipc'
import {
  buildSupportReport,
  MAX_REPORT_LENGTH,
  mergeProjectFolders,
  type SupportReportInput
} from './support-report'

const FINISHED = '2026-12-27T10:12:30.000Z'
const CLAUDE_FOLDER = '/Users/pat-example/.claude'

const healthy: SupportReportInput = {
  createdAt: new Date('2026-12-27T10:15:00.000Z'),
  app: {
    version: '0.7.1',
    packaged: true,
    platform: 'darwin',
    systemVersion: '27.2.1',
    arch: 'arm64',
    translated: false,
    electronVersion: '43.8.7'
  },
  updates: { status: 'current', version: null, autoCheck: true, failure: null },
  claudeCli: { status: 'found', install: 'native', version: '2.1.326' },
  claudeFolder: { path: CLAUDE_FOLDER, source: 'default', state: 'ok', issue: null },
  scans: {
    running: false,
    last: { outcome: 'complete', completedAt: FINISHED, lastSuccessfulAt: FINISHED },
    sources: [
      {
        source: { name: 'scanTranscripts', status: 'complete', durationMs: 1240 },
        finishedAt: FINISHED
      }
    ]
  },
  indexHealth: 'ok',
  indexCounts: {
    globalSkills: 12,
    projectSkills: 3,
    pluginSkills: 40,
    pluginInstalls: 8,
    mcpDeclarations: 2,
    sessions: 120,
    readsUsageHistory: true
  },
  archiveHealth: 'ok',
  archiveContents: {
    prompts: 900,
    sessions: 200,
    responses: 5000,
    skillUses: 60,
    mcpCalls: 70,
    agentRuns: 26,
    firstActivityAt: '2026-08-01T01:02:03.000Z',
    lastActivityAt: FINISHED,
    promptCoverage: { ranges: 2, startAt: '2026-08-01T00:00:00.000Z', endAt: FINISHED },
    transcriptCoverage: { ranges: 0, startAt: null, endAt: null }
  },
  projects: {
    granted: 2,
    hidden: 1,
    folders: [{ path: '/Users/pat-example/work/secret-client', status: 'available' }]
  },
  problems: []
}

const report = (changes: Partial<SupportReportInput> = {}): string =>
  buildSupportReport({ ...healthy, ...changes })

const scansWith = (issues: ScanIssue[]): SupportReportInput['scans'] => ({
  running: false,
  last: { outcome: 'partial', completedAt: FINISHED, lastSuccessfulAt: null },
  sources: [
    { source: { name: 'scanSkills', status: 'partial', issues }, finishedAt: FINISHED },
    {
      source: { name: 'scanTranscripts', status: 'failed', failureReason: 'timeout' },
      finishedAt: FINISHED
    }
  ]
})

describe('buildSupportReport', () => {
  it('writes every section under the questions a bug report needs', () => {
    expect(report()).toBe(`What I did:
What I expected:
What happened instead:

\`\`\`text
Megatron support report, 2026-12-27 10:15 UTC

App
  Version: 0.7.1 (installed)
  System: macOS 27.2.1, arm64
  Electron: 43.8.7

Updates
  Status: current
  Automatic checks: on

Claude CLI
  Status: found (native)
  Version: 2.1.326

Claude Code folder
  Chosen by: default
  State: ok

Scans
  Last scan: complete, 2026-12-27 10:12 UTC
  Last complete scan: 2026-12-27 10:12 UTC
  Running now: no
  scanTranscripts: complete, 1240 ms, 2026-12-27 10:12 UTC

Index
  File check: ok
  Skills: 12 global, 3 project, 40 plugin
  Plugin installs: 8
  MCP declarations: 2
  Sessions: 120
  Reads usage history: yes

Usage history
  File check: ok
  Prompts: 900
  Sessions: 200
  Responses: 5000
  Skill uses: 60
  MCP calls: 70
  Agent runs: 26
  Activity: 2026-08-01 to 2026-12-27
  Prompt coverage: 2 ranges, 2026-08-01 to 2026-12-27
  Transcript coverage: none

Project folders
  Granted: 2
  Hidden: 1
  available: 1

Errors since launch
  none

Left out: names, paths, links, prompts and error messages.
Labels like project-1 are made up for this report.
\`\`\`
`)
  })

  it('says why updates, the CLI and the Claude Code folder are not working', () => {
    const text = report({
      updates: { status: 'error', version: '0.7.2', autoCheck: false, failure: 'network' },
      claudeCli: { status: 'timed_out', install: 'npm', version: null },
      claudeFolder: {
        path: CLAUDE_FOLDER,
        source: 'settings',
        state: 'paused',
        issue: { value: CLAUDE_FOLDER, reason: 'missing', source: 'settings' }
      }
    })
    expect(text).toContain('Status: error (network)\n  Newer version: 0.7.2')
    expect(text).toContain('Status: timed_out (npm)\n  Version: unknown')
    expect(text).toContain('State: paused\n  Problem: missing (settings)')
  })

  it('names folders by labels numbered inside this report', () => {
    const [first, second] = ['/work/secret-client', '/work/secret-client/nested']
    const issue = (path: string, code: ScanIssue['code'] = 'permission_required'): ScanIssue => ({
      code,
      path
    })
    const text = report({
      projects: {
        granted: 1,
        hidden: 0,
        folders: [
          { path: first, status: 'available' },
          { path: second, status: 'missing' }
        ]
      },
      scans: scansWith([
        issue(`${second}/.claude/settings.json`),
        issue(`${first}/.mcp.json`),
        issue(`${first}/.claude/skills`),
        issue(`${CLAUDE_FOLDER}/settings.json`, 'settings_invalid'),
        issue('/somewhere/else', 'settings_invalid')
      ])
    })
    expect(text).toContain('permission_required: 3 (project-1, project-2)')
    expect(text).toContain('settings_invalid: 2 (claude-folder, other-folder)')
    expect(text).toContain('available: 1\n  missing: 1 (project-1)')
    expect(text).toContain('scanTranscripts: failed (timeout), 2026-12-27 10:12 UTC')
    expect(text).toContain('Last complete scan: none')
  })

  it('matches Windows folders whatever their case or separators', () => {
    const text = report({
      projects: {
        granted: 1,
        hidden: 0,
        folders: [{ path: 'C:\\Work\\Client', status: 'available' }]
      },
      scans: scansWith([{ code: 'scan_limit', path: 'c:/work/client/deep' }])
    })
    expect(text).toContain('scan_limit: 1 (project-1)')
  })

  it('still reports the rest when a section is unavailable', () => {
    const names = [
      ...['app', 'updates', 'claudeCli', 'claudeFolder', 'scans', 'indexHealth', 'indexCounts'],
      ...['archiveHealth', 'archiveContents', 'projects', 'problems']
    ] as (keyof SupportReportInput)[]
    for (const name of names) {
      const text = report({ [name]: 'unavailable' })
      expect(text.match(/unavailable/g), name).toHaveLength(1)
    }
    const everything = Object.fromEntries(names.map((name) => [name, 'unavailable']))
    expect(report(everything).match(/unavailable/g)).toHaveLength(names.length)
  })

  it('says when no scan has finished yet', () => {
    expect(report({ scans: { running: true, last: null, sources: [] } })).toContain(
      'Last scan: none\n  Last complete scan: none\n  Running now: yes'
    )
  })

  it('counts the errors Megatron logged', () => {
    expect(report({ problems: [{ code: 'scan_failed', count: 3 }] })).toContain(
      'Errors since launch\n  scan_failed: 3'
    )
  })
})

const HOSTILE = [
  'pat-example',
  '/Users/pat-example/work/secret-client',
  'C:\\Users\\pat-example\\secret-client',
  'sk-ant-api03-PLANTED',
  'https://user:PLANTED@example.test/?token=PLANTED',
  '2.1.3-pat-example',
  '1.0.0+PLANTED',
  '2026-12-27 PLANTED',
  'line\n```\nPLANTED prompt text',
  '__proto__',
  'constructor'
]
// Not a bare "pat": the report's own closing line says "paths".
const PRIVATE = /secret|client|planted|sk-ant|example|https?:|token=|users|proto|constructor/i

// Replaces every leaf, so a field added to the input later is covered too. The type system promises
// better values than this; preferences.json, the CLI and the scan worker are why it isn't trusted.
function poison(value: unknown, planted: string): unknown {
  if (value instanceof Date || value === 'unavailable') return value
  if (Array.isArray(value)) return value.map((entry) => poison(entry, planted))
  if (typeof value === 'object' && value !== null)
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, poison(entry, planted)])
    )
  return planted
}

describe('privacy', () => {
  const full: SupportReportInput = {
    ...healthy,
    updates: { status: 'manual', version: '0.7.2', autoCheck: true, failure: 'install_failed' },
    claudeFolder: {
      path: CLAUDE_FOLDER,
      source: 'settings',
      state: 'paused',
      issue: { value: CLAUDE_FOLDER, reason: 'missing', source: 'settings' }
    },
    scans: scansWith([{ code: 'link_unapproved', path: CLAUDE_FOLDER, target: CLAUDE_FOLDER }]),
    problems: [{ code: 'scan_failed', count: 1 }]
  }

  it.each(HOSTILE)('lets no input text through: %j', (planted) => {
    expect(buildSupportReport(poison(full, planted) as SupportReportInput)).not.toMatch(PRIVATE)
  })

  it.each(HOSTILE)('lets no single field through: %j', (planted) => {
    const fields = Object.keys(full).filter((name) => name !== 'createdAt')
    for (const name of fields) {
      const input = { ...full, [name]: poison(full[name as keyof SupportReportInput], planted) }
      expect(buildSupportReport(input), name).not.toMatch(PRIVATE)
    }
  })

  it('keeps private folder names out of an ordinary report', () => {
    const text = report({
      projects: {
        granted: 1,
        hidden: 0,
        folders: [{ path: '/Users/pat-example/work/secret-client', status: 'missing' }]
      },
      scans: scansWith([
        {
          code: 'link_unapproved',
          path: '/Users/pat-example/work/secret-client/skill',
          target: '/Users/pat-example/.ssh'
        }
      ])
    })
    expect(text).not.toMatch(PRIVATE)
    expect(text).toContain('link_unapproved: 1 (project-1)')
  })
})

describe('size', () => {
  it('stays bounded however much went wrong', () => {
    const many = Array.from({ length: 20_000 }, (_, index) => `/work/folder-${index}`)
    const text = report({
      projects: {
        granted: Number.MAX_SAFE_INTEGER,
        hidden: Number.MAX_SAFE_INTEGER,
        folders: many.map((path) => ({ path, status: 'missing' }))
      },
      scans: {
        running: true,
        last: { outcome: 'partial', completedAt: FINISHED, lastSuccessfulAt: FINISHED },
        sources: many.slice(0, 500).map((name) => ({
          source: {
            name,
            status: 'partial',
            durationMs: Number.MAX_SAFE_INTEGER,
            issues: many.slice(0, 200).map((path) => ({ code: 'scan_limit', path }))
          },
          finishedAt: FINISHED
        }))
      },
      problems: many.map((code) => ({ code: code as 'scan_failed', count: 1 }))
    })
    expect(text.length).toBeLessThan(MAX_REPORT_LENGTH)
    expect(text).toContain(
      'missing: 20000 (project-1, project-2, project-3, project-4, project-5, …)'
    )
  })
})

describe('folder labels', () => {
  // Comparing every issue with every folder takes minutes at this size and would freeze the app.
  it('finds the closest folder quickly among thousands', () => {
    const folders = Array.from({ length: 20_000 }, (_, index) => ({
      path: `/work/folder-${index}`,
      status: 'available' as const
    }))
    const text = report({
      projects: {
        granted: 1,
        hidden: 0,
        folders: [...folders, { path: '/', status: 'unchecked' }]
      },
      scans: scansWith([
        ...folders.map((_, index): ScanIssue => ({
          code: 'link_unapproved',
          path: `/work/folder-7/deep/link-${index}`
        })),
        { code: 'scan_limit', path: '/elsewhere' }
      ])
    })
    expect(text).toContain('link_unapproved: 20000 (project-1)')
    expect(text).toContain('scan_limit: 1 (project-2)')
    expect(text).toContain('unchecked: 1 (project-2)')
  })
})

describe('mergeProjectFolders', () => {
  it('lists each folder once and leaves out Claude app chats', () => {
    const chat =
      'C:\\Users\\pat\\AppData\\Roaming\\Claude\\scratch-workspaces\\a\\b\\scratch-2026-01-01-ab12'
    expect(
      mergeProjectFolders(
        [
          { path: 'C:\\Work\\One', status: 'missing' },
          { path: chat, status: 'needs_access' }
        ],
        [
          { path: 'c:/work/one', status: 'available' },
          { path: 'C:\\Work\\Two', status: 'available' }
        ]
      )
    ).toEqual([
      { path: 'C:\\Work\\One', status: 'missing' },
      { path: 'C:\\Work\\Two', status: 'available' }
    ])
  })
})
