import ignore, { type Ignore } from 'ignore'
import { isAbsolute, join, relative, sep } from 'path'
import { allowedStatSync, readAllowedFile } from '../permissions'
import { parseGitdir } from './git-config'

// Git's own rule files are never run through `git`: a cloned repository's config (core.fsmonitor,
// hooks) can execute code, so they are read as plain text through the permission boundary.
export const MAX_IGNORE_FILE_BYTES = 256 * 1024
const MAX_GITFILE_BYTES = 64 * 1024
const IGNORES_CASE = process.platform === 'win32' || process.platform === 'darwin'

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
function scopeOf(levels: readonly RuleLevel[]): IgnoreScope {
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
      const matcher = ignore({ ignorecase: IGNORES_CASE }).add(ruleText)
      return scopeOf([{ base: directoryPath, matcher }, ...levels])
    }
  }
}

export const EMPTY_IGNORE_SCOPE: IgnoreScope = scopeOf([])

// An unreadable or oversized rule file counts as no rules: hiding a real project by mistake costs
// more than listing a duplicate one.
function readRuleFile(path: string): string | null {
  const read = readAllowedFile(path, MAX_IGNORE_FILE_BYTES)
  return read.status === 'ok' && read.contents !== null ? read.contents.toString('utf8') : null
}

export function readDirectoryIgnoreRules(directoryPath: string): string | null {
  return readRuleFile(join(directoryPath, '.gitignore'))
}

function gitDirOf(checkout: string): string | null {
  const dotGit = join(checkout, '.git')
  const stats = allowedStatSync(dotGit)
  if (stats === null) return null
  if (stats.isDirectory()) return dotGit
  const read = readAllowedFile(dotGit, MAX_GITFILE_BYTES)
  if (read.status !== 'ok' || read.contents === null) return null
  const text = read.contents.toString('utf8')
  return text.startsWith('gitdir:') ? parseGitdir(text, checkout) : null
}

export function readRepositoryExcludeRules(checkout: string): string | null {
  const gitDir = gitDirOf(checkout)
  return gitDir === null ? null : readRuleFile(join(gitDir, 'info', 'exclude'))
}
