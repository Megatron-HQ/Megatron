import type Database from 'better-sqlite3'
import { UNATTRIBUTED_COST_MODEL } from '../../shared/ipc'
import { readKnownCosts, type CostShare, type KnownCosts, type KnownLineage } from './known-costs'
import type { CostDay, CostHour, CostStats, CostWindow } from '../../shared/ipc'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const COST_EPSILON = 0.000001

type TimedCostRow = CostShare & { lineage: KnownLineage }

function localDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function summarizeShares(
  rows: TimedCostRow[]
): Pick<
  CostWindow,
  | 'totalCostUsd'
  | 'pricedSessionCount'
  | 'hasUnknownModelCost'
  | 'hasEstimatedCost'
  | 'hasPartialCost'
  | 'byModel'
  | 'byProject'
> {
  const models = new Map<string, number>()
  const projects = new Map<string, number>()
  const sessions = new Set<string>()
  let totalCostUsd = 0
  let hasUnknownModelCost = false
  let hasEstimatedCost = false
  let hasPartialCost = false
  for (const row of rows) {
    const model = row.model ?? UNATTRIBUTED_COST_MODEL
    models.set(model, (models.get(model) ?? 0) + row.costUsd)
    const project = row.project ?? row.lineage.project
    projects.set(project, (projects.get(project) ?? 0) + row.costUsd)
    sessions.add(row.lineageId)
    totalCostUsd += row.costUsd
    hasUnknownModelCost ||= row.lineage.hasUnknownModelCost
    hasEstimatedCost ||= row.lineage.isEstimate
    hasPartialCost ||= row.lineage.isPartial
  }
  return {
    totalCostUsd,
    pricedSessionCount: sessions.size,
    hasUnknownModelCost,
    hasEstimatedCost,
    hasPartialCost,
    byModel: [...models]
      .map(([model, costUsd]) => ({ model, costUsd }))
      .sort((a, b) => b.costUsd - a.costUsd || a.model.localeCompare(b.model)),
    byProject: [...projects]
      .map(([project, costUsd]) => ({ project, costUsd }))
      .sort((a, b) => b.costUsd - a.costUsd || a.project.localeCompare(b.project))
  }
}

function buildDailyCost(rows: TimedCostRow[], startAt: Date, endAt: Date): CostDay[] {
  const rowsByDate = new Map<string, TimedCostRow[]>()
  for (const row of rows) {
    const key = localDateKey(new Date(row.allocatedAt))
    const dayRows = rowsByDate.get(key) ?? []
    dayRows.push(row)
    rowsByDate.set(key, dayRows)
  }
  const cursor = new Date(startAt)
  cursor.setHours(0, 0, 0, 0)
  const buckets: CostDay[] = []
  while (cursor < endAt) {
    const nextDay = new Date(cursor)
    nextDay.setDate(nextDay.getDate() + 1)
    const date = localDateKey(cursor)
    const summary = summarizeShares(rowsByDate.get(date) ?? [])
    buckets.push({
      date,
      weekday: cursor.getDay(),
      costUsd: summary.totalCostUsd,
      pricedSessionCount: summary.pricedSessionCount,
      hasUnknownModelCost: summary.hasUnknownModelCost,
      hasEstimatedCost: summary.hasEstimatedCost,
      hasPartialCost: summary.hasPartialCost,
      byModel: summary.byModel,
      byProject: summary.byProject,
      startAt: new Date(Math.max(cursor.getTime(), startAt.getTime())).toISOString(),
      endAt: new Date(Math.min(nextDay.getTime(), endAt.getTime())).toISOString(),
      partial: cursor < startAt || nextDay > endAt
    })
    cursor.setTime(nextDay.getTime())
  }
  return buckets
}

