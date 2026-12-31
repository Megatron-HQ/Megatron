import { homedir } from 'os'
import { parentPort, workerData } from 'worker_threads'
import { assertConfigRootAvailable } from '../config-root'
import Database from 'better-sqlite3'
import { goneRecordedFolders } from '../folder-existence'
import { checkGrantedFolders } from '../project-identity'
import { isPathAllowed, restoreGrantedPath, setClaudeConfig, type ConfigRoot } from '../permissions'
import { scanSkills as runSkillScan } from './skills-scanner'
import type { ProjectFolder } from '../../shared/ipc'
import { readProjectIdentity, type ProjectIdentitySnapshot } from '../../shared/project-identity'
import { scanAgents } from './agents-scanner'
import type { ProjectDiscovery } from './project-discovery'
import { scanPluginRegistry } from './plugin-registry'
import { scanMcpDeclarations } from './mcp-declarations'
import { scanClaudeSkillUsage } from './claude-skill-usage'
import { createGitRepos } from './git-repos'
import { scanTranscripts as runTranscriptScan } from './transcript-scanner'
import { scanPromptHistory as runPromptScan } from './prompt-history-scanner'
import { openUsageArchive } from '../db/usage-archive'
import { recordPluginSkillSightings } from '../db/stale-skills'
import { createUsageScanTasks } from './usage-scan-tasks'
import { runLinter } from '../linter'
import {
  markDatabaseLoaded,
  markStep,
  runAllScans,
  selectScanTasks,
  type ScanScope
} from './scan-all'
import { usageSessionPaths } from '../usage-projects'

const {
  databasePath,
  archivePath,
  configRoot,
  grantedPaths,
  hiddenProjects = [],
  previousProjects = [],
  projectIdentity,
  databaseLoaded,
  steps,
  scope = 'all'
} = workerData as {
  databasePath: string
  archivePath: string
  configRoot: ConfigRoot
  grantedPaths: string[]
  // Display-only (hidden-projects.ts): left out of the index, never out of access.
  hiddenProjects?: string[]
  previousProjects?: ProjectFolder[]
  projectIdentity: ProjectIdentitySnapshot
  databaseLoaded: Int32Array
  steps: Int32Array
  scope?: ScanScope
}
// The worker has its own module state: Tier 1 must name the same folder main resolved at startup.
setClaudeConfig(configRoot)
for (const path of grantedPaths) restoreGrantedPath(path)
const identity = readProjectIdentity(projectIdentity)
const database = new Database(databasePath)
// The first open is what loads the native module.
markDatabaseLoaded(databaseLoaded)
const onStep = (): void => markStep(steps)
let archive: Database.Database | undefined
const getArchive = (): Database.Database => (archive ??= openUsageArchive(archivePath))
const usageScans = createUsageScanTasks({
  scanTranscripts: (db) => runTranscriptScan(db, undefined, undefined, { onStep }),
  scanPromptHistory: runPromptScan,
  getArchive,
  onStep
})
// Null when the archive can't be read: discovery then leaves no ignored folder out, rather than
// hide a folder Claude Code has run in, and the skill scan itself still runs.
function readSessionFolders(db: Database.Database): string[] | null {
  try {
    return usageSessionPaths(db, getArchive())
  } catch (error) {
    console.error('[ingest] session folders unavailable; gitignored folders stay listed', error)
    return null
  }
}
// One per Scan: the skills and plugin tasks share its git reads and this Scan's links.
const repos = createGitRepos(projectIdentity)
// Filled by the plugin pass and read by the MCP pass; holds credentials, so it never leaves here.
const pluginMcpEndpoints = new Map<string, string>()
// Filled by the skills pass and read by the agents pass. Null if that pass failed.
let projectDiscovery: ProjectDiscovery | null = null
try {
  const summary = runAllScans(
    database,
    selectScanTasks(scope, [
      ...usageScans,
      {
        name: 'scanSkills',
        // After the usage tasks, so a first Scan already knows where Claude Code has run.
        run: (db: Database.Database) =>
          runSkillScan(
            db,
            undefined,
            undefined,
            previousProjects,
            repos,
            hiddenProjects,
            readSessionFolders(db),
            onStep,
            (discovery) => {
              projectDiscovery = discovery
            }
          )
      },
      {
        name: 'scanAgents',
        run: (db: Database.Database) =>
          scanAgents(db, { discovery: projectDiscovery, hiddenProjects, onStep })
      },
      // Full Scans only: Claude Code rewrites .claude.json constantly, so it is never watched (#67).
      { name: 'scanClaudeSkillUsage', run: (db: Database.Database) => scanClaudeSkillUsage(db) },
      {
        name: 'scanPluginRegistry',
        run: (db: Database.Database) =>
          scanPluginRegistry(db, undefined, undefined, repos, pluginMcpEndpoints, hiddenProjects)
      },
      {
        name: 'scanMcpDeclarations',
        run: (db: Database.Database) =>
          scanMcpDeclarations(db, {
            candidateProjects: previousProjects.map((project) => project.path),
            pluginEndpoints: pluginMcpEndpoints,
            hiddenProjects
          })
      },
      // Not gated on the registry scan's status: leftover index rows are still real sightings,
      // and recording one late only delays a 30-day signal. Full scans only (selectScanTasks).
      {
        name: 'archivePluginSkills',
        run: (db: Database.Database) => recordPluginSkillSightings(db, getArchive())
      },
      { name: 'runLinter', run: (db: Database.Database) => runLinter(db, identity) }
    ]).map((task) => ({
      name: task.name,
      run: (db: Database.Database) => {
        assertConfigRootAvailable()
        const result = typeof task === 'function' ? task(db) : task.run(db)
        assertConfigRootAvailable()
        return result
      }
    })),
    (error) => {
      console.error('[ingest] scan failed', error)
    },
    (progress) => {
      onStep()
      if (progress.type === 'source-complete')
        console.info(
          `[ingest] ${progress.source.name}: ${progress.source.status} (${progress.source.durationMs} ms)`
        )
      parentPort?.postMessage(progress)
    }
  )
  // Both here rather than in main: a stat on an unreachable network share blocks until the OS
  // gives up.
  const goneFolders = goneRecordedFolders(
    projectIdentity.locations.map((location) => location.path),
    homedir(),
    isPathAllowed
  )
  const checkedFolders = checkGrantedFolders(
    projectIdentity.locations.map((location) => location.path)
  )
  parentPort?.postMessage({ ...summary, goneFolders, checkedFolders })
} finally {
  archive?.close()
  database.close()
}
