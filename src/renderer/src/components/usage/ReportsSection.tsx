import { useId } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { Announcements } from '@/components/Announcements'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ProjectName } from '@/components/ProjectName'
import { SegmentedControl } from '@/components/SegmentedControl'
import { Skeleton } from '@/components/ui/skeleton'
import { TextLink } from '@/components/TextLink'
import type { ProjectLabelResolver } from '@/lib/project-tree'
import {
  bucketLabel,
  comparisonText,
  customPeriodProblem,
  emptyBreakdownText,
  metricValue,
  reportNotes,
  spanLabel,
  type ReportChartView,
  type ReportMetric,
  type ReportPreset,
  type ReportSettings
} from '@/lib/reports-view'
import { CLAUDE_APP_CHATS_LABEL } from '@/lib/claude-app-chats'
import { useUsageProjects } from '@/lib/use-usage-projects'
import type { ReportResult } from '@/lib/use-usage-report'
import { cn } from '@/lib/utils'
import type { EffortBucket } from '../../../../shared/ipc'
import { localDate } from '../../../../shared/report-period'
import { formatTokenCount } from '../../../../shared/token-format'
import {
  CLAUDE_APP_CHATS_GROUP,
  type ReportGrouping,
  type UsageReport,
  type UsageReportRequest
} from '../../../../shared/usage-report'
import { ChartBlock } from './ChartBlock'
import { EFFORT_LABELS, formatCount, formatModelName, formatUsd } from './chart-utils'
import { formatMinimumUsd, isMinimumCost, MISSING_COST_NOTE } from './minimum-usd'
import { ReportTrend } from './ReportTrend'
import { ReportTable } from './ReportTable'

const PRESETS: { value: ReportPreset; label: string }[] = [
  { value: 'this-month', label: 'This month' },
  { value: 'last-month', label: 'Last month' },
  { value: 'this-year', label: 'This year' },
  { value: 'custom', label: 'Custom' }
]
const GROUPINGS: { value: ReportGrouping; label: string }[] = [
  { value: 'project', label: 'Project' },
  { value: 'model', label: 'Model' },
  { value: 'effort', label: 'Effort' }
]
const METRICS: { value: ReportMetric; label: string }[] = [
  { value: 'prompts', label: 'Prompts' },
  { value: 'tokens', label: 'Tokens' },
  { value: 'cost', label: 'Cost' }
]
const VIEWS: { value: ReportChartView; label: string }[] = [
  { value: 'chart', label: 'Chart' },
  { value: 'table', label: 'Table' }
]
const TOGGLE = {
  className: 'flex gap-1 rounded-md border border-border p-0.5',
  optionClassName: 'px-2 py-0.5 text-[12px]'
}
const ROWS_SHOWN = 8

interface SettingsProps {
  settings: ReportSettings
  onChange: (settings: ReportSettings) => void
}

export function ReportPresetToggle({ settings, onChange }: SettingsProps): React.JSX.Element {
  return (
    <SegmentedControl
      label="Report period"
      value={settings.preset}
      options={PRESETS}
      onChange={(preset) => onChange({ ...settings, preset })}
      {...TOGGLE}
    />
  )
}

export function ReportsSection({
  settings,
  onChange,
  query: { data, isError, isPlaceholderData, refetch },
  resolveProjectLabel
}: SettingsProps & {
  query: UseQueryResult<ReportResult>
  resolveProjectLabel: ProjectLabelResolver
}): React.JSX.Element {
  const now = new Date()
  const { project } = settings
  const problem = settings.preset === 'custom' ? customPeriodProblem(settings, now) : null

  return (
    <section className="flex flex-col gap-6 py-6">
      <Announcements
        messages={[
          problem === null && isPlaceholderData ? 'Making the report' : null,
          problem === null && data && !isPlaceholderData
            ? `Report for ${spanLabel(data.report)}, by ${data.request.groupBy}`
            : null
        ]}
      />
      {settings.preset === 'custom' && (
        <CustomRange settings={settings} onChange={onChange} problem={problem} now={now} />
      )}
      {project !== null && (
        <p className="flex min-w-0 items-center gap-2 text-[13px]">
          <span className="text-muted-foreground">Only</span>
          <span className="min-w-0 truncate" title={project}>
            <ProjectName label={projectLabel(project, resolveProjectLabel)} />
          </span>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => onChange({ ...settings, project: null })}
          >
            <X aria-hidden="true" />
            Show every project
          </Button>
        </p>
      )}
      {problem !== null ? null : isError ? (
        <div role="alert" className="text-[13px] text-muted-foreground">
          <p>Could not make this report.</p>
          <Button variant="outline" size="sm" className="mt-2" onClick={() => void refetch()}>
            Retry
          </Button>
        </div>
      ) : data === undefined ? (
        <ReportSkeleton />
      ) : (
        <div
          aria-busy={isPlaceholderData}
          className={cn(
            'flex flex-col gap-8 transition-opacity',
            isPlaceholderData && 'opacity-60'
          )}
        >
          <ReportSummary report={data.report} />
          <ReportChart report={data.report} settings={settings} onChange={onChange} />
          <ReportGroups
            report={data.report}
            request={data.request}
            settings={settings}
            onChange={onChange}
            resolveProjectLabel={resolveProjectLabel}
          />
        </div>
      )}
    </section>
  )
}

