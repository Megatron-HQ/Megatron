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
// Ends the search for folders above at the invented ones, as if the drive started there.
let isAllReadable = false

beforeEach(() => {
  isAllReadable = false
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
  const inspection = inspectInstructions(path, { home, ...(isAllReadable && { driveRoot: root }) })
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

  it.each([
    ['blank', '', '{}'],
    ['excluded', 'Use tabs.', '{"claudeMdExcludes":["**/CLAUDE.md"]}']
  ])('doesn’t give way to a CLAUDE.md that is %s', (_why, content, settings) => {
    write('top/repo/CLAUDE.md', content)
    write('top/repo/AGENTS.md')
    write('home/.claude/settings.json', settings)
    isAllReadable = true
    expect(loadedAtStart()).toEqual(['top/repo/AGENTS.md'])
  })

  describe('in a worktree inside its main checkout', () => {
    const worktree = (): string => join(project, '.claude', 'worktrees', 'wt')

    beforeEach(() => {
      write('top/repo/.git/HEAD', 'ref: refs/heads/main\n')
      write('top/repo/.git/worktrees/wt/commondir', '../..\n')
      write('top/repo/.claude/worktrees/wt/.git', `gitdir: ${join(project, '.git/worktrees/wt')}\n`)
      write('top/repo/.claude/worktrees/wt/AGENTS.md', 'Worktree.')
      isAllReadable = true
    })

    it.each([['AGENTS.md'], ['CLAUDE.md']])('ignores the main checkout’s %s', (name) => {
      write(`top/repo/${name}`)
      expect(loadedAtStart(worktree())).toEqual(['top/repo/.claude/worktrees/wt/AGENTS.md'])
    })

    it('gives way to the main checkout’s CLAUDE.local.md', () => {
      write('top/repo/CLAUDE.local.md')
      expect(loadedAtStart(worktree())).toEqual(['top/repo/CLAUDE.local.md'])
    })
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
    expect(fileAt('top/repo/b.md').importedBy).toEqual([join(project, 'a.md')])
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
    write('top/repo/.git/HEAD', 'ref: refs/heads/main\n')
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

  it('by a rule that waits loads at the start, without the rule', () => {
    write('top/repo/.claude/rules/ts.md', "---\npaths: 'src/**'\n---\n@../../style.md")
    write('top/repo/style.md')
    expect(loadedAtStart()).toEqual(['top/repo/style.md'])
  })

  it('that claudeMdExcludes names stays out', () => {
    write('top/repo/CLAUDE.md', '@AGENTS.md')
    write('top/repo/AGENTS.md')
    write('home/.claude/settings.json', '{"claudeMdExcludes":["**/AGENTS.md"]}')
    expect(fileAt('top/repo/AGENTS.md').load).toEqual({ when: 'never', reason: 'excluded' })
  })

  it('in a linked file starts from the real file', () => {
    write('top/real/claude/CLAUDE.md', '@../beside.md')
    write('top/real/beside.md')
    write('top/repo/beside.md')
    symlinkSync(join(root, 'top/real/claude'), join(project, '.claude'), 'junction')
    expect(report().files.map(shortPath)).toEqual([
      'top/repo/.claude/CLAUDE.md',
      'top/real/beside.md'
    ])
  })

  it('that looks like a code alias isn’t listed', () => {
    write('top/repo/CLAUDE.md', 'Import buttons from @/components/ui/button and @/lib/x')
    expect(report()).toMatchObject({ files: [{ problems: [] }], isComplete: true })
  })

  describe('from outside, approved for the repository', () => {
    const approve = (path: string): void =>
      write(
        'home/.claude.json',
        JSON.stringify({ projects: { [path]: { hasClaudeMdExternalIncludesApproved: true } } })
      )

    beforeEach(() => {
      write('top/repo/.git/HEAD', 'ref: refs/heads/main\n')
      write('top/repo/sub/CLAUDE.md', '@../../shared.md')
      write('top/shared.md')
    })

    it('loads in its subfolders too', () => {
      approve(project)
      expect(fileAt('top/shared.md', report(join(project, 'sub'))).load).toEqual({ when: 'start' })
    })

    it('ignores an approval kept under the subfolder', () => {
      approve(join(project, 'sub'))
      expect(fileAt('top/shared.md', report(join(project, 'sub'))).load).toEqual({
        when: 'never',
        reason: 'needs-approval'
      })
    })

    it('is uncertain while .claude.json can’t be read', () => {
      write('home/.claude.json', '{"projects":')
      const shown = report(join(project, 'sub'))
      expect(fileAt('top/shared.md', shown).load).toEqual({ when: 'unknown' })
      expect(shown.isComplete).toBe(false)
    })

    it.each([
      [
        'an import that a folder above also finds by itself',
        'top/CLAUDE.md',
        '@.claude/rules/r.md'
      ],
      ['a rule', 'top/repo/CLAUDE.md', 'Use tabs.']
    ])('doesn’t make %s uncertain', (_what, path, content) => {
      write(path, content)
      write('top/.claude/rules/r.md')
      write('home/.claude.json', '{"projects":')
      expect(fileAt('top/.claude/rules/r.md').load).toEqual({ when: 'start' })
    })

    it('is uncertain for a linked rule while .claude.json can’t be read', () => {
      write('top/shared/r.md')
      mkdirSync(join(project, '.claude'), { recursive: true })
      symlinkSync(join(root, 'top/shared'), join(project, '.claude/rules'), 'junction')
      write('home/.claude.json', '{"projects":')
      expect(fileAt('top/repo/.claude/rules/r.md').load).toEqual({ when: 'unknown' })
    })

    it('is uncertain when a repository around the folder could be out of reach', () => {
      revokePath(join(root, 'top'))
      write('apart/repo/sub/CLAUDE.md', '@../x.md')
      grantPath(join(root, 'apart/repo/sub'))
      approve(join(root, 'apart/repo/sub'))
      const shown = report(join(root, 'apart/repo/sub'))
      expect(fileAt('apart/repo/x.md', shown).load).toEqual({ when: 'unknown' })
    })

    it('is uncertain when only a folder above it out of reach is approved', () => {
      revokePath(join(root, 'top'))
      write('apart/repo/sub/CLAUDE.md', '@C.md @../x.md')
      write('apart/repo/x.md')
      grantPath(join(root, 'apart/repo/sub'))
      approve(join(root, 'apart/repo'))
      const shown = report(join(root, 'apart/repo/sub'))
      expect(fileAt('apart/repo/x.md', shown).load).toEqual({ when: 'unknown' })
    })
  })
})

describe('files below the project', () => {
  const below = (...folders: string[]): InstructionsReport => {
    const inspection = inspectInstructions(project, {
      home,
      ...(isAllReadable && { driveRoot: root }),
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
    const inFolder = { when: 'folder-opened', folders: [join(project, 'web')] }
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

  it.each([
    ['loads with its folder', [], { when: 'folder-opened' }],
    ['gives way to one at the start', ['CLAUDE.md'], { when: 'never', reason: 'claude-md-first' }],
    [
      'gives way to one beside it',
      ['ag/CLAUDE.local.md'],
      { when: 'never', reason: 'claude-md-first' }
    ],
    ['ignores one in another folder', ['web/CLAUDE.md'], { when: 'folder-opened' }]
  ])('include AGENTS.md, which %s', (_what, others, load) => {
    write('top/repo/ag/AGENTS.md')
    for (const other of others) write(`top/repo/${other}`)
    isAllReadable = true
    expect(fileAt('top/repo/ag/AGENTS.md', below('ag', 'web')).load).toMatchObject(load)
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
  const waiting = "---\npaths: 'src/**'\n---\nUse tabs."

  it.each([
    ['CLAUDE.md', { when: 'start' }],
    ['CLAUDE.local.md', { when: 'matching-file', paths: ['src/**'] }]
  ])('is settled by the first: a waiting rule that %s imports', (importer, load) => {
    write(`top/repo/${importer}`, '@.claude/rules/p.md')
    write('top/repo/.claude/rules/p.md', waiting)
    expect(fileAt('top/repo/.claude/rules/p.md').load).toEqual(load)
  })

  it('loads on its own although an import of it needs approval', () => {
    write('top/CLAUDE.md', '@.claude/rules/style.md')
    write('top/.claude/rules/style.md')
    write('top/repo/CLAUDE.md')
    expect(loadedAtStart()).toEqual([
      'top/CLAUDE.md',
      'top/.claude/rules/style.md',
      'top/repo/CLAUDE.md'
    ])
    expect(report().files).toHaveLength(3)
  })

  it('keeps waiting for approval when its own folder doesn’t load it either', () => {
    write('top/CLAUDE.md', '@AGENTS.md')
    write('top/AGENTS.md')
    expect(fileAt('top/AGENTS.md')).toMatchObject({
      load: { when: 'never', reason: 'needs-approval' },
      importedBy: [join(root, 'top', 'CLAUDE.md')]
    })
  })

  it('loads through an import although it gave way on its own', () => {
    write('top/repo/CLAUDE.md')
    write('top/repo/AGENTS.md')
    write('top/repo/web/CLAUDE.md', '@../AGENTS.md')
    const folders = [join(project, 'web')]
    const inspection = inspectInstructions(project, { home, below: { folders, isComplete: true } })
    if (!inspection.ok) throw new Error(inspection.reason)
    expect(fileAt('top/repo/AGENTS.md', inspection.report).load).toEqual({
      when: 'folder-opened',
      folders
    })
  })

  it('loads under its own name when only a link to it is left out', () => {
    write('top/repo/.claude/rules/real/r.md')
    symlinkSync(join(project, '.claude/rules/real'), join(project, '.claude/rules/a'), 'junction')
    write('home/.claude/settings.json', '{"claudeMdExcludes":["**/rules/a/**"]}')
    write('top/repo/CLAUDE.local.md', '@.claude/rules/real/r.md')
    expect(loadedAtStart()).toContain('top/repo/.claude/rules/real/r.md')
  })

  it('waits for either folder that imports it, with what it imports itself', () => {
    write('top/repo/web/CLAUDE.md', '@../style.md')
    write('top/repo/api/CLAUDE.md', '# API\n@../style.md')
    write('top/repo/style.md', '@more.md')
    write('top/repo/more.md')
    const folders = [join(project, 'api'), join(project, 'web')]
    const inspection = inspectInstructions(project, { home, below: { folders, isComplete: true } })
    if (!inspection.ok) throw new Error(inspection.reason)
    const style = fileAt('top/repo/style.md', inspection.report)
    expect(style.load).toEqual({ when: 'folder-opened', folders })
    expect(style.importedBy).toEqual(folders.map((folder) => join(folder, 'CLAUDE.md')))
    expect(fileAt('top/repo/more.md', inspection.report).load).toEqual(style.load)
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

  it('doesn’t call two files the same when they import different ones', () => {
    write('top/repo/CLAUDE.md', '@AGENTS.md')
    write('top/CLAUDE.md', '@AGENTS.md')
    write('top/repo/AGENTS.md', 'Repository.')
    write('top/AGENTS.md', 'Top.')
    expect(fileAt('top/repo/CLAUDE.md').problems).toEqual([])
  })

  it('can’t say whether a file is left out by a pattern it can’t judge', () => {
    write('top/repo/CLAUDE.md')
    write('home/.claude/settings.json', '{"claudeMdExcludes":["**/@(repo|web)/CLAUDE.md"]}')
    const shown = report()
    expect(fileAt('top/repo/CLAUDE.md', shown).load).toEqual({ when: 'unknown' })
    expect(shown.isComplete).toBe(false)
  })

  it('can’t say whether AGENTS.md gives way to a file it can’t judge', () => {
    write('top/repo/CLAUDE.md')
    write('top/repo/AGENTS.md')
    write('home/.claude/settings.json', '{"claudeMdExcludes":["**/@(repo|web)/CLAUDE.md"]}')
    isAllReadable = true
    expect(fileAt('top/repo/AGENTS.md').load).toEqual({ when: 'unknown' })
  })

  it('stays quick on a project made to be slow', () => {
    write(
      'top/repo/CLAUDE.md',
      Array.from({ length: 100_000 }, (_, index) => `@a${index}`).join(' ')
    )
    for (let index = 0; index < 100; index++) write(`top/repo/.claude/rules/${index}.md`)
    const patterns = Array.from({ length: 1_000 }, (_, index) => `${'*a'.repeat(1_000)}${index}`)
    write('top/repo/.claude/settings.json', JSON.stringify({ claudeMdExcludes: patterns }))
    const startedAt = performance.now()
    expect(report().isComplete).toBe(false)
    write('top/repo/.claude/settings.json', '{}')
    expect(report().isComplete).toBe(false)
    expect(performance.now() - startedAt).toBeLessThan(15_000)
  }, 30_000)

  it('stops reading at its limit, and keeps what it read before', () => {
    write('top/CLAUDE.md')
    for (let index = 0; index < 10; index++)
      write(`top/repo/.claude/rules/${index}.md`, `${index}${'a'.repeat(4 * 1024 * 1024 - 1)}`)
    const shown = report()
    expect(shown.isComplete).toBe(false)
    expect(shortPath(shown.files[0])).toBe('top/CLAUDE.md')
    expect(shown.files.length).toBeLessThan(11)
  })

  it('is incomplete when a rule’s settings are over Megatron’s limit', () => {
    const numbers = Array.from({ length: 11_000 }, (_, index) => index).join(', ')
    write('top/repo/.claude/rules/r.md', `---\npaths: 'src/**'\nnumbers: [${numbers}]\n---\nx`)
    const shown = report()
    expect(shown.files[0].load).toEqual({ when: 'unknown' })
    expect(shown.isComplete).toBe(false)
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
