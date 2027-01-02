import type Database from 'better-sqlite3'
import { UNATTRIBUTED_COST_MODEL, type HistoryCoverage, type TokenCounts } from '../../shared/ipc'
import type { ProjectIdentity } from '../../shared/project-identity'
import {
  addDays,
  dateFrom,
  localDate,
  periodBounds,
  previousBounds,
  type PeriodBounds
} from '../../shared/report-period'
import type {
  ReportBucket,
  ReportCost,
  ReportCoverage,
  ReportFigures,
  ReportGroup,
  ReportGrouping,
  ReportResponses,
  ReportSpan,
  UsageReport,
  UsageReportRequest
} from '../../shared/usage-report'
import { knownResponsesSql } from './known-calls'
import { readKnownCosts, type KnownCosts } from './known-costs'
import { EFFORT_ORDER, effortBucket } from './queries'
import { historyCoverage, type CoverageRange } from './usage-history-queries'

const MAX_GROUPS = 100
const MAX_DAY_BUCKETS = 92
const DAY_MS = 24 * 60 * 60 * 1000
const COST_EPSILON = 0.000001

interface PromptRow {
  project: string
  count: number
}
interface TokenRow extends Omit<TokenCounts, 'total'> {
  project: string
  model: string
}
interface ResponseRow extends ReportResponses {
  project: string | null
  effort: string | null
}
interface CostRow extends ReportCost {
  project: string
  model: string | null
  allocatedAt: string
}
interface TimedRows {
  prompts: PromptRow[]
  tokens: TokenRow[]
  cost: CostRow[]
}
interface GroupRows extends TimedRows {
  responses: ResponseRow[]
}

interface Interval {
  start: Date
  end: Date
}

function sumPrompts(rows: PromptRow[]): number {
  return rows.reduce((sum, { count }) => sum + count, 0)
}

function sumTokens(rows: TokenRow[]): TokenCounts {
  const sum = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
  for (const { input, output, cacheRead, cacheWrite } of rows) {
    sum.input += input
    sum.output += output
    sum.cacheRead += cacheRead
    sum.cacheWrite += cacheWrite
    sum.total += input + output + cacheRead + cacheWrite
  }
  return sum
}

function sumCost(rows: CostRow[]): ReportCost {
  return {
    usd: rows.reduce((sum, { usd }) => sum + usd, 0),
    hasUnknownModelCost: rows.some((row) => row.hasUnknownModelCost),
    hasEstimatedCost: rows.some((row) => row.hasEstimatedCost),
    hasPartialCost: rows.some((row) => row.hasPartialCost)
  }
}

function sumResponses(rows: ResponseRow[]): ReportResponses {
  return {
    count: rows.reduce((sum, { count }) => sum + count, 0),
    outputTokens: rows.reduce((sum, { outputTokens }) => sum + outputTokens, 0)
  }
}

// Nothing recorded means zero only where everything was observed.
function known<Row, Sum>(
  rows: Row[],
  coverage: HistoryCoverage,
  sum: (rows: Row[]) => Sum
): Sum | null {
  return rows.length > 0 || coverage === 'available' ? sum(rows) : null
}

function combine(parts: TimedRows[]): TimedRows {
  return {
    prompts: parts.flatMap(({ prompts }) => prompts),
    tokens: parts.flatMap(({ tokens }) => tokens),
    cost: parts.flatMap(({ cost }) => cost)
  }
}

function figures({ prompts, tokens, cost }: TimedRows, coverage: ReportCoverage): ReportFigures {
  return {
    prompts: known(prompts, coverage.prompts, sumPrompts),
    tokens: known(tokens, coverage.usage, sumTokens),
    cost: known(cost, coverage.cost, sumCost)
  }
}

// Days up to a quarter, months beyond it, so that a long period stays readable and bounded.
function bucketsOf(start: Date, last: Date): { size: 'day' | 'month'; starts: Date[] } {
  const isShort = (last.getTime() - start.getTime()) / DAY_MS < MAX_DAY_BUCKETS + 0.5
  const next = (date: Date): Date =>
    isShort ? addDays(date, 1) : new Date(date.getFullYear(), date.getMonth() + 1, 1)
  const starts: Date[] = []
  for (let cursor = start; cursor < last; cursor = next(cursor)) starts.push(cursor)
  return { size: isShort ? 'day' : 'month', starts }
}

