import { STEADY_SPREAD } from './statistics.mjs'

// Above this, something else was using the processor and the timings can't be a baseline.
const QUIET_CPU = 0.2

const SCAN_LABELS = {
  first: 'First scan',
  unchanged: 'Rescan, nothing changed',
  oneChanged: 'Rescan, one file changed',
  oneDeleted: 'Rescan, one file deleted',
  damagedFiles: 'Rescan, damaged and oversized files',
  unchangedOldArchive: 'Rescan, a year of archive'
}
const QUERY_LABELS = {
  skillsList: 'Skills list',
  usageOverview: 'Usage overview',
  usageCalendar: 'Usage calendar',
  usageMcp: 'Usage of MCP servers',
  agentActivity: 'Agent runs matched to agents',
  projectActivity: 'Sessions and last activity by project',
  usageReport: 'Usage report of a year',
  effortReport: 'Usage report of a year, by effort',
  agentDetail: 'One agent’s runs and tokens',
  mcpList: 'MCP servers list',
  pluginsList: 'Plugins list',
  projectMatching: 'Project matching',
  projectDiscovery: 'Project discovery (part of a scan)',
  shareRebuild: 'Token and cost shares rebuilt (part of a scan)'
}

const percent = (share) => `${Math.round(share * 100)}%`
export const formatMs = (ms) =>
  ms >= 1_000 ? `${(ms / 1_000).toFixed(1)} s` : `${ms >= 10 ? Math.round(ms) : ms.toFixed(1)} ms`
const formatMb = (mb) => `${mb.toFixed(1)} MB`

// A result may be published, and an error's own words can hold a path. measure.mjs prints those.
export function failureKind(message) {
  if (message.includes('memory limit')) return 'out of memory'
  if (message.includes('time limit')) return 'over the time limit'
  return 'unexpected error'
}

// Every timed value of a size as { key, label, summary }, in the order the table shows them.
export function timings({ scans = {}, queries = {} }) {
  return [
    ...Object.entries(scans).flatMap(([key, { wallMs, sources }]) => [
      { key: `scan.${key}`, label: SCAN_LABELS[key], summary: wallMs },
      {
        key: `scan.${key}.archive`,
        label: `${SCAN_LABELS[key]}: archive part`,
        summary: sources.archiveTokens
      }
    ]),
    ...Object.entries(queries).flatMap(([age, results]) =>
      Object.entries(results).map(([key, summary]) => ({
        key: `query.${age}.${key}`,
        label: `${QUERY_LABELS[key]}${age === 'oldArchive' ? ', a year of archive' : ''}`,
        summary
      }))
    )
  ]
}

export function overBudget(result, budgets) {
  const limits = budgets[result.size] ?? {}
  return timings(result)
    .filter(({ key, summary }) => limits[key] !== undefined && summary.median > limits[key])
    .map(({ key, label, summary }) => ({ label, medianMs: summary.median, budgetMs: limits[key] }))
}

const table = (headings, rows) =>
  [headings, headings.map(() => '---'), ...rows].map((cells) => `| ${cells.join(' | ')} |`)

function sizeReport(result, budgets) {
  const { fixture, memory, databases, limits, oldArchiveError } = result
  const budget = budgets[result.size] ?? {}
  const count = (value) => value.toLocaleString('en-US')
  return [
    `### ${result.size}: ${count(fixture.sessions)} sessions, ${count(fixture.turns)} responses, ` +
      `${count(fixture.skillCalls)} skill uses, ${count(fixture.mcpCalls)} MCP calls, ` +
      `${count(fixture.agentRuns)} agent runs, ` +
      `${formatMb(fixture.transcriptsMb)} of transcripts`,
    '',
    ...table(
      ['Measured', 'Median', 'Range', 'Spread', 'Runs', 'Budget'],
      timings(result).map(({ key, label, summary }) => [
        label,
        formatMs(summary.median),
        `${formatMs(summary.min)} to ${formatMs(summary.max)}`,
        `${percent(summary.spread)}${summary.spread > STEADY_SPREAD ? ' (unsteady)' : ''}`,
        summary.runs,
        budget[key] === undefined
          ? 'none'
          : `${formatMs(budget[key])}${summary.median > budget[key] ? ' **over**' : ''}`
      ])
    ),
    '',
    ...table(
      [
        'Memory and disk',
        'New archive',
        `A year of archive (${count(fixture.archivedSessions)} sessions)`
      ],
      [
        [
          `Scan worker heap (limit ${limits.heapMb} MB)`,
          formatMb(memory.first.heapMb),
          memory.oldArchive ? formatMb(memory.oldArchive.heapMb) : `scan failed: ${oldArchiveError}`
        ],
        [
          'Memory added by a scan',
          formatMb(memory.first.memoryMb),
          memory.oldArchive ? formatMb(memory.oldArchive.memoryMb) : 'unknown'
        ],
        ...[
          ['Index', 'indexMb'],
          ['Archive', 'archiveMb'],
          ['Write-ahead logs', 'walMb']
        ].map(([label, key]) => [
          label,
          formatMb(databases.new[key]),
          formatMb(databases.oldArchive[key])
        ])
      ]
    )
  ]
}

const reportedBy = ({ issues, failed, partial }) => [
  ...new Set(issues),
  ...failed.map((name) => `${name} failed`),
  ...partial.map((name) => `${name} partial`)
]

function limitsReport({ probes, limits }) {
  return [
    '### Limits, reached on purpose',
    '',
    ...table(
      ['Limit', 'Value', 'Scan', 'Worker heap', 'Sessions indexed', 'Reported'],
      Object.entries(probes).map(([name, probe]) => [
        name,
        probe.limit.toLocaleString('en-US'),
        probe.error ? 'failed' : formatMs(probe.wallMs),
        probe.error ? 'unknown' : `${formatMb(probe.heapMb)} of ${limits.heapMb} MB`,
        `${probe.indexedSessions} of ${probe.sessions}`,
        probe.error ?? (reportedBy(probe).join(', ') || 'nothing')
      ])
    )
  ]
}

function loadLine({ size, load }) {
  const busiest = Math.max(load.before.cpuBusy, load.after.cpuBusy)
  return (
    `- ${size}: other work used ${percent(load.before.cpuBusy)} of the processor before and ` +
    `${percent(load.after.cpuBusy)} after; ${load.before.freeMemoryMb} MB of memory was free.` +
    (busiest > QUIET_CPU ? ' **Not quiet enough for a baseline.**' : '')
  )
}

export function toMarkdown({ machine, results }, budgets) {
  return [
    '## Megatron benchmark',
    '',
    `${machine.label}: ${machine.cpu}, ${machine.cores} cores, ${machine.memoryGb} GB, ` +
      `${machine.platform} ${machine.osRelease} ${machine.arch}, Electron ${results[0].runtime.electron}, ` +
      `commit ${machine.commit}`,
    '',
    ...results.map(loadLine),
    ...results.flatMap((result) => [
      '',
      ...(result.probes ? limitsReport(result) : sizeReport(result, budgets))
    ]),
    ''
  ].join('\n')
}
