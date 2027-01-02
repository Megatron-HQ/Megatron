import { describe, expect, it } from 'vitest'
import type {
  ReportBucket,
  ReportCoverage,
  ReportSpan,
  UsageReport
} from '../../../shared/usage-report'
import {
  bucketText,
  comparisonText,
  emptyBreakdownText,
  customPeriodProblem,
  metricValue,
  reportNotes,
  reportPeriodOf,
  spanLabel,
  trendSummary,
  type ReportSettings
} from './reports-view'

const ALL: ReportCoverage = {
  prompts: 'available',
  tokens: 'available',
  cost: 'available',
  responses: 'available'
}
const span = (from: Date, to: Date, changes: Partial<ReportSpan> = {}): ReportSpan => ({
  startAt: from.toISOString(),
  endAt: to.toISOString(),
  prompts: 10,
  tokens: { input: 100, output: 0, cacheRead: 0, cacheWrite: 0, total: 100 },
  cost: { usd: 2, hasUnknownModelCost: false, hasEstimatedCost: false, hasPartialCost: false },
  responses: null,
  coverage: ALL,
  sessionsWithoutCost: 0,
  ...changes
})
const NOVEMBER = span(new Date(2026, 10, 1), new Date(2026, 11, 1))
const report = (
  current: Partial<UsageReport> = {},
  previous: Partial<ReportSpan> = {}
): UsageReport => ({
  ...span(new Date(2026, 11, 1), new Date(2027, 0, 1)),
  isRunning: false,
  groups: [],
  others: null,
  bucketSize: 'day',
  trend: [],
  previous: { ...NOVEMBER, ...previous },
  costSince: null,
  undated: null,
  ...current
})
const before = spanLabel(NOVEMBER)

describe('a comparison', () => {
  it('names the change and the time it is measured against', () => {
    expect(comparisonText(report({ prompts: 15 }), 'prompts')).toBe(`50% more than ${before}`)
    expect(comparisonText(report({ prompts: 5 }), 'prompts')).toBe(`50% less than ${before}`)
    expect(comparisonText(report(), 'prompts')).toBe(`The same as ${before}`)
  })

  it('never rounds a real change away, nor to all of it', () => {
    const large = { prompts: 100_000 }
    expect(comparisonText(report({ prompts: 100_001 }, large), 'prompts')).toBe(
      `Less than 1% more than ${before}`
    )
    expect(comparisonText(report({ prompts: 1 }, large), 'prompts')).toBe(
      `More than 99% less than ${before}`
    )
  })

  it('has no percentage of nothing', () => {
    expect(comparisonText(report({}, { prompts: 0 }), 'prompts')).toBe(`None in ${before}`)
    expect(comparisonText(report({ prompts: 0 }, { prompts: 0 }), 'prompts')).toBe(
      `The same as ${before}`
    )
  })

  it.each([
    ['this period is', { coverage: { ...ALL, prompts: 'partial' as const } }, {}],
    ['the one before is', {}, { coverage: { ...ALL, prompts: 'unavailable' as const } }]
  ])('is not made when %s only partly recorded', (_name, current, previous) => {
    expect(comparisonText(report(current, previous), 'prompts')).toBe(
      `Not comparable with ${before}: records are incomplete`
    )
  })

  it('is not made with cost that is only a floor or an estimate', () => {
    const floor = { ...NOVEMBER.cost!, hasPartialCost: true }
    expect(comparisonText(report({}, { cost: floor }), 'cost')).toBe(
      `Not comparable with ${before}: records are incomplete`
    )
    expect(comparisonText(report({}, { cost: floor }), 'tokens')).toBe(`The same as ${before}`)
  })

  it('is made beside a session without a counter, unless nothing else is known', () => {
    const open = report({ sessionsWithoutCost: 1 })
    expect(comparisonText(open, 'tokens')).toBe(`The same as ${before}`)
    const many = report({}, { sessionsWithoutCost: 1, tokens: null })
    expect(comparisonText(many, 'tokens')).toBe(
      `Not comparable with ${before}: records are incomplete`
    )
  })
})

describe('the notes', () => {
  it('are none when everything was recorded', () => {
    expect(reportNotes(report())).toEqual([])
  })

  it('say once why figures are missing', () => {
    const notes = reportNotes(
      report({
        coverage: { ...ALL, prompts: 'partial', tokens: 'unavailable', cost: 'unavailable' },
        sessionsWithoutCost: 2
      })
    )
    expect(notes).toEqual([
      'Prompt history is incomplete for this period.',
      'Tokens and cost are not recorded for this period.',
      '2 sessions have no recorded tokens or cost. A session that is still open has none yet.'
    ])
  })

  it('name sessions without figures in the time before, which a comparison rests on', () => {
    expect(reportNotes(report({}, { sessionsWithoutCost: 1 }))).toEqual([
      `In ${before}, 1 session has no recorded tokens or cost.`
    ])
  })

  it('name usage that belongs to no time', () => {
    expect(reportNotes(report({ undated: { tokens: 0, costUsd: 0 } }))).toEqual([])
    expect(reportNotes(report({ undated: { tokens: 1200, costUsd: 0.5 } }))).toEqual([
      '1,200 tokens and $0.50 have no known time, so no period includes them.'
    ])
  })
})

