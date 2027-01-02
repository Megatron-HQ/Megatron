import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applySchema } from './schema'
import {
  findMcpDeclaration,
  mcpLoginTarget,
  mcpAddConflict,
  mcpAddPrecedenceNote,
  getMcpServerDetail,
  knownMcpPrefixes,
  listMcpFindings,
  listMcpServers,
  mcpActionTarget,
  mcpCallOwners,
  mcpResetTarget,
  revealableMcpSource
} from './mcp-queries'
import { grantPath, resetGrantedPaths } from '../permissions'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { openUsageArchive } from './usage-archive'
import { attachUsageArchive } from './known-calls'
import type { McpConnectionCheck, McpLiveStatus, McpServerRow } from '../../shared/ipc'

let db: Database.Database

beforeEach(() => {
  db = new Database(':memory:')
  applySchema(db)
  db.prepare(
    `INSERT INTO sessions_meta (session_id, cwd, started_at, message_count, source_mtime_ms)
     VALUES ('s1', '/repo', '2026-11-01T00:00:00.000Z', 1, 0)`
  ).run()
})

afterEach(() => db.close())

interface DeclarationFixture {
  scope: 'local' | 'project' | 'user'
  project?: string
  name: string
  transport?: string | null
  problem?: string | null
  location?: string | null
  credential?: boolean
  approval?: string | null
  env?: { name: string; literal: boolean }[]
  bare?: boolean
}

function declare(fixture: DeclarationFixture): void {
  db.prepare(
    `INSERT INTO mcp_declarations (scope, project_path, name, transport, problem, location,
       env_keys, header_keys, arg_count, has_literal_credential, approval, source_path,
       command_is_bare)
     VALUES (?, ?, ?, ?, ?, ?, ?, '[]', 2, ?, ?, ?, ?)`
  ).run(
    fixture.scope,
    fixture.project ?? '',
    fixture.name,
    fixture.transport === undefined ? 'stdio' : fixture.transport,
    fixture.problem ?? null,
    fixture.location === undefined ? 'npx' : fixture.location,
    JSON.stringify(fixture.env ?? []),
    fixture.credential ? 1 : 0,
    fixture.approval ?? (fixture.scope === 'project' ? 'approved' : null),
    fixture.scope === 'project' ? `${fixture.project}/.mcp.json` : '/home/.claude.json',
    fixture.bare === undefined ? null : fixture.bare ? 1 : 0
  )
}

function installPlugin(
  name: string,
  installPath: string,
  servers: Record<string, string>,
  options: { marketplace?: string; disabled?: boolean; scope?: string; project?: string } = {}
): void {
  db.prepare(
    `INSERT INTO plugin_registry (name, marketplace, installed_version, scope, install_path,
       last_scanned_at, disabled_reason, project_path)
     VALUES (?, ?, '1.0.0', ?, ?, '2026-11-01', ?, ?)`
  ).run(
    name,
    options.marketplace ?? 'market',
    options.scope ?? 'user',
    installPath,
    options.disabled ? 'plugin' : null,
    options.project ?? ''
  )
  for (const [server, detail] of Object.entries(servers))
    db.prepare(
      `INSERT OR IGNORE INTO plugin_components (install_path, kind, name, detail, source_path)
       VALUES (?, 'mcp', ?, ?, ?)`
    ).run(installPath, server, detail, `${installPath}/.mcp.json`)
}

let callNumber = 0
function call(
  qualified: string,
  options: { at?: string; error?: boolean; denied?: boolean; chars?: number; images?: number } = {}
): void {
  callNumber += 1
  db.prepare(
    `INSERT INTO mcp_tool_calls (tool_use_id, session_id, cwd, qualified_name, invoked_at,
       agent_id, is_error, is_denied, result_chars, result_images)
     VALUES (?, 's1', '/repo', ?, ?, NULL, ?, ?, ?, ?)`
  ).run(
    `toolu_${callNumber}`,
    qualified,
    options.at ?? '2026-11-10T00:00:00.000Z',
    options.error || options.denied ? 1 : 0,
    options.denied ? 1 : 0,
    options.chars ?? 0,
    options.images ?? 0
  )
}

function toggle(project: string, server: string, state: 'disabled' | 'enabled' = 'disabled'): void {
  db.prepare(
    'INSERT INTO mcp_server_toggles (project_path, server_name, toggle) VALUES (?, ?, ?)'
  ).run(project, server, state)
}

function projectState(project: string, mcpJson: string | null, connectorsDisabled = false): void {
  db.prepare(
    'INSERT INTO mcp_project_state (project_path, mcp_json, connectors_disabled) VALUES (?, ?, ?)'
  ).run(project, mcpJson, connectorsDisabled ? 1 : 0)
}

function server(id: string): ReturnType<typeof listMcpServers>['servers'][number] {
  const row = listMcpServers(db).servers.find((candidate) => candidate.id === id)
  if (row === undefined) throw new Error(`no server ${id}`)
  return row
}

