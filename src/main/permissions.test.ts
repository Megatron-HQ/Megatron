import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join, resolve } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as permissions from './permissions'
import {
  allowedExistsSync,
  allowedReaddirSync,
  allowedReadFileSync,
  allowedRealpathSync,
  allowedStatSync,
  canonicalGrantPath,
  defaultConfigRoot,
  getGrantedPaths,
  grantPath,
  isPathAllowed,
  isWithinGrant,
  readAllowedDirectory,
  resetGrantedPaths,
  setClaudeConfig,
  visitAllowedUtf8LinesSync,
  revokePath,
  watchAllowedPath
} from './permissions'

beforeEach(() => {
  resetGrantedPaths()
})

describe('permission-bound filesystem watching', () => {
  it('rejects unapproved roots before opening a filesystem watcher', () => {
    expect(() =>
      watchAllowedPath(
        resolve(tmpdir(), 'unapproved-watch'),
        () => undefined,
        () => undefined
      )
    ).toThrow('Path is not approved')
  })

  it('observes nested inventory changes inside an approved root', async () => {
    const root = mkdtempSync(join(tmpdir(), 'megatron-watch-'))
    const skillDirectory = join(root, 'repo', '.claude', 'skills', 'example')
    const skillFile = join(skillDirectory, 'SKILL.md')
    mkdirSync(skillDirectory, { recursive: true })
    writeFileSync(skillFile, '# Watched skill')
    grantPath(root)
    const changes: (string | null)[] = []
    const errors: Error[] = []
    const watcher = watchAllowedPath(
      root,
      (_event, filename) => changes.push(filename),
      (error) => errors.push(error)
    )
    try {
      let revision = 0
      // Allow native startup/coalescing delays instead of relying on one immediate mkdir event.
      // Editing an existing nested file also requires recursive watching to be enabled.
      await vi.waitFor(
        () => {
          writeFileSync(skillFile, `# Watched skill ${++revision}`)
          expect(errors).toEqual([])
          expect(changes.length).toBeGreaterThan(0)
        },
        { timeout: 5_000, interval: 100 }
      )
    } finally {
      watcher.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('does not follow a link to an unapproved watch target', () => {
    const root = mkdtempSync(join(tmpdir(), 'megatron-watch-link-'))
    const target = mkdtempSync(join(tmpdir(), 'megatron-watch-target-'))
    grantPath(root)
    try {
      const link = join(root, 'linked')
      symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir')
      expect(() =>
        watchAllowedPath(
          link,
          () => undefined,
          () => undefined
        )
      ).toThrow('Path is not approved')
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(target, { recursive: true, force: true })
    }
  })
})

describe('bounded status-bearing reads', () => {
  it('distinguishes denied, absent, oversized and readable files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'megatron-read-status-'))
    const file = join(dir, 'data')
    const read = (
      permissions as typeof permissions & {
        readAllowedFile?: (
          path: string,
          limit?: number
        ) => { status: string; contents: Buffer | null }
      }
    ).readAllowedFile
    try {
      writeFileSync(file, 'hello')
      expect(read?.(file)?.status).toBe('unavailable')
      grantPath(dir)
      expect(read?.(join(dir, 'absent'))?.status).toBe('missing')
      expect(read?.(file, 3)?.status).toBe('too_large')
      expect(read?.(file, 5)?.contents?.toString()).toBe('hello')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects an oversized line without emitting truncated content', () => {
    const dir = mkdtempSync(join(tmpdir(), 'megatron-line-limit-'))
    try {
      grantPath(dir)
      const file = join(dir, 'data')
      writeFileSync(file, 'x'.repeat(2000))
      const lines: string[] = []
      const visit = visitAllowedUtf8LinesSync as (
        path: string,
        callback: (line: string) => void,
        maxBytes?: number
      ) => string
      expect(visit(file, (line) => lines.push(line), 1024)).toBe('unavailable')
      expect(lines).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('isPathAllowed', () => {
  it('allows Tier-1 ~/.claude subdirectories', () => {
    expect(isPathAllowed(resolve(homedir(), '.claude/skills'))).toBe(true)
    expect(isPathAllowed(resolve(homedir(), '.claude/plugins/installed_plugins.json'))).toBe(true)
    expect(isPathAllowed(resolve(homedir(), '.claude/projects/some-project/session.jsonl'))).toBe(
      true
    )
  })

  it('rejects paths outside any allowed root', () => {
    expect(isPathAllowed(resolve(homedir(), 'Desktop/some-other-repo'))).toBe(false)
    expect(isPathAllowed('/etc/passwd')).toBe(false)
  })

  it('rejects ~/.claude itself and other sibling files, not just other roots', () => {
    expect(isPathAllowed(resolve(homedir(), '.claude'))).toBe(false)
    expect(isPathAllowed(resolve(homedir(), '.claude/.credentials.json'))).toBe(false)
  })

  it('allows ~/.claude.json so the MCP linter can read user-level server config', () => {
    expect(isPathAllowed(resolve(homedir(), '.claude.json'))).toBe(true)
  })

  it('allows ~/.claude/settings.json so scans can read enabledPlugins/skillOverrides', () => {
    expect(isPathAllowed(resolve(homedir(), '.claude/settings.json'))).toBe(true)
  })

  it('allows ~/.claude/history.jsonl for the Usage view, but not a sibling path', () => {
    expect(isPathAllowed(resolve(homedir(), '.claude/history.jsonl'))).toBe(true)
    expect(isPathAllowed(resolve(homedir(), '.claude/history.jsonlx'))).toBe(false)
  })

  it('rejects traversal that escapes an allowed root', () => {
    expect(isPathAllowed(resolve(homedir(), '.claude/skills/../../etc/passwd'))).toBe(false)
    expect(isPathAllowed(resolve(homedir(), '.claude/skills-evil'))).toBe(false)
  })

  it('allows a granted Tier-2 path and its children only after grantPath', () => {
    const repo = resolve(homedir(), 'Desktop/some-project')
    expect(isPathAllowed(repo)).toBe(false)
    grantPath(repo)
    expect(isPathAllowed(repo)).toBe(true)
    expect(isPathAllowed(resolve(repo, '.claude/skills'))).toBe(true)
    expect(isPathAllowed(resolve(homedir(), 'Desktop/some-project-2'))).toBe(false)
  })

  it('allows a Tier-1 path when only the drive-letter case differs on win32', () => {
    if (process.platform !== 'win32') return
    const skillMd = resolve(homedir(), '.claude/skills/some-skill/SKILL.md')
    const flipped = skillMd.replace(/^[A-Za-z]/, (ch) =>
      ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase()
    )
    expect(flipped).not.toBe(skillMd)
    expect(isPathAllowed(flipped)).toBe(true)
    expect(
      isPathAllowed(
        resolve(homedir(), '.claude.json').replace(/^[A-Za-z]/, (ch) =>
          ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase()
        )
      )
    ).toBe(true)
  })
})

describe('isPathAllowed under a CLAUDE_CONFIG_DIR folder', () => {
  const work = resolve(homedir(), '.claude-work')

  beforeEach(() => {
    setClaudeConfig({
      directory: work,
      claudeJson: join(work, '.claude.json'),
      source: 'environment'
    })
  })

  afterEach(() => {
    setClaudeConfig(defaultConfigRoot(homedir()))
  })

  it('allows the folder’s agents, and nothing beside it with a similar name', () => {
    expect(isPathAllowed(join(work, 'agents', 'deep', 'reviewer.md'))).toBe(true)
    expect(isPathAllowed(join(work, 'agents-old', 'reviewer.md'))).toBe(false)
  })

  it('allows the folder’s skills, plugins, transcripts, and config files', () => {
    expect(isPathAllowed(join(work, 'skills', 'demo', 'SKILL.md'))).toBe(true)
    expect(isPathAllowed(join(work, 'plugins', 'installed_plugins.json'))).toBe(true)
    expect(isPathAllowed(join(work, 'projects', 'p', 'session.jsonl'))).toBe(true)
    expect(isPathAllowed(join(work, 'settings.json'))).toBe(true)
    expect(isPathAllowed(join(work, 'history.jsonl'))).toBe(true)
    expect(isPathAllowed(join(work, '.claude.json'))).toBe(true)
  })

  it('denies the rest of the folder', () => {
    expect(isPathAllowed(work)).toBe(false)
    expect(isPathAllowed(join(work, '.credentials.json'))).toBe(false)
    expect(isPathAllowed(join(work, 'CLAUDE.local.md'))).toBe(false)
  })

  it('allows the user’s instructions, and nothing beside them with a similar name', () => {
    expect(isPathAllowed(join(work, 'CLAUDE.md'))).toBe(true)
    expect(isPathAllowed(join(work, 'rules', 'deep', 'style.md'))).toBe(true)
    expect(isPathAllowed(join(work, 'CLAUDE.md.bak'))).toBe(false)
    expect(isPathAllowed(join(work, 'rules-old', 'style.md'))).toBe(false)
  })

  it('denies ~/.claude and ~/.claude.json, which belong to another profile', () => {
    expect(isPathAllowed(resolve(homedir(), '.claude/skills/demo/SKILL.md'))).toBe(false)
    expect(isPathAllowed(resolve(homedir(), '.claude/settings.json'))).toBe(false)
    expect(isPathAllowed(resolve(homedir(), '.claude.json'))).toBe(false)
  })
})

describe('isWithinGrant', () => {
  const root = resolve('/work/repo')

  it.each([
    [root, true],
    [resolve('/work/repo/src/index.ts'), true],
    [resolve('/work/repo-2'), false],
    [resolve('/work'), false],
    [resolve('/work/repo/../other'), false]
  ])('classifies %s against the grant exactly as isPathAllowed does', (path, expected) => {
    expect(isWithinGrant(path, root)).toBe(expected)
    grantPath(root)
    expect(isPathAllowed(path)).toBe(expected)
  })

  // A whole external drive or volume is a real grant; its root already ends in a separator.
  it('contains every path on a granted filesystem root', () => {
    const driveRoot = resolve('/')
    expect(isWithinGrant(resolve('/projects/api'), driveRoot)).toBe(true)
    grantPath(driveRoot)
    expect(isPathAllowed(resolve('/projects/api'))).toBe(true)
  })

  it('ignores case only on win32', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' })
      expect(isWithinGrant(resolve('/Work/Repo/src'), resolve('/work/repo'))).toBe(true)
      Object.defineProperty(process, 'platform', { value: 'darwin' })
      expect(isWithinGrant(resolve('/Work/Repo/src'), resolve('/work/repo'))).toBe(false)
    } finally {
      Object.defineProperty(process, 'platform', platform)
    }
  })
})

describe('canonicalGrantPath', () => {
  it('resolves a linked folder to its target without granting either', () => {
    const target = mkdtempSync(join(tmpdir(), 'megatron-canonical-target-'))
    const parent = mkdtempSync(join(tmpdir(), 'megatron-canonical-link-'))
    const link = join(parent, 'linked')
    try {
      symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir')
      expect(canonicalGrantPath(link)).toBe(realpathSync(target))
      expect(getGrantedPaths()).toEqual([])
    } finally {
      rmSync(parent, { recursive: true, force: true })
      rmSync(target, { recursive: true, force: true })
    }
  })

  it('keeps a missing folder at its absolute path', () => {
    expect(canonicalGrantPath(resolve('/missing/../missing-grant'))).toBe(resolve('/missing-grant'))
  })
})

describe('getGrantedPaths', () => {
  it('returns an empty array when nothing is granted', () => {
    expect(getGrantedPaths()).toEqual([])
  })

  it('returns a granted path after grantPath', () => {
    const repo = resolve(homedir(), 'Desktop/some-project')
    grantPath(repo)
    expect(getGrantedPaths()).toEqual([repo])
  })

  it('returns the resolved form of a granted path', () => {
    grantPath(resolve(homedir(), 'Desktop/some-project/../some-project'))
    expect(getGrantedPaths()).toEqual([resolve(homedir(), 'Desktop/some-project')])
  })

  it('deduplicates when the same path is granted twice', () => {
    const repo = resolve(homedir(), 'Desktop/some-project')
    grantPath(repo)
    grantPath(repo)
    expect(getGrantedPaths()).toEqual([repo])
  })

  it('does not include the Tier-1 roots', () => {
    const paths = getGrantedPaths()
    expect(paths).not.toContain(resolve(homedir(), '.claude/skills'))
    expect(paths).not.toContain(resolve(homedir(), '.claude/plugins'))
    expect(paths).not.toContain(resolve(homedir(), '.claude/projects'))
  })

  it('empties after resetGrantedPaths', () => {
    grantPath(resolve(homedir(), 'Desktop/some-project'))
    resetGrantedPaths()
    expect(getGrantedPaths()).toEqual([])
  })
})

describe('revokePath', () => {
  it('removes a granted path from granted paths', () => {
    const repo = resolve(homedir(), 'Desktop/some-project')
    grantPath(repo)
    expect(getGrantedPaths()).toEqual([repo])
    expect(isPathAllowed(repo)).toBe(true)

    revokePath(repo)
    expect(getGrantedPaths()).toEqual([])
    expect(isPathAllowed(repo)).toBe(false)
  })

  it('removes the resolved form of a path', () => {
    const repo = resolve(homedir(), 'Desktop/some-project')
    grantPath(repo)
    revokePath(resolve(homedir(), 'Desktop/some-project/../some-project'))
    expect(getGrantedPaths()).toEqual([])
    expect(isPathAllowed(repo)).toBe(false)
  })

  it('no-ops when revoking a path that was not granted', () => {
    const repo1 = resolve(homedir(), 'Desktop/repo-1')
    const repo2 = resolve(homedir(), 'Desktop/repo-2')
    grantPath(repo1)
    expect(() => revokePath(repo2)).not.toThrow()
    expect(getGrantedPaths()).toEqual([repo1])
  })
})

describe('allowedReaddirSync', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'megatron-perm-test-'))
  })

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('returns real entries for an allowed directory', () => {
    grantPath(tmpDir)
    mkdirSync(join(tmpDir, 'child-a'))
    mkdirSync(join(tmpDir, 'child-b'))

    expect(allowedReaddirSync(tmpDir).sort()).toEqual(['child-a', 'child-b'])
  })

  it('returns an empty array for a disallowed directory even when it has real entries on disk', () => {
    mkdirSync(join(tmpDir, 'child-a'))

    expect(allowedReaddirSync(tmpDir)).toEqual([])
  })

  it('returns an empty array without throwing when the directory does not exist', () => {
    grantPath(tmpDir)
    expect(() => allowedReaddirSync(join(tmpDir, 'missing'))).not.toThrow()
    expect(allowedReaddirSync(join(tmpDir, 'missing'))).toEqual([])
  })
})

describe('readAllowedDirectory', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'megatron-perm-test-'))
  })

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('distinguishes empty, missing, and unavailable directories', () => {
    grantPath(tmpDir)

    expect(readAllowedDirectory(tmpDir)).toEqual({ entries: [], status: 'ok' })
    expect(readAllowedDirectory(join(tmpDir, 'missing'))).toEqual({
      entries: [],
      status: 'missing'
    })

    resetGrantedPaths()
    expect(readAllowedDirectory(tmpDir)).toEqual({ entries: [], status: 'unavailable' })
  })

  it('reports a former directory replaced by an ordinary file as missing', () => {
    grantPath(tmpDir)
    const directory = join(tmpDir, 'removed-project')
    mkdirSync(directory)
    rmSync(directory, { recursive: true })
    writeFileSync(directory, 'replacement file')

    expect(readAllowedDirectory(directory)).toEqual({ entries: [], status: 'missing' })
    expect(readAllowedDirectory(join(directory, '.claude'))).toEqual({
      entries: [],
      status: 'missing'
    })
  })
})

