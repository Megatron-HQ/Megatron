import type Database from 'better-sqlite3'
import { dirname, join } from 'path'
import { isHiddenProject, normalizeProjectPath } from '../../shared/project-path'
import type { ScanIssue, ScanTaskResult } from '../../shared/ipc'
import { assertConfigRootAvailable } from '../config-root'
import { deleteAgentFiles, listAgentFiles, writeAgents, type AgentFile } from '../db/agents'
import {
  allowedRealpathSync,
  allowedStatSync,
  claudeConfig,
  isPathAllowed,
  isWithinGrant,
  readAllowedDirectory,
  readAllowedDirectoryEntries,
  readAllowedFile
} from '../permissions'
import { parseAgentFile } from './agent-parser'
import type { AgentRoot, ProjectDiscovery } from './project-discovery'
import { scanIssueForRead } from './read-status'

// Far past any real folder: a stop for a link or a generated tree gone wrong.
export const AGENT_WALK_LIMITS = { maxDepth: 32, maxFiles: 2_000 }

export interface AgentScanInput {
  // Null when this Scan couldn't look for projects.
  discovery: ProjectDiscovery | null
  hiddenProjects: readonly string[]
  limits?: typeof AGENT_WALK_LIMITS
}

interface AgentWalk {
  files: string[]
  // What couldn't be read this time, so rows found there before are kept.
  unread: string[]
  issues: ScanIssue[]
}

// Every .md file in a folder and its subfolders. Claude Code follows links and dot folders too, but
// not an .MD extension.
function walkAgentFolder(root: string, limits: typeof AGENT_WALK_LIMITS): AgentWalk {
  const walk: AgentWalk = { files: [], unread: [], issues: [] }
  const seen = new Set<string>()
  const isNew = (path: string): boolean => {
    const canonical = allowedRealpathSync(path)
    if (canonical === null || seen.has(canonical)) return false
    seen.add(canonical)
    return true
  }
  const stopAtLimit = (): void => {
    if (walk.issues.some((issue) => issue.code === 'scan_limit')) return
    walk.unread.push(root)
    walk.issues.push({ code: 'scan_limit', path: root })
  }
  const visit = (folder: string, depth: number): void => {
    const listing = readAllowedDirectoryEntries(folder)
    if (listing.status === 'missing') return
    if (listing.status !== 'ok') {
      walk.unread.push(folder)
      const issue = scanIssueForRead(folder, listing)
      if (issue) walk.issues.push(issue)
      return
    }
    if (!isNew(folder)) return
    for (const { name, type } of listing.entries) {
      const path = join(folder, name)
      const isFolder =
        type === 'directory' || (type === 'symlink' && isLinkToFolder(path, name.endsWith('.md')))
      if (isFolder) {
        if (depth >= limits.maxDepth) stopAtLimit()
        else visit(path, depth + 1)
      } else if (name.endsWith('.md') && type !== 'other' && !isRepeatedLink(path, type)) {
        if (walk.files.length >= limits.maxFiles) return stopAtLimit()
        walk.files.push(path)
      }
    }
  }
  const isRepeatedLink = (path: string, type: string): boolean =>
    type === 'symlink' && allowedRealpathSync(path) !== null && !isNew(path)
  visit(root, 0)
  return walk
}

// A link that can't be resolved is read as what its name says it is, so the read reports why.
function isLinkToFolder(path: string, isNamedLikeAgent: boolean): boolean {
  return allowedStatSync(path)?.isDirectory() ?? !isNamedLikeAgent
}

// Claude Code started in the home folder finds the user's own agents there, not project ones.
function isUserFolder(root: AgentRoot): boolean {
  const { agents } = claudeConfig()
  return (
    normalizeProjectPath(root.dir) === normalizeProjectPath(agents) ||
    (allowedRealpathSync(root.dir) ?? root.dir) === allowedRealpathSync(agents)
  )
}

// Whether a project agent this Scan didn't meet may still be there: discovery stopped early, and
// nothing says its folder is gone or left out on purpose.
function mayStillExist(
  path: string,
  discovery: ProjectDiscovery | null,
  hiddenProjects: readonly string[]
): boolean {
  if (discovery !== null && !discovery.incomplete) return false
  const leftOut = [
    ...hiddenProjects,
    ...(discovery === null ? [] : [...discovery.ignoredFolders, ...discovery.skippedWorktrees])
  ]
  return (
    isPathAllowed(path) &&
    !isHiddenProject(path, leftOut) &&
    readAllowedDirectory(dirname(path)).status !== 'missing'
  )
}

export function scanAgents(
  db: Database.Database,
  { discovery, hiddenProjects, limits = AGENT_WALK_LIMITS }: AgentScanInput
): ScanTaskResult {
  assertConfigRootAvailable()
  const roots = [
    { scope: 'user' as const, dir: claudeConfig().agents, projectRoot: null },
    ...(discovery?.agentRoots ?? [])
      .filter((root) => !isUserFolder(root))
      .map((root) => ({ scope: 'project' as const, ...root }))
  ]
  const found: Parameters<typeof writeAgents>[1] = []
  const unread: string[] = []
  const issues: ScanIssue[] = []
  for (const root of roots) {
    const walk = walkAgentFolder(root.dir, limits)
    unread.push(...walk.unread)
    issues.push(...walk.issues)
    for (const path of walk.files) {
      const read = readAllowedFile(path)
      if (read.status !== 'ok' || read.contents === null) {
        const issue = scanIssueForRead(path, read)
        if (issue) issues.push(issue)
        // A refused link stays refused until the user allows it, so its old row goes.
        if (issue && issue.code !== 'link_unapproved') unread.push(path)
        continue
      }
      const definition = parseAgentFile(read.contents.toString('utf8'))
      if (definition === null) continue
      found.push({
        place: {
          scope: root.scope,
          source_path: path,
          project_path: root.projectRoot,
          install_path: null
        },
        definition
      })
    }
  }

  const readFolders = roots.map((root) => root.dir)
  const isKept = ({ scope, source_path: path }: AgentFile): boolean => {
    if (unread.some((place) => isWithinGrant(path, place))) return true
    if (scope === 'user' || readFolders.some((folder) => isWithinGrant(path, folder))) return false
    return mayStillExist(path, discovery, hiddenProjects)
  }
  const foundKeys = new Set(found.map(({ place }) => `${place.scope}\0${place.source_path}`))
  const stale = listAgentFiles(db).filter(
    (row) => !foundKeys.has(`${row.scope}\0${row.source_path}`) && !isKept(row)
  )
  assertConfigRootAvailable()
  db.transaction(() => {
    deleteAgentFiles(db, stale)
    writeAgents(db, found)
  })()
  const isPartial = issues.length > 0 || discovery === null || discovery.incomplete
  return {
    status: isPartial ? 'partial' : 'complete',
    ...(issues.length > 0 ? { issues } : {})
  }
}
