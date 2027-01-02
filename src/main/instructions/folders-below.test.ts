import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { grantPath, resetGrantedPaths } from '../permissions'
import { findInstructionFoldersBelow } from './folders-below'

let root: string
let project: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'megatron-below-')))
  project = join(root, 'repo')
  mkdirSync(project)
  grantPath(project)
})

afterEach(() => {
  resetGrantedPaths()
  rmSync(root, { recursive: true, force: true })
})

function write(path: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), 'Use tabs.')
}

describe('folders below a project that hold instructions', () => {
  it('are found at any depth, without the project itself', async () => {
    write('repo/CLAUDE.md')
    write('repo/packages/b/.claude/rules/r.md')
    write('repo/packages/a/CLAUDE.md')
    write('repo/packages/a/src/deep/CLAUDE.local.md')
    write('repo/packages/c/readme.md')
    expect(await findInstructionFoldersBelow(project)).toEqual({
      folders: [
        join(project, 'packages', 'a'),
        join(project, 'packages', 'a', 'src', 'deep'),
        join(project, 'packages', 'b')
      ],
      isComplete: true
    })
  })

  it('are found by any spelling the file system accepts, and by AGENTS.md', async () => {
    write('repo/a/Claude.md')
    write('repo/b/AGENTS.md')
    expect((await findInstructionFoldersBelow(project)).folders).toEqual([
      join(project, 'a'),
      join(project, 'b')
    ])
  })

  it('leave out installed packages, build output and the project’s own .claude', async () => {
    write('repo/node_modules/x/CLAUDE.md')
    write('repo/dist/CLAUDE.md')
    write('repo/.claude/worktrees/wt/CLAUDE.md')
    expect((await findInstructionFoldersBelow(project)).folders).toEqual([])
  })

  it('never follow a link', async () => {
    write('private/CLAUDE.md')
    symlinkSync(join(root, 'private'), join(project, 'linked'), 'junction')
    expect((await findInstructionFoldersBelow(project)).folders).toEqual([])
  })

  it.each([
    ['folders', { maxFolders: 2, maxDepth: 64, maxMilliseconds: 10_000 }],
    ['depth', { maxFolders: 100, maxDepth: 1, maxMilliseconds: 10_000 }],
    ['time', { maxFolders: 100, maxDepth: 64, maxMilliseconds: -1 }]
  ])('say so when the search stops at its limit of %s', async (_limit, limits) => {
    write('repo/a/b/c/CLAUDE.md')
    expect(await findInstructionFoldersBelow(project, limits)).toEqual({
      folders: [],
      isComplete: false
    })
  })

  it('let the app go on working during a long search', async () => {
    for (let index = 0; index < 300; index++) mkdirSync(join(project, `f${index}`))
    let hadATurn = false
    setImmediate(() => (hadATurn = true))
    await findInstructionFoldersBelow(project)
    expect(hadATurn).toBe(true)
  })

  it('are none without a project', async () => {
    expect(await findInstructionFoldersBelow(null)).toEqual({ folders: [], isComplete: true })
  })
})