function projectLabel(path: string, resolve: ProjectLabelResolver): string {
  return path === '' ? 'Project not recorded' : resolve(path)
}

function CustomRange({
  settings,
  onChange,
  problem,
  now
}: SettingsProps & { problem: string | null; now: Date }): React.JSX.Element {
  const id = useId()
  const field = (key: 'from' | 'to', label: string): React.JSX.Element => (
    <label className="flex items-center gap-2 text-[13px]">
      {label}
      <Input
        type="date"
        min="1970-01-01"
        max={key === 'from' ? localDate(now) : undefined}
        value={settings[key]}
        aria-invalid={problem !== null}
        aria-describedby={problem === null ? undefined : id}
        onChange={(event) => onChange({ ...settings, [key]: event.target.value })}
        className="h-8 w-[9.5rem] text-[13px] md:text-[13px] dark:scheme-dark"
      />
    </label>
  )
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {field('from', 'From')}
        {field('to', 'To')}
      </div>
      <p id={id} role="status" className="text-[13px] text-destructive empty:hidden">
        {problem}
      </p>
    </div>
  )
}

function statText(report: UsageReport, metric: ReportMetric): string {
  const value = metricValue(report, metric)
  if (value === null) return '—'
  if (metric === 'cost')
    return report.cost && isMinimumCost(report.cost)
      ? formatMinimumUsd(value)
      : formatUsd(value, { cents: false })
  return metric === 'tokens' ? formatTokenCount(value) : formatCount(value)
}

function ReportSummary({ report }: { report: UsageReport }): React.JSX.Element {
  const { cost } = report
  const notes = [
    ...reportNotes(report),
    ...(cost?.hasPartialCost ? [MISSING_COST_NOTE] : []),
    ...(cost?.hasUnknownModelCost
      ? ['Claude Code couldn’t price every model in this period, so cost may be too low.']
      : []),
    ...(cost?.hasEstimatedCost
      ? ['Claude Code cleaned up part of a branched conversation, so its cost is an estimate.']
      : [])
  ]
  return (
    <div className="flex flex-col gap-4">
      <h3 className="text-[13px] font-semibold">
        {spanLabel(report)}
        {report.isRunning && <span className="font-normal text-muted-foreground"> · so far</span>}
      </h3>
      <dl className="grid max-w-[760px] grid-cols-3 gap-x-6">
        {METRICS.map(({ value: metric, label }) => (
          <div key={metric} className="flex min-w-0 flex-col gap-1">
            <dt className="order-2 text-[11px] font-medium tracking-[0.04em] text-muted-foreground uppercase">
              {label}
              {metric === 'cost' && cost && isMinimumCost(cost) && ', at least'}
            </dt>
            <dd className="order-1 text-usage-stat">
              <span aria-hidden={metricValue(report, metric) === null}>
                {statText(report, metric)}
              </span>
              {metricValue(report, metric) === null && (
                <span className="sr-only">Not recorded</span>
              )}
            </dd>
            <dd className="order-3 text-[12px] text-muted-foreground">
              {comparisonText(report, metric)}
            </dd>
          </div>
        ))}
      </dl>
      <div className="flex max-w-[620px] flex-col gap-1 text-[12px] text-muted-foreground">
        {notes.map((note) => (
          <p key={note}>{note}</p>
        ))}
        <p>Cost is what this would be at pay-as-you-go API rates, not a charge.</p>
      </div>
    </div>
  )
}

