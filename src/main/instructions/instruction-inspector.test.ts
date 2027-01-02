import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { dirname, join, relative, sep } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { InstructionFile, InstructionsReport } from '../../shared/instructions'
import {
  defaultConfigRoot,
  grantPath,
  resetGrantedPaths,
  revokePath,
  setClaudeConfig
} from '../permissions'
import { inspectInstructions } from './instruction-inspector'

// The order and the reasons are what Claude Code 2.1.358 did with the same files
// (docs/instructions.md).

let root: string
let home: string
let project: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'megatron-instructions-')))
  home = join(root, 'home')
  project = join(root, 'top', 'repo')
  mkdirSync(project, { recursive: true })
  mkdirSync(join(home, '.claude'), { recursive: true })
  setClaudeConfig(defaultConfigRoot(home))
  grantPath(join(root, 'top'))
})

afterEach(() => {
  resetGrantedPaths()
  setClaudeConfig(defaultConfigRoot(homedir()))
  rmSync(root, { recursive: true, force: true })
})

function write(path: string, content = 'Use tabs.'): void {
  const file = join(root, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
}

function report(path: string | null = project): InstructionsReport {
  const inspection = inspectInstructions(path, { home })
  if (!inspection.ok) throw new Error(inspection.reason)
  return inspection.report
}

const shortPath = (file: InstructionFile): string => relative(root, file.path).split(sep).join('/')

const loadedAtStart = (path: string | null = project): string[] =>
  report(path)
    .files.filter((file) => file.load.when === 'start')
    .map(shortPath)

function fileAt(path: string, from = report()): InstructionFile {
  const found = from.files.find((file) => shortPath(file) === path)
  if (!found) throw new Error(`${path} is not in ${from.files.map(shortPath)}`)
  return found
}

describe('the files that load at the start', () => {
  it('are the user’s, then each folder’s from the top down, in Claude Code’s order', () => {
    for (const path of [
      'home/.claude/rules/u.md',
      'home/.claude/rules/sub/deep.md',
      'home/.claude/CLAUDE.md',
      'top/CLAUDE.local.md',
      'top/.claude/rules/top.md',
      'top/.claude/CLAUDE.md',
      'top/CLAUDE.md',
      'top/repo/.claude/rules/plain.md',
      'top/repo/.claude/rules/.dot/hidden.md',
      'top/repo/CLAUDE.local.md',
      'top/repo/CLAUDE.md'
    ])
      write(path)
    expect(loadedAtStart()).toEqual([
      'home/.claude/CLAUDE.md',
      'home/.claude/rules/sub/deep.md',
      'home/.claude/rules/u.md',
      'top/CLAUDE.md',
      'top/.claude/CLAUDE.md',
      'top/.claude/rules/top.md',
      'top/CLAUDE.local.md',
      'top/repo/CLAUDE.md',
      'top/repo/.claude/rules/.dot/hidden.md',
      'top/repo/.claude/rules/plain.md',
      'top/repo/CLAUDE.local.md'
    ])
  })

  it('leave out names Claude Code doesn’t read', () => {
    write('top/repo/.claude/CLAUDE.local.md')
    write('top/repo/.claude/rules/UPPER.MD')
    write('top/repo/.claude/rules/note.txt')
    expect(report().files).toEqual([])
  })

  it('are only the user’s when no project is chosen', () => {
    write('home/.claude/CLAUDE.md')
    write('top/CLAUDE.md')
    expect(loadedAtStart(null)).toEqual(['home/.claude/CLAUDE.md'])
  })

  it('hold the user’s own file once for a project below the home folder', () => {
    write('home/.claude/CLAUDE.md')
    write('home/.claude/rules/r.md')
    write('home/CLAUDE.md')
    write('home/work/CLAUDE.md')
    grantPath(home)
    expect(loadedAtStart(join(home, 'work'))).toEqual([
      'home/.claude/CLAUDE.md',
      'home/.claude/rules/r.md',
      'home/CLAUDE.md',
      'home/work/CLAUDE.md'
    ])
  })

  it('don’t hold ~/.claude/CLAUDE.md when another config folder is in use', () => {
    write('home/.claude/CLAUDE.md')
    write('home/work/CLAUDE.md')
    const directory = join(root, 'other')
    setClaudeConfig({
      directory,
      claudeJson: join(directory, '.claude.json'),
      source: 'environment'
    })
    grantPath(home)
    expect(loadedAtStart(join(home, 'work'))).toEqual(['home/work/CLAUDE.md'])
  })
})

describe('a file that doesn’t load', () => {
  it.each([
    ['blank', '  \n'],
    ['too-large', 'a'.repeat(4 * 1024 * 1024 + 1)]
  ])('is listed with its reason: %s', (reason, content) => {
    write('top/repo/CLAUDE.md', content)
    expect(fileAt('top/repo/CLAUDE.md').load).toEqual({ when: 'never', reason })
  })

  it('is a main checkout’s, for a worktree inside it, except CLAUDE.local.md', () => {
    write('top/repo/CLAUDE.md')
    write('top/repo/.claude/rules/r.md')
    write('top/repo/CLAUDE.local.md')
    write('top/repo/.git/HEAD', 'ref: refs/heads/main\n')
    write('top/repo/.git/worktrees/wt/commondir', '../..\n')
    write('top/repo/.claude/worktrees/wt/.git', `gitdir: ${join(project, '.git/worktrees/wt')}\n`)
    write('top/repo/.claude/worktrees/wt/CLAUDE.md')
    const worktree = join(project, '.claude', 'worktrees', 'wt')
    expect(loadedAtStart(worktree)).toEqual([
      'top/repo/CLAUDE.local.md',
      'top/repo/.claude/worktrees/wt/CLAUDE.md'
    ])
    expect(fileAt('top/repo/CLAUDE.md', report(worktree)).load).toEqual({
      when: 'never',
      reason: 'main-checkout'
    })
  })

  it('is one that claudeMdExcludes names in any settings file', () => {
    write('top/CLAUDE.md')
    write('top/repo/CLAUDE.md')
    write('top/repo/.claude/rules/one.md')
    write('home/.claude/settings.json', '{"claudeMdExcludes":["**/top/CLAUDE.md"]}')
    write('top/repo/.claude/settings.json', '{"claudeMdExcludes":["**/rules/**","CLAUDE.md"]}')
    expect(loadedAtStart()).toEqual(['top/repo/CLAUDE.md'])
    expect(fileAt('top/CLAUDE.md').load).toEqual({ when: 'never', reason: 'excluded' })
  })
})

describe('a rule with paths', () => {
  it('waits for a matching file', () => {
    write('top/repo/.claude/rules/ts.md', "---\npaths: '**/*.ts'\n---\nUse tabs.")
    expect(fileAt('top/repo/.claude/rules/ts.md').load).toEqual({
      when: 'matching-file',
      paths: ['**/*.ts']
    })
  })
})

describe('AGENTS.md', () => {
  const agentsFiles = ['top/AGENTS.md', 'top/repo/AGENTS.md', 'top/repo/.claude/AGENTS.md']

  it('comes last when no folder has a CLAUDE.md', () => {
    write('home/.claude/CLAUDE.md')
    write('top/repo/.claude/rules/r.md')
    agentsFiles.forEach((path) => write(path))
    const { files } = report()
    expect(files.map(shortPath).slice(-3)).toEqual(agentsFiles)
  })

  it.each(['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md'])('gives way to %s', (name) => {
    write(`top/${name}`)
    write('top/repo/AGENTS.md')
    expect(fileAt('top/repo/AGENTS.md').load).toEqual({ when: 'never', reason: 'claude-md-first' })
  })

  it('is uncertain while a folder above can’t be read', () => {
    write('top/repo/AGENTS.md')
    expect(fileAt('top/repo/AGENTS.md').load).toEqual({ when: 'unknown' })
  })

  it.each([
    ['claude-md-and-agents-md', { when: 'start' }],
    ['claude-md', { when: 'never', reason: 'agents-md-off' }]
  ])('follows the user’s setting %s', (instructionFiles, load) => {
    write('top/repo/CLAUDE.md')
    write('top/repo/AGENTS.md')
    write(
      'home/.claude/settings.json',
      JSON.stringify({
        pluginConfigs: { 'cc-plugin-agents-md@builtin': { options: { instructionFiles } } }
      })
    )
    expect(fileAt('top/repo/AGENTS.md').load).toEqual(load)
  })
})

describe('an import', () => {
  it('follows the file that names it, four steps deep and each file once', () => {
    write('top/repo/CLAUDE.md', '@a.md @.claude/rules/r.md')
    for (const [name, next] of ['ab', 'bc', 'cd', 'de'].map((pair) => pair.split('')))
      write(`top/repo/${name}.md`, `@${next}.md @CLAUDE.md`)
    write('top/repo/e.md')
    write('top/repo/.claude/rules/r.md')
    expect(loadedAtStart()).toEqual([
      'top/repo/CLAUDE.md',
      'top/repo/a.md',
      'top/repo/b.md',
      'top/repo/c.md',
      'top/repo/d.md',
      'top/repo/.claude/rules/r.md'
    ])
    expect(fileAt('top/repo/b.md').importedBy).toBe(join(project, 'a.md'))
    expect(fileAt('top/repo/d.md').problems).toEqual([{ code: 'import-too-deep', path: 'e.md' }])
  })

  it('that is missing is a problem only when it looks like a file', () => {
    write('top/repo/CLAUDE.md', '@docs/gone.md thanks @someone and @scope/package')
    expect(fileAt('top/repo/CLAUDE.md').problems).toEqual([
      { code: 'import-missing', path: 'docs/gone.md' }
    ])
  })

  it('written with backslashes is a problem', () => {
    write('top/repo/docs/a.md')
    write('top/repo/CLAUDE.md', 'see @docs\\a.md')
    expect(fileAt('top/repo/CLAUDE.md').problems).toEqual([
      { code: 'import-backslash', path: 'docs\\a.md' }
    ])
  })

  it('from outside the project waits until it is approved', () => {
    write('top/repo/CLAUDE.md', '@../shared.md')
    write('top/shared.md')
    expect(fileAt('top/shared.md').load).toEqual({ when: 'never', reason: 'needs-approval' })
    write(
      'home/.claude.json',
      JSON.stringify({
        projects: {
          [project.split(sep).join('/')]: { hasClaudeMdExternalIncludesApproved: true }
        }
      })
    )
    expect(fileAt('top/shared.md').load).toEqual({ when: 'start' })
  })

  it('in the user’s own file needs no approval', () => {
    write('home/.claude/CLAUDE.md', '@~/notes.md')
    write('home/notes.md')
    grantPath(home)
    expect(fileAt('home/notes.md').load).toEqual({ when: 'start' })
  })

  it('from a folder Megatron may not read is named, never opened', () => {
    write('top/repo/CLAUDE.md', '@../../secret.md')
    write('secret.md', 'token')
    const file = fileAt('secret.md')
    expect(file).toMatchObject({ status: 'needs-access', characters: null })
  })

  it('by a rule that waits, waits as well', () => {
    write('top/repo/.claude/rules/ts.md', "---\npaths: 'src/**'\n---\n@../../style.md")
    write('top/repo/style.md')
    expect(fileAt('top/repo/style.md').load).toEqual({ when: 'matching-file', paths: ['src/**'] })
  })
})

describe('files below the project', () => {
  const below = (...folders: string[]): InstructionsReport => {
    const inspection = inspectInstructions(project, {
      home,
      below: { folders: folders.map((folder) => join(project, folder)), isComplete: true }
    })
    if (!inspection.ok) throw new Error(inspection.reason)
    return inspection.report
  }

  it('wait until Claude opens a file in their folder', () => {
    write('top/repo/CLAUDE.md')
    write('top/repo/web/CLAUDE.md', '@notes.md')
    write('top/repo/web/notes.md')
    write('top/repo/web/.claude/rules/ts.md', "---\npaths: '**/*.ts'\n---\nUse tabs.")
    write('top/repo/web/CLAUDE.local.md')
    const shown = below('web')
    const inFolder = { when: 'folder-opened', folder: join(project, 'web') }
    expect(shown.files.map((file) => [shortPath(file), file.load])).toEqual([
      ['top/repo/CLAUDE.md', { when: 'start' }],
      ['top/repo/web/CLAUDE.md', inFolder],
      ['top/repo/web/notes.md', inFolder],
      ['top/repo/web/.claude/rules/ts.md', { when: 'matching-file', paths: ['**/*.ts'] }],
      ['top/repo/web/CLAUDE.local.md', inFolder]
    ])
  })

  it('don’t keep AGENTS.md from loading at the start', () => {
    write('top/repo/AGENTS.md')
    write('top/repo/web/CLAUDE.md')
    grantPath(dirname(root))
    expect(fileAt('top/repo/AGENTS.md', below('web')).load).not.toMatchObject({ when: 'never' })
  })

  it('leave the report incomplete when the search stopped early', () => {
    const inspection = inspectInstructions(project, {
      home,
      below: { folders: [], isComplete: false }
    })
    expect(inspection).toMatchObject({ ok: true, report: { isComplete: false } })
  })
})

describe('a file reached twice', () => {
  it('loads at the start when only one of the two waits', () => {
    write('top/repo/.claude/rules/ts.md', "---\npaths: 'src/**'\n---\n@../../style.md")
    write('top/repo/CLAUDE.local.md', '@style.md')
    write('top/repo/style.md')
    expect(fileAt('top/repo/style.md').load).toEqual({ when: 'start' })
  })
})

describe('what the report says about itself', () => {
  it('names the nearest folder above that can’t be read', () => {
    expect(report().unreadAbove).toBe(root)
  })

  it('points out a rule whose patterns can never match', () => {
    write('top/repo/.claude/rules/broken.md', '---\npaths: [src\n---\nUse tabs.')
    write('top/repo/.claude/rules/half.md', "---\npaths: '[src, lib/**'\n---\nUse spaces.")
    const shown = report()
    expect(fileAt('top/repo/.claude/rules/broken.md', shown).problems).toEqual([
      { code: 'rule-never-matches', path: '[src' }
    ])
    expect(fileAt('top/repo/.claude/rules/half.md', shown).problems).toEqual([])
  })

  it('reads files and folders with names in any language', () => {
    write('top/repo/.claude/rules/日本語/règle é.md')
    expect(loadedAtStart()).toEqual(['top/repo/.claude/rules/日本語/règle é.md'])
  })

  it('gives each file’s size, with tokens as an estimate', () => {
    write('top/repo/CLAUDE.md', 'a'.repeat(300))
    expect(fileAt('top/repo/CLAUDE.md')).toMatchObject({ characters: 300, estimatedTokens: 100 })
  })

  it('points out files with the same text, and very long ones', () => {
    write('top/repo/.claude/rules/a.md', 'Same.')
    write('top/repo/.claude/rules/b.md', 'Same.')
    write('top/repo/CLAUDE.md', 'a'.repeat(40_001))
    const shown = report()
    expect(fileAt('top/repo/.claude/rules/b.md', shown).problems).toEqual([
      { code: 'same-text', path: join(project, '.claude', 'rules', 'a.md') }
    ])
    expect(fileAt('top/repo/CLAUDE.md', shown).problems).toEqual([{ code: 'very-long' }])
  })

  it('never follows a link out of the folders it may read', () => {
    write('private/rules/x.md', 'token')
    mkdirSync(join(project, '.claude'), { recursive: true })
    symlinkSync(join(root, 'private', 'rules'), join(project, '.claude', 'rules'), 'junction')
    const shown = report()
    expect(shown.files.map((file) => file.characters).filter((size) => size !== null)).toEqual([])
    expect(shown.isComplete).toBe(false)
  })

  it('refuses a folder without access, and one that is gone', () => {
    revokePath(join(root, 'top'))
    expect(inspectInstructions(project, { home })).toEqual({ ok: false, reason: 'needs-access' })
    grantPath(join(root, 'top'))
    expect(inspectInstructions(join(project, 'gone'), { home })).toEqual({
      ok: false,
      reason: 'missing'
    })
  })
})
