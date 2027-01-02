import { describe, expect, it } from 'vitest'
import type { UsageOverview } from '../../../shared/ipc'
import type { WorkspaceProject } from '../../../shared/project-workspace'
import { projectUsageDetail } from './project-usage'

const project: WorkspaceProject = {
  id: 'work',
  usageProjectId: 'work',
  path: 'C:\\Work\\App',
  label: 'App',
  state: 'ready',
  isRepository: true,
  worktrees: []
}
const work = 'c:/work/app'
const other = 'C:/Personal/App'
const tokens = { input: 10, output: 2, cacheRead: 5, cacheWrite: 0, total: 17 }
const first = '2027-01-01T18:00:00.000Z'
const second = '2027-01-02T00:00:00.000Z'
const third = '2027-01-03T00:00:00.000Z'
const prompts = [
  { project: other, count: 70 },
  { project: work, count: 3 }
]
const spending = [
  { project: other, costUsd: 99 },
  { project: work, costUsd: 0.25 }
]
const exact = { hasPartialCost: false, hasEstimatedCost: false }
const missing = { hasPartialCost: true, hasEstimatedCost: false }
const breakdown = [
  { key: other, tokens: { ...tokens, total: 999 } },
  { key: work, tokens }
]

const overview = {
  activity: {
    last7d: {
      coverage: 'partial',
      byProject: prompts,
      byDay: [
        { date: '2027-01-01', startAt: first, coverage: 'partial', byProject: prompts },
        { date: '2027-01-02', startAt: second, coverage: 'available', byProject: [] },
        { date: '2027-01-03', startAt: third, coverage: 'available', byProject: [prompts[0]] }
      ]
    },
    last24h: {
      coverage: 'unavailable',
      byProject: [],
      byDay: [],
      hourlyTrend: [{ startAt: second, byProject: [] }]
    }
  },
  tokens: {
    last7d: {
      byProject: breakdown,
      trend: [
        { key: '2027-01-01', startAt: first, byProject: [breakdown[0]] },
        { key: '2027-01-02', startAt: second, byProject: breakdown },
        { key: '2027-01-03', startAt: third, byProject: [] }
      ]
    },
    last24h: {
      byProject: breakdown,
      trend: [{ key: second, startAt: second, byProject: breakdown }]
    }
  },
  cost: {
    last7d: {
      byProject: spending,
      ...missing,
      byDay: [
        { date: '2027-01-01', startAt: first, byProject: spending, ...exact },
        { date: '2027-01-02', startAt: second, byProject: [spending[0]], ...missing },
        { date: '2027-01-03', startAt: third, byProject: [], ...exact }
      ]
    },
    last24h: {
      byProject: [{ project: work, costUsd: 0 }],
      byHourChronological: [
        { startAt: second, byProject: [{ project: work, costUsd: 0 }], ...missing }
      ]
    }
  }
} as unknown as UsageOverview

describe('usage opened from a project', () => {
  it('keeps only this checkout, including days with tokens but no prompts, newest first', () => {
    const detail = projectUsageDetail(project, overview, '7d')
    expect(detail?.summary).toEqual({ coverage: 'partial', prompts: 3, tokens, costUsd: 0.25 })
    expect(detail?.rows).toEqual([
      { startAt: second, prompts: 0, tokens: 17, costUsd: null, isCostMinimum: true },
      { startAt: first, prompts: 3, tokens: null, costUsd: 0.25, isCostMinimum: false }
    ])
  })

  it('keeps recorded zero cost and unknown prompt history distinct in an hourly view', () => {
    expect(projectUsageDetail(project, overview, '24h')?.rows).toEqual([
      { startAt: second, prompts: null, tokens: 17, costUsd: 0, isCostMinimum: true }
    ])
  })

  it('keeps retained data after a folder is hidden even when no cost was tracked', () => {
    const detail = projectUsageDetail(
      { ...project, state: 'hidden' },
      { ...overview, cost: null },
      '7d'
    )
    expect(detail?.rows[1]).toEqual({
      startAt: first,
      prompts: 3,
      tokens: null,
      costUsd: null,
      isCostMinimum: false
    })
  })

  // Where daylight saving starts at midnight, prompt and cost days keep starting an hour late
  // after the change, and token days return to midnight.
  it('joins days by their date when a clock change moves where they start', () => {
    const drifted = '2027-01-02T01:00:00.000Z'
    const { last7d } = overview.activity
    const byDay = last7d.byDay.map((day) =>
      day.date === '2027-01-02' ? { ...day, startAt: drifted } : day
    )
    const detail = projectUsageDetail(
      project,
      { ...overview, activity: { ...overview.activity, last7d: { ...last7d, byDay } } },
      '7d'
    )
    expect(detail?.rows[0]).toMatchObject({ startAt: drifted, tokens: 17 })
  })

  it('never substitutes a linked project’s combined totals for its own', () => {
    expect(projectUsageDetail({ ...project, usageProjectId: 'other' }, overview, '7d')).toBeNull()
  })

  it('keeps case-sensitive paths separate, including on a Mac', () => {
    const detail = projectUsageDetail(
      { ...project, path: '/Users/me/app' },
      {
        ...overview,
        activity: {
          ...overview.activity,
          last7d: {
            ...overview.activity.last7d,
            byDay: [
              {
                ...overview.activity.last7d.byDay[0],
                byProject: [{ project: '/Users/me/App', count: 6 }]
              }
            ]
          }
        }
      },
      '7d'
    )
    expect(detail?.rows).toEqual([])
  })
})
