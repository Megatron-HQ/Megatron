import Database from 'better-sqlite3'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentRow, ScanTaskResult } from '../../shared/ipc'
import { listAgents } from '../db/agents'
import { applySchema } from '../db/schema'
import * as permissions from '../permissions'
import { grantPath, resetGrantedPaths, revokePath, setClaudeConfig } from '../permissions'
import { AGENT_WALK_LIMITS, scanAgents } from './agents-scanner'
import { discoverProjects, PROJECT_DISCOVERY_LIMITS } from './project-discovery'
import { createGitRepos } from './git-repos'
import { scanPluginRegistry } from './plugin-registry'

let db: Database.Database
let root: string
let config: string
let repo: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'megatron-agents-')))
  config = join(root, 'config')
  repo = join(root, 'work', 'repo')
  mkdirSync(join(config, 'projects'), { recursive: true })
  mkdirSync(join(repo, '.git'), { recursive: true })
  writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  setClaudeConfig({
    directory: config,
    claudeJson: join(config, '.claude.json'),
    source: 'settings'
  })
  grantPath(join(root, 'work'))
  db = new Database(':memory:')
  applySchema(db)
})

afterEach(() => {
  vi.restoreAllMocks()
  db.close()
  resetGrantedPaths()
  rmSync(root, { recursive: true, force: true })
})

function agent(path: string, name: string, description = 'ok'): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `---\nname: ${name}\ndescription: ${description}\n---\nDo it`)
  return path
}

interface ScanOptions {
  hidden?: string[]
  limits?: typeof PROJECT_DISCOVERY_LIMITS
}

function scan({ hidden = [], limits }: ScanOptions = {}): ScanTaskResult {
  const discovery = discoverProjects(
    undefined,
    [],
    limits,
    createGitRepos({ locations: [], claudeCodeFolders: [] }),
    hidden
  )
  return scanAgents(db, { discovery, hiddenProjects: hidden })
}

const names = (scope?: AgentRow['scope']): string[] =>
  listAgents(db)
    .filter((row) => scope === undefined || row.scope === scope)
    .map((row) => row.name)
    .sort()

// Creating a link needs a privilege Windows may withhold; a junction, which folders can use, doesn't.
function linkFolder(target: string, path: string): void {
  mkdirSync(dirname(path), { recursive: true })
  symlinkSync(target, path, 'junction')
}

describe('where agents are found', () => {
  it('reads the user folder with its subfolders, and no other kind of file', () => {
    agent(join(config, 'agents', 'a.md'), 'a')
    agent(join(config, 'agents', 'deep', 'er', 'b.md'), 'b')
    agent(join(config, 'agents', '.dot', 'c.md'), 'c')
    agent(join(config, 'agents', 'd.MD'), 'd')
    agent(join(config, 'agents', 'e.txt'), 'e')

    expect(scan().status).toBe('complete')
    expect(names('user')).toEqual(['a', 'b', 'c'])
  })

  it('gives each project agent to the repository around it', () => {
    const top = agent(join(repo, '.claude', 'agents', 'a.md'), 'a')
    const nested = agent(join(repo, 'packages', 'web', '.claude', 'agents', 'b.md'), 'b')
    scan()

    expect(listAgents(db).map((row) => [row.scope, row.project_path, row.source_path])).toEqual([
      ['project', repo, top],
      ['project', repo, nested]
    ])
  })

  it('keeps one name apart in two scopes and in two files', () => {
    agent(join(config, 'agents', 'a.md'), 'same')
    agent(join(config, 'agents', 'b.md'), 'same')
    agent(join(repo, '.claude', 'agents', 'a.md'), 'same')
    scan()
    expect(names('user')).toEqual(['same', 'same'])
    expect(names('project')).toEqual(['same'])
  })

  it('lists the user folder once when the folder around it is granted too', () => {
    const home = join(root, 'home')
    setClaudeConfig({
      directory: join(home, '.claude'),
      claudeJson: join(home, '.claude.json'),
      source: 'default'
    })
    mkdirSync(join(home, '.claude', 'projects'), { recursive: true })
    agent(join(home, '.claude', 'agents', 'a.md'), 'a')
    grantPath(home)
    scan()
    expect(listAgents(db).map((row) => row.scope)).toEqual(['user'])
  })

  it('leaves out a hidden project', () => {
    agent(join(repo, '.claude', 'agents', 'a.md'), 'a')
    scan()
    expect(names()).toEqual(['a'])
    scan({ hidden: [repo] })
    expect(names()).toEqual([])
  })

  it('leaves out a hidden folder that belongs to a project around it', () => {
    const plain = join(root, 'work', 'plain')
    agent(join(plain, '.claude', 'agents', 'a.md'), 'a')
    scan()
    expect(names()).toEqual(['a'])
    scan({ hidden: [plain] })
    expect(names()).toEqual([])
  })

  it('does not change which folders are listed as projects', () => {
    const plain = join(root, 'work', 'plain')
    agent(join(plain, '.claude', 'agents', 'a.md'), 'a')
    const discovery = discoverProjects()
    expect(discovery.projects.map((project) => project.path)).not.toContain(plain)
    scanAgents(db, { discovery, hiddenProjects: [] })
    expect(listAgents(db).map((row) => row.project_path)).toEqual([join(root, 'work')])
  })
})

