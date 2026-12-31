import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { grantPath, resetGrantedPaths } from '../permissions'
import { locateLocalSettings } from './local-settings'

let root: string

const localFile = (folder: string): string => join(folder, '.claude', 'settings.local.json')
const folder = (...parts: string[]): string => {
  const path = join(root, ...parts)
  mkdirSync(path, { recursive: true })
  return path
}
const locate = (project: string, host = {}): ReturnType<typeof locateLocalSettings> =>
  locateLocalSettings(project, { platform: 'darwin', home: join(root, 'home'), ...host })

// A linked worktree of `main`, as `git worktree add` leaves it.
function worktreeOf(main: string, ...parts: string[]): string {
  const admin = join(main, '.git', 'worktrees', 'feature')
  mkdirSync(admin, { recursive: true })
  writeFileSync(join(admin, 'commondir'), '../..\n')
  const worktree = folder(...parts)
  writeFileSync(join(worktree, '.git'), `gitdir: ${admin}\n`)
  return worktree
}

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'megatron-local-settings-')))
  grantPath(root)
})

afterEach(() => {
  resetGrantedPaths()
  rmSync(root, { recursive: true, force: true })
})

describe('where Claude Code keeps the local settings of a project', () => {
  it('is the project itself when it is the repository root', () => {
    const repo = folder('repo')
    folder('repo', '.git')
    expect(locate(repo)).toEqual({ paths: [localFile(repo)], ungrantedRoot: null })
  })

  it('is the repository root for a subfolder, after any file left in the subfolder', () => {
    const repo = folder('repo')
    folder('repo', '.git')
    const app = folder('repo', 'packages', 'app')
    expect(locate(app).paths).toEqual([localFile(app), localFile(repo)])
  })

  it('is the main checkout for a worktree, and for a subfolder of one', () => {
    const main = folder('main')
    const worktree = worktreeOf(main, 'elsewhere', 'feature')
    const app = folder('elsewhere', 'feature', 'app')
    expect(locate(worktree).paths).toEqual([localFile(worktree), localFile(main)])
    expect(locate(app).paths).toEqual([localFile(app), localFile(main)])
  })

  it('stays in a submodule, whose .git file is not a worktree', () => {
    const repo = folder('repo')
    const gitDir = folder('repo', '.git', 'modules', 'library')
    const submodule = folder('repo', 'library')
    writeFileSync(join(submodule, '.git'), `gitdir: ${gitDir}\n`)
    expect(locate(submodule).paths).toEqual([localFile(submodule)])
    expect(repo).not.toBe(submodule)
  })

  it('stays in the project on Windows, outside a repository, and when the root is home', () => {
    const repo = folder('repo')
    folder('repo', '.git')
    const app = folder('repo', 'app')
    const loose = folder('loose')
    expect(locate(app, { platform: 'win32' }).paths).toEqual([localFile(app)])
    expect(locate(loose).paths).toEqual([localFile(loose)])
    expect(locate(app, { home: repo }).paths).toEqual([localFile(app)])
  })

  it('stays in the project when someone else owns the repository', () => {
    folder('repo', '.git')
    const app = folder('repo', 'app')
    expect(locate(app, { userId: -1 }).paths).toEqual([localFile(app)])
  })

  it('names a main checkout that was not granted instead of a file it cannot read', () => {
    const main = folder('main')
    const worktree = worktreeOf(main, 'granted', 'feature')
    resetGrantedPaths()
    grantPath(join(root, 'granted'))
    expect(locate(worktree)).toEqual({ paths: [localFile(worktree)], ungrantedRoot: main })
  })
})
