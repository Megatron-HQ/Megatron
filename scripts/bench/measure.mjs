// Measures one size and writes the result as JSON. run.mjs starts it with Electron as Node, so V8,
// SQLite and the scan worker's memory limit behave as they do in the app.
import { existsSync, statSync, writeFileSync } from 'node:fs'
import { cpus, freemem, totalmem } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { ageArchive } from './age-archive.mjs'
import {
  REFERENCE_TIME,
  SIZES,
  addDamagedFiles,
  appendTurn,
  createFolders,
  deleteTranscript,
  generateFixture,
  writeCrowdedProject,
  writeFolders,
  writeLongTranscript
} from './generate.mjs'
import { failureKind } from './report.mjs'
import { repeat, summarize } from './statistics.mjs'

const { modules, root, size, runs, resultFile } = JSON.parse(process.argv[2])
const load = (name) => import(pathToFileURL(join(modules, `${name}.mjs`)).href)
const [
  { SCAN_HEAP_LIMIT_MB, SCAN_TIME_LIMITS, startScanWorker },
  { MAX_DIRECTORY_ENTRIES, claudeConfig, grantPath, setClaudeConfig },
  { currentConfigDirectory },
  { openIndex },
  { openUsageArchive },
  { attachUsageArchive, usageHistorySince },
  { getContextBudget, listPlugins, listSkills },
  { findStaleSkillIds },
  { composeContextBudget },
  { listMcpServers },
  { getMcpUsageStats },
  { getAgentRunDetail, listAgentActivity },
  { listProjectActivity },
  { getUsageReport },
  { getProjectUsageCalendar, getUsageOverviewData, usageSessionPaths },
  { createProjectIdentity },
  { PROJECT_DISCOVERY_LIMITS, discoverProjects },
  { createGitRepos },
  { DERIVED_TABLES, rebuildShares },
  { DEFAULT_TRANSCRIPT_LIMITS }
] = await Promise.all(
  [
    'scan-all',
    'permissions',
    'config-root',
    'schema',
    'usage-archive',
    'known-calls',
    'queries',
    'stale-skills',
    'skill-listing-budget',
    'mcp-queries',
    'mcp-usage',
    'agent-activity',
    'project-activity',
    'usage-report',
    'usage-projects',
    'project-identity',
    'project-discovery',
    'git-repos',
    'usage-shares',
    'transcript-scanner'
  ].map(load)
)

// Far past Megatron's own limits, so a scan that would miss them is timed rather than cut off.
const MEASURING_DEADLINE_MS = 30 * 60_000
const MEMORY_POLL_MS = 20
const LOAD_SAMPLE_MS = 1_000
const BYTES_PER_MB = 1024 * 1024
const QUERY_RUNS = 3
const ARCHIVE_MONTHS = 12
const NOW = new Date(REFERENCE_TIME)

const progress = (message) => console.error(`[bench] ${size}: ${message}`)
function reportFailure({ message }) {
  progress(message)
  return { error: failureKind(message) }
}
const toMb = (bytes) => bytes / BYTES_PER_MB
const fileSize = (path) => (existsSync(path) ? statSync(path).size : 0)

// How busy the computer is while this process only waits. Anything but a low number means the
// timings below include other work.
async function backgroundLoad() {
  const read = () =>
    cpus().reduce(
      (total, { times }) => ({
        idle: total.idle + times.idle,
        all: total.all + Object.values(times).reduce((sum, value) => sum + value, 0)
      }),
      { idle: 0, all: 0 }
    )
  const before = read()
  await delay(LOAD_SAMPLE_MS)
  const after = read()
  return {
    cpuBusy: 1 - (after.idle - before.idle) / (after.all - before.all),
    freeMemoryMb: Math.round(toMb(freemem())),
    totalMemoryMb: Math.round(toMb(totalmem()))
  }
}

function useClaudeFolder(folders) {
  setClaudeConfig({
    directory: folders.config,
    claudeJson: join(folders.config, '.claude.json'),
    source: 'environment',
    canonicalDirectory: currentConfigDirectory(folders.config)
  })
  grantPath(folders.work)
}