describe('links', () => {
  it('follows the user folder when it is itself a link', () => {
    agent(join(root, 'dotfiles', 'a.md'), 'a')
    linkFolder(join(root, 'dotfiles'), join(config, 'agents'))
    expect(scan().status).toBe('complete')
    expect(names()).toEqual(['a'])
  })

  it('never reads a folder linked from outside the allowed ones, and says so', () => {
    agent(join(root, 'elsewhere', 'a.md'), 'a')
    linkFolder(join(root, 'elsewhere'), join(repo, '.claude', 'agents', 'linked'))
    const result = scan()
    expect(names()).toEqual([])
    expect(result.status).toBe('partial')
    expect(result.issues).toEqual([
      {
        code: 'link_unapproved',
        path: join(repo, '.claude', 'agents', 'linked'),
        target: join(root, 'elsewhere')
      }
    ])
  })

  it('drops the agents behind a link once access to its target is revoked', () => {
    const shared = join(root, 'shared')
    agent(join(shared, 'a.md'), 'a')
    linkFolder(shared, join(config, 'agents', 'team'))
    grantPath(shared)
    scan()
    expect(names('user')).toEqual(['a'])
    revokePath(shared)
    scan()
    expect(names('user')).toEqual([])
  })

  it('lists a file once, under its own path, when a link leads to it as well', () => {
    const real = agent(join(config, 'agents', 'zone', 'a.md'), 'a')
    linkFolder(join(config, 'agents', 'zone'), join(config, 'agents', 'alias'))
    scan()
    expect(listAgents(db).map((row) => row.source_path)).toEqual([real])
  })

  it('prefers a folder’s own path over a link met earlier in another folder', () => {
    const real = agent(join(config, 'agents', 'zone', 'a.md'), 'a')
    linkFolder(join(config, 'agents', 'zone'), join(config, 'agents', 'alpha', 'shared'))
    scan()
    expect(listAgents(db).map((row) => row.source_path)).toEqual([real])
  })

  it('ignores a link to a file that is not an agent', (context) => {
    agent(join(config, 'agents', 'a.md'), 'a')
    writeFileSync(join(root, 'LICENSE'), 'text')
    try {
      symlinkSync(join(root, 'LICENSE'), join(config, 'agents', 'LICENSE'), 'file')
    } catch {
      context.skip() // Windows without the right to create file links.
    }
    expect(scan().status).toBe('complete')
  })

  it('lists a file once when a file link beside it leads to it', (context) => {
    const real = agent(join(config, 'agents', 'z.md'), 'a')
    try {
      symlinkSync(real, join(config, 'agents', 'alias.md'), 'file')
    } catch {
      context.skip() // Windows without the right to create file links.
    }
    scan()
    expect(listAgents(db).map((row) => row.source_path)).toEqual([real])
  })

  it('reads a folder once when a link loops back to it', () => {
    agent(join(repo, '.claude', 'agents', 'a.md'), 'a')
    linkFolder(join(repo, '.claude', 'agents'), join(repo, '.claude', 'agents', 'loop'))
    expect(scan().status).toBe('complete')
    expect(names()).toEqual(['a'])
  })
})