class ReportReader {
  private readonly promptRanges: CoverageRange[]
  private readonly usageRanges: CoverageRange[]
  private readonly costs: KnownCosts
  private readonly costRows: CostRow[] // oldest first
  private readonly project: string | null
  private readonly byEffort: boolean
  readonly costSince: string | null

  constructor(
    private readonly db: Database.Database,
    private readonly projectOf: (path: string) => string,
    { project, groupBy }: UsageReportRequest,
    private readonly now: Date,
    since: Date
  ) {
    this.project = project
    this.byEffort = groupBy === 'effort'
    this.promptRanges = this.ranges('history_coverage')
    this.usageRanges = this.ranges('history_transcript_coverage')
    this.costs = readKnownCosts(db, since.toISOString())
    this.costSince = [...this.costs.recorded]
      .map((id) => this.costs.sessions.get(id)!.startedAt)
      .reduce<string | null>((first, at) => (first === null || at < first ? at : first), null)
    this.costRows = this.costs.shares
      .filter(({ costUsd }) => Number.isFinite(costUsd) && costUsd > 0)
      .map((share) => {
        const lineage = this.costs.lineages.get(share.lineageId)!
        return {
          project: projectOf(share.project ?? lineage.project),
          model: share.model,
          allocatedAt: share.allocatedAt,
          usd: share.costUsd,
          hasUnknownModelCost: lineage.hasUnknownModelCost,
          hasEstimatedCost: lineage.isEstimate,
          hasPartialCost: lineage.isPartial
        }
      })
      .filter((row) => this.isIncluded(row.project))
  }

  private ranges(table: 'history_coverage' | 'history_transcript_coverage'): CoverageRange[] {
    return this.db.prepare(`SELECT * FROM ${table} ORDER BY start_at`).all() as CoverageRange[]
  }

  private isIncluded(project: string): boolean {
    return this.project === null || project === this.project
  }

  private rowsIn<Row extends { project: string | null }>(
    sql: string,
    { start, end }: Interval
  ): Array<Row & { project: string }> {
    if (start >= end) return []
    return (this.db.prepare(sql).all(start.toISOString(), end.toISOString()) as Row[])
      .map((row) => ({ ...row, project: this.projectOf(row.project ?? '') }))
      .filter((row) => this.isIncluded(row.project))
  }

  rows(interval: Interval): TimedRows {
    const [start, end] = [interval.start.toISOString(), interval.end.toISOString()]
    return {
      prompts: this.rowsIn(
        `SELECT project, SUM(copies) AS count FROM history_prompts
         WHERE typed_at >= ? AND typed_at < ? AND is_slash_command = 0 GROUP BY project`,
        interval
      ),
      tokens: this.rowsIn(
        `SELECT project, model, SUM(input_tokens) AS input, SUM(output_tokens) AS output,
           SUM(cache_read_tokens) AS cacheRead, SUM(cache_creation_tokens) AS cacheWrite
         FROM history_token_shares WHERE allocated_at >= ? AND allocated_at < ?
         GROUP BY project, model`,
        interval
      ),
      cost: this.costRows.slice(this.firstCostFrom(start), this.firstCostFrom(end))
    }
  }

  private firstCostFrom(time: string): number {
    let [low, high] = [0, this.costRows.length]
    while (low < high) {
      const middle = (low + high) >> 1
      if (this.costRows[middle].allocatedAt < time) low = middle + 1
      else high = middle
    }
    return low
  }

