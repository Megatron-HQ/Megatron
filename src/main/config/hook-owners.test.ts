import Database from 'better-sqlite3'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, sep } from 'path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { applySchema } from '../db/schema'
import { grantPath, resetGrantedPaths } from '../permissions'
import { listHookOwners } from './hook-owners'

let db: Database.Database
let root: string

beforeEach(() => {
  db = new Database(':memory:')
  applySchema(db)
  root = realpathSync(mkdtempSync(join(tmpdir(), 'megatron-owners-')))
  grantPath(root)
})

afterEach(() => {
  db.close()
  resetGrantedPaths()
  rmSync(root, { recursive: true, force: true })
})

function addInstall(name: string, marketplace: string, projectPath: string): void {
  db.prepare(
    `INSERT INTO plugin_registry
       (name, marketplace, installed_version, scope, install_path, last_scanned_at, project_path)
     VALUES (?, ?, '1.0.0', ?, ?, '2026-12-30T00:00:00Z', ?)`
  ).run(name, marketplace, projectPath === '' ? 'user' : 'project', join(root, name), projectPath)
}
function addAgent(name: string, scope: string, status: string, fields: string[]): void {
  db.prepare(
    `INSERT INTO agents (scope, source_path, project_path, name, status, fields)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    scope,
    join(root, `${name}.md`),
    scope === 'project' ? join(root, 'repo') : null,
    name,
    status,
    JSON.stringify(fields)
  )
}
function addSkill(name: string, type: string, plugin: string | null, project: string | null): void {
  db.prepare(
    `INSERT INTO skills (name, source_type, source_path, plugin_name, project_root, last_scanned_at)
     VALUES (?, ?, ?, ?, ?, '2026-12-30T00:00:00Z')`
  ).run(name, type, join(root, name), plugin, project)
}

it('lists every installed plugin with its marketplace entry, and every skill', () => {
  const market = join(root, 'market')
  const entry = { name: 'format', hooks: { Stop: [] } }
  mkdirSync(join(market, '.claude-plugin'), { recursive: true })
  writeFileSync(
    join(market, '.claude-plugin', 'marketplace.json'),
    JSON.stringify({ plugins: [entry] })
  )
  writeFileSync(
    join(root, 'known_marketplaces.json'),
    JSON.stringify({ team: { installLocation: market } })
  )
  addInstall('format', 'team', '')
  addInstall('lint', 'gone', join(root, 'repo'))
  addSkill('deploy', 'project', null, join(root, 'repo'))
  addSkill('tidy', 'plugin', 'format@team', null)

  expect(listHookOwners(db, root)).toEqual({
    plugins: [
      {
        plugin: 'format@team',
        installPath: join(root, 'format'),
        projectPath: null,
        entry: { value: entry, path: join(market, '.claude-plugin', 'marketplace.json') }
      },
      {
        plugin: 'lint@gone',
        installPath: join(root, 'lint'),
        projectPath: join(root, 'repo'),
        entry: null
      }
    ],
    skills: [
      {
        skill: 'deploy',
        folder: join(root, 'deploy'),
        plugin: null,
        projectPath: join(root, 'repo')
      },
      { skill: 'tidy', folder: join(root, 'tidy'), plugin: 'format@team', projectPath: null }
    ],
    agents: []
  })
})

it('gives a plugin’s skill to the projects its plugin is installed for', () => {
  const [one, two] = [join(root, 'one'), join(root, 'two')]
  addInstall('scoped', 'team', one)
  addInstall('scoped', 'team', two)
  addInstall('both', 'team', '')
  addInstall('both', 'team', one)
  for (const plugin of ['scoped', 'both', 'synced'])
    addSkill(`${plugin}/skills/a`, 'plugin', `${plugin}@team`, null)
  expect(
    listHookOwners(db, root).skills.map(({ plugin, projectPath }) => [plugin, projectPath])
  ).toEqual([
    ['both@team', null],
    ['scoped@team', one],
    ['scoped@team', two],
    ['synced@team', null]
  ])
})

it('matches installs however their folders are spelled', () => {
  const project = join(root, 'repo')
  addInstall('demo', 'team', project)
  addInstall('demo', 'team', `${project}${sep}`)
  db.prepare('UPDATE plugin_registry SET install_path = ?').run(
    `${join(root, 'demo').replaceAll(sep, '/')}/`
  )
  addSkill('demo/skills/a', 'plugin', 'demo@team', null)
  expect(listHookOwners(db, root).skills.map(({ projectPath }) => projectPath)).toEqual([project])
})

it('keeps each version of a plugin’s skill with the installs that load it', () => {
  const project = join(root, 'repo')
  addInstall('demo', 'team', '')
  addInstall('demo', 'team', project)
  db.prepare(`UPDATE plugin_registry SET install_path = ? WHERE project_path <> ''`).run(
    join(root, 'demo-old')
  )
  addSkill('demo/skills/a', 'plugin', 'demo@team', null)
  addSkill('demo-old/skills/a', 'plugin', 'demo@team', null)
  expect(listHookOwners(db, root).skills.map(({ projectPath }) => projectPath)).toEqual([
    project,
    null
  ])
})

it.each([[['.claude-plugin', 'marketplace.json']], [['marketplace.json']]])(
  'names the marketplace file that may declare hooks and can’t be read: %j',
  (location) => {
    const manifest = join(root, 'market', ...location)
    // A folder in the file's place can't be read as one, on every system.
    mkdirSync(manifest, { recursive: true })
    writeFileSync(
      join(root, 'known_marketplaces.json'),
      JSON.stringify({ team: { installLocation: join(root, 'market') } })
    )
    addInstall('format', 'team', '')
    expect(listHookOwners(db, root).plugins[0].entry).toEqual({
      unreadPath: manifest,
      status: 'unreadable'
    })
  }
)

it('still lists plugins when the marketplace list is missing or broken', () => {
  addInstall('format', 'team', '')
  expect(listHookOwners(db, root).plugins).toHaveLength(1)
  writeFileSync(join(root, 'known_marketplaces.json'), '{ broken')
  expect(listHookOwners(db, root).plugins[0].entry).toBeNull()
})

it('lists the agents Claude Code loads, but no plugin’s, whose hooks it ignores', () => {
  addAgent('review', 'project', 'loaded', ['name', 'hooks'])
  addAgent('plain', 'user', 'loaded', ['name'])
  addAgent('huge', 'user', 'unknown', [])
  addAgent('torn', 'user', 'skipped', ['hooks'])
  addAgent('helper', 'plugin', 'loaded', ['hooks'])
  expect(listHookOwners(db, root).agents).toEqual([
    { agent: 'huge', path: join(root, 'huge.md'), projectPath: null, mayHaveHooks: true },
    { agent: 'plain', path: join(root, 'plain.md'), projectPath: null, mayHaveHooks: false },
    {
      agent: 'review',
      path: join(root, 'review.md'),
      projectPath: join(root, 'repo'),
      mayHaveHooks: true
    }
  ])
})