// The state the app keeps between scans.
function createProfile(folders, name) {
  const databasePath = join(folders.data, `${name}.db`)
  const archivePath = join(folders.data, `${name}-history.db`)
  const index = openIndex(databasePath, folders.config)
  const archive = openUsageArchive(archivePath)
  attachUsageArchive(index, archivePath)
  let locations = []
  const catalog = { projects: [] }
  const identity = createProjectIdentity({
    store: { read: () => locations, write: (next) => (locations = next) },
    claudeCodeFolders: [folders.config],
    sessionPaths: () => usageSessionPaths(index, archive),
    catalog: () => catalog.projects
  })
  return {
    index,
    archive,
    databasePath,
    archivePath,
    identity,
    catalog,
    close() {
      index.close()
      archive.close()
    }
  }
}

async function scan(folders, profile, { watchMemory = false } = {}) {
  const sources = {}
  let sourceStartedAt = 0
  let worker
  process.once('worker', (started) => (worker = started))
  const memoryBefore = process.memoryUsage.rss()
  const peak = { heap: 0, rss: memoryBefore }
  let finished = false
  const cpuBefore = process.cpuUsage()
  const startedAt = performance.now()
  const task = startScanWorker(
    pathToFileURL(join(modules, 'scan-worker.mjs')),
    {
      scope: 'all',
      databasePath: profile.databasePath,
      archivePath: profile.archivePath,
      configRoot: claudeConfig(),
      grantedPaths: [folders.work],
      hiddenProjects: [],
      previousProjects: profile.catalog.projects,
      projectIdentity: profile.identity.snapshot()
    },
    { idleMs: MEASURING_DEADLINE_MS, totalMs: MEASURING_DEADLINE_MS },
    (message) => {
      if (message.type === 'source-started') sourceStartedAt = performance.now()
      else sources[message.source.name] = performance.now() - sourceStartedAt
    }
  )
  const ended = task.result.then(
    () => null,
    () => null
  )
  const watching = watchMemory
    ? (async () => {
        while (!finished) {
          peak.rss = Math.max(peak.rss, process.memoryUsage.rss())
          // Node announces a worker a moment after it is created, and a finished one never answers.
          const heap = await Promise.race([worker?.getHeapStatistics().catch(() => null), ended])
          if (heap) peak.heap = Math.max(peak.heap, heap.used_heap_size)
          await delay(MEMORY_POLL_MS)
        }
      })()
    : undefined
  try {
    const result = await task.result
    const wallMs = performance.now() - startedAt
    const cpu = process.cpuUsage(cpuBefore)
    profile.catalog.projects = result.projects ?? profile.catalog.projects
    return {
      wallMs,
      cpuMs: (cpu.user + cpu.system) / 1_000,
      sources,
      issues: result.sources.flatMap(({ issues = [] }) => issues.map(({ code }) => code)).sort(),
      failed: result.sources.filter(({ status }) => status === 'failed').map(({ name }) => name),
      partial: result.sources.filter(({ status }) => status === 'partial').map(({ name }) => name),
      heapMb: toMb(peak.heap),
      memoryMb: toMb(peak.rss - memoryBefore)
    }
  } finally {
    finished = true
    await watching
  }
}

const COUNTED_TABLES = {
  sessions: 'sessions_meta',
  turns: 'turn_usage',
  skillCalls: 'skill_invocations',
  mcpCalls: 'mcp_tool_calls',
  agentRuns: 'subagent_runs',
  prompts: 'prompt_history'
}

const readCounts = ({ index }) =>
  Object.fromEntries(
    Object.entries(COUNTED_TABLES).map(([name, table]) => [
      name,
      index.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get()
    ])
  )

function assertCounts(profile, expected, scenario) {
  for (const [name, actual] of Object.entries(readCounts(profile)))
    if (actual !== expected[name])
      throw new Error(`${scenario}: the index holds ${actual} ${name}, not ${expected[name]}`)
}

