import type {
  ClaudeFolderIssue,
  ClaudeFolderStatus,
  ProjectFolder,
  ScanIssue,
  ScanSourceSummary,
  ScanSummary,
  UpdateStatus
} from '../shared/ipc'
import { normalizeProjectPath } from '../shared/project-path'
import { isClaudeAppScratchPath } from '../shared/usage-projects'
import type { ClaudeCliFacts } from './claude-probe'
import type { ArchiveContents, CoverageRange } from './db/archive-contents'
import type { IndexCounts } from './db/index-counts'
import type { ProblemCode, ProblemCount } from './problem-log'
import type { ScanSourceRecord } from './scan-record'
import type { UpdateFailureCode } from './updater'
import type { ArchiveHealth } from './usage-archive-files'

// The report is pasted into public GitHub issues, so no text from the input is ever written to it.
// Every value is either looked up in a table below, or rebuilt from a number, a date or a strictly
// matched version. A path is only ever used to choose a label. docs/security-hardening.md lists what
// the report holds and leaves out.

export interface AppFacts {
  version: string
  packaged: boolean
  platform: NodeJS.Platform
  systemVersion: string
  arch: string
  // An x64 build running on an ARM computer.
  translated: boolean
  electronVersion: string
}

export interface UpdateFacts {
  status: UpdateStatus
  version: string | null
  autoCheck: boolean
  failure: UpdateFailureCode | null
}

export interface ScanFacts {
  running: boolean
  last: Pick<ScanSummary, 'outcome' | 'completedAt' | 'lastSuccessfulAt'> | null
  sources: ScanSourceRecord[]
}

interface FolderStatus {
  path: string
  // unchecked: no scan has looked at it since it was granted.
  status: ProjectFolder['status'] | 'unchecked'
}

export interface ProjectFacts {
  granted: number
  hidden: number
  folders: FolderStatus[]
}

export interface SupportReportSections {
  app: AppFacts
  updates: UpdateFacts
  claudeCli: ClaudeCliFacts
  claudeFolder: Pick<ClaudeFolderStatus, 'path' | 'source' | 'state' | 'issue'>
  scans: ScanFacts
  indexHealth: ArchiveHealth
  indexCounts: IndexCounts
  archiveHealth: ArchiveHealth
  archiveContents: ArchiveContents
  projects: ProjectFacts
  problems: ProblemCount[]
}

export type Section<Facts> = Facts | 'unavailable'
export type SupportReportInput = { createdAt: Date } & {
  [Name in keyof SupportReportSections]: Section<SupportReportSections[Name]>
}

// GitHub refuses an issue over 65,536 characters; this leaves room for the user's own words.
export const MAX_REPORT_LENGTH = 32_000
const MAX_LABELS = 5
const MAX_SCAN_SOURCES = 20

