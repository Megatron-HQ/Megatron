import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProjectIdentity } from '../../shared/project-identity'
import { getAgentRunDetail, listAgentActivity } from './agent-activity'
import { applySchema } from './schema'

let db: Database.Database
let nextRun = 0

const noLinks: ProjectIdentity = { checkoutOf: () => null, usageProjectOf: () => undefined }

beforeEach(() => {
  nextRun = 0
  db = new Database(':memory:')
  applySchema(db)
})
afterEach(() => {
  db.close()
})

function agent(
  path: string,
  name: string,
  options: { scope?: 'user' | 'project' | 'plugin'; install?: string; status?: string } = {}
): void {
  const { scope = 'user', install = null, status = 'loaded' } = options
  db.prepare(
    `INSERT INTO agents (scope, source_path, install_path, name, status, fields)
     VALUES (?, ?, ?, ?, ?, '[]')`
  ).run(scope, path, install, name, status)
}

function plugin(name: string, marketplace: string, install: string): void {
  db.prepare(
    `INSERT INTO plugin_registry (name, marketplace, installed_version, last_scanned_at, scope, project_path, install_path)
     VALUES (?, ?, '1', '', 'user', '', ?)`
  ).run(name, marketplace, install)
}

function run(
  name: string,
  project = '/repo',
  builtIn: number | null = 0,
  day = 1,
  cwd: string | null = null
): void {
  nextRun += 1
  db.prepare(
    `INSERT OR IGNORE INTO sessions_meta (session_id, cwd, started_at, message_count, source_mtime_ms)
     VALUES (?, ?, '2026-12-01T00:00:00.000Z', 1, 1)`
  ).run(project, project)
  db.prepare(
    `INSERT INTO subagent_runs (agent_id, session_id, cwd, agent_name, is_built_in, started_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(`agent-${nextRun}`, project, cwd, name, builtIn, `2026-12-0${day}T09:00:00.000Z`)
}

const activity = (
  identity = noLinks
): { agents: Record<string, number>; others: [string, string, number][] } => {
  const { agents, others } = listAgentActivity(db, identity)
  return {
    agents: Object.fromEntries(agents.map(({ key, runs }) => [key, runs])),
    others: others.map(({ kind, name, runs }) => [kind, name, runs])
  }
}

describe('which agent a run belongs to', () => {
  it('counts runs, the sessions they were in and the latest one', () => {
    agent('/home/a/.claude/agents/r.md', 'reviewer')
    run('reviewer', '/repo', 0, 1)
    run('reviewer', '/repo', 0, 3)
    run('reviewer', '/other', 0, 2)
    expect(listAgentActivity(db, noLinks).agents).toEqual([
      {
        key: 'user:/home/a/.claude/agents/r.md',
        runs: 3,
        sessions: 2,
        lastRunAt: '2026-12-03T09:00:00.000Z'
      }
    ])
  })

  it('gives a name to the closest project folder first, then to the user', () => {
    agent('/home/a/.claude/agents/r.md', 'reviewer')
    agent('/repo/.claude/agents/r.md', 'reviewer', { scope: 'project' })
    agent('/repo/app/.claude/agents/team/r.md', 'reviewer', { scope: 'project' })
    run('reviewer', '/repo/app/src')
    run('reviewer', '/repo/api')
    run('reviewer', '/repo-two')
    expect(activity()).toEqual({
      agents: {
        'project:/repo/app/.claude/agents/team/r.md': 1,
        'project:/repo/.claude/agents/r.md': 1,
        'user:/home/a/.claude/agents/r.md': 1
      },
      others: []
    })
  })

  it('finds a project agent for a run in a worktree of that project', () => {
    agent('/repo/.claude/agents/r.md', 'reviewer', { scope: 'project' })
    run('reviewer', '/trees/fix/app')
    const linked: ProjectIdentity = {
      ...noLinks,
      checkoutOf: (path) => ({
        worktree: '/trees/fix',
        canonical: '/repo',
        path: path.replace('/trees/fix', '/repo')
      })
    }
    expect(activity(linked).agents).toEqual({ 'project:/repo/.claude/agents/r.md': 1 })
  })

  it('names a plugin agent by its plugin, and never by a file of the user with the same name', () => {
    plugin('kit', 'market', '/cache/kit/1')
    agent('/cache/kit/1/agents/deep/t.md', 'deep:tester', {
      scope: 'plugin',
      install: '/cache/kit/1'
    })
    agent('/home/a/.claude/agents/t.md', 'tester')
    run('kit:deep:tester')
    expect(activity().agents).toEqual({ 'plugin:kit@market:deep:tester': 1 })
  })

  it('counts a plugin installed twice as one agent', () => {
    for (const version of ['1', '2']) {
      db.prepare(
        `INSERT INTO plugin_registry (name, marketplace, installed_version, last_scanned_at, scope, project_path, install_path)
         VALUES ('kit', 'market', '1', '', 'project', ?, ?)`
      ).run(`/repo${version}`, `/cache/kit/${version}`)
      agent(`/cache/kit/${version}/agents/t.md`, 'tester', {
        scope: 'plugin',
        install: `/cache/kit/${version}`
      })
    }
    run('kit:tester')
    expect(activity().agents).toEqual({ 'plugin:kit@market:tester': 1 })
  })

  it('says when two agents could have run instead of picking one', () => {
    agent('/home/a/.claude/agents/one.md', 'reviewer')
    agent('/home/a/.claude/agents/two.md', 'reviewer')
    run('reviewer')
    expect(listAgentActivity(db, noLinks)).toMatchObject({
      agents: [],
      others: [
        {
          kind: 'ambiguous',
          name: 'reviewer',
          candidates: ['user:/home/a/.claude/agents/one.md', 'user:/home/a/.claude/agents/two.md'],
          runs: 1
        }
      ]
    })
  })

  it('says when plugins from two marketplaces could have run', () => {
    for (const market of ['one', 'two']) {
      plugin('kit', market, `/cache/${market}`)
      agent(`/cache/${market}/agents/t.md`, 'tester', {
        scope: 'plugin',
        install: `/cache/${market}`
      })
    }
    run('kit:tester')
    expect(activity().others).toEqual([['ambiguous', 'kit:tester', 1]])
  })

  it('prefers a file Claude Code loads, but keeps the runs of one it now skips', () => {
    agent('/repo/.claude/agents/r.md', 'reviewer', { scope: 'project', status: 'skipped' })
    run('reviewer')
    expect(activity().agents).toEqual({ 'project:/repo/.claude/agents/r.md': 1 })
    agent('/home/a/.claude/agents/r.md', 'reviewer')
    expect(activity().agents).toEqual({ 'user:/home/a/.claude/agents/r.md': 1 })
  })

  it('lists built-in agents and those with no file apart', () => {
    run('Explore', '/repo', 1)
    run('gone')
    run('gone:tester')
    expect(activity()).toEqual({
      agents: {},
      others: [
        ['built-in', 'Explore', 1],
        ['no-file', 'gone', 1],
        ['no-file', 'gone:tester', 1]
      ]
    })
  })

  it('takes Claude Code’s word for whether a run was the built-in agent or a file named like it', () => {
    agent('/home/a/.claude/agents/e.md', 'Explore')
    run('Explore', '/repo', 1)
    run('Explore', '/repo', 0)
    expect(activity()).toEqual({
      agents: { 'user:/home/a/.claude/agents/e.md': 1 },
      others: [['built-in', 'Explore', 1]]
    })
  })

  it('never calls a file gone when Claude Code did not record whether the agent was built in', () => {
    run('general-purpose', '/repo', null)
    run('statusline-setup', '/repo', null)
    expect(activity().others).toEqual([
      ['built-in', 'general-purpose', 1],
      ['unknown', 'statusline-setup', 1]
    ])
  })

  describe('in a session that moved to another folder', () => {
    const [first, second] = ['/one', '/two'].map((root) => `${root}/.claude/agents/r.md`)

    it('uses the folder that has the agent when only one does', () => {
      agent(second, 'reviewer', { scope: 'project' })
      run('reviewer', '/one', 0, 1, '/two')
      expect(activity().agents).toEqual({ [`project:${second}`]: 1 })
    })

    it('says it can’t tell when both do', () => {
      agent(first, 'reviewer', { scope: 'project' })
      agent(second, 'reviewer', { scope: 'project' })
      run('reviewer', '/one', 0, 1, '/two')
      expect(listAgentActivity(db, noLinks).others).toMatchObject([
        { kind: 'ambiguous', candidates: [`project:${first}`, `project:${second}`], runs: 1 }
      ])
    })
  })
})

describe('one agent’s runs', () => {
  const REVIEWER = 'user:/home/a/.claude/agents/r.md'
  const spend = (agentId: string | null, session: string, output: number): void => {
    nextRun += 1
    db.prepare(
      `INSERT INTO turn_usage
       (logical_turn_key, source_uuid, session_id, turn_index, model, input_tokens, output_tokens,
        cache_read_tokens, cache_creation_tokens, cache_creation_5m_tokens, cache_creation_1h_tokens,
        agent_id, invoked_at)
       VALUES (?, ?, ?, 0, 'sonnet', 1, ?, 10, 100, 0, 0, ?, '2026-12-01T09:00:00.000Z')`
    ).run(`turn-${nextRun}`, `turn-${nextRun}`, session, output, agentId)
  }

  it('lists where it ran, newest first, with the tokens of its own responses', () => {
    agent('/home/a/.claude/agents/r.md', 'reviewer')
    run('reviewer', '/repo', 0, 1)
    run('reviewer', '/repo', 0, 3)
    run('reviewer', '/other', 0, 2)
    run('general-purpose', '/repo', 1, 4)
    spend('agent-1', '/repo', 5)
    spend('agent-1', '/repo', 6)
    spend('agent-3', '/other', 7)
    spend('agent-4', '/repo', 1_000)
    spend(null, '/repo', 1_000)
    expect(getAgentRunDetail(db, noLinks, REVIEWER)).toMatchObject({
      runs: 3,
      sessions: 2,
      lastRunAt: '2026-12-03T09:00:00.000Z',
      unclearRuns: 0,
      projects: [
        { project: '/repo', count: 2 },
        { project: '/other', count: 1 }
      ],
      tokens: { runs: 2, input: 3, output: 18, cacheRead: 30, cacheCreation: 300 },
      recent: [
        { startedAt: '2026-12-03T09:00:00.000Z', project: '/repo', outputTokens: null },
        { startedAt: '2026-12-02T09:00:00.000Z', project: '/other', outputTokens: 7 },
        { startedAt: '2026-12-01T09:00:00.000Z', project: '/repo', outputTokens: 11 }
      ]
    })
  })

  // A fork takes a run over when its first session is deleted; its responses keep the first session.
  it('finds the tokens of a run that another session took over', () => {
    agent('/home/a/.claude/agents/r.md', 'reviewer')
    run('reviewer', '/repo', 0, 1)
    db.prepare(
      `INSERT INTO sessions_meta (session_id, cwd, started_at, message_count, source_mtime_ms)
       VALUES ('first-session', '/repo', '2026-12-01T00:00:00.000Z', 1, 1)`
    ).run()
    spend('agent-1', 'first-session', 5)
    expect(getAgentRunDetail(db, noLinks, REVIEWER).tokens).toMatchObject({ runs: 1, output: 5 })
  })

  it('has nothing to add for an agent that never ran', () => {
    agent('/home/a/.claude/agents/r.md', 'reviewer')
    expect(getAgentRunDetail(db, noLinks, REVIEWER)).toMatchObject({
      runs: 0,
      sessions: 0,
      lastRunAt: null,
      unclearRuns: 0,
      projects: [],
      tokens: null,
      recent: []
    })
  })

  it('keeps runs another agent could have made apart', () => {
    agent('/home/a/.claude/agents/one.md', 'twin')
    agent('/home/a/.claude/agents/two.md', 'twin')
    run('twin')
    run('twin')
    expect(getAgentRunDetail(db, noLinks, 'user:/home/a/.claude/agents/two.md')).toMatchObject({
      runs: 0,
      unclearRuns: 2
    })
  })

  it('names the project a worktree belongs to', () => {
    agent('/home/a/.claude/agents/r.md', 'reviewer')
    run('reviewer', '/repo')
    run('reviewer', '/trees/fix')
    const linked: ProjectIdentity = {
      checkoutOf: () => null,
      usageProjectOf: () => ({ id: 'repo', path: '/repo' }) as never
    }
    const { projects, recent } = getAgentRunDetail(db, linked, REVIEWER)
    expect(projects).toEqual([{ project: '/repo', count: 2 }])
    expect(recent.map(({ project }) => project)).toEqual(['/repo', '/repo'])
  })

  it('shows only the latest runs of an agent used often', () => {
    agent('/home/a/.claude/agents/r.md', 'reviewer')
    for (let count = 0; count < 30; count++) run('reviewer')
    const detail = getAgentRunDetail(db, noLinks, REVIEWER)
    expect(detail.runs).toBe(30)
    expect(detail.recent).toHaveLength(10)
  })
})
