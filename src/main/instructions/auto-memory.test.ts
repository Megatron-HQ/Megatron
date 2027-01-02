import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AutoMemory } from '../../shared/instructions'
import {
  claudeConfig,
  defaultConfigRoot,
  grantPath,
  resetGrantedPaths,
  setClaudeConfig
} from '../permissions'
import { inspectAutoMemory, memoryFolderName } from './auto-memory'

// Over Megatron's own limit for a settings file, not Claude Code's.
const TOO_LARGE = JSON.stringify({ padding: 'x'.repeat(2 * 1024 * 1024) })

let root: string
let home: string
let project: string

beforeEach(() => {
  // Git names folders in full where Windows' own temp path can be a short name.
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'megatron-memory-')))
  home = join(root, 'home')
  project = join(root, 'repo')
  mkdirSync(project)
  setClaudeConfig(defaultConfigRoot(home))
  grantPath(root)
})

afterEach(() => {
  resetGrantedPaths()
  setClaudeConfig(defaultConfigRoot(homedir()))
  rmSync(root, { recursive: true, force: true })
})

function write(path: string, content: string): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
  return path
}

const folderOf = (path: string): string =>
  join(home, '.claude', 'projects', memoryFolderName(path), 'memory')
const inspect = (path = project): Extract<AutoMemory, { status: 'shown' }> =>
  inspectAutoMemory(path, home)
const git = (...args: string[]): void => {
  execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', ...args], {
    cwd: project,
    stdio: 'ignore'
  })
}

describe('the folder name Claude Code gives a project', () => {
  it.each([
    ['C:\\Users\\Public\\Mixed Case.dir_ü', 'C--Users-Public-Mixed-Case-dir--'],
    ['/Users/me/team-app', '-Users-me-team-app']
  ])('of %s is %s', (path, expected) => {
    expect(memoryFolderName(path)).toBe(expected)
  })

  it('is cut and told apart by a suffix when it is long', () => {
    const start = 'C:\\Users\\Public\\megatron-probe117m\\long-'
    const long = `${start}${'x'.repeat(100)}\\${'y'.repeat(100)}`
    expect(memoryFolderName(long)).toBe(
      `C--Users-Public-megatron-probe117m-long-${'x'.repeat(100)}-${'y'.repeat(59)}-o59c6z`
    )
  })
})

describe('where a project’s notes are', () => {
  it('is one folder for a repository, its subfolders and its worktrees', () => {
    write(join(project, 'sub', 'a.txt'), 'a')
    git('init', '-q')
    git('add', '.')
    git('commit', '-qm', 'x')
    git('worktree', 'add', '-q', '../wt')
    for (const path of [project, join(project, 'sub'), join(root, 'wt')])
      expect(inspect(path)).toMatchObject({ folder: folderOf(project), folderDoubt: null })
  })

  it('is named after the real folder when the project is a link', () => {
    const link = join(root, 'link')
    symlinkSync(project, link, 'junction')
    expect(inspect(link).folder).toBe(folderOf(project))
    mkdirSync(join(project, '.git'))
    expect(inspect(link).folder).toBe(folderOf(project))
  })

  it('is named after the shared git folder for a worktree of a bare repository', () => {
    write(join(project, 'a.txt'), 'a')
    git('init', '-q')
    git('add', '.')
    git('commit', '-qm', 'x')
    git('clone', '-q', '--bare', '.', '../team.git')
    git('-C', '../team.git', 'worktree', 'add', '-q', '../feature')
    expect(inspect(join(root, 'feature'))).toMatchObject({
      folder: folderOf(join(root, 'team.git')),
      folderDoubt: null
    })
  })

  it('isn’t certain when a repository could be around the project, out of sight', () => {
    resetGrantedPaths()
    grantPath(project)
    expect(inspect()).toMatchObject({ folder: folderOf(project), folderDoubt: 'repository-above' })
  })

  it('can be moved by a setting, the project’s before the user’s', () => {
    const custom = join(root, 'notes')
    write(claudeConfig().settings, JSON.stringify({ autoMemoryDirectory: '~/mine' }))
    expect(inspect().folder).toBe(join(home, 'mine'))
    write(join(project, '.claude/settings.json'), JSON.stringify({ autoMemoryDirectory: custom }))
    expect(inspect()).toMatchObject({ folder: custom, folderDoubt: null })
  })

  it('ignores a setting that is not a full path', () => {
    write(claudeConfig().settings, JSON.stringify({ autoMemoryDirectory: 'notes' }))
    expect(inspect().folder).toBe(folderOf(project))
  })

  it('isn’t certain when a settings file above the deciding one couldn’t be read', () => {
    const shared = join(project, '.claude/settings.json')
    write(shared, TOO_LARGE)
    expect(inspect()).toMatchObject({ folder: folderOf(project), folderDoubt: 'unread-settings' })
    write(join(project, '.claude/settings.local.json'), '{"autoMemoryDirectory":"~/mine"}')
    expect(inspect()).toMatchObject({ folder: join(home, 'mine'), folderDoubt: null })
  })

  it('uses the folder a lower file names, with that doubt', () => {
    write(join(project, '.claude/settings.json'), TOO_LARGE)
    write(claudeConfig().settings, '{"autoMemoryDirectory":"~/mine"}')
    expect(inspect()).toMatchObject({ folder: join(home, 'mine'), folderDoubt: 'unread-settings' })
  })

  it('says so when that folder is out of reach', () => {
    resetGrantedPaths()
    grantPath(project)
    const custom = join(root, 'notes')
    write(join(custom, 'MEMORY.md'), 'x')
    write(claudeConfig().settings, JSON.stringify({ autoMemoryDirectory: custom }))
    expect(inspect()).toMatchObject({ access: 'needs-access', index: null, notes: [] })
  })
})