it('reads a figure, and nothing where it is unknown', () => {
  expect(metricValue(NOVEMBER, 'tokens')).toBe(100)
  expect(metricValue({ ...NOVEMBER, cost: null }, 'cost')).toBeNull()
})

const bucket = (day: number, changes: Partial<ReportBucket> = {}): ReportBucket => {
  const { prompts, tokens, cost } = NOVEMBER
  return {
    key: `2026-12-0${day}`,
    startAt: new Date(2026, 11, day).toISOString(),
    endAt: new Date(2026, 11, day + 1).toISOString(),
    isRunning: false,
    coverage: ALL,
    prompts,
    tokens,
    cost,
    ...changes
  }
}
const NONE: ReportCoverage = {
  prompts: 'unavailable',
  tokens: 'unavailable',
  cost: 'unavailable',
  responses: 'unavailable'
}

describe('a bar', () => {
  it('says what it stands for', () => {
    expect(bucketText(bucket(1), 'prompts')).toBe('10 prompts')
    expect(bucketText(bucket(1, { isRunning: true }), 'cost')).toBe('$2.00 · so far')
    expect(bucketText(bucket(1, { prompts: null, coverage: NONE }), 'prompts')).toBe('not recorded')
    expect(
      bucketText(bucket(1, { coverage: { ...ALL, prompts: 'partial' }, prompts: 1 }), 'prompts')
    ).toBe('1 prompt · incomplete')
  })

  it('never shows a cost that is only a floor as exact', () => {
    const cost = { ...NOVEMBER.cost!, usd: 12.349, hasPartialCost: true }
    expect(bucketText(bucket(1, { cost }), 'cost')).toBe('at least $12.34')
  })
})

describe('the chart in words', () => {
  const trend = [
    bucket(1, { prompts: null, coverage: NONE }),
    bucket(2, { prompts: 0 }),
    bucket(3),
    bucket(4, { prompts: null, coverage: { ...ALL, prompts: 'future' } })
  ]

  it('counts time that was not recorded apart from time without use', () => {
    expect(trendSummary(report({ trend }), 'prompts')).toMatch(
      /10 prompts\. 1 of 2 days has activity\. 1 day was not recorded\.$/
    )
  })

  it('does not call it inactive when nothing was recorded', () => {
    expect(trendSummary(report({ trend: trend.slice(0, 1) }), 'prompts')).toBe(
      'Nothing was recorded.'
    )
  })
})

it('says why a breakdown is empty while prompts were recorded', () => {
  expect(emptyBreakdownText(report(), 'model')).toBe('No model was recorded in this period.')
  expect(emptyBreakdownText(report(), 'effort')).toBe('No effort was recorded in this period.')
  expect(emptyBreakdownText(report({ prompts: 0 }), 'model')).toBe(
    'Nothing recorded in this period.'
  )
  expect(emptyBreakdownText(report({ prompts: null }), 'project')).toBe(
    'Nothing recorded in this period.'
  )
})

describe('the settings', () => {
  const now = new Date(2027, 0, 2, 12)
  const settings = (changes: Partial<ReportSettings>): ReportSettings => ({
    preset: 'this-month',
    from: '2026-12-01',
    to: '2026-12-20',
    groupBy: 'project',
    project: null,
    metric: 'prompts',
    view: 'chart',
    showsAll: false,
    ...changes
  })

  it('give a period', () => {
    expect(reportPeriodOf(settings({}), now)?.from).toBe('2027-01-01')
    expect(reportPeriodOf(settings({ preset: 'last-month' }), now)?.to).toBe('2026-12-31')
    expect(reportPeriodOf(settings({ preset: 'this-year' }), now)?.kind).toBe('year')
    expect(reportPeriodOf(settings({ preset: 'custom' }), now)).toEqual({
      kind: 'custom',
      from: '2026-12-01',
      to: '2026-12-20'
    })
  })

  it.each([
    ['', '2026-12-20', 'Choose both dates.'],
    ['2026-12-21', '2026-12-20', 'The first date is after the last.'],
    ['2027-01-03', '2027-01-05', 'This range has not started yet.'],
    ['2010-01-01', '2026-12-20', 'Choose ten years or less.']
  ])('refuse %s to %s', (from, to, problem) => {
    const custom = settings({ preset: 'custom', from, to })
    expect(customPeriodProblem(custom, now)).toBe(problem)
    expect(reportPeriodOf(custom, now)).toBeNull()
  })
})
