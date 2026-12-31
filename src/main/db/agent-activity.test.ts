import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProjectIdentity } from '../../shared/project-identity'
import { listAgentActivity } from './agent-activity'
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
