import { chartSummary } from '../components/usage/chart-summary'
import { formatCount, formatUsd } from '../components/usage/chart-utils'
import { atLeastUsd, isMinimumCost } from '../components/usage/minimum-usd'
import { formatExactTokenCount, formatTokenCount } from '../../../shared/token-format'
import {
  isReportPeriod,
  lastMonth,
  localDate,
  thisMonth,
  thisYear,
  type ReportPeriod
} from '../../../shared/report-period'
import type {
  ReportBucket,
  ReportCost,
  ReportFigures,
  ReportGrouping,
  ReportSpan,
  UsageReport
} from '../../../shared/usage-report'

export type ReportPreset = 'this-month' | 'last-month' | 'this-year' | 'custom'
export type ReportMetric = 'prompts' | 'tokens' | 'cost'
export type ReportChartView = 'chart' | 'table'

export interface ReportSettings {
  preset: ReportPreset
  from: string // the custom range, kept while another preset is chosen
  to: string
  groupBy: ReportGrouping
  project: string | null
  metric: ReportMetric
  view: ReportChartView
  showsAll: boolean // every row of the breakdown
}

export function initialReportSettings(now: Date): ReportSettings {
  const { from } = thisMonth(now)
  return {
    preset: 'this-month',
    from,
    to: localDate(now),
    groupBy: 'project',
    project: null,
    metric: 'prompts',
    view: 'chart',
    showsAll: false
  }
}

export function customPeriodProblem({ from, to }: ReportSettings, now: Date): string | null {
  if (from === '' || to === '') return 'Choose both dates.'
  if (from > to) return 'The first date is after the last.'
  if (from > localDate(now)) return 'This range has not started yet.'
  return isReportPeriod({ kind: 'custom', from, to }) ? null : 'Choose ten years or less.'
}

// Null while the custom range can't be used.
export function reportPeriodOf(settings: ReportSettings, now: Date): ReportPeriod | null {
  switch (settings.preset) {
    case 'this-month':
      return thisMonth(now)
    case 'last-month':
      return lastMonth(now)
    case 'this-year':
      return thisYear(now)
    case 'custom':
      return customPeriodProblem(settings, now) === null
        ? { kind: 'custom', from: settings.from, to: settings.to }
        : null
  }
}

const spanFormat = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  year: 'numeric'
})

export function spanLabel({ startAt, endAt }: Pick<ReportSpan, 'startAt' | 'endAt'>): string {
  const start = new Date(startAt)
  const lastMoment = new Date(Math.max(Date.parse(endAt) - 1, start.getTime()))
  return spanFormat.formatRange(start, lastMoment)
}

const dayFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const monthFormat = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' })

export function bucketLabel(startAt: string, size: UsageReport['bucketSize']): string {
  return (size === 'day' ? dayFormat : monthFormat).format(new Date(startAt))
}

export function metricValue(figures: ReportFigures, metric: ReportMetric): number | null {
  if (metric === 'prompts') return figures.prompts
  return metric === 'tokens' ? (figures.tokens?.total ?? null) : (figures.cost?.usd ?? null)
}

function isComparable(span: ReportSpan, metric: ReportMetric): boolean {
  const isFirm =
    metric !== 'cost' ||
    !(span.cost?.hasPartialCost || span.cost?.hasEstimatedCost || span.cost?.hasUnknownModelCost)
  return span.coverage[metric] === 'available' && isFirm
}

function changeText(current: number, previous: number): string {
  const direction = current > previous ? 'more' : 'less'
  const percent = (Math.abs(current - previous) / previous) * 100
  if (percent < 1) return `Less than 1% ${direction}`
  if (current > 0 && current < previous && percent > 99) return `More than 99% ${direction}`
  return `${Math.round(percent).toLocaleString()}% ${direction}`
}

// A percentage only between two figures that are both whole: with part of either missing it would
// measure what Megatron saw, not what was used.
export function comparisonText(report: UsageReport, metric: ReportMetric): string {
  const before = spanLabel(report.previous)
  const current = metricValue(report, metric)
  const previous = metricValue(report.previous, metric)
  const comparable = isComparable(report, metric) && isComparable(report.previous, metric)
  if (!comparable || current === null || previous === null)
    return `Not comparable with ${before}: records are incomplete`
  if (current === previous) return `The same as ${before}`
  if (previous === 0) return `None in ${before}`
  return `${changeText(current, previous)} than ${before}`
}

