import Database from 'better-sqlite3'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as permissions from '../permissions'
import { listAgents } from '../db/agents'
import { applySchema } from '../db/schema'
import {
  defaultConfigRoot,
  grantPath,
  resetGrantedPaths,
  revokePath,
  setClaudeConfig
} from '../permissions'
import { homedir } from 'os'
import { scanPluginRegistry } from './plugin-registry'
import { mcpEndpointKey } from './mcp-server-config'
import { createProjectIdentity } from '../project-identity'
import { createGitRepos, type GitRepos } from './git-repos'
import type { WorktreeLink } from '../../shared/ipc'

// This Scan's Git Repos, given the links an earlier Scan saved through main's owner.
function reposSaving(links: WorktreeLink[]): GitRepos {
  const owner = createProjectIdentity({
    store: { read: () => [], write: () => undefined },
    claudeCodeFolders: [],
    sessionPaths: () => [],
    catalog: () => []
  })
  owner.recordScan({ worktrees: links, canonicalCheckouts: [] })
  return createGitRepos(owner.snapshot())
}

let db: Database.Database
let tmpDir: string
let pluginsDir: string
let userSettingsPath: string

interface RegistryRow {
  name: string
  marketplace: string
  marketplace_repo: string | null
  installed_version: string
  scope: string
  install_path: string
  last_scanned_at: string
  installed_at: string | null
  last_updated: string | null
  git_commit_sha: string | null
  disabled_reason: string | null
  available_version: string | null
  project_path: string
}

interface SkillRow {
  id: number
  name: string
  source_type: string
  source_path: string
  plugin_name: string | null
  description: string | null
  license: string | null
  metadata_json: string | null
  created_at: string | null
  modified_at: string | null
  hook_events: string | null
  disabled_reason: string | null
  model_invocable: number
}

function allRegistry(): RegistryRow[] {
  return db.prepare('SELECT * FROM plugin_registry ORDER BY name').all() as RegistryRow[]
}

function pluginSkills(): SkillRow[] {
  return db
    .prepare("SELECT * FROM skills WHERE source_type = 'plugin' ORDER BY source_path")
    .all() as SkillRow[]
}

function allComponents(): Record<string, unknown>[] {
  return db
    .prepare('SELECT * FROM plugin_components ORDER BY install_path, kind, name')
    .all() as Record<string, unknown>[]
}

function writeInstalledPlugins(content: unknown): void {
  writeFileSync(join(pluginsDir, 'installed_plugins.json'), JSON.stringify(content))
}

describe('removed project installs', () => {
  it.each(['project', 'local'])(
    'prunes a deleted %s install recorded through a selected directory alias',
    (scope) => {
      const workspace = join(tmpDir, 'workspace')
      const selected = join(tmpDir, 'selected')
      mkdirSync(workspace)
      symlinkSync(workspace, selected, process.platform === 'win32' ? 'junction' : 'dir')
      resetGrantedPaths()
      const approvedWorkspace = grantPath(selected)
      grantPath(pluginsDir)
      grantPath(userSettingsPath)
      const repository = join(selected, 'removed')
      const installPath = join(approvedWorkspace, 'cache', 'plugin-a')
      mkdirSync(repository)
      writePluginSkill(installPath, 'example', '---\nname: example\n---\nBody')
      writeInstalledPlugins({
        version: 2,
        plugins: {
          'plugin-a@market-1': [{ scope, projectPath: repository, installPath, version: '1.0.0' }]
        }
      })
      const registryFile = join(pluginsDir, 'installed_plugins.json')
      const original = readFileSync(registryFile, 'utf8')
      scanPluginRegistry(db, pluginsDir, userSettingsPath)
      expect(allRegistry()).toHaveLength(1)
      expect(pluginSkills()).toHaveLength(1)
      rmSync(repository, { recursive: true })

      scanPluginRegistry(db, pluginsDir, userSettingsPath)

      expect(allRegistry()).toEqual([])
      expect(pluginSkills()).toEqual([])
      expect(readFileSync(registryFile, 'utf8')).toBe(original)
    }
  )

  it('prunes a deleted discovered project install without changing Claude registry files', () => {
    const repository = join(tmpDir, 'removed')
    const installPath = join(tmpDir, 'cache', 'plugin-a')
    mkdirSync(repository)
    writePluginSkill(installPath, 'example', '---\nname: example\n---\nBody')
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [
          { scope: 'project', projectPath: repository, installPath, version: '1.0.0' }
        ]
      }
    })
    const registryFile = join(pluginsDir, 'installed_plugins.json')
    const original = readFileSync(registryFile, 'utf8')
    scanPluginRegistry(db, pluginsDir, userSettingsPath)
    rmSync(repository, { recursive: true })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    expect(allRegistry()).toEqual([])
    expect(pluginSkills()).toEqual([])
    expect(readFileSync(registryFile, 'utf8')).toBe(original)
  })

  describe('worktree installs', () => {
    // Outside every grant, so only the repository's own worktree list can say it is gone.
    const worktree = (name: string): string => resolve(tmpDir, '..', `${tmpDir}-${name}`)
    function installAt(projectPath: string): void {
      const installPath = join(tmpDir, 'cache', 'plugin-a')
      writePluginSkill(installPath, 'example', '---\nname: example\n---\nBody')
      writeInstalledPlugins({
        version: 2,
        plugins: {
          'plugin-a@market-1': [{ scope: 'local', projectPath, installPath, version: '1.0.0' }]
        }
      })
    }
    let app: string
    beforeEach(() => {
      app = join(tmpDir, 'app')
      const entry = join(app, '.git', 'worktrees', 'live')
      mkdirSync(entry, { recursive: true })
      writeFileSync(join(entry, 'gitdir'), `${join(worktree('live'), '.git')}\n`)
    })

    it('drops an install in a worktree its repository has pruned', () => {
      installAt(worktree('gone'))
      scanPluginRegistry(
        db,
        pluginsDir,
        userSettingsPath,
        reposSaving([{ path: worktree('gone'), canonical: app }])
      )
      expect(allRegistry()).toEqual([])
    })

    it('keeps an install in a live worktree', () => {
      installAt(worktree('live'))
      scanPluginRegistry(
        db,
        pluginsDir,
        userSettingsPath,
        reposSaving([{ path: worktree('live'), canonical: app }])
      )
      expect(allRegistry()).toHaveLength(1)
    })

    it('keeps an install in a locked worktree whose folder is temporarily missing', () => {
      const locked = join(tmpDir, 'locked')
      const entry = join(app, '.git', 'worktrees', 'locked')
      mkdirSync(entry, { recursive: true })
      writeFileSync(join(entry, 'gitdir'), join(locked, '.git') + '\n')
      writeFileSync(join(entry, 'locked'), 'on a removable drive\n')
      installAt(locked)

      scanPluginRegistry(
        db,
        pluginsDir,
        userSettingsPath,
        reposSaving([{ path: locked, canonical: app }])
      )
      expect(allRegistry()).toHaveLength(1)
    })

    it('keeps an install when the repository cannot be read', () => {
      installAt(worktree('gone'))
      scanPluginRegistry(
        db,
        pluginsDir,
        userSettingsPath,
        reposSaving([{ path: worktree('gone'), canonical: worktree('ungranted-app') }])
      )
      expect(allRegistry()).toHaveLength(1)
    })
  })

  it('retains missing individually granted installs and shared user installs', () => {
    const repository = join(tmpDir, 'direct')
    const installPath = join(tmpDir, 'cache', 'plugin-a')
    mkdirSync(repository)
    grantPath(repository)
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [
          { scope: 'project', projectPath: repository, installPath, version: '1.0.0' },
          { scope: 'user', installPath, version: '1.0.0' }
        ]
      }
    })
    scanPluginRegistry(db, pluginsDir, userSettingsPath)
    rmSync(repository, { recursive: true })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    expect(
      allRegistry()
        .map((row) => row.scope)
        .sort()
    ).toEqual(['project', 'user'])
  })
})