describe('listMcpFindings', () => {
  it('lists every server with a finding, matching the counts in the server list', () => {
    declare({ scope: 'user', name: 'fine', transport: 'stdio', location: 'node' })
    declare({ scope: 'user', name: 'skipped', transport: null, problem: 'no_endpoint' })
    declare({ scope: 'user', name: 'secret', transport: 'stdio', credential: true })
    const found = listMcpFindings(db)
    expect(found.map(({ id, name, prefix }) => [id, name, prefix])).toEqual([
      ['configured:secret', 'secret', 'secret'],
      ['configured:skipped', 'skipped', 'skipped']
    ])
    for (const { id, findings } of found) expect(findings).toHaveLength(server(id).warnings)
  })

  it('names the projects that declare the server', () => {
    declare({ scope: 'user', name: 'skipped', transport: null, problem: 'no_endpoint' })
    declare({
      scope: 'local',
      project: '/a',
      name: 'skipped',
      transport: null,
      problem: 'no_endpoint'
    })
    expect(listMcpFindings(db).map(({ projectPaths }) => projectPaths)).toEqual([['/a']])
  })

  it('looks a command up only through the lookup it is given', () => {
    declare({ scope: 'user', name: 'docs', transport: 'stdio', location: 'uvx', bare: true })
    expect(listMcpFindings(db)).toEqual([])
    expect(listMcpFindings(db, () => 'missing')[0].findings).toMatchObject([
      { ruleId: 'mcp-command-not-found' }
    ])
  })
})

describe('listMcpServers', () => {
  it('merges one name declared in several scopes into one configured row', () => {
    declare({ scope: 'user', name: 'github', transport: 'http', location: 'api.github.com' })
    declare({ scope: 'local', project: '/a', name: 'github', location: 'gh-mcp' })

    expect(server('configured:github')).toMatchObject({
      name: 'github',
      kind: 'configured',
      prefix: 'github',
      transports: ['http', 'stdio'],
      location: 'gh-mcp',
      scopes: ['local', 'user'],
      projectCount: 1
    })
  })

  it('lists each plugin server once across installs, named as Claude Code registers it', () => {
    installPlugin('playwright', '/cache/a/1.0', { playwright: 'stdio · npx' })
    installPlugin(
      'playwright',
      '/cache/b/1.0',
      { playwright: 'stdio · npx' },
      { marketplace: 'other' }
    )

    const rows = listMcpServers(db).servers.filter((row) => row.kind === 'plugin')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: 'plugin:playwright:playwright',
      name: 'plugin:playwright:playwright',
      prefix: 'plugin_playwright_playwright',
      transports: ['stdio'],
      location: 'npx',
      scopes: ['plugin'],
      installPaths: ['/cache/a/1.0', '/cache/b/1.0'],
      pluginDisabled: false
    })
  })

  it('marks a plugin server whose every install is switched off', () => {
    installPlugin('p', '/cache/p', { s: 'http · a.dev' }, { disabled: true })

    expect(server('plugin:p:s').pluginDisabled).toBe(true)
  })

  it('credits calls to the server whose prefix they carry, keeping refusals out of errors', () => {
    declare({ scope: 'user', name: 'github' })
    call('github__list_issues', { at: '2026-11-02T00:00:00.000Z' })
    call('github__create_issue', { error: true, at: '2026-11-05T00:00:00.000Z' })
    call('github__create_issue', { denied: true, at: '2026-11-04T00:00:00.000Z' })

    expect(server('configured:github')).toMatchObject({
      calls: 3,
      errors: 1,
      denied: 1,
      lastUsedAt: '2026-11-05T00:00:00.000Z'
    })
  })

  it('names claude.ai connectors and built-ins seen only in calls', () => {
    call('claude_ai_Google_Drive__search')
    call('claude-in-chrome__navigate')

    expect(server('connector:claude_ai_Google_Drive')).toMatchObject({
      name: 'claude.ai Google Drive',
      kind: 'connector',
      calls: 1
    })
    expect(server('observed:claude-in-chrome')).toMatchObject({
      name: 'claude-in-chrome',
      kind: 'observed',
      calls: 1
    })
  })

  it('knows a connector from the /mcp switch by the exact name Claude Code wrote', () => {
    toggle('/a', 'claude.ai Slack')
    call('claude_ai_Slack__post')

    expect(server('connector:claude_ai_Slack')).toMatchObject({ name: 'claude.ai Slack', calls: 1 })
  })

  it('credits a plugin server through its plugin prefix, not a same-named configured server', () => {
    declare({ scope: 'user', name: 'playwright' })
    installPlugin('playwright', '/cache/a', { playwright: 'stdio · npx' })
    call('plugin_playwright_playwright__browser_click')
    call('playwright__browser_click')

    expect(server('plugin:playwright:playwright').calls).toBe(1)
    expect(server('configured:playwright').calls).toBe(1)
  })

  it('credits calls on a shared prefix to neither server', () => {
    declare({ scope: 'user', name: 'my.server' })
    declare({ scope: 'user', name: 'my_server' })
    call('my_server__run')

    for (const id of ['configured:my.server', 'configured:my_server'])
      expect(server(id)).toMatchObject({ calls: 0, ambiguousCalls: 1, prefixCollision: true })
  })

  it('raises the flags a declaration carries', () => {
    declare({ scope: 'user', name: 'broken', transport: null, problem: 'url_without_type' })
    declare({ scope: 'user', name: 'leaky', credential: true })
    declare({ scope: 'project', project: '/a', name: 'pending', approval: 'pending' })

    expect(server('configured:broken').hasProblem).toBe(true)
    expect(server('configured:leaky').hasLiteralCredential).toBe(true)
    expect(server('configured:pending').hasPendingApproval).toBe(true)
    expect(server('configured:leaky')).toMatchObject({
      hasProblem: false,
      hasPendingApproval: false
    })
  })

  it('dates the calls from the oldest retained transcript, and reports the last call', () => {
    db.prepare('UPDATE sessions_meta SET source_mtime_ms = ?').run(
      Date.parse('2026-11-01T06:00:00.000Z')
    )
    call('github__a', { at: '2026-11-03T00:00:00.000Z' })
    call('github__b', { at: '2026-11-09T00:00:00.000Z' })

    expect(listMcpServers(db)).toMatchObject({
      callsSince: '2026-11-01T06:00:00.000Z',
      lastCallAt: '2026-11-09T00:00:00.000Z'
    })
  })

  describe('with the usage archive attached', () => {
    let archiveDirectory: string
    let archive: Database.Database

    beforeEach(() => {
      archiveDirectory = mkdtempSync(join(tmpdir(), 'megatron-mcp-archive-'))
      const path = join(archiveDirectory, 'usage-history.db')
      archive = openUsageArchive(path)
      attachUsageArchive(db, path)
    })
    afterEach(() => {
      archive.close()
      db.close()
      rmSync(archiveDirectory, { recursive: true, force: true })
    })

    function archivedCall(id: string, qualified: string, at: string, isError: number | null): void {
      archive
        .prepare(
          `INSERT INTO history_mcp_calls (tool_use_id, session_id, cwd, project, qualified_name,
             invoked_at, agent_id, is_error, is_denied, result_chars, result_images)
           VALUES (?, 'pruned', NULL, '/repo', ?, ?, NULL, ?, 0, 5, 0)`
        )
        .run(id, qualified, at, isError)
    }

    it('credits calls whose transcript Claude Code pruned to their server, once each', () => {
      declare({ scope: 'user', name: 'github' })
      archivedCall('old', 'github__list_issues', '2026-08-01T00:00:00.000Z', 1)
      call('github__list_issues', { at: '2026-11-05T00:00:00.000Z' })
      const indexed = db.prepare('SELECT tool_use_id FROM mcp_tool_calls').pluck().get() as string
      archivedCall(indexed, 'github__list_issues', '2026-11-05T00:00:00.000Z', 0)

      expect(server('configured:github')).toMatchObject({
        calls: 2,
        errors: 1,
        lastUsedAt: '2026-11-05T00:00:00.000Z'
      })
    })

    it('makes a server seen only in pruned transcripts an Observed one', () => {
      archivedCall('old', 'retired__tool', '2026-08-01T00:00:00.000Z', 0)

      expect(server('observed:retired')).toMatchObject({
        calls: 1,
        lastUsedAt: '2026-08-01T00:00:00.000Z'
      })
    })

    it('dates the calls from the start of the latest unbroken transcript coverage', () => {
      archive
        .prepare('INSERT INTO history_transcript_coverage VALUES (?, ?)')
        .run('2026-09-15T00:00:00.000Z', '2026-11-12T00:00:00.000Z')

      expect(listMcpServers(db).callsSince).toBe('2026-09-15T00:00:00.000Z')
    })
  })

  it('sorts servers by name, ignoring case', () => {
    declare({ scope: 'user', name: 'zeta' })
    declare({ scope: 'user', name: 'Alpha' })
    call('claude_ai_Gmail__x')

    expect(listMcpServers(db).servers.map((row) => row.name)).toEqual([
      'Alpha',
      'claude.ai Gmail',
      'zeta'
    ])
  })

  it('lists nothing for an empty index', () => {
    db.prepare('DELETE FROM sessions_meta').run()
    expect(listMcpServers(db)).toEqual({
      servers: [],
      callsSince: null,
      lastCallAt: null,
      lastCheckedAt: null
    })
  })
})

