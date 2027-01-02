import type { HistoryCoverage, TokenCounts } from './ipc'
import { isReportPeriod, type ReportPeriod } from './report-period'

const REPORT_GROUPINGS = ['project', 'model', 'effort'] as const
export type ReportGrouping = (typeof REPORT_GROUPINGS)[number]

export interface UsageReportRequest {
  period: ReportPeriod
  groupBy: ReportGrouping
  project: string | null // a project's path as reports name it; null for all of them
}

// Prompts come from Claude Code's prompt history and the rest from transcripts, which reach back
// differently. The counters that tokens and cost come from began later still.
export interface ReportCoverage {
  prompts: HistoryCoverage
  tokens: HistoryCoverage
  cost: HistoryCoverage
  responses: HistoryCoverage
}

export interface ReportCost {
  usd: number
  hasUnknownModelCost: boolean
  hasEstimatedCost: boolean
  hasPartialCost: boolean
}

// Null is unknown, never zero: nothing is recorded, in a time Megatron didn't fully observe or for
// work that Claude Code wrote no counter for.
export interface ReportFigures {
  prompts: number | null
  tokens: TokenCounts | null
  cost: ReportCost | null
}

// Read only for a report by effort. Counted from single responses, so their output is close to the
// tokens above but not the same.
export interface ReportResponses {
  count: number
  outputTokens: number
}

// Stands in for a project's path: each folderless chat in the Claude app has a folder of its own, so
// they share one group.
export const CLAUDE_APP_CHATS_GROUP = 'claude-app-chats'

// A figure that isn't recorded by this grouping is null: prompts have no model, and only responses
// have an effort.
export interface ReportGroup extends ReportFigures {
  key: string // a project's path ('' when unknown, or the chats), a model or an EffortBucket
  responses: ReportResponses | null
}

export interface ReportBucket extends ReportFigures {
  key: string // the local date it starts on
  startAt: string
  endAt: string
  isRunning: boolean
  coverage: ReportCoverage
}

export interface ReportSpan extends ReportFigures {
  startAt: string
  endAt: string // exclusive, and no later than just after the report was made
  responses: ReportResponses | null
  coverage: ReportCoverage
  // Active in this time. Not a gap in coverage: a session that is still open has no counter yet.
  sessionsWithoutCost: number
}

export interface UsageReport extends ReportSpan {
  isRunning: boolean
  groups: ReportGroup[]
  others: (Omit<ReportGroup, 'key'> & { count: number }) | null // the groups past the limit
  bucketSize: 'day' | 'month'
  trend: ReportBucket[]
  previous: ReportSpan
  costSince: string | null // the first session with a recorded cost
  // Known, but at no known time, so in no period at all. Null for one project.
  undated: { tokens: number; costUsd: number } | null
}

const MAX_PROJECT_LENGTH = 4096
const REQUEST_KEYS = ['groupBy', 'period', 'project']

export function isUsageReportRequest(value: unknown): value is UsageReportRequest {
  if (value === null || typeof value !== 'object') return false
  if (Object.keys(value).sort().join() !== REQUEST_KEYS.join()) return false
  const { period, groupBy, project } = value as Record<string, unknown>
  return (
    isReportPeriod(period) &&
    REPORT_GROUPINGS.some((grouping) => grouping === groupBy) &&
    (project === null || (typeof project === 'string' && project.length <= MAX_PROJECT_LENGTH))
  )
}