type Known<Code extends string> = Record<Code, true>
const PLATFORMS: Partial<Record<NodeJS.Platform, string>> = {
  darwin: 'macOS',
  win32: 'Windows',
  linux: 'Linux'
}
const ARCHITECTURES: Known<'x64' | 'arm64'> = { x64: true, arm64: true }
const UPDATE_STATUSES: Known<UpdateStatus> = {
  unsupported: true,
  idle: true,
  checking: true,
  current: true,
  downloading: true,
  ready: true,
  manual: true,
  error: true
}
const UPDATE_FAILURES: Known<UpdateFailureCode> = {
  network: true,
  release_unavailable: true,
  download_invalid: true,
  disk_full: true,
  file_access: true,
  install_failed: true,
  cannot_replace_app: true,
  unexpected: true
}
const CLI_STATUSES: Known<ClaudeCliFacts['status']> = {
  found: true,
  not_found: true,
  held: true,
  timed_out: true,
  failed: true
}
const CLI_INSTALLS: Known<NonNullable<ClaudeCliFacts['install']>> = { native: true, npm: true }
const FOLDER_SOURCES: Known<ClaudeFolderStatus['source']> = {
  default: true,
  environment: true,
  settings: true
}
const FOLDER_STATES: Known<ClaudeFolderStatus['state']> = {
  ok: true,
  paused: true,
  switching: true
}
const FOLDER_PROBLEMS: Known<ClaudeFolderIssue['reason']> = {
  invalid: true,
  missing: true,
  'no-marker': true
}
const SCAN_OUTCOMES: Known<ScanSummary['outcome']> = { complete: true, partial: true, failed: true }
const SCAN_FAILURES: Known<NonNullable<ScanSourceSummary['failureReason']>> = {
  timeout: true,
  worker_crash: true,
  scan_error: true
}
const SCAN_ISSUES: Known<ScanIssue['code']> = {
  permission_required: true,
  project_missing: true,
  settings_invalid: true,
  source_unavailable: true,
  source_invalid: true,
  scan_limit: true,
  link_unapproved: true
}
// The scan worker's task names, plus the one main uses when the worker itself stopped.
const SCAN_SOURCES: Known<string> = {
  scanTranscripts: true,
  archiveTokens: true,
  scanPromptHistory: true,
  archivePrompts: true,
  scanSkills: true,
  scanClaudeSkillUsage: true,
  scanAgents: true,
  scanPluginRegistry: true,
  scanMcpDeclarations: true,
  archivePluginSkills: true,
  runLinter: true,
  scanWorker: true
}
const FILE_CHECKS: Known<ArchiveHealth> = { ok: true, damaged: true, unavailable: true }
const PROJECT_STATUSES: Known<FolderStatus['status']> = {
  available: true,
  unavailable: true,
  missing: true,
  needs_access: true,
  unchecked: true
}
const PROBLEMS: Known<ProblemCode> = {
  leftover_files_not_removed: true,
  project_identity_failed: true,
  project_catalog_not_saved: true,
  scan_failed: true,
  folders_still_hidden: true,
  plugin_action_unverified: true,
  mcp_action_unverified: true,
  watch_failed: true,
  quit_question_failed: true,
  usage_history_failed: true,
  claude_folder_not_remembered: true,
  scans_not_suspended: true
}

function known(codes: Partial<Record<string, true>>, value: unknown): string {
  return typeof value === 'string' && Object.hasOwn(codes, value) ? value : 'other'
}

function versionText(value: unknown): string {
  if (value === null) return 'unknown'
  // Only these words may follow the numbers: a fork's build could carry its owner's name there.
  return typeof value === 'string' &&
    /^\d{1,6}(\.\d{1,6}){0,3}(-(alpha|beta|rc|dev|next|canary)(\.\d{1,6})?)?$/.test(value)
    ? value
    : 'unrecognized'
}

function count(value: unknown): string {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? String(value) : 'unknown'
}

function isoTime(value: unknown): string | null {
  const time = typeof value === 'string' ? Date.parse(value) : Number.NaN
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}
const day = (value: unknown): string => isoTime(value)?.slice(0, 10) ?? 'unknown'
const minute = (value: unknown): string => {
  const time = isoTime(value)
  return time === null ? 'unknown' : `${time.slice(0, 16).replace('T', ' ')} UTC`
}
const yesNo = (value: unknown): string => (value === true ? 'yes' : 'no')
const inBrackets = (text: string | null): string => (text === null ? '' : ` (${text})`)

type FolderLabel = (path: unknown) => string

// Upwards from the path, so a nested project is told apart from the one around it.
function closestRoot(path: string, roots: ReadonlySet<string>): string | null {
  let folder = path
  while (!roots.has(folder || '/')) {
    const parentEnd = folder.lastIndexOf('/')
    if (parentEnd === -1) return null
    folder = folder.slice(0, parentEnd)
  }
  return folder || '/'
}

// Numbered in the order the report mentions them, so two reports can't be matched by their labels.
function createFolderLabels(folders: FolderStatus[], claudeFolder: string | null): FolderLabel {
  const roots = new Set(folders.map(({ path }) => normalizeProjectPath(path)))
  if (claudeFolder !== null) roots.add(normalizeProjectPath(claudeFolder))
  const labels = new Map<string, string>()
  if (claudeFolder !== null) labels.set(normalizeProjectPath(claudeFolder), 'claude-folder')
  let projects = 0
  return (path) => {
    if (typeof path !== 'string') return 'other-folder'
    const root = closestRoot(normalizeProjectPath(path), roots)
    if (root === null) return 'other-folder'
    const label = labels.get(root) ?? `project-${++projects}`
    labels.set(root, label)
    return label
  }
}

function labelList(paths: unknown[], labelOf: FolderLabel): string {
  const labels = new Set<string>()
  for (const path of paths) {
    if (labels.size === MAX_LABELS) {
      labels.add('…')
      break
    }
    labels.add(labelOf(path))
  }
  return [...labels].join(', ')
}