describe('getMcpServerDetail', () => {
  function detail(id: string): NonNullable<ReturnType<typeof getMcpServerDetail>> {
    const result = getMcpServerDetail(db, id, null)
    if (result === null) throw new Error(`no detail for ${id}`)
    return result
  }

  function shadows(id: string): Record<string, unknown[]> {
    return Object.fromEntries(
      detail(id).declarations.map((declaration) => [
        `${declaration.scope}:${declaration.projectPath ?? ''}`,
        declaration.shadowedIn
      ])
    )
  }

  it('returns null for an unknown server', () => {
    expect(getMcpServerDetail(db, 'configured:nope', null)).toBeNull()
  })

  describe('a stdio command missing from PATH', () => {
    const missing = (): 'missing' => 'missing'
    const ruleIds = (findings: { ruleId: string }[]): string[] =>
      findings.map((finding) => finding.ruleId)

    it('is a notice on the server, in its detail and its row', () => {
      declare({ scope: 'user', name: 'tools', location: 'uvx', bare: true })

      const result = getMcpServerDetail(db, 'configured:tools', null, undefined, missing)
      expect(ruleIds(result?.findings ?? [])).toEqual(['mcp-command-not-found'])
      expect(result?.declarations[0].commandIsBare).toBe(true)
      expect(
        listMcpServers(db, null, missing).servers.find((row) => row.id === 'configured:tools')
      ).toMatchObject({ notices: 1, warnings: 0 })
    })

    it('is never raised for a server called in the last 30 days', () => {
      declare({ scope: 'user', name: 'tools', location: 'uvx', bare: true })
      call('tools__run', { at: new Date(Date.now() - 2 * 86_400_000).toISOString() })

      const result = getMcpServerDetail(db, 'configured:tools', null, undefined, missing)
      expect(ruleIds(result?.findings ?? [])).toEqual([])
    })

    it('is raised again once its last call is older than 30 days', () => {
      declare({ scope: 'user', name: 'tools', location: 'uvx', bare: true })
      call('tools__run', { at: new Date(Date.now() - 40 * 86_400_000).toISOString() })

      const result = getMcpServerDetail(db, 'configured:tools', null, undefined, missing)
      expect(ruleIds(result?.findings ?? [])).toEqual(['mcp-command-not-found'])
    })

    it('is never raised without a lookup', () => {
      declare({ scope: 'user', name: 'tools', location: 'uvx', bare: true })
      expect(ruleIds(detail('configured:tools').findings)).toEqual([])
    })
  })

  it('marks where each declaration loses by local > approved project > user', () => {
    declare({ scope: 'user', name: 'github' })
    declare({ scope: 'local', project: '/a', name: 'github' })
    declare({ scope: 'project', project: '/b', name: 'github' })
    declare({ scope: 'project', project: '/c', name: 'github', approval: 'pending' })
    declare({ scope: 'project', project: '/a', name: 'github' })

    expect(shadows('configured:github')).toEqual({
      'local:/a': [],
      'project:/a': [{ projectPath: '/a', byScope: 'local', byProjectPath: '/a' }],
      'project:/b': [],
      'project:/c': [],
      'user:': [
        { projectPath: '/a', byScope: 'local', byProjectPath: '/a' },
        { projectPath: '/b', byScope: 'project', byProjectPath: '/b' }
      ]
    })
  })

  it('never lets a declaration Claude Code skips win', () => {
    declare({ scope: 'user', name: 'github' })
    declare({
      scope: 'local',
      project: '/a',
      name: 'github',
      transport: null,
      problem: 'no_endpoint'
    })

    expect(shadows('configured:github')['user:']).toEqual([])
  })

  it('shadows a plugin server whose endpoint a user declaration already serves', () => {
    declare({ scope: 'user', name: 'pw' })
    installPlugin('playwright', '/cache/a', { playwright: 'stdio · npx' })
    db.prepare(
      `INSERT INTO mcp_endpoint_duplicates (install_path, server_name, scope, project_path, name)
       VALUES ('/cache/a', 'playwright', 'user', '', 'pw')`
    ).run()

    expect(detail('plugin:playwright:playwright').declarations).toEqual([
      {
        scope: 'plugin',
        projectPath: null,
        plugin: { name: 'playwright', marketplace: 'market' },
        transport: 'stdio',
        problem: null,
        location: 'npx',
        env: [],
        headers: [],
        argCount: null,
        hasLiteralCredential: false,
        approval: null,
        sourcePath: '/cache/a/.mcp.json',
        shadowedIn: [{ projectPath: null, byScope: 'user', byProjectPath: null }],
        commandIsBare: false
      }
    ])
  })

  it('shadows a plugin server only in projects where its duplicate is switched on', () => {
    declare({ scope: 'local', project: '/a', name: 'pw' })
    declare({ scope: 'local', project: '/b', name: 'pw' })
    installPlugin('playwright', '/cache/a', { playwright: 'stdio · npx' })
    for (const project of ['/a', '/b'])
      db.prepare(
        `INSERT INTO mcp_endpoint_duplicates (install_path, server_name, scope, project_path, name)
         VALUES ('/cache/a', 'playwright', 'local', ?, 'pw')`
      ).run(project)
    toggle('/b', 'pw')

    expect(detail('plugin:playwright:playwright').declarations[0].shadowedIn).toEqual([
      { projectPath: '/a', byScope: 'local', byProjectPath: '/a' }
    ])
  })

  it('reads plugin transport labels, including the ones Claude Code skips', () => {
    installPlugin('p', '/cache/p', { a: 'missing type · a.dev', b: 'bundle', c: 'sse' })

    expect(detail('plugin:p:a').declarations[0]).toMatchObject({
      transport: null,
      problem: 'url_without_type',
      location: 'a.dev'
    })
    expect(detail('plugin:p:b').declarations[0]).toMatchObject({ transport: null, location: null })
    expect(detail('plugin:p:c').declarations[0]).toMatchObject({ transport: 'sse', location: null })
  })

  it('lists the projects whose /mcp switch turned a server off, by its Claude Code name', () => {
    declare({ scope: 'user', name: 'github' })
    installPlugin('p', '/cache/p', { s: 'stdio · x' })
    toggle('/b', 'github')
    toggle('/a', 'github')
    toggle('/a', 'plugin:p:s')
    toggle('/c', 'claude.ai Gmail')
    toggle('/d', 'github', 'enabled')

    expect(detail('configured:github').disabledIn).toEqual(['/a', '/b'])
    expect(detail('plugin:p:s').disabledIn).toEqual(['/a'])
    expect(detail('connector:claude_ai_Gmail').disabledIn).toEqual(['/c'])
  })

  it('lists where claude.ai connectors are switched off as a group', () => {
    call('claude_ai_Gmail__search')
    projectState('', null, false)
    projectState('/a', 'read', true)

    expect(detail('connector:claude_ai_Gmail').connectorsDisabledIn).toEqual(['/a'])
    projectState('/b', 'read', false)
    db.prepare("UPDATE mcp_project_state SET connectors_disabled = 1 WHERE project_path = ''").run()
    expect(detail('connector:claude_ai_Gmail').connectorsDisabledIn).toEqual(['', '/a'])
  })

  it('summarizes usage per tool, busiest first', () => {
    declare({ scope: 'user', name: 'github' })
    call('github__get', { chars: 300, at: '2026-11-02T00:00:00.000Z' })
    call('github__list', { chars: 30, images: 1, at: '2026-11-03T00:00:00.000Z' })
    call('github__list', { error: true, chars: 3, at: '2026-11-04T00:00:00.000Z' })
    call('github__list', { denied: true, at: '2026-11-01T00:00:00.000Z' })

    expect(detail('configured:github').tools).toEqual([
      {
        tool: 'list',
        calls: 3,
        errors: 1,
        denied: 1,
        resultTokens: 11,
        resultImages: 1,
        lastUsedAt: '2026-11-04T00:00:00.000Z'
      },
      {
        tool: 'get',
        calls: 1,
        errors: 0,
        denied: 0,
        resultTokens: 100,
        resultImages: 0,
        lastUsedAt: '2026-11-02T00:00:00.000Z'
      }
    ])
  })

  it('reads definition tokens for its prefix from the last /context run', () => {
    call('claude_ai_Gmail__search')
    const baseline = {
      byPrefix: new Map([['claude_ai_Gmail', 1_359]]),
      measuredAt: '2026-11-18T00:00:00.000Z'
    }

    expect(getMcpServerDetail(db, 'connector:claude_ai_Gmail', baseline)?.definitionTokens).toEqual(
      { tokens: 1_359, measuredAt: '2026-11-18T00:00:00.000Z' }
    )
    declare({ scope: 'user', name: 'github' })
    expect(getMcpServerDetail(db, 'configured:github', baseline)?.definitionTokens).toBeNull()
  })
})

