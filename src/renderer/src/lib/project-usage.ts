import { isMinimumCost } from '../components/usage/minimum-usd'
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
  isCostMinimum: boolean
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
  // Days are matched by local date: where daylight saving starts at midnight, prompt and cost
  // days go on starting an hour late, and token days don't. Hours share the same starts.
  const buckets =
    period === '24h'
      ? overview.activity.last24h.hourlyTrend.map((hour) => ({ ...hour, key: hour.startAt }))
      : activity.byDay.map((day) => ({ ...day, key: day.date }))
  const costBuckets =
    period === '24h'
      ? cost?.byHourChronological.map((hour) => ({ ...hour, key: hour.startAt }))
      : cost?.byDay.map((day) => ({ ...day, key: day.date }))
  const tokens = new Map(overview.tokens[key].trend.map((bucket) => [bucket.key, bucket]))
  const costs = new Map(costBuckets?.map((bucket) => [bucket.key, bucket]))
  const rows: ProjectUsageRow[] = []
  for (const bucket of buckets) {
    const prompts =
      (bucket.coverage ?? summary.coverage) === 'unavailable'
        ? null
        : (bucket.byProject.find((row) => matches(row.project))?.count ?? 0)
    const total =
      tokens.get(bucket.key)?.byProject.find((row) => matches(row.key))?.tokens.total ?? null
    const costBucket = costs.get(bucket.key)
    const costUsd = costBucket?.byProject.find((row) => matches(row.project))?.costUsd ?? null
    if (prompts || total !== null || costUsd !== null)
      rows.push({
        startAt: bucket.startAt,
        prompts,
        tokens: total,
        costUsd,
        isCostMinimum: costBucket !== undefined && isMinimumCost(costBucket)
      })
  }
  return { summary, rows: rows.reverse() }
}
