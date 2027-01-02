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
        { startAt: first, coverage: 'partial', byProject: prompts },
        { startAt: second, coverage: 'available', byProject: [] },
        { startAt: third, coverage: 'available', byProject: [prompts[0]] }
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
        { startAt: first, byProject: [breakdown[0]] },
        { startAt: second, byProject: breakdown },
        { startAt: third, byProject: [] }
      ]
    },
    last24h: { byProject: breakdown, trend: [{ startAt: second, byProject: breakdown }] }
  },
  cost: {
    last7d: {
      byProject: spending,
      byDay: [
        { startAt: first, byProject: spending },
        { startAt: second, byProject: [spending[0]] },
        { startAt: third, byProject: [] }
      ]
    },
    last24h: {
      byProject: [{ project: work, costUsd: 0 }],
      byHourChronological: [{ startAt: second, byProject: [{ project: work, costUsd: 0 }] }]
    }
  }
} as unknown as UsageOverview

describe('usage opened from a project', () => {
  it('keeps only this checkout, including days with tokens but no prompts, newest first', () => {
    const detail = projectUsageDetail(project, overview, '7d')
    expect(detail?.summary).toEqual({ coverage: 'partial', prompts: 3, tokens, costUsd: 0.25 })
    expect(detail?.rows).toEqual([
      { startAt: second, prompts: 0, tokens: 17, costUsd: null },
      { startAt: first, prompts: 3, tokens: null, costUsd: 0.25 }
    ])
  })

  it('keeps recorded zero cost and unknown prompt history distinct in an hourly view', () => {
    expect(projectUsageDetail(project, overview, '24h')?.rows).toEqual([
      { startAt: second, prompts: null, tokens: 17, costUsd: 0 }
    ])
  })

  it('keeps retained data after a folder is hidden even when no cost was tracked', () => {
    const detail = projectUsageDetail(
      { ...project, state: 'hidden' },
      { ...overview, cost: null },
      '7d'
    )
    expect(detail?.rows[1]).toEqual({ startAt: first, prompts: 3, tokens: null, costUsd: null })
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