describe('directory entry types', () => {
  it('identifies directories and links without treating ordinary files as traversal targets', () => {
    const directory = mkdtempSync(join(tmpdir(), 'megatron-directory-types-'))
    try {
      grantPath(directory)
      mkdirSync(join(directory, 'repo'))
      writeFileSync(join(directory, 'ordinary-file'), 'not a directory')
      symlinkSync(
        join(directory, 'repo'),
        join(directory, 'linked-repo'),
        process.platform === 'win32' ? 'junction' : 'dir'
      )
      const read = permissions.readAllowedDirectoryEntries
      expect(read(directory)).toEqual({
        status: 'ok',
        canonical: realpathSync(directory),
        entries: [
          { name: 'linked-repo', type: 'symlink' },
          { name: 'ordinary-file', type: 'file' },
          { name: 'repo', type: 'directory' }
        ]
      })
      expect(read(directory, 1)).toMatchObject({ status: 'unavailable' })
      expect(read(directory, 1).entries).toHaveLength(1)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('requires approval of a linked directory target as well as its discovered path', () => {
    const directory = mkdtempSync(join(tmpdir(), 'megatron-directory-link-'))
    try {
      const approved = join(directory, 'approved')
      const outside = join(directory, 'outside')
      mkdirSync(approved)
      mkdirSync(outside)
      const linked = join(approved, 'linked')
      symlinkSync(outside, linked, process.platform === 'win32' ? 'junction' : 'dir')
      grantPath(approved)
      expect(permissions.readAllowedDirectoryEntries(linked)).toEqual({
        status: 'unavailable',
        entries: [],
        unapprovedTarget: realpathSync(outside)
      })
      grantPath(outside)
      expect(permissions.readAllowedDirectoryEntries(linked)).toEqual({
        status: 'ok',
        entries: [],
        canonical: realpathSync(outside)
      })
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})

describe('allowedExistsSync', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'megatron-perm-test-'))
  })

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('returns true for an allowed path that exists', () => {
    grantPath(tmpDir)
    const filePath = join(tmpDir, 'file.txt')
    writeFileSync(filePath, 'content')

    expect(allowedExistsSync(filePath)).toBe(true)
  })

  it('returns false for a disallowed path even when it exists on disk', () => {
    const filePath = join(tmpDir, 'file.txt')
    writeFileSync(filePath, 'content')

    expect(allowedExistsSync(filePath)).toBe(false)
  })

  it('returns false for an allowed path that does not exist', () => {
    grantPath(tmpDir)
    expect(allowedExistsSync(join(tmpDir, 'missing.txt'))).toBe(false)
  })
})

describe('allowedStatSync', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'megatron-perm-test-'))
  })

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('returns stats for an allowed path that exists', () => {
    grantPath(tmpDir)
    const filePath = join(tmpDir, 'file.txt')
    writeFileSync(filePath, 'content')

    expect(allowedStatSync(filePath)?.isFile()).toBe(true)
  })

  it('returns null for a disallowed path even when it exists on disk', () => {
    const filePath = join(tmpDir, 'file.txt')
    writeFileSync(filePath, 'content')

    expect(allowedStatSync(filePath)).toBeNull()
  })

  it('returns null for an allowed path that does not exist', () => {
    grantPath(tmpDir)
    expect(allowedStatSync(join(tmpDir, 'missing.txt'))).toBeNull()
  })
})

