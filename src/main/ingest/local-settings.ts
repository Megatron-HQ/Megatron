import { homedir } from 'os'
import { basename, dirname, join } from 'path'
import { normalizeProjectPath } from '../../shared/project-path'
import { allowedStatSync, isPathAllowed } from '../permissions'
import { readCheckoutGitdir, readCommonDir } from './git-repos'

export interface LocalSettings {
  // Every settings.local.json Claude Code reads for the project, lowest precedence first.
  paths: string[]
  // The repository root holding one more, when that folder isn't granted.
  ungrantedRoot: string | null
}

interface Host {
  platform?: NodeJS.Platform
  home?: string
  userId?: number
}

const localSettingsIn = (folder: string): string => join(folder, '.claude', 'settings.local.json')

const isSameFolder = (a: string, b: string): boolean =>
  normalizeProjectPath(a) === normalizeProjectPath(b)

// The folder Claude Code calls the repository root: the checkout holding `folder`, or for a linked
// worktree its main checkout. A folder above the grant can't be seen, so it isn't found.
export function repositoryRootOf(folder: string): string | null {
  const git = allowedStatSync(join(folder, '.git'))
  if (git === null) {
    const parent = dirname(folder)
    return parent === folder ? null : repositoryRootOf(parent)
  }
  const gitdir = git.isFile() ? readCheckoutGitdir(folder) : null
  const commonDir = gitdir === null ? null : readCommonDir(gitdir)
  // Submodules have no common dir. A worktree of a bare or separate git dir has no main checkout
  // that its path can name.
  return commonDir !== null && basename(commonDir) === '.git' ? dirname(commonDir) : folder
}

function isOwnedBy(userId: number | undefined, root: string): boolean {
  if (userId === undefined) return true
  return [root, join(root, '.git'), join(root, '.claude')].every((path) => {
    const stats = allowedStatSync(path)
    return stats === null || stats.uid === userId
  })
}

// Claude Code 2.1.211 moved the file from the folder a session starts in to the repository root,
// except on Windows and where the root is the home folder or someone else's. It still reads a file
// left in the starting folder, below the root's (docs/data-model.md).
export function locateLocalSettings(
  projectRoot: string,
  { platform = process.platform, home = homedir(), userId = process.getuid?.() }: Host = {}
): LocalSettings {
  const own = localSettingsIn(projectRoot)
  const root = platform === 'win32' ? null : repositoryRootOf(projectRoot)
  if (
    root === null ||
    isSameFolder(root, projectRoot) ||
    isSameFolder(root, home) ||
    !isOwnedBy(userId, root)
  )
    return { paths: [own], ungrantedRoot: null }
  return isPathAllowed(root)
    ? { paths: [own, localSettingsIn(root)], ungrantedRoot: null }
    : { paths: [own], ungrantedRoot: root }
}
