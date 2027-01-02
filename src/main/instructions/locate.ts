import { basename, dirname, isAbsolute, join, parse, resolve } from 'path'
import type { InstructionKind, InstructionScope } from '../../shared/instructions'
import { isWithinProjectPath, normalizeProjectPath } from '../../shared/project-path'
import { readCheckoutGitdir, readCommonDir } from '../ingest/git-repos'
import {
  allowedRealpathSync,
  allowedStatSync,
  claudeConfig,
  isPathAllowed,
  readAllowedDirectoryEntries
} from '../permissions'

// Which files Claude Code looks for, in its order: docs/instructions.md, What loads at the start.

const RULE_WALK_LIMITS = { maxDepth: 32, maxFiles: 1_000, maxFolders: 1_000 }

export interface InstructionCandidate {
  path: string
  scope: InstructionScope
  kind: InstructionKind
  // A rule reached through a link out of the folder its `.claude` is in.
  isLinkedOut: boolean
  // In the main checkout around the worktree being inspected.
  isMainCheckout: boolean
}

export interface InstructionCandidates {
  files: InstructionCandidate[]
  // In folders below the project.
  nested: { folder: string; files: InstructionCandidate[] }[]
  agentsFiles: InstructionCandidate[]
  unreadAbove: string | null
  hasUnreadRules: boolean
}

const isSamePath = (a: string, b: string): boolean =>
  normalizeProjectPath(a) === normalizeProjectPath(b)

const realPathOf = (path: string): string => allowedRealpathSync(path) ?? path

function ruleFilesIn(root: string): { files: string[]; isComplete: boolean } {
  const files: string[] = []
  const seenFolders = new Set<string>()
  let isComplete = true
  const visit = (folder: string, depth: number): void => {
    if (depth > RULE_WALK_LIMITS.maxDepth || seenFolders.size >= RULE_WALK_LIMITS.maxFolders) {
      isComplete = false
      return
    }
    const listing = readAllowedDirectoryEntries(folder)
    if (listing.status === 'missing') return
    if (listing.status !== 'ok') {
      isComplete = false
      return
    }
    const canonical = listing.canonical ?? folder
    if (seenFolders.has(canonical)) return
    seenFolders.add(canonical)
    for (const { name, type } of listing.entries) {
      const path = join(folder, name)
      const isNamedLikeRule = name.endsWith('.md')
      const isFolder =
        type === 'directory' ||
        (type === 'symlink' && (allowedStatSync(path)?.isDirectory() ?? !isNamedLikeRule))
      if (isFolder) visit(path, depth + 1)
      else if (isNamedLikeRule && type !== 'other') {
        if (files.length < RULE_WALK_LIMITS.maxFiles) files.push(path)
        else isComplete = false
      }
    }
  }
  visit(root, 0)
  return { files, isComplete }
}

// The main checkout around a worktree that lies inside it, where Claude Code makes its own.
function mainCheckoutAround(projectPath: string): { main: string; worktree: string } | null {
  for (let folder = projectPath; isPathAllowed(folder); folder = dirname(folder)) {
    const git = allowedStatSync(join(folder, '.git'))
    if (git !== null) {
      const gitdir = git.isFile() ? readCheckoutGitdir(folder) : null
      const commonDir = gitdir === null ? null : readCommonDir(gitdir)
      if (commonDir === null || basename(commonDir) !== '.git') return null
      const main = dirname(commonDir)
      return isWithinProjectPath(realPathOf(folder), main) ? { main, worktree: folder } : null
    }
    if (dirname(folder) === folder) return null
  }
  return null
}

// From the top down to the project, without the file system's root, which Claude Code skips.
function foldersDownTo(projectPath: string): { folders: string[]; unreadAbove: string | null } {
  const folders: string[] = []
  const { root } = parse(projectPath)
  for (let folder = projectPath; folder !== root; folder = dirname(folder)) {
    if (!isPathAllowed(folder)) return { folders, unreadAbove: folder }
    folders.unshift(folder)
  }
  return { folders, unreadAbove: null }
}

export function locateInstructions(
  projectPath: string | null,
  home: string,
  foldersBelow: readonly string[]
): InstructionCandidates {
  const config = claudeConfig()
  const located: InstructionCandidates = {
    files: [],
    nested: [],
    agentsFiles: [],
    unreadAbove: null,
    hasUnreadRules: false
  }
  const rulesIn = (
    dir: string,
    scope: InstructionScope,
    isMainCheckout = false
  ): InstructionCandidate[] => {
    const { files, isComplete } = ruleFilesIn(dir)
    if (!isComplete) located.hasUnreadRules = true
    const owner = realPathOf(dirname(dirname(dir)))
    return files.map((path) => ({
      path,
      scope,
      kind: 'rule',
      isLinkedOut: scope !== 'user' && !isWithinProjectPath(realPathOf(path), owner),
      isMainCheckout
    }))
  }
  const claudeFile = (
    path: string,
    scope: InstructionScope,
    isMainCheckout = false
  ): InstructionCandidate => ({
    path,
    scope,
    kind: 'claude-md',
    isLinkedOut: false,
    isMainCheckout
  })

  // The user's own folder is never read as a project's, whichever config folder is in use.
  const placesIn = (folder: string): string[] => {
    const claudeFolder = join(folder, '.claude')
    const isUserFolder = [config.directory, join(home, '.claude')].some((userFolder) =>
      isSamePath(claudeFolder, userFolder)
    )
    return isUserFolder ? [folder] : [folder, claudeFolder]
  }
  const filesOf = (folder: string, isMainCheckout = false): InstructionCandidate[] => {
    const places = placesIn(folder)
    return [
      ...places.map((place) => claudeFile(join(place, 'CLAUDE.md'), 'project', isMainCheckout)),
      ...places
        .slice(1)
        .flatMap((place) => rulesIn(join(place, 'rules'), 'project', isMainCheckout)),
      claudeFile(join(folder, 'CLAUDE.local.md'), 'local')
    ]
  }

  located.files.push(claudeFile(config.instructions, 'user'))
  located.files.push(...rulesIn(config.rules, 'user'))
  if (projectPath === null) return located

  const project = resolve(projectPath)
  const { folders, unreadAbove } = foldersDownTo(project)
  located.unreadAbove = unreadAbove
  const checkouts = mainCheckoutAround(project)
  for (const folder of folders) {
    const isMainCheckout =
      checkouts !== null &&
      isWithinProjectPath(realPathOf(folder), checkouts.main) &&
      !isWithinProjectPath(folder, checkouts.worktree)
    located.files.push(...filesOf(folder, isMainCheckout))
    for (const place of placesIn(folder))
      located.agentsFiles.push({
        ...claudeFile(join(place, 'AGENTS.md'), 'project'),
        kind: 'agents-md'
      })
  }
  located.nested = foldersBelow.map((folder) => ({ folder, files: filesOf(folder) }))
  return located
}

export function resolveImport(written: string, importer: string, home: string): string {
  if (written.startsWith('~/')) return join(home, written.slice(2))
  return isAbsolute(written) ? resolve(written) : resolve(dirname(importer), written)
}
