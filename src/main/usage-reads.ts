import Database from 'better-sqlite3'
import { isDeepStrictEqual } from 'util'
import type {
  AgentActivityList,
  AgentRow,
  AgentRunDetail,
  InventorySkillRow,
  LintFindingRow,
  McpServerList,
  ProjectActivityList
} from '../shared/ipc'
import {
  readProjectIdentity,
  type ProjectIdentity,
  type ProjectIdentitySnapshot
} from '../shared/project-identity'
import type { UsageReport, UsageReportRequest } from '../shared/usage-report'
import { createCommandLookup, type CommandLookup } from './command-lookup'
import { getAgentRunDetail, listAgentActivity } from './db/agent-activity'
import { listAgents } from './db/agents'
import { attachUsageArchive, usageHistorySince } from './db/known-calls'
import { listMcpFindings, listMcpServers, type McpServerFindings } from './db/mcp-queries'
import { getMcpUsageStats } from './db/mcp-usage'
import { listProjectActivity } from './db/project-activity'
import { getContextBudget, listLintFindings, listSkills } from './db/queries'
import { findStaleSkillIds } from './db/stale-skills'
import { getUsageReport } from './db/usage-report'
import { executableStatusSync } from './permissions'
import { getProjectUsageCalendar, getProjectUsageDay, getUsageOverviewData } from './usage-projects'

// The window's requests that get slow with an old usage archive (docs/performance.md). They run in
// usage-read-worker.ts, so a slow one never blocks the main process.
interface UsageReadShapes {
  skills: {
    request: { identity: ProjectIdentitySnapshot; usageTrusted: boolean }
    result: {
      skills: InventorySkillRow[]
      budget: ReturnType<typeof getContextBudget>
      usesSince: string | null
    }
  }
  // The part of health the databases hold (health/findings.ts); main adds the rest.
  health: {
    request: { identity: ProjectIdentitySnapshot; usageTrusted: boolean }
    result: {
      skills: InventorySkillRow[]
      staleJudged: boolean
      agents: AgentRow[]
      lint: LintFindingRow[]
      mcp: McpServerFindings[]
    }
  }
  overview: {
    request: { identity: ProjectIdentitySnapshot }
    result: ReturnType<typeof getUsageOverviewData>
  }
  calendar: {
    request: { year: number; identity: ProjectIdentitySnapshot }
    result: ReturnType<typeof getProjectUsageCalendar>
  }
  day: {
    request: { date: string; identity: ProjectIdentitySnapshot }
    result: ReturnType<typeof getProjectUsageDay>
  }
  report: {
    request: { report: UsageReportRequest; identity: ProjectIdentitySnapshot }
    result: UsageReport
  }
  'mcp-usage': {
    request: { identity: ProjectIdentitySnapshot }
    result: ReturnType<typeof getMcpUsageStats>
  }
  'agent-activity': {
    request: { identity: ProjectIdentitySnapshot }
    result: AgentActivityList
  }
  'agent-run-detail': {
    request: { key: string; identity: ProjectIdentitySnapshot }
    result: AgentRunDetail
  }
  'project-activity': {
    request: { identity: ProjectIdentitySnapshot }
    result: ProjectActivityList
  }
  'mcp-servers': {
    request: { check: Parameters<typeof listMcpServers>[1] }
    result: McpServerList
  }
}
type ReadName = keyof UsageReadShapes
export type UsageReadRequest<Name extends ReadName = ReadName> = {
  [Key in Name]: { read: Key } & UsageReadShapes[Key]['request']
}[Name]
export type UsageReadResult<Name extends ReadName> = UsageReadShapes[Name]['result']

export interface UsageDatabases {
  index: Database.Database
  archive: () => Database.Database
}

// The mcp-command-not-found lint's PATH lookup (docs/mcp-servers.md, Lint). Fresh for each read,
// so a command installed since the last one is found; it memoizes within that read.
export function mcpCommandLookup(): (program: string) => CommandLookup {
  return createCommandLookup({
    environment: process.env,
    platform: process.platform,
    statusOf: executableStatusSync
  })
}