describe('plugin agents', () => {
  const agentRows = (): unknown[] =>
    listAgents(db).map(({ scope, plugin, name, model }) => ({ scope, plugin, name, model }))

  it('stores each install’s agents, and drops them with the plugin', () => {
    const installPath = join(tmpDir, 'cache', 'plugin-a')
    mkdirSync(join(installPath, 'agents', 'review'), { recursive: true })
    writeFileSync(
      join(installPath, 'agents', 'review', 'security.md'),
      '---\nname: audit\ndescription: ok\nmodel: opus\n---\nBody'
    )
    writeInstalledPlugins({
      version: 2,
      plugins: { 'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }] }
    })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)
    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    expect(agentRows()).toEqual([
      { scope: 'plugin', plugin: 'plugin-a@market-1', name: 'review:audit', model: 'opus' }
    ])

    writeInstalledPlugins({ version: 2, plugins: {} })
    scanPluginRegistry(db, pluginsDir, userSettingsPath)
    expect(agentRows()).toEqual([])
  })

  it('still scans a plugin whose two agent files give one name', () => {
    const installPath = join(tmpDir, 'cache', 'plugin-a')
    mkdirSync(join(installPath, 'agents'), { recursive: true })
    for (const file of ['a.md', 'b.md'])
      writeFileSync(
        join(installPath, 'agents', file),
        '---\nname: same\ndescription: ok\n---\nBody'
      )
    writeInstalledPlugins({
      version: 2,
      plugins: { 'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }] }
    })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    expect(allRegistry()).toHaveLength(1)
    expect(agentRows()).toHaveLength(2)
    expect(allComponents().filter((component) => component.kind === 'agent')).toHaveLength(1)
  })

  it('stores a file the manifest lists twice once', () => {
    const installPath = join(tmpDir, 'cache', 'plugin-a')
    mkdirSync(join(installPath, '.claude-plugin'), { recursive: true })
    writeFileSync(join(installPath, 'one.md'), '---\nname: one\ndescription: ok\n---\nBody')
    writeFileSync(
      join(installPath, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name: 'plugin-a', agents: ['./one.md', './one.md'] })
    )
    writeInstalledPlugins({
      version: 2,
      plugins: { 'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }] }
    })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    expect(agentRows()).toHaveLength(1)
  })
})

describe('hidden project installs', () => {
  function writeInstalls(): { hidden: string; installPath: string } {
    const hidden = join(tmpDir, 'staghorn')
    const installPath = join(tmpDir, 'cache', 'plugin-a')
    mkdirSync(join(hidden, 'web'), { recursive: true })
    writePluginSkill(installPath, 'example', '---\nname: example\n---\nBody')
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [
          { scope: 'project', projectPath: join(hidden, 'web'), installPath, version: '1.0.0' }
        ],
        'plugin-b@market-1': [
          { scope: 'local', projectPath: hidden, installPath, version: '1.0.0' },
          { scope: 'user', installPath, version: '1.0.0' }
        ]
      }
    })
    return { hidden, installPath }
  }

  it('leaves out installs in a hidden folder, and a plugin with no other install', () => {
    const { hidden } = writeInstalls()
    const registryFile = join(pluginsDir, 'installed_plugins.json')
    const original = readFileSync(registryFile, 'utf8')

    scanPluginRegistry(db, pluginsDir, userSettingsPath, undefined, undefined, [hidden])

    expect(allRegistry().map((row) => [row.name, row.scope])).toEqual([['plugin-b', 'user']])
    expect(readFileSync(registryFile, 'utf8')).toBe(original)
  })

  it('keeps every install when nothing is hidden', () => {
    writeInstalls()
    scanPluginRegistry(db, pluginsDir, userSettingsPath)
    expect(allRegistry()).toHaveLength(3)
  })
})

function writeMarketplaces(content: unknown): void {
  writeFileSync(join(pluginsDir, 'known_marketplaces.json'), JSON.stringify(content))
}

function writeUserSettings(content: unknown): void {
  writeFileSync(userSettingsPath, JSON.stringify(content))
}

function writePluginSkill(installPath: string, skillName: string, frontmatter: string): void {
  const dirPath = join(installPath, 'skills', skillName)
  mkdirSync(dirPath, { recursive: true })
  writeFileSync(join(dirPath, 'SKILL.md'), frontmatter)
}

// Mirrors a single-skill, root-style plugin (e.g. humanizer): SKILL.md sits directly at
// installPath, with no `skills/` container dir at all.
function writeRootPluginSkill(installPath: string, frontmatter: string): void {
  mkdirSync(installPath, { recursive: true })
  writeFileSync(join(installPath, 'SKILL.md'), frontmatter)
}

// Mirrors a real installed plugin's `.claude-plugin/plugin.json` declaring a hooks manifest
// (e.g. ponytail's `"hooks": "./hooks/claude-codex-hooks.json"`) plus the manifest file itself.
function writePluginManifestWithHooks(
  installPath: string,
  hooksRelPath: string,
  hookEvents: Record<string, unknown>
): void {
  const manifestDir = join(installPath, '.claude-plugin')
  mkdirSync(manifestDir, { recursive: true })
  writeFileSync(
    join(manifestDir, 'plugin.json'),
    JSON.stringify({ name: 'plugin-a', hooks: hooksRelPath })
  )
  const hooksPath = join(installPath, hooksRelPath)
  mkdirSync(join(hooksPath, '..'), { recursive: true })
  writeFileSync(hooksPath, JSON.stringify({ hooks: hookEvents }))
}

beforeEach(() => {
  db = new Database(':memory:')
  applySchema(db)
  tmpDir = mkdtempSync(join(tmpdir(), 'megatron-test-'))
  pluginsDir = join(tmpDir, 'plugins')
  userSettingsPath = join(tmpDir, 'user-settings.json')
  mkdirSync(pluginsDir, { recursive: true })
  grantPath(tmpDir)
})

afterEach(() => {
  vi.restoreAllMocks()
  resetGrantedPaths()
  rmSync(tmpDir, { recursive: true, force: true })
})

// claude.ai syncs Cowork plugins into plugins/synced/<bucket>/<plugin>~g<n>/, outside
// installed_plugins.json; Claude Code calls their skills `<plugin>:<skill>` (#84).
describe('synced plugin skills', () => {
  const bucket = 'bd042169-d0c1_03e479cf'

  function signedIn(account: Record<string, unknown> | null): void {
    const directory = join(tmpDir, 'claude-config')
    mkdirSync(directory, { recursive: true })
    const claudeJson = join(directory, '.claude.json')
    writeFileSync(claudeJson, JSON.stringify(account === null ? {} : { oauthAccount: account }))
    setClaudeConfig({ directory, claudeJson, source: 'settings' })
  }

  beforeEach(() => signedIn(null))
  afterEach(() => setClaudeConfig(defaultConfigRoot(homedir())))

  it('indexes only the signed-in account’s synced plugins', () => {
    writeInstalledPlugins({ version: 2, plugins: {} })
    for (const owner of ['org-a_acct-a', 'org-b_acct-b']) {
      const dirPath = join(pluginsDir, 'synced', owner, 'cowork~g2', 'skills', 'create')
      mkdirSync(dirPath, { recursive: true })
      writeFileSync(join(dirPath, 'SKILL.md'), '---\nname: create\n---\nBody')
    }
    signedIn({ organizationUuid: 'org-a', accountUuid: 'acct-a' })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    expect(pluginSkills().map((row) => row.source_path)).toEqual([
      join(pluginsDir, 'synced', 'org-a_acct-a', 'cowork~g2', 'skills', 'create')
    ])
  })

  function writeSyncedPluginSkill(plugin: string, skill: string): string {
    const dirPath = join(pluginsDir, 'synced', bucket, `${plugin}~g2`, 'skills', skill)
    mkdirSync(dirPath, { recursive: true })
    writeFileSync(join(dirPath, 'SKILL.md'), `---\nname: ${skill}\ndescription: d\n---\nBody`)
    writeFileSync(join(pluginsDir, 'synced', bucket, `${plugin}~g2.meta.json`), '{}')
    return dirPath
  }

  it('indexes a synced plugin’s skills under the name Claude Code calls them by', () => {
    writeInstalledPlugins({ version: 2, plugins: {} })
    const skill = writeSyncedPluginSkill('cowork-plugin-management', 'create-cowork-plugin')

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    expect(pluginSkills()).toMatchObject([
      {
        name: 'cowork-plugin-management:create-cowork-plugin',
        source_path: skill,
        plugin_name: 'cowork-plugin-management@synced',
        disabled_reason: null
      }
    ])
    expect(allRegistry()).toEqual([])
  })

  it('removes a synced plugin skill once claude.ai stops syncing it', () => {
    writeInstalledPlugins({ version: 2, plugins: {} })
    writeSyncedPluginSkill('cowork-plugin-management', 'create-cowork-plugin')
    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    rmSync(join(pluginsDir, 'synced', bucket), { recursive: true })
    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    expect(pluginSkills()).toEqual([])
  })
})

