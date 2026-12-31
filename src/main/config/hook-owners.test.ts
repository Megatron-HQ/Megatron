import Database from 'better-sqlite3'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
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
    ]
  })
})

it('still lists plugins when the marketplace list is missing or broken', () => {
  addInstall('format', 'team', '')
  expect(listHookOwners(db, root).plugins).toHaveLength(1)
  writeFileSync(join(root, 'known_marketplaces.json'), '{ broken')
  expect(listHookOwners(db, root).plugins[0].entry).toBeNull()
})