describe('MCP lint through the queries', () => {
  it('counts warnings and notices on each row', () => {
    declare({ scope: 'user', name: 'github', credential: true })
    declare({ scope: 'local', project: '/a', name: 'github' })
    declare({ scope: 'project', project: '/b', name: 'github', approval: 'pending' })

    expect(server('configured:github')).toMatchObject({ warnings: 1, notices: 2 })
  })

  it('lists the findings on the detail', () => {
    declare({ scope: 'user', name: 'broken', transport: null, problem: 'url_without_type' })

    expect(getMcpServerDetail(db, 'configured:broken', null)?.findings).toEqual([
      expect.objectContaining({ ruleId: 'mcp-server-skipped', scope: 'user', projectPath: null })
    ])
  })

  it('names the other servers sharing a prefix', () => {
    declare({ scope: 'user', name: 'my.server' })
    declare({ scope: 'user', name: 'my_server' })

    const [finding] = getMcpServerDetail(db, 'configured:my.server', null)!.findings
    expect(finding.ruleId).toBe('mcp-prefix-collision')
    expect(finding.message).toContain('my_server')
    expect(finding.message).not.toContain('my.server,')
  })
})

describe('mcpCallOwners', () => {
  it('names the server each recorded tool name belongs to', () => {
    declare({ scope: 'user', name: 'github.com' })
    installPlugin('playwright', '/plugins/playwright', { playwright: 'stdio · npx' })
    call('github_com__search')
    call('plugin_playwright_playwright__browser_click')
    call('claude_ai_Google_Drive__search')
    call('claude-in-chrome__navigate')

    expect(Object.fromEntries(mcpCallOwners(db))).toEqual({
      github_com__search: { id: 'configured:github.com', name: 'github.com', kind: 'configured' },
      plugin_playwright_playwright__browser_click: {
        id: 'plugin:playwright:playwright',
        name: 'plugin:playwright:playwright',
        kind: 'plugin'
      },
      claude_ai_Google_Drive__search: {
        id: 'connector:claude_ai_Google_Drive',
        name: 'claude.ai Google Drive',
        kind: 'connector'
      },
      'claude-in-chrome__navigate': {
        id: 'observed:claude-in-chrome',
        name: 'claude-in-chrome',
        kind: 'observed'
      }
    })
  })

  it('marks a tool name on a prefix two servers share as ambiguous', () => {
    declare({ scope: 'user', name: 'my.server' })
    declare({ scope: 'user', name: 'my_server' })
    call('my_server__run')

    expect(mcpCallOwners(db).get('my_server__run')).toBe('ambiguous')
  })
})