function grouped<Entry>(entries: Entry[], codeOf: (entry: Entry) => string): [string, Entry[]][] {
  const groups = new Map<string, Entry[]>()
  for (const entry of entries) {
    const code = codeOf(entry)
    const group = groups.get(code)
    if (group) group.push(entry)
    else groups.set(code, [entry])
  }
  return [...groups]
}

function appLines(app: AppFacts): string[] {
  const platform = Object.hasOwn(PLATFORMS, app.platform) ? PLATFORMS[app.platform] : 'other'
  return [
    `Version: ${versionText(app.version)} (${app.packaged === true ? 'installed' : 'development build'})`,
    `System: ${platform} ${versionText(app.systemVersion)}, ${known(ARCHITECTURES, app.arch)}${app.translated === true ? ' (translated)' : ''}`,
    `Electron: ${versionText(app.electronVersion)}`
  ]
}

function updateLines(updates: UpdateFacts): string[] {
  const failure = updates.failure === null ? null : known(UPDATE_FAILURES, updates.failure)
  return [
    `Status: ${known(UPDATE_STATUSES, updates.status)}${inBrackets(failure)}`,
    ...(updates.version === null ? [] : [`Newer version: ${versionText(updates.version)}`]),
    `Automatic checks: ${updates.autoCheck === true ? 'on' : 'off'}`
  ]
}

function cliLines(cli: ClaudeCliFacts): string[] {
  const install = cli.install === null ? null : known(CLI_INSTALLS, cli.install)
  return [
    `Status: ${known(CLI_STATUSES, cli.status)}${inBrackets(install)}`,
    ...(install === null ? [] : [`Version: ${versionText(cli.version)}`])
  ]
}

function claudeFolderLines(folder: SupportReportSections['claudeFolder']): string[] {
  return [
    `Chosen by: ${known(FOLDER_SOURCES, folder.source)}`,
    `State: ${known(FOLDER_STATES, folder.state)}`,
    ...(folder.issue === null
      ? []
      : [
          `Problem: ${known(FOLDER_PROBLEMS, folder.issue.reason)} (${known(FOLDER_SOURCES, folder.issue.source)})`
        ])
  ]
}

function scanSourceLines({ source, finishedAt }: ScanSourceRecord, labelOf: FolderLabel): string[] {
  const failure =
    source.failureReason === undefined ? null : known(SCAN_FAILURES, source.failureReason)
  const facts = [
    `${known(SCAN_OUTCOMES, source.status)}${inBrackets(failure)}`,
    ...(source.durationMs === undefined ? [] : [`${count(source.durationMs)} ms`]),
    minute(finishedAt)
  ]
  const issues = Array.isArray(source.issues) ? source.issues : []
  return [
    `${known(SCAN_SOURCES, source.name)}: ${facts.join(', ')}`,
    ...grouped(issues, (issue) => known(SCAN_ISSUES, issue.code)).map(
      ([code, found]) =>
        `  ${code}: ${found.length} (${labelList(
          found.map((issue) => issue.path),
          labelOf
        )})`
    )
  ]
}

function scanLines(scans: ScanFacts, labelOf: FolderLabel): string[] {
  const { last } = scans
  const lastSuccess = last?.lastSuccessfulAt ?? null
  return [
    `Last scan: ${last === null ? 'none' : `${known(SCAN_OUTCOMES, last.outcome)}, ${minute(last.completedAt)}`}`,
    `Last complete scan: ${lastSuccess === null ? 'none' : minute(lastSuccess)}`,
    `Running now: ${yesNo(scans.running)}`,
    ...scans.sources
      .slice(0, MAX_SCAN_SOURCES)
      .flatMap((record) => scanSourceLines(record, labelOf))
  ]
}

function indexLines(index: IndexCounts): string[] {
  return [
    `Skills: ${count(index.globalSkills)} global, ${count(index.projectSkills)} project, ${count(index.pluginSkills)} plugin`,
    `Plugin installs: ${count(index.pluginInstalls)}`,
    `MCP declarations: ${count(index.mcpDeclarations)}`,
    `Sessions: ${count(index.sessions)}`,
    `Reads usage history: ${yesNo(index.readsUsageHistory)}`
  ]
}

