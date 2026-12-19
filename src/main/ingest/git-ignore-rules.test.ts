import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { grantPath, resetGrantedPaths } from '../permissions'
import {
  EMPTY_IGNORE_SCOPE,
  MAX_IGNORE_FILE_BYTES,
  readDirectoryIgnoreRules,
  readRepositoryExcludeRules
} from './git-ignore-rules'

let root: string
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'megatron-git-ignore-')))
  grantPath(root)
})
afterEach(() => {
  resetGrantedPaths()
  rmSync(root, { recursive: true, force: true })
})

describe('ignore scope', () => {
  it('ignores a directory its repository rules name', () => {
    const scope = EMPTY_IGNORE_SCOPE.withRules(root, '.qa/\n')

    expect(scope.ignoresDirectory(join(root, '.qa'))).toBe(true)
    expect(scope.ignoresDirectory(join(root, 'src'))).toBe(false)
  })

  it('applies an anchored pattern only at its own level', () => {
    const scope = EMPTY_IGNORE_SCOPE.withRules(root, '/build/\n')

    expect(scope.ignoresDirectory(join(root, 'build'))).toBe(true)
    expect(scope.ignoresDirectory(join(root, 'pkg', 'build'))).toBe(false)
  })

  it('keeps a directory a later negation re-includes', () => {
    const scope = EMPTY_IGNORE_SCOPE.withRules(root, 'scratch/*\n!scratch/keep/\n')

    expect(scope.ignoresDirectory(join(root, 'scratch', 'keep'))).toBe(false)
    expect(scope.ignoresDirectory(join(root, 'scratch', 'other'))).toBe(true)
  })

  it('follows an ignore-everything rule with whitelisted folders', () => {
    const scope = EMPTY_IGNORE_SCOPE.withRules(root, '/*\n!/src/\n')

    expect(scope.ignoresDirectory(join(root, 'src'))).toBe(false)
    expect(scope.ignoresDirectory(join(root, 'other'))).toBe(true)
  })

  it('scopes a nested rule file to its own subtree', () => {
    const scope = EMPTY_IGNORE_SCOPE.withRules(root, '').withRules(join(root, 'pkg'), 'cache/\n')

    expect(scope.ignoresDirectory(join(root, 'pkg', 'cache'))).toBe(true)
    expect(scope.ignoresDirectory(join(root, 'cache'))).toBe(false)
  })

  it('lets a deeper rule file override a shallower one', () => {
    const scope = EMPTY_IGNORE_SCOPE.withRules(root, 'tmp/\n').withRules(
      join(root, 'pkg'),
      '!tmp/\n'
    )

    expect(scope.ignoresDirectory(join(root, 'pkg', 'tmp'))).toBe(false)
    expect(scope.ignoresDirectory(join(root, 'tmp'))).toBe(true)
  })

  it('leaves the scope it was derived from unchanged', () => {
    const repository = EMPTY_IGNORE_SCOPE.withRules(root, '')
    repository.withRules(join(root, 'pkg'), 'cache/\n')

    expect(repository.ignoresDirectory(join(root, 'pkg', 'cache'))).toBe(false)
  })

  it('reads CRLF rule files with a byte order mark and comments', () => {
    const scope = EMPTY_IGNORE_SCOPE.withRules(root, '\uFEFF.qa/\r\n# scratch\r\n#old/\r\n')

    expect(scope.ignoresDirectory(join(root, '.qa'))).toBe(true)
    expect(scope.ignoresDirectory(join(root, 'old'))).toBe(false)
  })

  it('never ignores a folder outside or at the base of its rules', () => {
    const scope = EMPTY_IGNORE_SCOPE.withRules(join(root, 'repo'), '*\n')

    expect(scope.ignoresDirectory(join(root, 'elsewhere'))).toBe(false)
    expect(scope.ignoresDirectory(join(root, 'repo'))).toBe(false)
  })

  it.runIf(process.platform === 'win32' || process.platform === 'darwin')(
    'matches without regard to case where the file system does',
    () => {
      const scope = EMPTY_IGNORE_SCOPE.withRules(root, '.QA/\n')

      expect(scope.ignoresDirectory(join(root, '.qa'))).toBe(true)
    }
  )
})

describe('reading rule files', () => {
  it("reads a folder's own .gitignore", () => {
    writeFileSync(join(root, '.gitignore'), '.qa/\n')

    expect(readDirectoryIgnoreRules(root)).toBe('.qa/\n')
  })

  it('reads nothing when the folder has no .gitignore', () => {
    expect(readDirectoryIgnoreRules(root)).toBeNull()
  })

  it('reads nothing from an oversized .gitignore', () => {
    writeFileSync(join(root, '.gitignore'), 'x'.repeat(MAX_IGNORE_FILE_BYTES + 1))

    expect(readDirectoryIgnoreRules(root)).toBeNull()
  })

  it('reads nothing outside every grant', () => {
    writeFileSync(join(root, '.gitignore'), '.qa/\n')
    resetGrantedPaths()

    expect(readDirectoryIgnoreRules(root)).toBeNull()
  })

  it("reads a checkout's info/exclude", () => {
    mkdirSync(join(root, '.git', 'info'), { recursive: true })
    writeFileSync(join(root, '.git', 'info', 'exclude'), 'local-notes/\n')

    expect(readRepositoryExcludeRules(root)).toBe('local-notes/\n')
  })

  it('reads info/exclude from a separate git dir named by a .git file', () => {
    const checkout = join(root, 'checkout')
    const gitDir = join(root, 'store', 'checkout.git')
    mkdirSync(checkout)
    mkdirSync(join(gitDir, 'info'), { recursive: true })
    writeFileSync(join(checkout, '.git'), `gitdir: ${gitDir.replace(/\\/g, '/')}\n`)
    writeFileSync(join(gitDir, 'info', 'exclude'), 'scratch/\n')

    expect(readRepositoryExcludeRules(checkout)).toBe('scratch/\n')
  })

  it('reads no exclude rules for a folder that is not a checkout', () => {
    expect(readRepositoryExcludeRules(root)).toBeNull()
  })
})
