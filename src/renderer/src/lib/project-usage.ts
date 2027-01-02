import type { SkillStatsWindowKey, UsageOverview } from '../../../shared/ipc'
import { normalizeProjectPath } from '../../../shared/project-path'
import {
  projectUsage,
  type ProjectUsage,
  type WorkspaceProject
} from '../../../shared/project-workspace'

export const USAGE_WINDOW_KEY = { '24h': 'last24h', '7d': 'last7d', '30d': 'last30d' } as const

interface ProjectUsageRow {
  startAt: string
  prompts: number | null
  tokens: number | null
  costUsd: number | null
}

export function projectUsageDetail(
  project: WorkspaceProject,
  overview: UsageOverview,
  period: SkillStatsWindowKey
): { summary: ProjectUsage; rows: ProjectUsageRow[] } | null {
  const key = USAGE_WINDOW_KEY[period]
  const summary = projectUsage(project, overview, key)
  if (!summary) return null

  const path = normalizeProjectPath(project.path)
  const matches = (candidate: string): boolean => normalizeProjectPath(candidate) === path
  const activity = overview.activity[key]
  const cost = overview.cost?.[key]
  const hourly = period === '24h'
  const buckets = hourly ? overview.activity.last24h.hourlyTrend : activity.byDay
  // All three series share the same clipped starts, even on a daylight saving change.
  // Their last end times can differ by a millisecond.
  const tokens = new Map(
    overview.tokens[key].trend.map((bucket) => [bucket.startAt, bucket.byProject])
  )
  const costs = new Map(
    (hourly ? cost?.byHourChronological : cost?.byDay)?.map((bucket) => [
      bucket.startAt,
      bucket.byProject
    ])
  )
  const rows: ProjectUsageRow[] = []
  for (const { startAt, coverage, byProject } of buckets) {
    const prompts =
      (coverage ?? summary.coverage) === 'unavailable'
        ? null
        : (byProject.find((row) => matches(row.project))?.count ?? 0)
    const total = tokens.get(startAt)?.find((row) => matches(row.key))?.tokens.total ?? null
    const costUsd = costs.get(startAt)?.find((row) => matches(row.project))?.costUsd ?? null
    if (prompts || total !== null || costUsd !== null)
      rows.push({ startAt, prompts, tokens: total, costUsd })
  }
  return { summary, rows: rows.reverse() }
}