describe('mcpActionTarget', () => {
  const user = { scope: 'user' as const, projectPath: null }

  it("takes the server's name from the index, not the request", () => {
    declare({ scope: 'local', project: '/repo', name: 'my server', transport: 'http' })

    expect(
      mcpActionTarget(
        db,
        { serverId: 'configured:my server', scope: 'local', projectPath: '/repo' },
        'remove'
      )
    ).toEqual({ ok: true, name: 'my server', scope: 'local', projectPath: '/repo' })
  })

  it('matches the project across Windows path spellings', () => {
    declare({ scope: 'project', project: 'C:/Work/Repo', name: 'api' })

    expect(
      mcpActionTarget(
        db,
        { serverId: 'configured:api', scope: 'project', projectPath: 'c:\\work\\repo' },
        'remove'
      )
    ).toMatchObject({ ok: true, projectPath: 'C:/Work/Repo' })
  })

  it('refuses a declaration the index does not hold in that scope and project', () => {
    declare({ scope: 'user', name: 'api' })
    declare({ scope: 'local', project: '/a', name: 'api' })

    for (const ref of [
      { serverId: 'configured:api', scope: 'local' as const, projectPath: '/b' },
      { serverId: 'configured:api', scope: 'project' as const, projectPath: '/a' },
      { serverId: 'configured:gone', ...user }
    ])
      expect(mcpActionTarget(db, ref, 'remove')).toMatchObject({ ok: false })
  })

  it('refuses plugin, connector, and observed servers with where they are managed', () => {
    installPlugin('playwright', '/plugins/pw', { playwright: 'stdio · npx' })
    call('claude_ai_Gmail__search')
    call('claude-in-chrome__navigate')

    const refusal = (serverId: string): string => {
      const target = mcpActionTarget(db, { serverId, ...user }, 'remove')
      return target.ok ? '' : target.error
    }
    expect(refusal('plugin:playwright:playwright')).toMatch(/Managed by plugin playwright/)
    expect(refusal('connector:claude_ai_Gmail')).toMatch(/Managed in claude\.ai/)
    expect(refusal('observed:claude-in-chrome')).toMatch(
      /only knows this server from its tool calls/
    )
  })

  it('logs out only remote servers', () => {
    declare({ scope: 'user', name: 'remote', transport: 'sse' })
    declare({ scope: 'user', name: 'local-tool', transport: 'stdio' })
    declare({ scope: 'user', name: 'broken', transport: null, problem: 'url_without_type' })

    expect(mcpActionTarget(db, { serverId: 'configured:remote', ...user }, 'logout').ok).toBe(true)
    for (const name of ['local-tool', 'broken'])
      expect(mcpActionTarget(db, { serverId: `configured:${name}`, ...user }, 'logout')).toEqual({
        ok: false,
        error: expect.stringMatching(/nothing to log out/)
      })
    expect(mcpActionTarget(db, { serverId: 'configured:local-tool', ...user }, 'remove').ok).toBe(
      true
    )
  })
})