describe('scanPluginRegistry', () => {
  it('retains cached disablement when settings become invalid', () => {
    const install = join(tmpDir, 'install')
    writeRootPluginSkill(install, '---\nname: demo\n---\nBody')
    writeInstalledPlugins({ plugins: { 'demo@market': [{ scope: 'user', installPath: install }] } })
    writeUserSettings({ enabledPlugins: { 'demo@market': false } })
    scanPluginRegistry(db, pluginsDir, userSettingsPath)
    writeFileSync(userSettingsPath, '{invalid')
    expect(scanPluginRegistry(db, pluginsDir, userSettingsPath)).toMatchObject({
      status: 'partial'
    })
    expect(allRegistry()[0].disabled_reason).toBe('plugin')
    expect(pluginSkills()[0].disabled_reason).toBe('plugin')
  })
  it.each([{ plugins: null }, { plugins: [] }, { plugins: { 'demo@market': null } }])(
    'preserves the registry on an invalid snapshot %j',
    (invalid) => {
      writeInstalledPlugins({
        version: 2,
        plugins: { 'demo@market': [{ scope: 'user', installPath: join(tmpDir, 'install') }] }
      })
      scanPluginRegistry(db, pluginsDir, userSettingsPath)
      const before = allRegistry()
      writeInstalledPlugins(invalid)
      expect(scanPluginRegistry(db, pluginsDir, userSettingsPath)).toMatchObject({
        status: 'partial'
      })
      expect(allRegistry()).toEqual(before)
    }
  )

  it('preserves an unreadable root-style plugin skill', () => {
    const install = join(tmpDir, 'install')
    writeRootPluginSkill(install, '---\nname: demo\ndescription: useful\n---\nBody')
    writeInstalledPlugins({ plugins: { 'demo@market': [{ scope: 'user', installPath: install }] } })
    scanPluginRegistry(db, pluginsDir, userSettingsPath)
    const before = pluginSkills()
    const read = permissions.readAllowedFile
    vi.spyOn(permissions, 'readAllowedFile').mockImplementation((path, limit) =>
      path === join(install, 'SKILL.md')
        ? { status: 'unavailable', contents: null }
        : read(path, limit)
    )
    scanPluginRegistry(db, pluginsDir, userSettingsPath)
    expect(pluginSkills()).toEqual(before)
  })
  it('preserves unreadable container skills while refreshing a readable root skill', () => {
    const installPath = join(tmpDir, 'install-a')
    writePluginSkill(installPath, 'container-skill', '---\nname: container-skill\n---\nBody')
    writeRootPluginSkill(installPath, '---\nname: root-skill\ndescription: Before\n---\nBody')
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }]
      }
    })
    scanPluginRegistry(db, pluginsDir)
    const container = pluginSkills().find((skill) => skill.name === 'plugin-a:container-skill')
    writeRootPluginSkill(installPath, '---\nname: root-skill\ndescription: After\n---\nBody')
    const readDirectory = permissions.readAllowedDirectory
    vi.spyOn(permissions, 'readAllowedDirectory').mockImplementation((path) =>
      path === join(installPath, 'skills')
        ? { status: 'unavailable', entries: [] }
        : readDirectory(path)
    )

    scanPluginRegistry(db, pluginsDir)

    expect(pluginSkills().find((skill) => skill.name === 'plugin-a:container-skill')).toEqual(
      container
    )
    expect(pluginSkills().find((skill) => skill.name === 'plugin-a:root-skill')?.description).toBe(
      'After'
    )
  })

  it('inserts two plugins across two marketplaces with repos resolved', () => {
    const installPathA = join(tmpDir, 'install-a')
    const installPathB = join(tmpDir, 'install-b')
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath: installPathA, version: '1.0.0' }],
        'plugin-b@market-2': [{ scope: 'user', installPath: installPathB, version: '2.0.0' }]
      }
    })
    writeMarketplaces({
      'market-1': { source: { repo: 'org/repo1' } },
      'market-2': { source: { repo: 'org/repo2' } }
    })

    scanPluginRegistry(db, pluginsDir)

    const rows = allRegistry()
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      name: 'plugin-a',
      marketplace: 'market-1',
      marketplace_repo: 'org/repo1',
      installed_version: '1.0.0'
    })
    expect(rows[1]).toMatchObject({
      name: 'plugin-b',
      marketplace: 'market-2',
      marketplace_repo: 'org/repo2',
      installed_version: '2.0.0'
    })
  })

  // Claude Code 2.1.358 stores a marketplace added by its GitHub address as a git URL, with no `repo`.
  it.each([
    ['an HTTPS address', 'https://github.com/org/repo.git', 'org/repo'],
    ['an HTTPS address without .git', 'https://github.com/org/repo', 'org/repo'],
    ['a www address', 'https://www.github.com/org/repo/', 'org/repo'],
    ['an SSH address', 'git@github.com:org/repo.git', 'org/repo'],
    ['an ssh:// address', 'ssh://git@github.com/org/repo.git', 'org/repo'],
    ['an address holding a token', 'https://user:secret@github.com/org/repo.git', 'org/repo'],
    ['another host', 'https://gitlab.com/org/repo.git', null],
    ['a lookalike host', 'https://github.com.example.com/org/repo.git', null],
    ['GitHub in another host’s path', 'https://example.com/@github.com/org/repo.git', null],
    ['a file inside a repository', 'https://github.com/org/repo/blob/main/marketplace.json', null],
    ['an address with a query', 'https://github.com/org/repo.git?token=secret', null],
    ['an address with a fragment', 'https://github.com/org/repo#secret', null],
    ['a value that is not text', 7, null]
  ])('resolves the repo of a marketplace added by %s', (_label, url, expected) => {
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [
          { scope: 'user', installPath: join(tmpDir, 'install-a'), version: '1.0.0' }
        ]
      }
    })
    writeMarketplaces({ 'market-1': { source: { source: 'git', url } } })

    scanPluginRegistry(db, pluginsDir)

    expect(allRegistry()[0].marketplace_repo).toBe(expected)
  })

  it('sets repo to NULL when the marketplace is missing from known_marketplaces.json', () => {
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@unknown-market': [
          { scope: 'user', installPath: join(tmpDir, 'install-a'), version: '1.0.0' }
        ]
      }
    })
    writeMarketplaces({})

    scanPluginRegistry(db, pluginsDir)

    expect(allRegistry()[0].marketplace_repo).toBeNull()
  })

  it('writes rows with NULL repos when known_marketplaces.json is missing entirely', () => {
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [
          { scope: 'user', installPath: join(tmpDir, 'install-a'), version: '1.0.0' }
        ]
      }
    })

    scanPluginRegistry(db, pluginsDir)

    const rows = allRegistry()
    expect(rows).toHaveLength(1)
    expect(rows[0].marketplace_repo).toBeNull()
  })

  it('stores the literal "unknown" version string as-is', () => {
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [
          { scope: 'user', installPath: join(tmpDir, 'install-a'), version: 'unknown' }
        ]
      }
    })

    scanPluginRegistry(db, pluginsDir)

    expect(allRegistry()[0].installed_version).toBe('unknown')
  })

  it('preserves every installation listed for one plugin key', () => {
    const userInstallPath = join(tmpDir, 'user-install')
    const projectInstallPath = join(tmpDir, 'project-install')
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [
          { scope: 'user', installPath: userInstallPath, version: '1.0.0' },
          { scope: 'project', installPath: projectInstallPath, version: '2.0.0' }
        ]
      }
    })

    scanPluginRegistry(db, pluginsDir)

    expect(allRegistry()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ scope: 'user', install_path: userInstallPath }),
        expect.objectContaining({ scope: 'project', install_path: projectInstallPath })
      ])
    )
  })

  it('produces zero rows without throwing when the top level has no .plugins wrapper', () => {
    writeInstalledPlugins({
      'plugin-a@market-1': [
        { scope: 'user', installPath: join(tmpDir, 'install-a'), version: '1.0.0' }
      ]
    })

    expect(() => scanPluginRegistry(db, pluginsDir)).not.toThrow()
    expect(allRegistry()).toHaveLength(0)
  })

  it('does not throw and inserts no rows when installed_plugins.json is missing', () => {
    expect(() => scanPluginRegistry(db, pluginsDir)).not.toThrow()
    expect(allRegistry()).toHaveLength(0)
  })

  it('does not throw and inserts no rows when installed_plugins.json is malformed', () => {
    writeFileSync(join(pluginsDir, 'installed_plugins.json'), '{ not valid json')

    expect(() => scanPluginRegistry(db, pluginsDir)).not.toThrow()
    expect(allRegistry()).toHaveLength(0)
  })

  it('preserves the last-known-good registry when installed_plugins.json becomes malformed', () => {
    const installPath = join(tmpDir, 'install-a')
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }]
      }
    })
    writePluginSkill(installPath, 'plugin-skill', '---\nname: plugin-skill\n---\nBody')
    scanPluginRegistry(db, pluginsDir)

    writeFileSync(join(pluginsDir, 'installed_plugins.json'), '{ not valid json')
    scanPluginRegistry(db, pluginsDir)

    expect(allRegistry()).toHaveLength(1)
    expect(pluginSkills().map((skill) => skill.name)).toEqual(['plugin-a:plugin-skill'])
  })

  it('sets disabled_reason to plugin for a skill whose plugin is disabled in enabledPlugins', () => {
    const installPath = join(tmpDir, 'install-a')
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }]
      }
    })
    writePluginSkill(installPath, 'plugin-skill', '---\nname: plugin-skill\n---\nBody')
    writeUserSettings({ enabledPlugins: { 'plugin-a@market-1': false } })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    expect(pluginSkills()[0].disabled_reason).toBe('plugin')
  })

  it('leaves disabled_reason NULL for a skill whose plugin is enabled', () => {
    const installPath = join(tmpDir, 'install-a')
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }]
      }
    })
    writePluginSkill(installPath, 'plugin-skill', '---\nname: plugin-skill\n---\nBody')
    writeUserSettings({ enabledPlugins: { 'plugin-a@market-1': true } })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    expect(pluginSkills()[0].disabled_reason).toBeNull()
  })

  it('leaves disabled_reason NULL when the user settings file is absent', () => {
    const installPath = join(tmpDir, 'install-a')
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }]
      }
    })
    writePluginSkill(installPath, 'plugin-skill', '---\nname: plugin-skill\n---\nBody')

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    expect(pluginSkills()[0].disabled_reason).toBeNull()
  })

  it('sets disabled_reason to plugin on the registry row for a disabled zero-skill plugin', () => {
    const installPath = join(tmpDir, 'install-a')
    mkdirSync(installPath, { recursive: true })
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }]
      }
    })
    writeUserSettings({ enabledPlugins: { 'plugin-a@market-1': false } })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    expect(allRegistry()[0].disabled_reason).toBe('plugin')
  })

  it('leaves disabled_reason NULL on the registry row for an enabled plugin', () => {
    const installPath = join(tmpDir, 'install-a')
    mkdirSync(installPath, { recursive: true })
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }]
      }
    })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    expect(allRegistry()[0].disabled_reason).toBeNull()
  })

  it('preserves plugin skills whose install directory becomes unavailable', () => {
    const installRoot = mkdtempSync(join(tmpdir(), 'megatron-plugin-install-'))
    try {
      grantPath(installRoot)
      writeInstalledPlugins({
        version: 2,
        plugins: {
          'plugin-a@market-1': [{ scope: 'user', installPath: installRoot, version: '1.0.0' }]
        }
      })
      writePluginSkill(installRoot, 'plugin-skill', '---\nname: plugin-skill\n---\nBody')
      scanPluginRegistry(db, pluginsDir)

      revokePath(installRoot)
      scanPluginRegistry(db, pluginsDir)

      expect(pluginSkills().map((skill) => skill.name)).toEqual(['plugin-a:plugin-skill'])
    } finally {
      rmSync(installRoot, { recursive: true, force: true })
    }
  })

  it('preserves a marketplace repo when known_marketplaces.json becomes malformed', () => {
    const installPath = join(tmpDir, 'install-a')
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }]
      }
    })
    writeMarketplaces({ 'market-1': { source: { repo: 'org/repo' } } })
    scanPluginRegistry(db, pluginsDir)

    writeFileSync(join(pluginsDir, 'known_marketplaces.json'), '{ not valid json')
    const result = scanPluginRegistry(db, pluginsDir)

    expect(result).toMatchObject({ status: 'partial', unreadFolders: [pluginsDir] })
    expect(allRegistry()[0]?.marketplace_repo).toBe('org/repo')
  })

  it('splits a scoped plugin name with an extra @ correctly', () => {
    writeInstalledPlugins({
      version: 2,
      plugins: {
        '@acme/tools@market-1': [
          { scope: 'user', installPath: join(tmpDir, 'install-a'), version: '1.0.0' }
        ]
      }
    })

    scanPluginRegistry(db, pluginsDir)

    const rows = allRegistry()
    expect(rows).toHaveLength(1)
    expect(rows[0].name).toBe('@acme/tools')
    expect(rows[0].marketplace).toBe('market-1')
  })

  it("produces skills rows from the plugin's installPath/skills/* via the shared parser", () => {
    const installPath = join(tmpDir, 'install-a')
    writePluginSkill(
      installPath,
      'sub-skill',
      '---\nname: sub-skill\ndescription: A plugin skill\nlicense: MIT\nmetadata:\n  author: jane\n---\nBody'
    )
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }]
      }
    })

    scanPluginRegistry(db, pluginsDir)

    const skills = pluginSkills()
    expect(skills).toHaveLength(1)
    expect(skills[0]).toMatchObject({
      name: 'plugin-a:sub-skill',
      description: 'A plugin skill',
      plugin_name: 'plugin-a@market-1',
      license: 'MIT',
      metadata_json: JSON.stringify({ author: 'jane' })
    })
  })

  it('namespaces a plugin skill row name as "plugin-name:skill-name", matching how Claude Code records its invocations', () => {
    const installPath = join(tmpDir, 'install-a')
    writePluginSkill(installPath, 'sub-skill', '---\nname: sub-skill\n---\nBody')
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }]
      }
    })

    scanPluginRegistry(db, pluginsDir)

    expect(pluginSkills().map((skill) => skill.name)).toEqual(['plugin-a:sub-skill'])
  })

  it('always leaves created_at and modified_at NULL for a plugin skill row', () => {
    const installPath = join(tmpDir, 'install-a')
    writePluginSkill(installPath, 'sub-skill', '---\nname: sub-skill\n---\nBody')
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }]
      }
    })

    scanPluginRegistry(db, pluginsDir)

    const skills = pluginSkills()
    expect(skills).toHaveLength(1)
    expect(skills[0].created_at).toBeNull()
    expect(skills[0].modified_at).toBeNull()
  })

  it('finds a root-style plugin skill whose SKILL.md sits directly at installPath, with no skills/ dir', () => {
    const installPath = join(tmpDir, 'install-a')
    writeRootPluginSkill(
      installPath,
      '---\nname: plugin-skill\ndescription: A root-style skill\n---\nBody'
    )
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }]
      }
    })

    scanPluginRegistry(db, pluginsDir)

    const skills = pluginSkills()
    expect(skills).toHaveLength(1)
    expect(skills[0]).toMatchObject({
      name: 'plugin-a:plugin-skill',
      source_path: installPath,
      description: 'A root-style skill'
    })
  })

  it('names a nameless root-style skill after the plugin, not the version-string install dir basename', () => {
    // installPath's basename is a version string, exactly like Claude Code's real cache layout
    // (~/.claude/plugins/cache/<marketplace>/<name>/<version>/) — the failure mode this guards
    // against is a skill silently named "plugin-a:3.0.0" that orphans its invocations.
    const installPath = join(tmpDir, 'cache', 'plugin-a', '3.0.0')
    writeRootPluginSkill(installPath, '---\ndescription: No name key\n---\nBody')
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath, version: '3.0.0' }]
      }
    })

    scanPluginRegistry(db, pluginsDir)

    expect(pluginSkills().map((skill) => skill.name)).toEqual(['plugin-a:plugin-a'])
  })

  it('finds both a container skill and a root-style skill for the same plugin install', () => {
    const installPath = join(tmpDir, 'install-a')
    writePluginSkill(installPath, 'container-skill', '---\nname: container-skill\n---\nBody')
    writeFileSync(join(installPath, 'SKILL.md'), '---\nname: root-skill\n---\nBody')
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }]
      }
    })

    scanPluginRegistry(db, pluginsDir)

    expect(
      pluginSkills()
        .map((skill) => skill.name)
        .sort()
    ).toEqual(['plugin-a:container-skill', 'plugin-a:root-skill'])
  })

  it('removes a root-style skill row after its plugin is uninstalled', () => {
    const installPath = join(tmpDir, 'install-a')
    writeRootPluginSkill(installPath, '---\nname: plugin-skill\n---\nBody')
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }]
      }
    })

    scanPluginRegistry(db, pluginsDir)
    expect(pluginSkills()).toHaveLength(1)

    writeInstalledPlugins({ version: 2, plugins: {} })
    scanPluginRegistry(db, pluginsDir)

    expect(pluginSkills()).toHaveLength(0)
  })

  it("captures the plugin's declared hook event names onto its skill rows", () => {
    const installPath = join(tmpDir, 'install-a')
    writePluginSkill(installPath, 'sub-skill', '---\nname: sub-skill\n---\nBody')
    writePluginManifestWithHooks(installPath, './hooks/claude-codex-hooks.json', {
      SessionStart: [{ hooks: [{ type: 'command', command: 'noop' }] }],
      UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'noop' }] }]
    })
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }]
      }
    })

    scanPluginRegistry(db, pluginsDir)

    expect(pluginSkills()[0].hook_events).toBe(JSON.stringify(['SessionStart', 'UserPromptSubmit']))
  })

  it('leaves hook_events NULL for a plugin with no hooks manifest declared', () => {
    const installPath = join(tmpDir, 'install-a')
    writePluginSkill(installPath, 'sub-skill', '---\nname: sub-skill\n---\nBody')
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }]
      }
    })

    scanPluginRegistry(db, pluginsDir)

    expect(pluginSkills()[0].hook_events).toBeNull()
  })

  it('leaves hook_events NULL without throwing when the declared hooks file is missing', () => {
    const installPath = join(tmpDir, 'install-a')
    writePluginSkill(installPath, 'sub-skill', '---\nname: sub-skill\n---\nBody')
    const manifestDir = join(installPath, '.claude-plugin')
    mkdirSync(manifestDir, { recursive: true })
    writeFileSync(
      join(manifestDir, 'plugin.json'),
      JSON.stringify({ name: 'plugin-a', hooks: './hooks/missing.json' })
    )
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }]
      }
    })

    expect(() => scanPluginRegistry(db, pluginsDir)).not.toThrow()
    expect(pluginSkills()[0].hook_events).toBeNull()
  })

  it('reads hook events from the default hooks/hooks.json (impeccable, vercel shape)', () => {
    const installPath = join(tmpDir, 'install-a')
    writePluginSkill(installPath, 'sub-skill', '---\nname: sub-skill\n---\nBody')
    mkdirSync(join(installPath, 'hooks'), { recursive: true })
    writeFileSync(
      join(installPath, 'hooks', 'hooks.json'),
      JSON.stringify({ hooks: { PostToolUse: [{ hooks: [] }], Stop: [{ hooks: [] }] } })
    )
    writeInstalledPlugins({
      plugins: { 'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }] }
    })

    scanPluginRegistry(db, pluginsDir)

    expect(pluginSkills()[0].hook_events).toBe(JSON.stringify(['PostToolUse', 'Stop']))
  })

  it("writes each install's components once, keyed by install path", () => {
    const installPath = join(tmpDir, 'install-a')
    const project = join(tmpDir, 'repo')
    mkdirSync(project)
    mkdirSync(join(installPath, 'agents'), { recursive: true })
    writeFileSync(join(installPath, 'agents', 'helper.md'), '---\ndescription: Helps\n---\n')
    writeFileSync(
      join(installPath, '.mcp.json'),
      JSON.stringify({ api: { type: 'http', url: 'https://api.dev/x?token=secret' } })
    )
    writeInstalledPlugins({
      plugins: {
        'plugin-a@market-1': [
          { scope: 'user', installPath, version: '1.0.0' },
          { scope: 'project', projectPath: project, installPath, version: '1.0.0' }
        ]
      }
    })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    expect(allComponents()).toEqual([
      {
        install_path: installPath,
        kind: 'agent',
        name: 'helper',
        detail: 'Helps',
        source_path: join(installPath, 'agents', 'helper.md')
      },
      {
        install_path: installPath,
        kind: 'mcp',
        name: 'api',
        detail: 'http · api.dev',
        source_path: join(installPath, '.mcp.json')
      }
    ])
  })

  // docs/mcp-servers.md, Endpoint comparison: the MCP scan compares these in the same Scan.
  it('hands each MCP server endpoint to the collector without storing it', () => {
    const installPath = join(tmpDir, 'install-a')
    mkdirSync(installPath)
    writeFileSync(
      join(installPath, '.mcp.json'),
      JSON.stringify({
        api: { type: 'http', url: 'https://API.dev/x/?token=secret' },
        broken: { url: 'https://skipped.dev' }
      })
    )
    writeInstalledPlugins({
      plugins: { 'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }] }
    })
    const endpoints = new Map<string, string>()

    scanPluginRegistry(db, pluginsDir, userSettingsPath, undefined, endpoints)

    expect([...endpoints.keys()]).toEqual([`${installPath}\0api`])
    expect(endpoints.get(`${installPath}\0api`)).toBe(
      mcpEndpointKey({ type: 'http', url: 'https://api.dev/x?token=secret' })
    )
    expect(JSON.stringify(allComponents())).not.toContain('secret')
  })

  it('keeps cached components and hook events when the install becomes unreadable', () => {
    const installPath = join(tmpDir, 'install-a')
    writePluginSkill(installPath, 'sub-skill', '---\nname: sub-skill\n---\nBody')
    writePluginManifestWithHooks(installPath, './hooks/extra.json', {
      SessionStart: [{ hooks: [] }]
    })
    writeInstalledPlugins({
      plugins: { 'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }] }
    })
    scanPluginRegistry(db, pluginsDir)
    const before = allComponents()

    const read = permissions.readAllowedFile
    vi.spyOn(permissions, 'readAllowedFile').mockImplementation((path, limit) =>
      path === join(installPath, '.claude-plugin', 'plugin.json')
        ? { status: 'unavailable', contents: null }
        : read(path, limit)
    )
    const result = scanPluginRegistry(db, pluginsDir)

    expect(result.status).toBe('partial')
    expect(result.unreadFolders).toEqual([pluginsDir])
    expect(before).toHaveLength(1)
    expect(allComponents()).toEqual(before)
    expect(pluginSkills()[0].hook_events).toBe(JSON.stringify(['SessionStart']))
  })

  it('removes components when their install is uninstalled', () => {
    const installPath = join(tmpDir, 'install-a')
    mkdirSync(join(installPath, 'agents'), { recursive: true })
    writeFileSync(join(installPath, 'agents', 'helper.md'), '# helper')
    writeInstalledPlugins({
      plugins: { 'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }] }
    })
    scanPluginRegistry(db, pluginsDir)
    writeInstalledPlugins({ plugins: {} })

    scanPluginRegistry(db, pluginsDir)

    expect(allComponents()).toEqual([])
  })

  it('reads components a marketplace entry declares for a plugin without plugin.json', () => {
    const installPath = join(tmpDir, 'install-lsp')
    mkdirSync(installPath)
    const marketplace = join(pluginsDir, 'marketplaces', 'market-1')
    mkdirSync(join(marketplace, '.claude-plugin'), { recursive: true })
    writeFileSync(
      join(marketplace, '.claude-plugin', 'marketplace.json'),
      JSON.stringify({
        plugins: [
          {
            name: 'ts-lsp',
            strict: false,
            lspServers: { ts: { command: 'tsls', extensionToLanguage: { '.ts': 'typescript' } } }
          }
        ]
      })
    )
    writeMarketplaces({ 'market-1': { installLocation: marketplace } })
    writeInstalledPlugins({
      plugins: { 'ts-lsp@market-1': [{ scope: 'user', installPath, version: '1.0.0' }] }
    })

    scanPluginRegistry(db, pluginsDir)

    expect(allComponents()).toMatchObject([{ kind: 'lsp', name: 'ts', detail: '.ts' }])
  })

  it('captures installedAt, lastUpdated, and gitCommitSha when present in the entry', () => {
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [
          {
            scope: 'user',
            installPath: join(tmpDir, 'install-a'),
            version: '1.0.0',
            installedAt: '2026-01-01T00:00:00.000Z',
            lastUpdated: '2026-02-01T00:00:00.000Z',
            gitCommitSha: 'abc123'
          }
        ]
      }
    })

    scanPluginRegistry(db, pluginsDir)

    expect(allRegistry()[0]).toMatchObject({
      installed_at: '2026-01-01T00:00:00.000Z',
      last_updated: '2026-02-01T00:00:00.000Z',
      git_commit_sha: 'abc123'
    })
  })

  it('sets git_commit_sha to NULL when the entry omits it (a semver-pinned install)', () => {
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [
          {
            scope: 'user',
            installPath: join(tmpDir, 'install-a'),
            version: '1.0.0',
            installedAt: '2026-01-01T00:00:00.000Z',
            lastUpdated: '2026-02-01T00:00:00.000Z'
          }
        ]
      }
    })

    scanPluginRegistry(db, pluginsDir)

    expect(allRegistry()[0].git_commit_sha).toBeNull()
  })

  it('inserts only a registry row when the plugin has no skills/ dir', () => {
    const installPath = join(tmpDir, 'install-a')
    mkdirSync(installPath, { recursive: true })
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }]
      }
    })

    scanPluginRegistry(db, pluginsDir)

    expect(allRegistry()).toHaveLength(1)
    expect(pluginSkills()).toHaveLength(0)
  })

  it('skips an entry with an out-of-enum scope without aborting the rest of the batch', () => {
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'bad-plugin@market-1': [
          { scope: 'weird', installPath: join(tmpDir, 'install-bad'), version: '1.0.0' }
        ],
        'good-plugin@market-1': [
          { scope: 'user', installPath: join(tmpDir, 'install-good'), version: '1.0.0' }
        ]
      }
    })

    expect(() => scanPluginRegistry(db, pluginsDir)).not.toThrow()

    const rows = allRegistry()
    expect(rows).toHaveLength(1)
    expect(rows[0].name).toBe('good-plugin')
  })

  it('is idempotent across two scans in a row', () => {
    const installPath = join(tmpDir, 'install-a')
    writePluginSkill(
      installPath,
      'sub-skill',
      '---\nname: sub-skill\ndescription: A skill\n---\nBody'
    )
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }]
      }
    })

    scanPluginRegistry(db, pluginsDir)
    scanPluginRegistry(db, pluginsDir)

    expect(allRegistry()).toHaveLength(1)
    expect(pluginSkills()).toHaveLength(1)
  })

  it('records the registry row but reads no skills for an installPath outside any granted or Tier-1 root', () => {
    const evilInstallPath = mkdtempSync(join(tmpdir(), 'megatron-evil-install-'))
    writePluginSkill(
      evilInstallPath,
      'sub-skill',
      '---\nname: sub-skill\ndescription: Should not be read\n---\nBody'
    )
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath: evilInstallPath, version: '1.0.0' }]
      }
    })

    try {
      scanPluginRegistry(db, pluginsDir)

      expect(allRegistry()).toHaveLength(1)
      expect(pluginSkills()).toHaveLength(0)
    } finally {
      rmSync(evilInstallPath, { recursive: true, force: true })
    }
  })

  it('removes the registry row and plugin-tagged skills rows when a plugin is removed', () => {
    const installPath = join(tmpDir, 'install-a')
    writePluginSkill(
      installPath,
      'sub-skill',
      '---\nname: sub-skill\ndescription: A skill\n---\nBody'
    )
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }]
      }
    })

    scanPluginRegistry(db, pluginsDir)
    expect(allRegistry()).toHaveLength(1)
    expect(pluginSkills()).toHaveLength(1)

    writeInstalledPlugins({ version: 2, plugins: {} })
    scanPluginRegistry(db, pluginsDir)

    expect(allRegistry()).toHaveLength(0)
    expect(pluginSkills()).toHaveLength(0)
  })

  it('correctly tracks and prunes multiple plugins including scoped names across marketplaces', () => {
    const installPathA = join(tmpDir, 'install-a')
    const installPathB = join(tmpDir, 'install-b')
    const installPathC = join(tmpDir, 'install-c')
    writeInstalledPlugins({
      version: 2,
      plugins: {
        '@scope/pkg@market-1': [{ scope: 'user', installPath: installPathA, version: '1.0.0' }],
        '@scope/pkg@market-2': [{ scope: 'user', installPath: installPathB, version: '1.0.0' }],
        'pkg@market-1': [{ scope: 'user', installPath: installPathC, version: '1.0.0' }]
      }
    })

    scanPluginRegistry(db, pluginsDir)
    expect(allRegistry()).toHaveLength(3)

    // Remove one scoped package in market-1
    writeInstalledPlugins({
      version: 2,
      plugins: {
        '@scope/pkg@market-2': [{ scope: 'user', installPath: installPathB, version: '1.0.0' }],
        'pkg@market-1': [{ scope: 'user', installPath: installPathC, version: '1.0.0' }]
      }
    })
    scanPluginRegistry(db, pluginsDir)

    const remaining = allRegistry()
    expect(remaining).toHaveLength(2)
    expect(remaining.map((r) => `${r.name}@${r.marketplace}`)).toEqual([
      '@scope/pkg@market-2',
      'pkg@market-1'
    ])
  })

  it('sets model_invocable to 0 for a plugin skill with disable-model-invocation: true', () => {
    const installPath = join(tmpDir, 'install-a')
    writePluginSkill(
      installPath,
      'sub-skill',
      '---\nname: sub-skill\ndisable-model-invocation: true\n---\nBody'
    )
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }]
      }
    })

    scanPluginRegistry(db, pluginsDir)

    expect(pluginSkills()[0].model_invocable).toBe(0)
  })

  it('leaves model_invocable at 1 for a plugin skill without the frontmatter flag', () => {
    const installPath = join(tmpDir, 'install-a')
    writePluginSkill(installPath, 'sub-skill', '---\nname: sub-skill\n---\nBody')
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }]
      }
    })

    scanPluginRegistry(db, pluginsDir)

    expect(pluginSkills()[0].model_invocable).toBe(1)
  })

  it('does not consult skillOverrides for a plugin skill — a user-invocable-only entry leaves model_invocable at 1', () => {
    const installPath = join(tmpDir, 'install-a')
    writePluginSkill(installPath, 'sub-skill', '---\nname: sub-skill\n---\nBody')
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }]
      }
    })
    writeUserSettings({ skillOverrides: { 'plugin-a:sub-skill': 'user-invocable-only' } })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    expect(pluginSkills()[0].model_invocable).toBe(1)
  })

  it('records a local-scope install rather than skipping it as out-of-enum', () => {
    const installPath = join(tmpDir, 'install-a')
    const projectRoot = join(tmpDir, 'repo')
    mkdirSync(projectRoot, { recursive: true })
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [
          { scope: 'local', projectPath: projectRoot, installPath, version: '1.0.0' }
        ]
      }
    })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    const rows = allRegistry()
    expect(rows).toHaveLength(1)
    expect(rows[0].scope).toBe('local')
  })

  it("captures a project install's projectPath as project_path", () => {
    const projectRoot = join(tmpDir, 'repo')
    mkdirSync(projectRoot, { recursive: true })
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [
          {
            scope: 'project',
            projectPath: projectRoot,
            installPath: join(tmpDir, 'install-a'),
            version: '1.0.0'
          }
        ]
      }
    })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    expect(allRegistry()[0].project_path).toBe(projectRoot)
  })

  it("captures a local install's projectPath as project_path", () => {
    const projectRoot = join(tmpDir, 'repo')
    mkdirSync(projectRoot, { recursive: true })
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [
          {
            scope: 'local',
            projectPath: projectRoot,
            installPath: join(tmpDir, 'install-a'),
            version: '1.0.0'
          }
        ]
      }
    })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    expect(allRegistry()[0].project_path).toBe(projectRoot)
  })

  it('leaves project_path empty for a user install', () => {
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [
          { scope: 'user', installPath: join(tmpDir, 'install-a'), version: '1.0.0' }
        ]
      }
    })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    expect(allRegistry()[0].project_path).toBe('')
  })

  // Dropping the install would lose a real, discoverable plugin; showing it without project
  // context is the lesser failure.
  it('still records a project install whose entry omits projectPath', () => {
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [
          { scope: 'project', installPath: join(tmpDir, 'install-a'), version: '1.0.0' }
        ]
      }
    })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    const rows = allRegistry()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ scope: 'project', project_path: '' })
  })

  // Claude Code's cache path is version-addressed, so both installs report one installPath.
  it('keeps a user and a project install sharing one install_path as two rows', () => {
    const installPath = join(tmpDir, 'cache', 'plugin-a', '1.0.0')
    const projectRoot = join(tmpDir, 'repo')
    mkdirSync(projectRoot, { recursive: true })
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [
          { scope: 'user', installPath, version: '1.0.0' },
          { scope: 'project', projectPath: projectRoot, installPath, version: '1.0.0' }
        ]
      }
    })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    expect(
      allRegistry()
        .map((row) => row.scope)
        .sort()
    ).toEqual(['project', 'user'])
  })

  it('keeps two projects installing one plugin at the same version as two rows', () => {
    const installPath = join(tmpDir, 'cache', 'plugin-a', '1.0.0')
    const repoA = join(tmpDir, 'repo-a')
    const repoB = join(tmpDir, 'repo-b')
    mkdirSync(repoA, { recursive: true })
    mkdirSync(repoB, { recursive: true })
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [
          { scope: 'project', projectPath: repoA, installPath, version: '1.0.0' },
          { scope: 'project', projectPath: repoB, installPath, version: '1.0.0' }
        ]
      }
    })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    expect(
      allRegistry()
        .map((row) => row.project_path)
        .sort()
    ).toEqual([repoA, repoB])
  })

  it('is idempotent across two scans for a project install', () => {
    const projectRoot = join(tmpDir, 'repo')
    mkdirSync(projectRoot, { recursive: true })
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [
          {
            scope: 'project',
            projectPath: projectRoot,
            installPath: join(tmpDir, 'install-a'),
            version: '1.0.0'
          }
        ]
      }
    })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)
    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    expect(allRegistry()).toHaveLength(1)
  })

  it('prunes a removed project install while leaving the user install of the same plugin', () => {
    const installPath = join(tmpDir, 'cache', 'plugin-a', '1.0.0')
    const projectRoot = join(tmpDir, 'repo')
    mkdirSync(projectRoot, { recursive: true })
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [
          { scope: 'user', installPath, version: '1.0.0' },
          { scope: 'project', projectPath: projectRoot, installPath, version: '1.0.0' }
        ]
      }
    })
    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [{ scope: 'user', installPath, version: '1.0.0' }]
      }
    })
    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    const rows = allRegistry()
    expect(rows).toHaveLength(1)
    expect(rows[0].scope).toBe('user')
  })

  it("reads a project install's disabled state from that project's settings.json", () => {
    const projectRoot = join(tmpDir, 'repo')
    mkdirSync(join(projectRoot, '.claude'), { recursive: true })
    writeFileSync(
      join(projectRoot, '.claude', 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'plugin-a@market-1': false } })
    )
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [
          {
            scope: 'project',
            projectPath: projectRoot,
            installPath: join(tmpDir, 'install-a'),
            version: '1.0.0'
          }
        ]
      }
    })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    expect(allRegistry()[0].disabled_reason).toBe('plugin')
  })

  it("reads a local install's disabled state from that project's settings.local.json", () => {
    const projectRoot = join(tmpDir, 'repo')
    mkdirSync(join(projectRoot, '.claude'), { recursive: true })
    writeFileSync(
      join(projectRoot, '.claude', 'settings.local.json'),
      JSON.stringify({ enabledPlugins: { 'plugin-a@market-1': false } })
    )
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [
          {
            scope: 'local',
            projectPath: projectRoot,
            installPath: join(tmpDir, 'install-a'),
            version: '1.0.0'
          }
        ]
      }
    })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    expect(allRegistry()[0].disabled_reason).toBe('plugin')
  })

  it('lets a project re-enable a plugin the user scope disabled, per install', () => {
    const installPath = join(tmpDir, 'cache', 'plugin-a', '1.0.0')
    const projectRoot = join(tmpDir, 'repo')
    mkdirSync(join(projectRoot, '.claude'), { recursive: true })
    writeFileSync(
      join(projectRoot, '.claude', 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'plugin-a@market-1': true } })
    )
    writeUserSettings({ enabledPlugins: { 'plugin-a@market-1': false } })
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [
          { scope: 'user', installPath, version: '1.0.0' },
          { scope: 'project', projectPath: projectRoot, installPath, version: '1.0.0' }
        ]
      }
    })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    const byScope = Object.fromEntries(allRegistry().map((row) => [row.scope, row.disabled_reason]))
    expect(byScope).toEqual({ user: 'plugin', project: null })
  })

  // Two installs at one version share an installPath, therefore one set of skills rows, so the
  // skill's state is genuinely ambiguous. "Enabled somewhere" is the honest reading.
  it('leaves a plugin skill enabled when one install is disabled and another is not', () => {
    const installPath = join(tmpDir, 'cache', 'plugin-a', '1.0.0')
    const projectRoot = join(tmpDir, 'repo')
    mkdirSync(join(projectRoot, '.claude'), { recursive: true })
    writeFileSync(
      join(projectRoot, '.claude', 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'plugin-a@market-1': true } })
    )
    writePluginSkill(installPath, 'sub-skill', '---\nname: sub-skill\n---\nBody')
    writeUserSettings({ enabledPlugins: { 'plugin-a@market-1': false } })
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [
          { scope: 'user', installPath, version: '1.0.0' },
          { scope: 'project', projectPath: projectRoot, installPath, version: '1.0.0' }
        ]
      }
    })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    expect(pluginSkills()[0].disabled_reason).toBeNull()
  })

  it('disables a plugin skill only when every install of its plugin is disabled', () => {
    const installPath = join(tmpDir, 'cache', 'plugin-a', '1.0.0')
    const projectRoot = join(tmpDir, 'repo')
    mkdirSync(join(projectRoot, '.claude'), { recursive: true })
    writeFileSync(
      join(projectRoot, '.claude', 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'plugin-a@market-1': false } })
    )
    writePluginSkill(installPath, 'sub-skill', '---\nname: sub-skill\n---\nBody')
    writeUserSettings({ enabledPlugins: { 'plugin-a@market-1': false } })
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [
          { scope: 'user', installPath, version: '1.0.0' },
          { scope: 'project', projectPath: projectRoot, installPath, version: '1.0.0' }
        ]
      }
    })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    expect(pluginSkills()[0].disabled_reason).toBe('plugin')
  })

  it('records different versions for a user and a project install of one plugin', () => {
    const projectRoot = join(tmpDir, 'repo')
    mkdirSync(projectRoot, { recursive: true })
    writeInstalledPlugins({
      version: 2,
      plugins: {
        'plugin-a@market-1': [
          {
            scope: 'user',
            installPath: join(tmpDir, 'cache', 'plugin-a', '1.0.0'),
            version: '1.0.0'
          },
          {
            scope: 'project',
            projectPath: projectRoot,
            installPath: join(tmpDir, 'cache', 'plugin-a', '2.0.0'),
            version: '2.0.0'
          }
        ]
      }
    })

    scanPluginRegistry(db, pluginsDir, userSettingsPath)

    const byScope = Object.fromEntries(
      allRegistry().map((row) => [row.scope, row.installed_version])
    )
    expect(byScope).toEqual({ user: '1.0.0', project: '2.0.0' })
  })

  it('does not read a project install enablement from an ungranted root', () => {
    const ungrantedRoot = mkdtempSync(join(tmpdir(), 'megatron-ungranted-project-'))
    const installPath = join(tmpDir, 'install-a')
    try {
      mkdirSync(join(ungrantedRoot, '.claude'), { recursive: true })
      writeFileSync(
        join(ungrantedRoot, '.claude', 'settings.json'),
        JSON.stringify({ enabledPlugins: { 'plugin-a@market-1': false } })
      )
      writeInstalledPlugins({
        version: 2,
        plugins: {
          'plugin-a@market-1': [
            { scope: 'project', projectPath: ungrantedRoot, installPath, version: '1.0.0' }
          ]
        }
      })

      expect(scanPluginRegistry(db, pluginsDir, userSettingsPath)).toMatchObject({
        status: 'partial',
        issues: [{ code: 'permission_required', path: ungrantedRoot }]
      })

      expect(allRegistry()[0].disabled_reason).toBeNull()
      grantPath(ungrantedRoot)
      expect(scanPluginRegistry(db, pluginsDir, userSettingsPath)).toMatchObject({
        status: 'complete'
      })
      expect(allRegistry()[0].disabled_reason).toBe('plugin')
    } finally {
      rmSync(ungrantedRoot, { recursive: true, force: true })
    }
  })

  describe('available_version resolution', () => {
    it('does not read an external marketplace before its folder is granted', () => {
      const externalMarketplaceDir = mkdtempSync(join(tmpdir(), 'megatron-external-market-'))
      try {
        mkdirSync(join(externalMarketplaceDir, '.claude-plugin'), { recursive: true })
        writeFileSync(
          join(externalMarketplaceDir, '.claude-plugin', 'marketplace.json'),
          JSON.stringify({
            name: 'market-1',
            plugins: [{ name: 'plugin-a', version: '1.2.0', source: './plugins/plugin-a' }]
          })
        )
        writeMarketplaces({
          'market-1': {
            installLocation: externalMarketplaceDir
          }
        })
        writeInstalledPlugins({
          version: 2,
          plugins: {
            'plugin-a@market-1': [
              { scope: 'user', installPath: join(tmpDir, 'install-a'), version: '1.0.0' }
            ]
          }
        })

        scanPluginRegistry(db, pluginsDir, userSettingsPath)

        expect(allRegistry()[0].available_version).toBeNull()
      } finally {
        rmSync(externalMarketplaceDir, { recursive: true, force: true })
      }
    })

    it('uses an object source SHA instead of its branch ref as the marketplace version', () => {
      const marketDir = join(pluginsDir, 'marketplaces', 'market-1')
      mkdirSync(join(marketDir, '.claude-plugin'), { recursive: true })
      writeFileSync(
        join(marketDir, '.claude-plugin', 'marketplace.json'),
        JSON.stringify({
          name: 'market-1',
          plugins: [
            {
              name: 'plugin-a',
              source: {
                source: 'git-subdir',
                url: 'https://example.com/repo.git',
                ref: 'main',
                sha: '1dd995193ba20bba51ca6c681aa8d3398dbd80a2'
              }
            }
          ]
        })
      )
      writeMarketplaces({
        'market-1': {
          installLocation: marketDir
        }
      })
      writeInstalledPlugins({
        version: 2,
        plugins: {
          'plugin-a@market-1': [
            { scope: 'user', installPath: join(tmpDir, 'install-a'), version: '1dd995193ba2' }
          ]
        }
      })

      scanPluginRegistry(db, pluginsDir, userSettingsPath)

      expect(allRegistry()[0].available_version).toBe('1dd995193ba2')
    })

    it('leaves a branch-only object source without a concrete version unresolved', () => {
      const marketDir = join(pluginsDir, 'marketplaces', 'market-1')
      mkdirSync(join(marketDir, '.claude-plugin'), { recursive: true })
      writeFileSync(
        join(marketDir, '.claude-plugin', 'marketplace.json'),
        JSON.stringify({
          name: 'market-1',
          plugins: [
            {
              name: 'plugin-a',
              source: { source: 'git-subdir', url: 'https://example.com/repo.git', ref: 'main' }
            }
          ]
        })
      )
      writeMarketplaces({
        'market-1': {
          installLocation: marketDir
        }
      })
      writeInstalledPlugins({
        version: 2,
        plugins: {
          'plugin-a@market-1': [
            { scope: 'user', installPath: join(tmpDir, 'install-a'), version: '1dd995193ba2' }
          ]
        }
      })

      scanPluginRegistry(db, pluginsDir, userSettingsPath)

      expect(allRegistry()[0].available_version).toBeNull()
    })

    it('resolves available_version from marketplace entry.version', () => {
      const marketDir = join(pluginsDir, 'marketplaces', 'market-1')
      mkdirSync(join(marketDir, '.claude-plugin'), { recursive: true })
      writeFileSync(
        join(marketDir, '.claude-plugin', 'marketplace.json'),
        JSON.stringify({
          name: 'market-1',
          plugins: [{ name: 'plugin-a', version: '1.2.0', source: './plugins/plugin-a' }]
        })
      )
      writeMarketplaces({
        'market-1': {
          installLocation: marketDir
        }
      })
      writeInstalledPlugins({
        version: 2,
        plugins: {
          'plugin-a@market-1': [
            { scope: 'user', installPath: join(tmpDir, 'install-a'), version: '1.0.0' }
          ]
        }
      })

      scanPluginRegistry(db, pluginsDir, userSettingsPath)

      expect(allRegistry()[0].available_version).toBe('1.2.0')
    })

    it('resolves available_version from plugin.json at local source when entry.version is absent', () => {
      const marketDir = join(pluginsDir, 'marketplaces', 'market-1')
      mkdirSync(join(marketDir, '.claude-plugin'), { recursive: true })
      const pluginSourceDir = join(marketDir, 'plugins', 'plugin-a', '.claude-plugin')
      mkdirSync(pluginSourceDir, { recursive: true })
      writeFileSync(
        join(marketDir, '.claude-plugin', 'marketplace.json'),
        JSON.stringify({
          name: 'market-1',
          plugins: [{ name: 'plugin-a', source: './plugins/plugin-a' }]
        })
      )
      writeFileSync(
        join(pluginSourceDir, 'plugin.json'),
        JSON.stringify({ name: 'plugin-a', version: '2.5.0' })
      )
      writeMarketplaces({
        'market-1': {
          installLocation: marketDir
        }
      })
      writeInstalledPlugins({
        version: 2,
        plugins: {
          'plugin-a@market-1': [
            { scope: 'user', installPath: join(tmpDir, 'install-a'), version: '1.0.0' }
          ]
        }
      })

      scanPluginRegistry(db, pluginsDir, userSettingsPath)

      expect(allRegistry()[0].available_version).toBe('2.5.0')
    })

    it('resolves available_version from .gcs-sha (first 12 chars) when no manifest version is present', () => {
      const marketDir = join(pluginsDir, 'marketplaces', 'market-1')
      mkdirSync(join(marketDir, '.claude-plugin'), { recursive: true })
      writeFileSync(
        join(marketDir, '.claude-plugin', 'marketplace.json'),
        JSON.stringify({
          name: 'market-1',
          plugins: [{ name: 'plugin-a', source: './plugins/plugin-a' }]
        })
      )
      writeFileSync(join(marketDir, '.gcs-sha'), '1dd995193ba20bba51ca6c681aa8d3398dbd80a2\n')
      writeMarketplaces({
        'market-1': {
          installLocation: marketDir
        }
      })
      writeInstalledPlugins({
        version: 2,
        plugins: {
          'plugin-a@market-1': [
            { scope: 'user', installPath: join(tmpDir, 'install-a'), version: '0120fb83da5d' }
          ]
        }
      })

      scanPluginRegistry(db, pluginsDir, userSettingsPath)

      expect(allRegistry()[0].available_version).toBe('1dd995193ba2')
    })

    it('resolves available_version from .git HEAD when marketplace is a git repo', () => {
      const marketDir = join(pluginsDir, 'marketplaces', 'market-1')
      mkdirSync(join(marketDir, '.claude-plugin'), { recursive: true })
      mkdirSync(join(marketDir, '.git', 'refs', 'heads'), { recursive: true })
      writeFileSync(
        join(marketDir, '.claude-plugin', 'marketplace.json'),
        JSON.stringify({
          name: 'market-1',
          plugins: [{ name: 'plugin-a', source: './plugins/plugin-a' }]
        })
      )
      writeFileSync(join(marketDir, '.git', 'HEAD'), 'ref: refs/heads/main\n')
      writeFileSync(
        join(marketDir, '.git', 'refs', 'heads', 'main'),
        '2ed6c52c9d7e5e56942508591085fd45dea277d3\n'
      )
      writeMarketplaces({
        'market-1': {
          installLocation: marketDir
        }
      })
      writeInstalledPlugins({
        version: 2,
        plugins: {
          'plugin-a@market-1': [
            { scope: 'user', installPath: join(tmpDir, 'install-a'), version: '1.0.0' }
          ]
        }
      })

      scanPluginRegistry(db, pluginsDir, userSettingsPath)

      expect(allRegistry()[0].available_version).toBe('2ed6c52c9d7e')
    })

    it('resolves available_version from external source.ref or source.sha', () => {
      const marketDir = join(pluginsDir, 'marketplaces', 'market-1')
      mkdirSync(join(marketDir, '.claude-plugin'), { recursive: true })
      writeFileSync(
        join(marketDir, '.claude-plugin', 'marketplace.json'),
        JSON.stringify({
          name: 'market-1',
          plugins: [
            {
              name: 'plugin-a',
              source: { source: 'git-subdir', url: 'https://example.com/repo.git', ref: 'v1.5.5' }
            },
            {
              name: 'plugin-b',
              source: {
                source: 'url',
                url: 'https://example.com/repo2.git',
                sha: '30287f5e3f122a646d1ac5ca3ab96e130c52a3ad'
              }
            }
          ]
        })
      )
      writeMarketplaces({
        'market-1': {
          installLocation: marketDir
        }
      })
      writeInstalledPlugins({
        version: 2,
        plugins: {
          'plugin-a@market-1': [
            { scope: 'user', installPath: join(tmpDir, 'install-a'), version: '1.0.0' }
          ],
          'plugin-b@market-1': [
            { scope: 'user', installPath: join(tmpDir, 'install-b'), version: '000000000000' }
          ]
        }
      })

      scanPluginRegistry(db, pluginsDir, userSettingsPath)

      const rows = allRegistry()
      const rowA = rows.find((r) => r.name === 'plugin-a')
      const rowB = rows.find((r) => r.name === 'plugin-b')
      expect(rowA?.available_version).toBe('v1.5.5')
      expect(rowB?.available_version).toBe('30287f5e3f12')
    })

    it('sets available_version to null when marketplace manifest is missing', () => {
      writeMarketplaces({
        'market-1': {
          installLocation: join(pluginsDir, 'nonexistent')
        }
      })
      writeInstalledPlugins({
        version: 2,
        plugins: {
          'plugin-a@market-1': [
            { scope: 'user', installPath: join(tmpDir, 'install-a'), version: '1.0.0' }
          ]
        }
      })

      scanPluginRegistry(db, pluginsDir, userSettingsPath)

      expect(allRegistry()[0].available_version).toBeNull()
    })

    it('updates available_version on rescan when marketplace snapshot updates', () => {
      const marketDir = join(pluginsDir, 'marketplaces', 'market-1')
      mkdirSync(join(marketDir, '.claude-plugin'), { recursive: true })
      writeFileSync(
        join(marketDir, '.claude-plugin', 'marketplace.json'),
        JSON.stringify({
          name: 'market-1',
          plugins: [{ name: 'plugin-a', source: './plugins/plugin-a' }]
        })
      )
      writeFileSync(join(marketDir, '.gcs-sha'), '0120fb83da5d7cdaa52dd11979690f2dc5f76052\n')
      writeMarketplaces({
        'market-1': {
          installLocation: marketDir
        }
      })
      writeInstalledPlugins({
        version: 2,
        plugins: {
          'plugin-a@market-1': [
            { scope: 'user', installPath: join(tmpDir, 'install-a'), version: '0120fb83da5d' }
          ]
        }
      })

      scanPluginRegistry(db, pluginsDir, userSettingsPath)
      expect(allRegistry()[0].available_version).toBe('0120fb83da5d')

      // Marketplace updates
      writeFileSync(join(marketDir, '.gcs-sha'), '1dd995193ba20bba51ca6c681aa8d3398dbd80a2\n')
      scanPluginRegistry(db, pluginsDir, userSettingsPath)
      expect(allRegistry()[0].available_version).toBe('1dd995193ba2')
    })
  })

  it('does not contain NUL bytes in plugin-registry.ts source code', () => {
    const source = readFileSync(resolve(import.meta.dirname, 'plugin-registry.ts'))
    expect(source.includes(0)).toBe(false)
  })
})