describe('whether Claude Code uses them', () => {
  it('is on unless a settings file says otherwise, the project’s before the user’s', () => {
    expect(inspect().use).toBe('on')
    write(claudeConfig().settings, JSON.stringify({ autoMemoryEnabled: false }))
    expect(inspect().use).toBe('off')
    write(join(project, '.claude/settings.json'), JSON.stringify({ autoMemoryEnabled: true }))
    expect(inspect().use).toBe('on')
  })

  it('is unknown when a file that could decide can’t be read', () => {
    write(join(project, '.claude/settings.json'), TOO_LARGE)
    expect(inspect().use).toBe('unknown')
    write(join(project, '.claude/settings.local.json'), '{"autoMemoryEnabled":false}')
    expect(inspect().use).toBe('off')
  })
})

it('passes over a settings file that isn’t valid, as Claude Code does', () => {
  write(claudeConfig().settings, '{"autoMemoryEnabled":false,"autoMemoryDirectory":"~/mine"}')
  write(join(project, '.claude/settings.json'), '{ broken')
  expect(inspect()).toMatchObject({ use: 'off', folder: join(home, 'mine'), folderDoubt: null })
})

describe('the notes', () => {
  it('are the index that is sent, then the others by name, without their text', () => {
    const folder = folderOf(project)
    const index = write(join(folder, 'MEMORY.md'), '- [Tabs](tabs.md)')
    const tabs = write(join(folder, 'tabs.md'), 'SECRET-TEXT')
    const api = write(join(folder, 'api.md'), 'x')
    write(join(folder, 'image.png'), 'x')
    const memory = inspect()
    expect(memory).toMatchObject({
      access: 'read',
      isComplete: true,
      index: { path: index, bytes: 17, isCut: false },
      notes: [
        { path: api, bytes: 1 },
        { path: tabs, bytes: 11 }
      ]
    })
    expect(JSON.stringify(memory)).not.toContain('SECRET-TEXT')
  })

  it('include those in folders of their own', () => {
    const nested = write(join(folderOf(project), 'topics', 'api.md'), 'x')
    expect(inspect()).toMatchObject({ index: null, notes: [{ path: nested, bytes: 1 }] })
  })

  it('always include the index, however many others there are', () => {
    const folder = folderOf(project)
    const index = write(join(folder, 'MEMORY.md'), 'x')
    for (let note = 0; note < 510; note++) write(join(folder, `1-${note}.md`), 'x')
    const memory = inspect()
    expect(memory).toMatchObject({ index: { path: index }, isComplete: false })
    expect(memory.notes.length).toBe(500)
  })

  it('leave out packages and hidden folders, for a folder that holds more than notes', () => {
    const folder = folderOf(project)
    const note = write(join(folder, 'build', 'a.md'), 'x')
    write(join(folder, 'node_modules', 'pkg', 'README.md'), 'x')
    write(join(folder, '.git', 'b.md'), 'x')
    expect(inspect()).toMatchObject({ notes: [{ path: note }], isComplete: true })
  })

  it('are incomplete when the index is there but can’t be opened', () => {
    const folder = folderOf(project)
    mkdirSync(folder, { recursive: true })
    symlinkSync(join(root, 'gone'), join(folder, 'MEMORY.md'), 'junction')
    expect(inspect()).toMatchObject({ index: null, isComplete: false })
  })

  it('stop at a limit of folders', () => {
    const folder = folderOf(project)
    for (let index = 0; index < 60; index++) write(join(folder, `${index}`, 'a.md'), 'x')
    const memory = inspect()
    expect(memory.isComplete).toBe(false)
    expect(memory.notes.length).toBeLessThan(51)
  })

  it('are none when Claude has written nothing', () => {
    expect(inspect()).toMatchObject({ access: 'missing', index: null, notes: [], isComplete: true })
  })

  it.each([
    ['200 lines', 'x\n'.repeat(200), false],
    ['201 lines', 'x\n'.repeat(200) + 'x', true],
    ['25,000 characters', 'x'.repeat(25_000), false],
    ['25,001 characters', 'x'.repeat(25_001), true],
    ['a comment that isn’t sent', `<!--\n${'c\n'.repeat(100)}-->\n${'x\n'.repeat(150)}`, false],
    ['a comment inside a line, which is', `x <!-- ${'c'.repeat(25_000)} -->`, true],
    ['a comment inside code, which is', `\`\`\`\n<!--\n${'c\n'.repeat(200)}-->\n\`\`\``, true],
    ['a comment that never ends, which is', `<!--\n${'c\n'.repeat(201)}`, true]
  ])('are cut after a limit: %s', (_name, content, isCut) => {
    write(join(folderOf(project), 'MEMORY.md'), content)
    expect(inspect().index).toMatchObject({ isCut })
  })

  it('count only what is sent in the estimate', () => {
    const path = join(folderOf(project), 'MEMORY.md')
    write(path, `---\nname: a\n---\n${'x'.repeat(90_000)}`)
    expect(inspect().index).toMatchObject({ estimatedTokens: 8333, isCut: true })
  })
})