describe('mcpResetTarget', () => {
  it("counts a project's .mcp.json approvals by state", () => {
    projectState('/repo', 'read')
    declare({ scope: 'project', project: '/repo', name: 'a', approval: 'approved' })
    declare({ scope: 'project', project: '/repo', name: 'b', approval: 'pending' })
    declare({ scope: 'project', project: '/repo', name: 'c', approval: 'rejected' })
    declare({ scope: 'project', project: '/other', name: 'd', approval: 'approved' })
    declare({ scope: 'local', project: '/repo', name: 'e' })

    expect(mcpResetTarget(db, '/repo')).toEqual({
      ok: true,
      projectPath: '/repo',
      approvals: { approved: 1, pending: 1, rejected: 1 }
    })
  })

  it('refuses a project whose .mcp.json Megatron has not read', () => {
    projectState('/ungranted', 'ungranted')
    projectState('/none', 'missing')

    for (const path of ['/ungranted', '/none', '/unknown'])
      expect(mcpResetTarget(db, path)).toMatchObject({ ok: false })
  })
})

describe('knownMcpPrefixes', () => {
  it('knows user, plugin, connector, and seen servers everywhere, and the rest per project', () => {
    declare({ scope: 'user', name: 'github' })
    declare({ scope: 'local', project: 'C:/Work/App', name: 'db.local' })
    declare({ scope: 'project', project: '/repo', name: 'api', approval: 'pending' })
    installPlugin('playwright', '/cache/a', { playwright: 'stdio · npx' })
    toggle('/x', 'claude.ai Slack')
    call('claude-in-chrome__navigate')

    const known = knownMcpPrefixes(db)

    expect([...known.everywhere].sort()).toEqual([
      'claude-in-chrome',
      'claude_ai_Slack',
      'github',
      'plugin_playwright_playwright'
    ])
    expect(Object.fromEntries([...known.byProject].map(([key, set]) => [key, [...set]]))).toEqual({
      'c:/work/app': ['db_local'],
      '/repo': ['api']
    })
  })
})

describe('projectPaths', () => {
  it('lists every project a server is declared or installed in, once', () => {
    declare({ scope: 'user', name: 'github' })
    declare({ scope: 'local', project: '/b', name: 'github' })
    declare({ scope: 'project', project: '/a', name: 'github' })
    declare({ scope: 'local', project: '/a', name: 'github' })
    installPlugin('p', '/cache/p', { s: 'stdio · x' }, { scope: 'project', project: '/c' })
    installPlugin('p', '/cache/p2', { s: 'stdio · x' })

    expect(server('configured:github').projectPaths).toEqual(['/a', '/b'])
    expect(server('plugin:p:s').projectPaths).toEqual(['/c'])
  })
})