function coverageNote(subject: string, verb: 'is' | 'are', coverage: string): string[] {
  if (coverage === 'partial') return [`${subject} ${verb} incomplete for this period.`]
  if (coverage === 'unavailable') return [`${subject} ${verb} not recorded for this period.`]
  return []
}

function withoutFigures(sessions: number): string {
  return `${sessions.toLocaleString()} ${sessions === 1 ? 'session has' : 'sessions have'} no recorded tokens or cost.`
}

export function reportNotes({
  coverage,
  sessionsWithoutCost,
  previous,
  undated
}: UsageReport): string[] {
  const notes = coverageNote('Prompt history', 'is', coverage.prompts)
  if (coverage.tokens === coverage.cost)
    notes.push(...coverageNote('Tokens and cost', 'are', coverage.tokens))
  else
    notes.push(
      ...coverageNote('Tokens', 'are', coverage.tokens),
      ...coverageNote('Cost', 'is', coverage.cost)
    )
  if (sessionsWithoutCost > 0)
    notes.push(`${withoutFigures(sessionsWithoutCost)} A session that is still open has none yet.`)
  if (previous.sessionsWithoutCost > 0)
    notes.push(`In ${spanLabel(previous)}, ${withoutFigures(previous.sessionsWithoutCost)}`)
  const missing = [
    ...(undated && undated.tokens > 0 ? [`${formatExactTokenCount(undated.tokens)} tokens`] : []),
    ...(undated && undated.costUsd > 0 ? [formatUsd(undated.costUsd, { cents: true })] : [])
  ]
  if (missing.length > 0)
    notes.push(`${missing.join(' and ')} have no known time, so no period includes them.`)
  return notes
}

export function costText(cost: ReportCost): string {
  return isMinimumCost(cost) ? atLeastUsd(cost.usd) : formatUsd(cost.usd, { cents: true })
}

function figureText({ prompts, tokens, cost }: ReportFigures, metric: ReportMetric): string | null {
  if (metric === 'prompts')
    return prompts === null
      ? null
      : `${formatCount(prompts)} ${prompts === 1 ? 'prompt' : 'prompts'}`
  if (metric === 'tokens')
    return tokens === null ? null : `${formatTokenCount(tokens.total)} tokens`
  return cost === null ? null : costText(cost)
}

export function bucketText(bucket: ReportBucket, metric: ReportMetric): string {
  if (bucket.coverage[metric] === 'future') return 'still to come'
  const figure = figureText(bucket, metric)
  const isIncomplete = figure !== null && bucket.coverage[metric] === 'partial'
  return `${figure ?? 'not recorded'}${isIncomplete ? ' · incomplete' : ''}${bucket.isRunning ? ' · so far' : ''}`
}

// Unrecorded time is counted apart: a screen reader would otherwise hear it as time without use.
export function trendSummary(
  { trend, bucketSize }: Pick<UsageReport, 'trend' | 'bucketSize'>,
  metric: ReportMetric
): string {
  const past = trend.filter(({ coverage }) => coverage[metric] !== 'future')
  const points = past.flatMap((bucket) => {
    const value = metricValue(bucket, metric)
    const label = bucketLabel(bucket.startAt, bucketSize)
    return value === null ? [] : [{ label, value, text: bucketText(bucket, metric) }]
  })
  if (points.length === 0) return 'Nothing was recorded.'
  const missing = past.length - points.length
  const summary = chartSummary(points, bucketSize)
  if (missing === 0) return summary
  return `${summary} ${missing} ${bucketSize}${missing === 1 ? ' was' : 's were'} not recorded.`
}

// Prompts are recorded by project only, so the other breakdowns can be empty beside them.
export function emptyBreakdownText(
  { prompts }: Pick<UsageReport, 'prompts'>,
  groupBy: ReportGrouping
): string {
  return groupBy === 'project' || !prompts
    ? 'Nothing recorded in this period.'
    : `No ${groupBy} was recorded in this period.`
}