const COMPLETE = { issues: [], partial: [] }

function assertScan(result, scenario, { issues, partial } = COMPLETE) {
  const expected = { failed: [], partial, issues }
  for (const [name, values] of Object.entries(expected))
    if (JSON.stringify(result[name]) !== JSON.stringify(values))
      throw new Error(
        `${scenario}: ${name} is ${result[name].join() || 'empty'}, not ${values.join() || 'empty'}`
      )
}

function summarizeScans(scans) {
  const names = Object.keys(scans[0].sources)
  return {
    wallMs: summarize(scans.map(({ wallMs }) => wallMs)),
    cpuMs: summarize(scans.map(({ cpuMs }) => cpuMs)),
    sources: Object.fromEntries(
      names.map((name) => [name, summarize(scans.map(({ sources }) => sources[name]))])
    )
  }
}

async function repeatScan(count, prepareAndScan) {
  const scans = []
  await repeat(async (run) => {
    const result = await prepareAndScan(run)
    scans.push(result)
    return result.wallMs
  }, count)
  return summarizeScans(scans)
}

function rebuildSharesOf({ index, archive }) {
  const read = new Set(index.prepare('SELECT DISTINCT session_id FROM session_turn').pluck().all())
  rebuildShares(archive, { isRead: (sessionId) => read.has(sessionId) })
}

// The generator writes runs but no agent files, and a run without one has no page to measure.
function addAgentThatRan(index, identity) {
  index
    .prepare(
      `INSERT OR REPLACE INTO agents (scope, source_path, name, description, status, fields)
       VALUES ('user', '/invented/agents/reviewer.md', 'reviewer', 'Invented', 'loaded', '[]')`
    )
    .run()
  const [agent] = listAgentActivity(index, identity).agents
  if (agent === undefined) throw new Error('No run was matched to the invented agent')
  return agent.key
}

// The longest preset. The year before is read too, for the comparison.
function yearReport(groupBy) {
  const year = NOW.getFullYear()
  const period = { kind: 'year', from: `${year}-01-01`, to: `${year}-12-31` }
  return { period, groupBy, project: null }
}

// What each request the window makes costs the main process, which can do nothing else meanwhile, and
// two parts of the scan worker's job that are worth a row of their own.
async function measureQueries(folders, profile, { withDiscovery }) {
  const { index, archive, identity: owner } = profile
  const identity = owner.identity()
  const agentKey = addAgentThatRan(index, identity)
  const queries = {
    skillsList: () => {
      const skills = listSkills(index, identity)
      return {
        skills,
        stale: findStaleSkillIds(index, archive, skills, identity),
        budget: composeContextBudget(getContextBudget(index), null, skills),
        usesSince: usageHistorySince(index)
      }
    },
    usageOverview: () => getUsageOverviewData(index, archive, identity, NOW),
    usageCalendar: () => getProjectUsageCalendar(archive, NOW.getUTCFullYear(), identity, NOW),
    usageReport: () => getUsageReport(index, identity, yearReport('project'), NOW),
    effortReport: () => getUsageReport(index, identity, yearReport('effort'), NOW),
    usageMcp: () => getMcpUsageStats(index, identity, NOW),
    agentActivity: () => listAgentActivity(index, identity),
    projectActivity: () => listProjectActivity(index, archive, identity, NOW),
    agentDetail: () => getAgentRunDetail(index, identity, agentKey),
    mcpList: () => listMcpServers(index, null, () => 'unknown'),
    pluginsList: () => listPlugins(index),
    projectMatching: () => owner.reconcile()
  }
  // Part of every scan that reads transcripts. Undone each time, so every run starts from the same rows.
  queries.shareRebuild = () => {
    archive.exec('BEGIN IMMEDIATE')
    try {
      rebuildSharesOf(profile)
    } finally {
      archive.exec('ROLLBACK')
    }
  }
  // The scan worker does this one too. It walks folders, so the size of the archive can't change it.
  if (withDiscovery)
    queries.projectDiscovery = () => {
      const { incomplete, projects } = discoverProjects(
        [folders.work],
        [],
        PROJECT_DISCOVERY_LIMITS,
        createGitRepos(owner.snapshot()),
        [],
        usageSessionPaths(index, archive)
      )
      if (incomplete || projects.length === 0) throw new Error('Project discovery was incomplete')
    }
  const results = {}
  for (const [name, run] of Object.entries(queries)) {
    run() // Prepared plans and page caches are warm in the app after its first request.
    const samples = await repeat(() => {
      const startedAt = performance.now()
      run()
      return performance.now() - startedAt
    }, QUERY_RUNS)
    results[name] = summarize(samples)
  }
  return results
}