// Matching folders to projects is remembered inside an identity, so it is kept between reads.
function createIdentityReader(): (snapshot: ProjectIdentitySnapshot) => ProjectIdentity {
  let last: { snapshot: ProjectIdentitySnapshot; identity: ProjectIdentity } | undefined
  return (snapshot) => {
    if (!last || !isDeepStrictEqual(last.snapshot, snapshot))
      last = { snapshot, identity: readProjectIdentity(snapshot) }
    return last.identity
  }
}

export function createUsageAnswers(
  databases: () => UsageDatabases
): <Name extends ReadName>(request: UsageReadRequest<Name>, now?: Date) => UsageReadResult<Name> {
  const identityOf = createIdentityReader()
  const inventorySkills = (
    { index, archive }: UsageDatabases,
    request: UsageReadShapes['skills']['request']
  ): { skills: InventorySkillRow[]; staleJudged: boolean } => {
    // One identity for both sides, so invocations and opportunity agree on every Worktree.
    const identity = identityOf(request.identity)
    const skills = listSkills(index, identity)
    const stale = request.usageTrusted
      ? findStaleSkillIds(index, archive(), skills, identity)
      : null
    return {
      skills: skills.map((skill) => ({ ...skill, stale: stale?.has(skill.id) ?? false })),
      staleJudged: stale !== null
    }
  }
  const answer = (request: UsageReadRequest, now: Date): UsageReadResult<ReadName> => {
    const { index, archive } = databases()
    switch (request.read) {
      case 'skills':
        return {
          skills: inventorySkills({ index, archive }, request).skills,
          budget: getContextBudget(index),
          usesSince: usageHistorySince(index)
        }
      case 'health':
        return {
          ...inventorySkills({ index, archive }, request),
          agents: listAgents(index),
          lint: listLintFindings(index),
          mcp: listMcpFindings(index, mcpCommandLookup())
        }
      case 'overview':
        return getUsageOverviewData(index, archive(), identityOf(request.identity), now)
      case 'calendar':
        return getProjectUsageCalendar(archive(), request.year, identityOf(request.identity), now)
      case 'day':
        return getProjectUsageDay(archive(), request.date, identityOf(request.identity), now)
      case 'report':
        return getUsageReport(index, identityOf(request.identity), request.report, now)
      case 'mcp-usage':
        return getMcpUsageStats(index, identityOf(request.identity), now)
      case 'agent-activity':
        return listAgentActivity(index, identityOf(request.identity))
      case 'agent-run-detail':
        return getAgentRunDetail(index, identityOf(request.identity), request.key)
      case 'project-activity':
        return listProjectActivity(index, archive(), identityOf(request.identity), now)
      case 'mcp-servers':
        return listMcpServers(index, request.check, mcpCommandLookup())
    }
  }
  return <Name extends ReadName>(request: UsageReadRequest<Name>, now = new Date()) =>
    answer(request as UsageReadRequest, now) as UsageReadResult<Name>
}

export interface UsageReadPaths {
  databasePath: string
  archivePath: string
}
export interface UsageReads {
  index: Database.Database
  answer: ReturnType<typeof createUsageAnswers>
  close: () => void
}

const BUSY_TIMEOUT_MS = 5_000

function openReadOnly(path: string): Database.Database {
  return new Database(path, { readonly: true, fileMustExist: true, timeout: BUSY_TIMEOUT_MS })
}

// Its own read-only connections. The main process creates both files and their tables first.
export function openUsageReads({ databasePath, archivePath }: UsageReadPaths): UsageReads {
  const index = openReadOnly(databasePath)
  let archive: Database.Database | undefined
  const openArchive = (): Database.Database => (archive ??= openReadOnly(archivePath))
  // Without the archive, counts cover the transcripts the index holds, as on the main process
  // (db/index.ts). Tried again on each read: a scan or a restore can bring the archive back.
  const attach = (): void => {
    try {
      openArchive()
      attachUsageArchive(index, archivePath)
    } catch (error) {
      console.error('[usage-reads] usage archive not attached', error)
    }
  }
  return {
    index,
    answer: createUsageAnswers(() => {
      attach()
      return { index, archive: openArchive }
    }),
    close() {
      index.close()
      archive?.close()
    }
  }
}