  // Finding a response by its time means going through all of them, so they are read only when needed
  // and once for a whole period. That is most of the time a report by effort takes.
  private responses(interval: Interval): ResponseRow[] {
    if (!this.byEffort) return []
    return this.rowsIn<ResponseRow>(
      `SELECT ${this.project === null ? 'NULL AS project' : 'project'}, effort, COUNT(*) AS count,
         SUM(output_tokens) AS outputTokens
       FROM ${knownResponsesSql(this.db, { withProject: this.project !== null })}
       WHERE invoked_at >= ? AND invoked_at < ? GROUP BY ${this.project === null ? '' : 'project,'} effort`,
      interval
    )
  }

  coverage(interval: Interval): ReportCoverage {
    const usage = this.coverageIn(this.usageRanges, interval)
    return {
      prompts: this.coverageIn(this.promptRanges, interval),
      usage,
      cost: this.costCoverage(interval, usage)
    }
  }

  // What was typed since today's last Scan isn't missing, only not read yet.
  private coverageIn(ranges: CoverageRange[], { start, end }: Interval): HistoryCoverage {
    const lastRead = new Date(ranges.at(-1)?.end_at ?? 0)
    const wasReadToday = localDate(lastRead) === localDate(this.now)
    const isOpen = end > this.now && start < lastRead
    return historyCoverage(start, wasReadToday && isOpen ? lastRead : end, ranges, this.now)
  }

  // Claude Code began to record cost long after it began to keep transcripts.
  private costCoverage({ start, end }: Interval, usage: HistoryCoverage): HistoryCoverage {
    if (usage === 'future' || usage === 'unavailable') return usage
    if (this.costSince === null || end.toISOString() <= this.costSince) return 'unavailable'
    return start.toISOString() < this.costSince ? 'partial' : usage
  }

  span(interval: Interval, timed: TimedRows): { span: ReportSpan; rows: GroupRows } {
    const coverage = this.coverage(interval)
    const rows = { ...timed, responses: this.responses(interval) }
    const span = {
      startAt: interval.start.toISOString(),
      endAt: interval.end.toISOString(),
      ...figures(rows, coverage),
      responses: this.byEffort ? known(rows.responses, coverage.usage, sumResponses) : null,
      coverage
    }
    return { span, rows }
  }

  sessionsWithoutCost({ start, end }: Interval): number {
    const [from, until] = [start.toISOString(), end.toISOString()]
    return [...this.costs.sessions].filter(
      ([id, { project, startedAt, isContinued }]) =>
        startedAt >= from &&
        startedAt < until &&
        !isContinued &&
        !this.costs.lineageOf.has(id) &&
        this.isIncluded(this.projectOf(project))
    ).length
  }

  undated(): UsageReport['undated'] {
    if (this.project !== null) return null
    const tokens = this.db
      .prepare(
        `SELECT COALESCE(SUM(input_tokens + output_tokens + cache_read_tokens
           + cache_creation_tokens), 0) FROM history_undated_tokens`
      )
      .pluck()
      .get() as number
    const costUsd = [...this.costs.lineages.values()]
      .map(({ totalCostUsd, timedCostUsd }) => totalCostUsd - timedCostUsd)
      .filter((amount) => amount > COST_EPSILON)
      .reduce((sum, amount) => sum + amount, 0)
    return { tokens, costUsd }
  }
}

function groupRows(
  { prompts, tokens, cost, responses }: GroupRows,
  groupBy: ReportGrouping
): Map<string, GroupRows> {
  const groups = new Map<string, GroupRows>()
  const groupOf = (key: string): GroupRows => {
    const group = groups.get(key) ?? { prompts: [], tokens: [], cost: [], responses: [] }
    groups.set(key, group)
    return group
  }
  if (groupBy === 'effort') {
    for (const row of responses) groupOf(effortBucket(row.effort)).responses.push(row)
    return groups
  }
  const keyOf = (row: { project: string | null; model: string | null }): string =>
    groupBy === 'project' ? (row.project ?? '') : (row.model ?? UNATTRIBUTED_COST_MODEL)
  if (groupBy === 'project') for (const row of prompts) groupOf(row.project).prompts.push(row)
  for (const row of tokens) groupOf(keyOf(row)).tokens.push(row)
  for (const row of cost) groupOf(keyOf(row)).cost.push(row)
  return groups
}