function databaseSizes({ index, archive, databasePath, archivePath }) {
  const walMb = toMb(fileSize(`${databasePath}-wal`) + fileSize(`${archivePath}-wal`))
  index.pragma('main.wal_checkpoint(TRUNCATE)')
  archive.pragma('wal_checkpoint(TRUNCATE)')
  return { indexMb: toMb(fileSize(databasePath)), archiveMb: toMb(fileSize(archivePath)), walMb }
}

const memoryOf = ({ heapMb, memoryMb }) => ({ heapMb, memoryMb })

async function measureSize() {
  progress('writing invented data')
  const generatedAt = performance.now()
  const fixture = generateFixture(root, SIZES[size])
  const generatedMs = performance.now() - generatedAt
  useClaudeFolder(fixture)
  let expected = { ...fixture.counts }
  const loadBefore = await backgroundLoad()
  const scans = {}
  const memory = {}

  progress('first scans')
  let profile
  const firstScan = async (run, options) => {
    profile?.close()
    profile = createProfile(fixture, `profile-${run}`)
    const result = await scan(fixture, profile, options)
    assertScan(result, 'First scan')
    assertCounts(profile, expected, 'First scan')
    return result
  }
  memory.first = memoryOf(await firstScan('memory', { watchMemory: true }))
  scans.first = await repeatScan(runs, firstScan)
  profile.identity.reconcile()
  const databases = { new: databaseSizes(profile) }

  const countFirstScan = async () => {
    const fresh = createProfile(fixture, 'fresh')
    try {
      assertScan(await scan(fixture, fresh), 'First scan of the remaining files')
      return readCounts(fresh)
    } finally {
      fresh.close()
    }
  }
  const checked = (result, scenario) => {
    assertScan(result, scenario)
    assertCounts(profile, expected, scenario)
    return result
  }
  const rescan = async (scenario) => checked(await scan(fixture, profile), scenario)
  progress('rescans')
  scans.unchanged = await repeatScan(runs, () => rescan('Unchanged rescan'))
  const growing = fixture.transcripts.at(-1)
  let appended = 0
  const append = () => {
    appendTurn(growing, ++appended)
    expected.turns++
  }
  scans.oneChanged = await repeatScan(runs, () => {
    append()
    return rescan('One changed file')
  })
  const queries = { new: await measureQueries(fixture, profile, { withDiscovery: true }) }

  progress('deleted and damaged transcripts')
  let deleted = 0
  scans.oneDeleted = await repeatScan(runs, async () => {
    deleteTranscript(fixture.transcripts[deleted++])
    const result = await scan(fixture, profile)
    assertScan(result, 'One deleted file')
    const { sessions } = readCounts(profile)
    if (sessions !== expected.sessions - deleted)
      throw new Error('A deleted session is still indexed')
    return result
  })
  // The generator can't say which rows the deleted sessions shared with a fork. A first scan of what
  // is left can, and the rescans must have arrived at the same rows.
  expected = await countFirstScan()
  assertCounts(profile, expected, 'Deleted files')
  const damaged = addDamagedFiles(fixture, DEFAULT_TRANSCRIPT_LIMITS.maxRecords)
  scans.damagedFiles = await repeatScan(runs, async () => {
    const result = await scan(fixture, profile)
    assertScan(result, 'Damaged files', damaged)
    assertCounts(profile, expected, 'Damaged files')
    return result
  })
  damaged.remove()

  progress(`rescans with ${ARCHIVE_MONTHS} months of archive`)
  const archivedSessions = ageArchive(profile.archive, ARCHIVE_MONTHS - 1, DERIVED_TABLES)
  // The archive can outgrow the worker's memory limit. That is a result to report, not an error.
  const oldArchiveScan = await scan(fixture, profile, { watchMemory: true }).catch(reportFailure)
  if (oldArchiveScan.error === undefined) {
    memory.oldArchive = memoryOf(checked(oldArchiveScan, 'Memory with an old archive'))
    scans.unchangedOldArchive = await repeatScan(runs, () => rescan('Rescan with an old archive'))
  } else {
    // Or the queries below would read the shares of the new archive.
    profile.archive.transaction(() => rebuildSharesOf(profile))()
  }
  databases.oldArchive = databaseSizes(profile)
  queries.oldArchive = await measureQueries(fixture, profile, { withDiscovery: false })
  profile.close()

  return {
    size,
    fixture: {
      ...fixture.counts,
      transcriptsMb: toMb(fixture.bytes),
      archivedSessions,
      generatedMs
    },
    load: { before: loadBefore, after: await backgroundLoad() },
    scans,
    oldArchiveError: oldArchiveScan.error,
    queries,
    memory,
    databases
  }
}