function coverageText({ ranges, startAt, endAt }: CoverageRange): string {
  if (ranges === 0) return 'none'
  return `${count(ranges)} ${ranges === 1 ? 'range' : 'ranges'}, ${day(startAt)} to ${day(endAt)}`
}

function archiveLines(archive: ArchiveContents): string[] {
  const { firstActivityAt, lastActivityAt } = archive
  return [
    `Prompts: ${count(archive.prompts)}`,
    `Sessions: ${count(archive.sessions)}`,
    `Responses: ${count(archive.responses)}`,
    `Skill uses: ${count(archive.skillUses)}`,
    `MCP calls: ${count(archive.mcpCalls)}`,
    `Agent runs: ${count(archive.agentRuns)}`,
    `Activity: ${firstActivityAt === null ? 'none' : `${day(firstActivityAt)} to ${day(lastActivityAt)}`}`,
    `Prompt coverage: ${coverageText(archive.promptCoverage)}`,
    `Transcript coverage: ${coverageText(archive.transcriptCoverage)}`
  ]
}

function projectLines(projects: ProjectFacts, labelOf: FolderLabel): string[] {
  return [
    `Granted: ${count(projects.granted)}`,
    `Hidden: ${count(projects.hidden)}`,
    ...grouped(projects.folders, (folder) => known(PROJECT_STATUSES, folder.status)).map(
      ([status, folders]) =>
        `${status}: ${folders.length}${
          status === 'available'
            ? ''
            : ` (${labelList(
                folders.map((folder) => folder.path),
                labelOf
              )})`
        }`
    )
  ]
}

function problemLines(problems: ProblemCount[]): string[] {
  if (problems.length === 0) return ['none']
  return grouped(problems, (problem) => known(PROBLEMS, problem.code)).map(
    ([code, found]) => `${code}: ${count(found.reduce((sum, problem) => sum + problem.count, 0))}`
  )
}

function lines<Facts>(section: Section<Facts>, write: (facts: Facts) => string[]): string[] {
  return section === 'unavailable' ? ['unavailable'] : write(section as Facts)
}

// Health has 'unavailable' as a value of its own, and a check that never ran means the same.
const fileCheck = (health: Section<ArchiveHealth>): string =>
  `File check: ${known(FILE_CHECKS, health)}`

export function buildSupportReport(input: SupportReportInput): string {
  const labelOf = createFolderLabels(
    input.projects === 'unavailable' ? [] : input.projects.folders,
    input.claudeFolder === 'unavailable' ? null : input.claudeFolder.path
  )
  const sections: [string, string[]][] = [
    ['App', lines(input.app, appLines)],
    ['Updates', lines(input.updates, updateLines)],
    ['Claude CLI', lines(input.claudeCli, cliLines)],
    ['Claude Code folder', lines(input.claudeFolder, claudeFolderLines)],
    ['Scans', lines(input.scans, (scans) => scanLines(scans, labelOf))],
    ['Index', [fileCheck(input.indexHealth), ...lines(input.indexCounts, indexLines)]],
    [
      'Usage history',
      [fileCheck(input.archiveHealth), ...lines(input.archiveContents, archiveLines)]
    ],
    ['Project folders', lines(input.projects, (projects) => projectLines(projects, labelOf))],
    ['Errors since launch', lines(input.problems, problemLines)]
  ]
  return [
    'What I did:',
    'What I expected:',
    'What happened instead:',
    '',
    // Fenced, so GitHub keeps the lines and indents.
    '```text',
    `Megatron support report, ${minute(input.createdAt.toISOString())}`,
    '',
    ...sections.flatMap(([title, body]) => [title, ...body.map((line) => `  ${line}`), '']),
    'Left out: names, paths, links, prompts and error messages.',
    'Labels like project-1 are made up for this report.',
    '```',
    ''
  ].join('\n')
}

// Usage locations know which folders need access; the catalog adds repositories Claude Code never
// ran in. Claude app chats run in throwaway folders nobody grants, so they would only add noise.
export function mergeProjectFolders(...lists: FolderStatus[][]): FolderStatus[] {
  const merged = new Map<string, FolderStatus>()
  for (const { path, status } of lists.flat()) {
    const key = normalizeProjectPath(path)
    if (!merged.has(key) && !isClaudeAppScratchPath(path)) merged.set(key, { path, status })
  }
  return [...merged.values()]
}