function ReportChart({
  report,
  settings,
  onChange
}: SettingsProps & { report: UsageReport }): React.JSX.Element {
  const { metric, view } = settings
  const unit = report.bucketSize === 'day' ? 'day' : 'month'
  return (
    <ChartBlock label={`By ${unit}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {view === 'chart' ? (
          <SegmentedControl
            label="Chart figure"
            value={metric}
            options={METRICS}
            onChange={(next) => onChange({ ...settings, metric: next })}
            {...TOGGLE}
          />
        ) : (
          <span />
        )}
        <SegmentedControl
          label="Show as"
          value={view}
          options={VIEWS}
          onChange={(next) => onChange({ ...settings, view: next })}
          {...TOGGLE}
        />
      </div>
      {view === 'chart' ? (
        <ReportTrend report={report} metric={metric} />
      ) : (
        <ReportTable
          label={`Usage by ${unit}`}
          nameColumn={unit}
          figures="project"
          rows={report.trend
            .filter(({ coverage }) => coverage.prompts !== 'future')
            .map((bucket) => ({
              id: bucket.key,
              name: bucketLabel(bucket.startAt, report.bucketSize),
              prompts: bucket.prompts,
              tokens: bucket.tokens,
              cost: bucket.cost,
              responses: null
            }))}
        />
      )}
    </ChartBlock>
  )
}

function ReportGroups({
  report,
  request: { groupBy, project },
  settings,
  onChange,
  resolveProjectLabel
}: SettingsProps & {
  report: UsageReport
  request: UsageReportRequest
  resolveProjectLabel: ProjectLabelResolver
}): React.JSX.Element {
  const { groups, others } = report
  const { projectTooltip } = useUsageProjects()
  const nameOf = (key: string): React.ReactNode => {
    if (groupBy === 'effort') return EFFORT_LABELS[key as EffortBucket]
    if (groupBy === 'model') return formatModelName(key)
    if (key === CLAUDE_APP_CHATS_GROUP) return CLAUDE_APP_CHATS_LABEL
    const label = projectLabel(key, resolveProjectLabel)
    if (key === '' || project !== null) return <ProjectName label={label} />
    return (
      <TextLink
        title={projectTooltip(key)}
        aria-label={`Show only ${label}`}
        onClick={() => onChange({ ...settings, project: key })}
        className="max-w-full min-w-0"
      >
        <ProjectName label={label} />
      </TextLink>
    )
  }
  const { showsAll } = settings
  const shown = showsAll ? groups : groups.slice(0, ROWS_SHOWN)
  const rows = shown.map(({ key, ...figures }) => ({ id: key, name: nameOf(key), ...figures }))
  const rest = showsAll ? others : null
  return (
    <ChartBlock label="Breakdown">
      <div>
        <SegmentedControl
          label="Group by"
          value={settings.groupBy}
          options={GROUPINGS}
          onChange={(grouping) => onChange({ ...settings, groupBy: grouping })}
          className="inline-flex gap-1 rounded-md border border-border p-0.5"
          optionClassName={TOGGLE.optionClassName}
        />
      </div>
      {groups.length === 0 ? (
        <p className="py-4 text-[13px] text-muted-foreground">
          {emptyBreakdownText(report, groupBy)}
        </p>
      ) : (
        <ReportTable
          label={`Usage by ${groupBy}`}
          nameColumn={groupBy}
          figures={groupBy}
          rows={
            rest
              ? [...rows, { ...rest, id: 'others', name: `${formatCount(rest.count)} more` }]
              : rows
          }
        />
      )}
      {groups.length > ROWS_SHOWN && (
        <Button
          variant="ghost"
          size="xs"
          className="self-start"
          aria-expanded={showsAll}
          onClick={() => onChange({ ...settings, showsAll: !showsAll })}
        >
          {showsAll
            ? 'Show fewer'
            : `Show all ${formatCount(groups.length + (others?.count ?? 0))}`}
        </Button>
      )}
      {groupBy === 'effort' && (
        <p className="text-[12px] text-muted-foreground">
          Effort is recorded for each response, so prompts, tokens and cost can’t be split by it.
        </p>
      )}
    </ChartBlock>
  )
}

function ReportSkeleton(): React.JSX.Element {
  return (
    <div aria-hidden className="flex flex-col gap-8">
      <Skeleton className="h-16 w-80" />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-40 w-full" />
    </div>
  )
}