const HEADROOM = 0.95

// Each documented limit, reached on purpose. A probe says what happened; none is a pass or a fail.
async function measureLimits() {
  const probes = {}
  const probe = async (name, limit, prepare) => {
    progress(name)
    const folders = createFolders(join(root, name))
    const expect = prepare(folders)
    useClaudeFolder(folders)
    const profile = createProfile(folders, 'profile')
    const outcome = await scan(folders, profile, { watchMemory: true }).catch(reportFailure)
    const indexedSessions = profile.index
      .prepare('SELECT COUNT(*) FROM sessions_meta')
      .pluck()
      .get()
    profile.close()
    probes[name] = { limit, ...expect, indexedSessions, ...outcome }
  }
  const load = await backgroundLoad()
  const { maxRecords, maxRetainedBytes } = DEFAULT_TRANSCRIPT_LIMITS
  const transcriptIn = ({ config }) => {
    writeCrowdedProject({ config }, 1)
    return join(config, 'projects', 'crowded', 'long.jsonl')
  }
  await probe('transcriptRecords', maxRecords, (folders) => {
    const records = Math.floor(maxRecords * HEADROOM)
    writeLongTranscript(transcriptIn(folders), records, 0)
    return { sessions: 2, records }
  })
  await probe('transcriptBytes', maxRetainedBytes, (folders) => {
    const textLength = 10_000
    const records = Math.floor((maxRetainedBytes * HEADROOM) / (textLength + 250))
    writeLongTranscript(transcriptIn(folders), records, textLength)
    return { sessions: 2, records }
  })
  await probe('projectFolderEntries', MAX_DIRECTORY_ENTRIES, (folders) => {
    writeCrowdedProject(folders, MAX_DIRECTORY_ENTRIES + 1)
    return { sessions: MAX_DIRECTORY_ENTRIES + 1 }
  })
  await probe('discoveryFolders', PROJECT_DISCOVERY_LIMITS.maxDirectories, (folders) => {
    writeFolders(folders.work, PROJECT_DISCOVERY_LIMITS.maxDirectories)
    return { sessions: 0 }
  })
  return { size, load: { before: load, after: await backgroundLoad() }, probes }
}

const result = size === 'limits' ? await measureLimits() : await measureSize()
writeFileSync(
  resultFile,
  JSON.stringify({
    ...result,
    limits: { ...SCAN_TIME_LIMITS, heapMb: SCAN_HEAP_LIMIT_MB },
    runtime: {
      electron: process.versions.electron,
      node: process.versions.node,
      v8: process.versions.v8
    }
  })
)