function groupFigures(
  rows: GroupRows,
  groupBy: ReportGrouping,
  coverage: ReportCoverage
): Omit<ReportGroup, 'key'> {
  const { prompts, tokens, cost } = figures(rows, coverage)
  return {
    prompts: groupBy === 'project' ? prompts : null,
    tokens: groupBy === 'effort' ? null : tokens,
    cost: groupBy === 'effort' ? null : cost,
    responses: groupBy === 'effort' ? known(rows.responses, coverage.usage, sumResponses) : null
  }
}

function compareGroups(groupBy: ReportGrouping): (a: ReportGroup, b: ReportGroup) => number {
  const position = ({ key }: ReportGroup): number =>
    EFFORT_ORDER.findIndex((effort) => effort === key)
  if (groupBy === 'effort') return (a, b) => position(a) - position(b)
  return (a, b) =>
    (b.tokens?.total ?? 0) - (a.tokens?.total ?? 0) ||
    (b.cost?.usd ?? 0) - (a.cost?.usd ?? 0) ||
    (b.prompts ?? 0) - (a.prompts ?? 0) ||
    a.key.localeCompare(b.key)
}

function reportGroups(
  rows: GroupRows,
  groupBy: ReportGrouping,
  coverage: ReportCoverage
): Pick<UsageReport, 'groups' | 'others'> {
  const grouped = groupRows(rows, groupBy)
  const groups = [...grouped]
    .map(([key, group]) => ({ key, ...groupFigures(group, groupBy, coverage) }))
    .sort(compareGroups(groupBy))
  const past = groups.slice(MAX_GROUPS).map(({ key }) => grouped.get(key)!)
  if (past.length === 0) return { groups, others: null }
  const together = { ...combine(past), responses: past.flatMap(({ responses }) => responses) }
  return {
    groups: groups.slice(0, MAX_GROUPS),
    others: { count: past.length, ...groupFigures(together, groupBy, coverage) }
  }
}

function reportTrend(
  reader: ReportReader,
  { start, end }: PeriodBounds,
  last: Date,
  now: Date
): Pick<UsageReport, 'bucketSize' | 'trend'> & { rows: TimedRows } {
  const { size, starts } = bucketsOf(start, last)
  const parts: TimedRows[] = []
  const trend = starts.map((from, position): ReportBucket => {
    const until = starts[position + 1] ?? last
    // A bucket still to come holds no time, and one that is running ends with the period.
    const interval = { start: from, end: from > now ? from : until < end ? until : end }
    const coverage = reader.coverage(interval)
    const rows = reader.rows(interval)
    parts.push(rows)
    return {
      key: localDate(from),
      startAt: from.toISOString(),
      endAt: interval.end.toISOString(),
      isRunning: from <= now && until > now,
      ...figures(rows, coverage),
      coverage
    }
  })
  return { bucketSize: size, trend, rows: combine(parts) }
}

// The total and the groups are sums of the rows behind the bars, so all three always agree. Needs the
// usage archive attached to the index (known-calls.ts).
export function getUsageReport(
  index: Database.Database,
  identity: ProjectIdentity,
  request: UsageReportRequest,
  now: Date = new Date()
): UsageReport {
  const bounds = periodBounds(request.period, now)
  const before = previousBounds(request.period, now)
  const last = addDays(dateFrom(request.period.to), 1)
  const projectOf = (path: string): string => identity.usageProjectOf(path)?.path ?? path
  // One snapshot, so a Scan writing meanwhile can't make the figures disagree.
  return index.transaction((): UsageReport => {
    const reader = new ReportReader(index, projectOf, request, now, before.start)
    const { rows: timed, ...trend } = reportTrend(reader, bounds, last, now)
    const { span, rows } = reader.span(bounds, timed)
    return {
      ...span,
      isRunning: bounds.isRunning,
      ...reportGroups(rows, request.groupBy, span.coverage),
      ...trend,
      previous: reader.span(before, reader.rows(before)).span,
      costSince: reader.costSince,
      sessionsWithoutCost: reader.sessionsWithoutCost(bounds),
      undated: reader.undated()
    }
  })()
}