describe('revealableMcpSource', () => {
  afterEach(() => resetGrantedPaths())

  it('returns a declaring file of that server that Megatron may read', () => {
    grantPath('/repo')
    declare({ scope: 'project', project: '/repo', name: 'api' })

    expect(revealableMcpSource(db, 'configured:api', '/repo/.mcp.json')).toBe('/repo/.mcp.json')
  })

  it('refuses a path that is not one of the server declaring files', () => {
    grantPath('/repo')
    declare({ scope: 'project', project: '/repo', name: 'api' })

    expect(revealableMcpSource(db, 'configured:api', '/repo/other.json')).toBeNull()
    expect(revealableMcpSource(db, 'configured:nope', '/repo/.mcp.json')).toBeNull()
  })

  it('refuses a declaring file outside every grant', () => {
    declare({ scope: 'project', project: '/ungranted', name: 'api' })

    expect(revealableMcpSource(db, 'configured:api', '/ungranted/.mcp.json')).toBeNull()
  })

  it("reveals a plugin server's declaring file", () => {
    grantPath('/cache')
    installPlugin('p', '/cache/p', { s: 'stdio · x' })

    expect(revealableMcpSource(db, 'plugin:p:s', '/cache/p/.mcp.json')).toBe('/cache/p/.mcp.json')
  })
})

describe('live connection checks', () => {
  const checkedAt = '2026-11-18T12:00:00.000Z'
  function general(servers: { name: string; status: McpLiveStatus }[]): McpConnectionCheck {
    return { projectPath: null, checkedAt, servers }
  }

  function rowOf(check: McpConnectionCheck, id: string): McpServerRow {
    const row = listMcpServers(db, check).servers.find((candidate) => candidate.id === id)
    if (row === undefined) throw new Error(`no server ${id}`)
    return row
  }

  it('attaches the status reported for a server, matched by its tool prefix', () => {
    declare({ scope: 'user', name: 'github' })
    installPlugin('playwright', '/cache/a', { playwright: 'stdio · npx' })
    const check = general([
      { name: 'github', status: 'failed' },
      { name: 'plugin:playwright:playwright', status: 'connected' }
    ])

    expect(rowOf(check, 'configured:github').liveStatus).toEqual({ status: 'failed', checkedAt })
    expect(rowOf(check, 'plugin:playwright:playwright').liveStatus).toEqual({
      status: 'connected',
      checkedAt
    })
    expect(listMcpServers(db, check).lastCheckedAt).toBe(checkedAt)
  })

  it('lists a connector the transcripts never mention, under its real name', () => {
    const row = rowOf(
      general([{ name: 'claude.ai Linear', status: 'needs_auth' }]),
      'connector:claude_ai_Linear'
    )

    expect(row).toMatchObject({ name: 'claude.ai Linear', kind: 'connector', calls: 0 })
    expect(row.liveStatus?.status).toBe('needs_auth')
  })

  it('names a called connector as the check printed it, and credits its calls', () => {
    call('claude_ai_Notion__work___search')
    const row = rowOf(
      general([{ name: 'claude.ai Notion (work)', status: 'connected' }]),
      'connector:claude_ai_Notion__work_'
    )

    expect(row).toMatchObject({ name: 'claude.ai Notion (work)', calls: 1 })
  })

  it('lists an unknown non-connector server as observed', () => {
    expect(
      rowOf(general([{ name: 'corp-tools', status: 'connected' }]), 'observed:corp-tools')
    ).toMatchObject({
      name: 'corp-tools',
      kind: 'observed'
    })
  })

  it('leaves rows unchecked without a general check', () => {
    declare({ scope: 'user', name: 'github' })

    expect(listMcpServers(db).lastCheckedAt).toBeNull()
    expect(server('configured:github').liveStatus).toBeNull()
  })

  it('lists each per-project check that included the server on its detail', () => {
    declare({ scope: 'project', project: '/repo', name: 'api' })
    const checks = {
      general: null,
      projects: [
        {
          projectPath: '/repo',
          checkedAt,
          servers: [{ name: 'api', status: 'pending_approval' as const }]
        },
        {
          projectPath: '/other',
          checkedAt,
          servers: [{ name: 'else', status: 'connected' as const }]
        }
      ]
    }

    expect(getMcpServerDetail(db, 'configured:api', null, checks)?.projectStatuses).toEqual([
      { projectPath: '/repo', status: 'pending_approval', checkedAt }
    ])
  })
})

describe('mcpAddConflict', () => {
  it('refuses a name its scope already declares, here or in that project', () => {
    declare({ scope: 'user', name: 'github' })
    declare({ scope: 'local', project: '/a', name: 'db' })

    expect(mcpAddConflict(db, 'github', 'user', null)).toMatch(/already declares github/)
    expect(mcpAddConflict(db, 'db', 'local', '/a')).toMatch(/already declares db/)
  })

  it('allows the same name in another scope or project, where precedence decides', () => {
    declare({ scope: 'user', name: 'github' })
    declare({ scope: 'local', project: '/a', name: 'db' })

    expect(mcpAddConflict(db, 'github', 'local', '/a')).toBeNull()
    expect(mcpAddConflict(db, 'db', 'local', '/b')).toBeNull()
  })

  it("refuses a name whose tool prefix another server's tools already carry", () => {
    declare({ scope: 'user', name: 'my.server' })
    installPlugin('playwright', '/cache/a', { playwright: 'stdio · npx' })
    call('claude_ai_Slack__post')

    expect(mcpAddConflict(db, 'my_server', 'user', null)).toMatch(/mcp__my_server__.*my\.server/)
    expect(mcpAddConflict(db, 'plugin:playwright:playwright', 'user', null)).toMatch(
      /plugin:playwright:playwright/
    )
    expect(mcpAddConflict(db, 'claude.ai Slack', 'user', null)).toMatch(/claude\.ai Slack/)
  })

  it('allows a name only past calls carry, which the new server takes over', () => {
    call('retired__tool')
    expect(mcpAddConflict(db, 'retired', 'user', null)).toBeNull()
  })
})

