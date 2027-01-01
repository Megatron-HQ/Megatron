import type Database from 'better-sqlite3'
import { dirname, join } from 'path'
import { isHiddenProject, normalizeProjectPath } from '../../shared/project-path'
import type { ScanIssue, ScanTaskResult } from '../../shared/ipc'
import { assertConfigRootAvailable } from '../config-root'
import { isGrantOffline } from '../folder-existence'
import { deleteAgentFiles, listAgentFiles, writeAgents, type AgentFile } from '../db/agents'
import {
  allowedRealpathSync,
  allowedStatSync,
  claudeConfig,
  getGrantedPaths,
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
export const AGENT_WALK_LIMITS = { maxDepth: 32, maxFiles: 2_000, maxFolders: 2_000 }

export interface AgentScanInput {
  // Null when this Scan couldn't look for projects.
  discovery: ProjectDiscovery | null
  hiddenProjects: readonly string[]
  limits?: typeof AGENT_WALK_LIMITS
  onStep?: () => void
}

interface AgentWalk {
  files: string[]
  // What couldn't be read this time, so rows found there before are kept.
  unread: string[]
  issues: ScanIssue[]
}

// Every .md file in a folder and its subfolders. Claude Code follows links and dot folders too, but
// not an .MD extension.
function walkAgentFolder(
  root: string,
  limits: typeof AGENT_WALK_LIMITS,
  onStep: () => void
): AgentWalk {
  const walk: AgentWalk = { files: [], unread: [], issues: [] }
  const seenFolders = new Set<string>()
  // Followed last, so that a folder is entered under its own path if it has one here.
  const folderLinks: { path: string; depth: number }[] = []
  let stopped = false
  // By real path: a file that a link leads to as well is one agent, listed where it really is.
  const files = new Map<string, { path: string; isLink: boolean }>()
  const stopAtLimit = (): void => {
    stopped = true
    walk.unread.push(root)
    walk.issues.push({ code: 'scan_limit', path: root })
  }
  const addFile = (path: string, isLink: boolean): void => {
    const canonical = allowedRealpathSync(path) ?? path
    const known = files.get(canonical)
    if (known === undefined && files.size >= limits.maxFiles) stopAtLimit()
    else if (known === undefined || (known.isLink && !isLink))
      files.set(canonical, { path, isLink })
  }
  const visit = (folder: string, depth: number): void => {
    if (stopped) return
    if (depth > limits.maxDepth || seenFolders.size >= limits.maxFolders) return stopAtLimit()
    onStep()
    const listing = readAllowedDirectoryEntries(folder)
    if (listing.status === 'missing') return
    if (listing.unapprovedTarget !== undefined) {
      walk.issues.push({ code: 'link_unapproved', path: folder, target: listing.unapprovedTarget })
      return
    }
    if (listing.status !== 'ok') {
      walk.unread.push(folder)
      const issue = scanIssueForRead(folder, listing)
      if (issue) walk.issues.push(issue)
      return
    }
    const canonical = listing.canonical ?? folder
    if (seenFolders.has(canonical)) return
    seenFolders.add(canonical)
    for (const { name, type } of listing.entries) {
      if (stopped) return
      const path = join(folder, name)
      const isLink = type === 'symlink'
      const isAgentFile = name.endsWith('.md')
      if (type === 'directory') visit(path, depth + 1)
      else if (isLink && isLinkToFolder(path, isAgentFile))
        folderLinks.push({ path, depth: depth + 1 })
      else if (isAgentFile && type !== 'other') addFile(path, isLink)
    }
  }
  visit(root, 0)
  for (let link = folderLinks.shift(); link && !stopped; link = folderLinks.shift())
    visit(link.path, link.depth)
  walk.files = [...files.values()].map(({ path }) => path)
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

// Whether a project agent this Scan didn't meet may still be there: its drive is offline, or
// discovery stopped early and nothing says its folder is gone or left out on purpose.
function mayStillExist(
  path: string,
  discovery: ProjectDiscovery | null,
  hiddenProjects: readonly string[],
  offlineGrant: string | undefined
): boolean {
  const leftOut = [
    ...hiddenProjects,
    ...(discovery === null ? [] : [...discovery.ignoredFolders, ...discovery.skippedWorktrees])
  ]
  if (!isPathAllowed(path) || isHiddenProject(path, leftOut)) return false
  if (offlineGrant !== undefined) return true
  if (discovery !== null && !discovery.incomplete) return false
  return readAllowedDirectory(dirname(path)).status !== 'missing'
}

export function scanAgents(
  db: Database.Database,
  {
    discovery,
    hiddenProjects,
    limits = AGENT_WALK_LIMITS,
    onStep = () => undefined
  }: AgentScanInput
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
    const walk = walkAgentFolder(root.dir, limits, onStep)
    unread.push(...walk.unread)
    issues.push(...walk.issues)
    for (const path of walk.files) {
      onStep()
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
  const offlineGrants = getGrantedPaths().filter(
    (grant) => readAllowedDirectory(grant).status !== 'ok' && isGrantOffline(grant)
  )
  const isKept = ({ scope, source_path: path }: AgentFile): boolean => {
    if (unread.some((place) => isWithinGrant(path, place))) return true
    if (scope === 'user' || readFolders.some((folder) => isWithinGrant(path, folder))) return false
    const offlineGrant = offlineGrants.find((grant) => isWithinGrant(path, grant))
    if (!mayStillExist(path, discovery, hiddenProjects, offlineGrant)) return false
    // Named once, and only when agents are kept because of it.
    if (offlineGrant !== undefined && !issues.some((issue) => issue.path === offlineGrant))
      issues.push({ code: 'source_unavailable', path: offlineGrant })
    return true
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
    ...(issues.length > 0 ? { issues } : {}),
    ...(discovery?.incomplete ? { unreadFolders: discovery.unreadFolders } : {})
  }
}