describe('allowedRealpathSync', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'megatron-perm-test-'))
  })

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('returns the same canonical path for an allowed directory and its symlink', () => {
    grantPath(tmpDir)
    const target = join(tmpDir, 'target')
    mkdirSync(target)
    const link = join(tmpDir, 'link')
    symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir')

    expect(allowedRealpathSync(link)).toBe(allowedRealpathSync(target))
  })
})

describe('allowedReadFileSync', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'megatron-perm-test-'))
  })

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('returns file contents as a Buffer for an allowed path', () => {
    grantPath(tmpDir)
    const filePath = join(tmpDir, 'file.txt')
    writeFileSync(filePath, 'content')

    expect(allowedReadFileSync(filePath)?.toString('utf8')).toBe('content')
  })

  it('returns null for a disallowed path even when it exists on disk', () => {
    const filePath = join(tmpDir, 'file.txt')
    writeFileSync(filePath, 'content')

    expect(allowedReadFileSync(filePath)).toBeNull()
  })

  it('returns null for an allowed path that does not exist', () => {
    grantPath(tmpDir)
    expect(allowedReadFileSync(join(tmpDir, 'missing.txt'))).toBeNull()
  })
})

describe('visitAllowedUtf8LinesSync', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'megatron-perm-test-'))
  })

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('streams UTF-8 lines across chunk boundaries and preserves a final unterminated line', () => {
    grantPath(tmpDir)
    const filePath = join(tmpDir, 'large.jsonl')
    const firstLine = `${'a'.repeat(65_535)}é`
    writeFileSync(filePath, `${firstLine}\r\nsecond\nlast`)
    const lines: string[] = []

    const status = visitAllowedUtf8LinesSync(filePath, (line) => lines.push(line))

    expect(status).toBe('ok')
    expect(lines).toEqual([firstLine, 'second', 'last'])
  })

  it('does not visit a disallowed file', () => {
    const filePath = join(tmpDir, 'file.txt')
    writeFileSync(filePath, 'secret')
    const lines: string[] = []

    expect(visitAllowedUtf8LinesSync(filePath, (line) => lines.push(line))).toBe('unavailable')
    expect(lines).toEqual([])
  })

  it('reports a missing allowed file without throwing', () => {
    grantPath(tmpDir)
    expect(visitAllowedUtf8LinesSync(join(tmpDir, 'missing.txt'), () => undefined)).toBe('missing')
  })

  it('reports a transcript under a replaced parent directory as missing', () => {
    grantPath(tmpDir)
    const directory = join(tmpDir, 'removed-transcripts')
    mkdirSync(directory)
    rmSync(directory, { recursive: true })
    writeFileSync(directory, 'replacement file')
    const lines: string[] = []

    expect(
      visitAllowedUtf8LinesSync(join(directory, 'session.jsonl'), (line) => lines.push(line))
    ).toBe('missing')
    expect(lines).toEqual([])
  })
})

describe('executableStatusSync', () => {
  let directory: string
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'megatron-executable-'))
  })
  afterEach(() => rmSync(directory, { recursive: true, force: true }))

  it('finds an executable file', () => {
    const file = join(directory, 'server')
    writeFileSync(file, '', { mode: 0o755 })
    expect(permissions.executableStatusSync(file)).toBe('present')
  })

  it('calls a missing file or a folder absent', () => {
    mkdirSync(join(directory, 'folder'))
    expect(permissions.executableStatusSync(join(directory, 'missing'))).toBe('absent')
    expect(permissions.executableStatusSync(join(directory, 'folder'))).toBe('absent')
  })

  it.skipIf(process.platform === 'win32')('calls a file without an execute bit absent', () => {
    const file = join(directory, 'script')
    writeFileSync(file, '', { mode: 0o644 })
    expect(permissions.executableStatusSync(file)).toBe('absent')
  })

  it('never looks up a relative path or a network share', () => {
    expect(permissions.executableStatusSync('bin/server')).toBe('unknown')
    expect(permissions.executableStatusSync('\\\\server\\share\\tool.exe')).toBe('unknown')
    expect(permissions.executableStatusSync('//server/share/tool')).toBe('unknown')
  })
})