describe('findMcpDeclaration', () => {
  it("finds an added server's declaration with its approval", () => {
    declare({ scope: 'project', project: '/a', name: 'db', approval: 'pending' })

    expect(findMcpDeclaration(db, 'db', 'project', '/a')).toEqual({
      serverId: 'configured:db',
      approval: 'pending'
    })
    expect(findMcpDeclaration(db, 'db', 'project', '/b')).toBeNull()
    expect(findMcpDeclaration(db, 'db', 'user', null)).toBeNull()
  })
})

describe('mcpAddPrecedenceNote', () => {
  it('says a new local or project server wins over the user one in its project', () => {
    declare({ scope: 'user', name: 'github' })
    expect(mcpAddPrecedenceNote(db, 'github', 'local', '/a')).toBe(
      'In this project it takes precedence over the user-scope github.'
    )
    expect(mcpAddPrecedenceNote(db, 'github', 'project', '/a')).toBe(
      'In this project it takes precedence over the user-scope github.'
    )
  })

  it("says a local server wins over its project's .mcp.json one", () => {
    declare({ scope: 'project', project: '/a', name: 'db' })
    expect(mcpAddPrecedenceNote(db, 'db', 'local', '/a')).toBe(
      'In this project it takes precedence over the .mcp.json db.'
    )
  })

  it('says which declarations win over a new one', () => {
    declare({ scope: 'local', project: '/a', name: 'github' })
    declare({ scope: 'project', project: '/b', name: 'github' })
    expect(mcpAddPrecedenceNote(db, 'github', 'user', null)).toBe(
      'In 2 projects that declare github themselves, theirs takes precedence over this one.'
    )
    declare({ scope: 'local', project: '/c', name: 'api' })
    expect(mcpAddPrecedenceNote(db, 'api', 'project', '/c')).toBe(
      'In this project the local api takes precedence over this one.'
    )
  })

  it('has nothing to say about another project, or when no other declaration exists', () => {
    declare({ scope: 'local', project: '/b', name: 'github' })
    expect(mcpAddPrecedenceNote(db, 'github', 'local', '/a')).toBeNull()
    expect(mcpAddPrecedenceNote(db, 'new-one', 'user', null)).toBeNull()
  })
})

describe('mcpLoginTarget', () => {
  it("names a configured remote server's Declaration and the project it runs from", () => {
    declare({
      scope: 'local',
      project: '/a',
      name: 'sentry',
      transport: 'http',
      location: 'sentry.io'
    })
    expect(
      mcpLoginTarget(db, { serverId: 'configured:sentry', scope: 'local', projectPath: '/a' }, null)
    ).toEqual({ ok: true, name: 'sentry', projectPath: '/a' })
  })

  it('signs a connector in account-wide, by the name Claude Code shows', () => {
    call('claude_ai_Linear__list_issues')
    expect(
      mcpLoginTarget(
        db,
        { serverId: 'connector:claude_ai_Linear', scope: null, projectPath: null },
        null
      )
    ).toEqual({ ok: true, name: 'claude.ai Linear', projectPath: null })
  })

  // A connector waiting for its first sign-in has never been called, so only the live check names it.
  it('signs in a connector only the live check has seen', () => {
    const ref = { serverId: 'connector:claude_ai_Slack', scope: null, projectPath: null }
    const check: McpConnectionCheck = {
      projectPath: null,
      checkedAt: '2026-11-24T12:00:00.000Z',
      servers: [{ name: 'claude.ai Slack', status: 'needs_auth' }]
    }
    expect(mcpLoginTarget(db, ref, check)).toEqual({
      ok: true,
      name: 'claude.ai Slack',
      projectPath: null
    })
    expect(mcpLoginTarget(db, ref, null)).toMatchObject({ ok: false })
  })

  it.each([
    [
      'a stdio server, which has no sign-in',
      { serverId: 'configured:tools', scope: 'user', projectPath: null }
    ],
    [
      'a configured server named without its scope',
      { serverId: 'configured:tools', scope: null, projectPath: null }
    ],
    [
      'a connector named with a scope',
      { serverId: 'connector:claude_ai_Linear', scope: 'user', projectPath: null }
    ],
    ['an observed server', { serverId: 'observed:retired', scope: null, projectPath: null }],
    ['an unknown server', { serverId: 'configured:nope', scope: 'user', projectPath: null }]
  ] as const)('refuses %s', (_label, ref) => {
    declare({ scope: 'user', name: 'tools' })
    call('claude_ai_Linear__list_issues')
    call('retired__tool')
    expect(mcpLoginTarget(db, ref, null)).toMatchObject({ ok: false, error: expect.any(String) })
  })
})