describe('scanning again', () => {
  it('updates an edited agent and drops a deleted one', () => {
    const edited = agent(join(config, 'agents', 'a.md'), 'a', 'before')
    const deleted = agent(join(config, 'agents', 'b.md'), 'b')
    scan()
    agent(edited, 'a', 'after')
    rmSync(deleted)
    scan()
    expect(listAgents(db).map((row) => [row.name, row.description])).toEqual([['a', 'after']])
  })

  it('drops an agent whose file became a note', () => {
    const path = agent(join(config, 'agents', 'a.md'), 'a')
    scan()
    writeFileSync(path, 'just notes')
    scan()
    expect(names()).toEqual([])
  })

  it('drops the agents of a deleted folder', () => {
    agent(join(config, 'agents', 'a.md'), 'a')
    agent(join(repo, '.claude', 'agents', 'b.md'), 'b')
    scan()
    rmSync(join(config, 'agents'), { recursive: true })
    rmSync(join(repo, '.claude'), { recursive: true })
    expect(scan().status).toBe('complete')
    expect(names()).toEqual([])
  })

  it('drops the agents of a revoked folder', () => {
    agent(join(repo, '.claude', 'agents', 'a.md'), 'a')
    scan()
    revokePath(join(root, 'work'))
    scan()
    expect(names()).toEqual([])
  })

  it('keeps the last known row of a file that cannot be read', () => {
    const path = agent(join(config, 'agents', 'a.md'), 'a')
    agent(join(config, 'agents', 'b.md'), 'b')
    scan()
    const read = permissions.readAllowedFile
    vi.spyOn(permissions, 'readAllowedFile').mockImplementation((file, ...rest) =>
      file === path ? { status: 'unavailable', contents: null } : read(file, ...rest)
    )
    const result = scan()
    expect(result.status).toBe('partial')
    expect(result.issues).toEqual([{ code: 'source_unavailable', path }])
    expect(names()).toEqual(['a', 'b'])
  })

  it('keeps the agents of a granted folder whose drive is offline, and names the folder', () => {
    const drive = join(root, 'drive')
    const folder = join(drive, 'work')
    agent(join(folder, '.claude', 'agents', 'a.md'), 'a')
    grantPath(folder)
    scan()
    renameSync(drive, join(root, 'unplugged'))
    const result = scan()
    expect(result.status).toBe('partial')
    expect(result.issues).toEqual([{ code: 'source_unavailable', path: folder }])
    expect(names()).toEqual(['a'])
    renameSync(join(root, 'unplugged'), drive)
    expect(scan().status).toBe('complete')
  })

  it('drops the agents of a granted folder the user deleted', () => {
    agent(join(repo, '.claude', 'agents', 'a.md'), 'a')
    scan()
    rmSync(join(root, 'work'), { recursive: true })
    expect(scan().status).toBe('complete')
    expect(names()).toEqual([])
  })

  it('leaves user and project agents alone when no plugin is installed', () => {
    agent(join(config, 'agents', 'a.md'), 'a')
    agent(join(repo, '.claude', 'agents', 'b.md'), 'b')
    scan()
    mkdirSync(join(config, 'plugins'))
    writeFileSync(join(config, 'plugins', 'installed_plugins.json'), '{"version":2,"plugins":{}}')
    scanPluginRegistry(db)
    expect(names()).toEqual(['a', 'b'])
  })

  it('reports a step for each file, so a slow disk does not read as a stuck scan', () => {
    for (const name of ['a', 'b', 'c']) agent(join(config, 'agents', `${name}.md`), name)
    const onStep = vi.fn()
    scanAgents(db, { discovery: discoverProjects(), hiddenProjects: [], onStep })
    expect(onStep.mock.calls.length).toBeGreaterThanOrEqual(3)
  })

  it('keeps project agents a cut-short walk did not reach', () => {
    agent(join(repo, 'packages', 'web', '.claude', 'agents', 'a.md'), 'a')
    scan()
    expect(scan({ limits: { ...PROJECT_DISCOVERY_LIMITS, maxDepth: 1 } }).status).toBe('partial')
    expect(names()).toEqual(['a'])
  })

  it('keeps project agents and still reads the user folder when projects could not be found', () => {
    agent(join(repo, '.claude', 'agents', 'a.md'), 'a')
    scan()
    agent(join(config, 'agents', 'b.md'), 'b')
    expect(scanAgents(db, { discovery: null, hiddenProjects: [] }).status).toBe('partial')
    expect(names()).toEqual(['a', 'b'])
  })

  it('stops walking a tree with too many folders', () => {
    for (let index = 0; index < 20; index++)
      mkdirSync(join(config, 'agents', `f${index}`), { recursive: true })
    const onStep = vi.fn()
    const result = scanAgents(db, {
      discovery: discoverProjects(),
      hiddenProjects: [],
      limits: { ...AGENT_WALK_LIMITS, maxFolders: 5 },
      onStep
    })
    expect(result.issues).toEqual([{ code: 'scan_limit', path: join(config, 'agents') }])
    expect(onStep.mock.calls.length).toBeLessThan(10)
  })

  it('stops at its limits, reports that, and keeps the rows it did not reach', () => {
    for (const name of ['a', 'b', 'c']) agent(join(config, 'agents', `${name}.md`), name)
    scan()
    const discovery = discoverProjects()
    const result = scanAgents(db, {
      discovery,
      hiddenProjects: [],
      limits: { ...AGENT_WALK_LIMITS, maxFiles: 2 }
    })
    expect(result.status).toBe('partial')
    expect(result.issues).toEqual([{ code: 'scan_limit', path: join(config, 'agents') }])
    expect(names()).toEqual(['a', 'b', 'c'])
  })
})