function buildHourlyCost(rows: TimedCostRow[], startAt: Date, endAt: Date): CostHour[] {
  const rowsByHour = Array.from({ length: 24 }, () => [] as TimedCostRow[])
  for (const row of rows) {
    const index = Math.min(
      23,
      Math.floor((new Date(row.allocatedAt).getTime() - startAt.getTime()) / HOUR_MS)
    )
    rowsByHour[index].push(row)
  }
  return rowsByHour.map((hourRows, index) => {
    const { totalCostUsd, ...details } = summarizeShares(hourRows)
    return {
      startAt: new Date(startAt.getTime() + index * HOUR_MS).toISOString(),
      endAt: new Date(
        index === 23 ? endAt.getTime() : startAt.getTime() + (index + 1) * HOUR_MS
      ).toISOString(),
      costUsd: totalCostUsd,
      ...details
    }
  })
}

function buildCostWindow(rows: TimedCostRow[], now: Date, days: 1 | 7 | 30): CostWindow {
  const startAt = new Date(now.getTime() - days * DAY_MS)
  const endAt = new Date(now.getTime() + 1)
  const inWindow = rows.filter(
    (row) =>
      Number.isFinite(row.costUsd) &&
      row.costUsd >= 0 &&
      new Date(row.allocatedAt) >= startAt &&
      new Date(row.allocatedAt) < endAt
  )
  const byHourWeekday = Array.from({ length: 7 }, () => Array<number>(24).fill(0))
  for (const row of inWindow) {
    const timestamp = new Date(row.allocatedAt)
    byHourWeekday[timestamp.getDay()][timestamp.getHours()] += row.costUsd
  }
  return {
    days,
    startAt: startAt.toISOString(),
    endAt: endAt.toISOString(),
    ...summarizeShares(inWindow),
    byDay: days === 1 ? [] : buildDailyCost(inWindow, startAt, endAt),
    byHourChronological: days === 1 ? buildHourlyCost(inWindow, startAt, endAt) : [],
    byHourWeekday,
    byHour: Array.from({ length: 24 }, (_, hour) =>
      byHourWeekday.reduce((sum, row) => sum + row[hour], 0)
    ),
    byWeekday: byHourWeekday.map((row) => row.reduce((sum, value) => sum + value, 0))
  }
}

export function costHistoryStart(now: Date): string {
  return new Date(now.getTime() - 30 * DAY_MS).toISOString()
}

export function getCostStats(
  db: Database.Database,
  now: Date = new Date(),
  costs: KnownCosts = readKnownCosts(db, costHistoryStart(now))
): CostStats | null {
  const lineages = [...costs.lineages.values()]
  if (costs.lineageOf.size === 0) return null

  const startOf = (id: string): string => costs.sessions.get(id)!.startedAt
  const trackedSince = [...costs.recorded]
    .map(startOf)
    .reduce((earliest, start) => (start < earliest ? start : earliest))
  const undated = lineages
    .map((lineage) => Math.max(0, lineage.totalCostUsd - lineage.timedCostUsd))
    .filter((amount) => amount > COST_EPSILON)
  const rows = costs.shares
    .filter((share) => share.costUsd > 0 && share.allocatedAt <= now.toISOString())
    .map((share) => ({ ...share, lineage: costs.lineages.get(share.lineageId)! }))
  const sessions = [...costs.sessions]

  return {
    trackedSince,
    totalTrackedCostUsd: lineages.reduce((sum, lineage) => sum + lineage.totalCostUsd, 0),
    pricedSessionCount: lineages.length,
    preTrackingSessionCount: sessions.filter(([, { startedAt }]) => startedAt < trackedSince)
      .length,
    unusableSessionCount: sessions.filter(
      ([id, { startedAt, isContinued }]) =>
        startedAt >= trackedSince && !isContinued && !costs.lineageOf.has(id)
    ).length,
    undatedCostUsd: undated.reduce((sum, amount) => sum + amount, 0),
    undatedSessionCount: undated.length,
    last24h: buildCostWindow(rows, now, 1),
    last7d: buildCostWindow(rows, now, 7),
    last30d: buildCostWindow(rows, now, 30)
  }
}
