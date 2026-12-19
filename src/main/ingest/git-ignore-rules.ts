import ignore, { type Ignore } from 'ignore'
import { isAbsolute, join, relative, sep } from 'path'
import { allowedStatSync, readAllowedFile } from '../permissions'
import { gitBoolean, parseGitConfig, parseGitdir, resolveGitPath } from './git-config'

// Git's own rule files are never run through `git`: a cloned repository's config (core.fsmonitor,
// hooks) can execute code, so they are read as plain text through the permission boundary.
export const MAX_IGNORE_FILE_BYTES = 256 * 1024
const MAX_GIT_METADATA_BYTES = 64 * 1024
// What Git assumes of a checkout whose config can't be read: `git init` sets core.ignorecase on
// the case-insensitive file systems Windows and macOS default to.
const PLATFORM_IGNORES_CASE = process.platform === 'win32' || process.platform === 'darwin'

export interface IgnoreScope {
  // Whether the rules in scope ignore `directoryPath` as a directory.
  ignoresDirectory(directoryPath: string): boolean
  // A new scope for the contents of `directoryPath`, its rule text added; this one is unchanged.
  withRules(directoryPath: string, ruleText: string): IgnoreScope
}

interface RuleLevel {
  base: string
  matcher: Ignore
}

function relativeDirectory(base: string, directoryPath: string): string | null {
  const path = relative(base, directoryPath)
  if (path === '' || isAbsolute(path) || path === '..' || path.startsWith(`..${sep}`)) return null
  return `${path.split(sep).join('/')}/`
}

// Deepest level first: Git lets a deeper .gitignore override a shallower one, and the first level
// whose patterns match a path, as ignored or re-included, decides it.
function scopeOf(levels: readonly RuleLevel[], ignoreCase: boolean): IgnoreScope {
  return {
    ignoresDirectory(directoryPath) {
      for (const { base, matcher } of levels) {
        const path = relativeDirectory(base, directoryPath)
        if (path === null) continue
        const { ignored, unignored } = matcher.test(path)
        if (ignored) return true
        if (unignored) return false
      }
      return false
    },
    withRules(directoryPath, ruleText) {
      const matcher = ignore({ ignorecase: ignoreCase }).add(ruleText)
      return scopeOf([{ base: directoryPath, matcher }, ...levels], ignoreCase)
    }
  }
}

export function emptyIgnoreScope(ignoreCase: boolean): IgnoreScope {
  return scopeOf([], ignoreCase)
}

export const EMPTY_IGNORE_SCOPE: IgnoreScope = emptyIgnoreScope(PLATFORM_IGNORES_CASE)

function readText(path: string, maxBytes: number): string | null {
  const read = readAllowedFile(path, maxBytes)
  return read.status === 'ok' && read.contents !== null ? read.contents.toString('utf8') : null
}

// An unreadable or oversized rule file counts as no rules: hiding a real project by mistake costs
// more than listing a duplicate one.
export function readDirectoryIgnoreRules(directoryPath: string): string | null {
  return readText(join(directoryPath, '.gitignore'), MAX_IGNORE_FILE_BYTES)
}

function gitDirOf(checkout: string): string | null {
  const dotGit = join(checkout, '.git')
  const stats = allowedStatSync(dotGit)
  if (stats === null) return null
  if (stats.isDirectory()) return dotGit
  const text = readText(dotGit, MAX_GIT_METADATA_BYTES)
  return text?.startsWith('gitdir:') ? parseGitdir(text, checkout) : null
}

// A linked worktree's git dir names the repository's shared one in `commondir`; config and
// info/exclude live there.
function commonDirOf(checkout: string): string | null {
  const gitDir = gitDirOf(checkout)
  if (gitDir === null) return null
  const pointer = readText(join(gitDir, 'commondir'), MAX_GIT_METADATA_BYTES)?.trim()
  return pointer ? (resolveGitPath(pointer, gitDir, process.platform) ?? gitDir) : gitDir
}

export function readRepositoryExcludeRules(checkout: string): string | null {
  const commonDir = commonDirOf(checkout)
  return commonDir === null
    ? null
    : readText(join(commonDir, 'info', 'exclude'), MAX_IGNORE_FILE_BYTES)
}

// Git's own answer for this checkout: core.ignorecase, false when unset.
export function readRepositoryIgnoreCase(checkout: string): boolean {
  const commonDir = commonDirOf(checkout)
  const config =
    commonDir === null ? null : readText(join(commonDir, 'config'), MAX_IGNORE_FILE_BYTES)
  return config === null
    ? PLATFORM_IGNORES_CASE
    : gitBoolean(parseGitConfig(config).get('core.ignorecase'))
}
