import { useEffect, useMemo, useRef, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { SegmentedControl } from '@/components/SegmentedControl'
import { TextLink } from '@/components/TextLink'
import { ProjectName } from '@/components/ProjectName'
import { projectUsageDetail, USAGE_WINDOW_KEY } from '@/lib/project-usage'
import { useWorkspaceProjects } from '@/lib/use-workspace-projects'
import { usageOverviewQuery } from '@/lib/usage-overview-query'
import { mcpUsageQuery } from '@/lib/mcp-usage-query'
import { motion, useReducedMotion } from 'motion/react'
import {
  Activity,
  ArrowLeft,
  BrainCircuit,
  CircleDollarSign,
  Cpu,
  Layers3,
  Binary,
  CalendarDays,
  FileChartColumn,
  Plug
} from 'lucide-react'
import { TokensSection } from '@/components/usage/TokensSection'
import {
  HistorySection,
  HistorySkeleton,
  HistoryYearToggle
} from '@/components/usage/HistorySection'
import { Skeleton } from '@/components/ui/skeleton'
import { SCREEN_TITLE_PROPS } from '@/lib/screen-focus'
import { cn } from '@/lib/utils'
import { formatRelativeTime } from '@/lib/relative-time'
import { buildModelIdentity } from '@/lib/model-identity'
import { useUsageProjects } from '@/lib/use-usage-projects'
import { useUsageHistory } from '@/lib/use-usage-history'
import { DamagedHistoryNotice } from '@/components/usage/DamagedHistoryNotice'
import type { ProjectLabelResolver } from '@/lib/project-tree'
import { ActivityDetailsDialog } from '@/components/usage/ActivityDetailsDialog'
import { ChartBlock } from '@/components/usage/ChartBlock'
import { StatCells } from '@/components/usage/StatCells'
import { DayStrip } from '@/components/usage/DayStrip'
import { InvocationTrend } from '@/components/usage/InvocationTrend'
import { Punchcard } from '@/components/usage/Punchcard'
import { ProjectRankedList } from '@/components/usage/ProjectRankedList'
import { CostSection } from '@/components/usage/CostSection'
import { SkillsSection, SkillWindowToggle } from '@/components/usage/SkillsSection'
import type { SkillInvocationSelection } from '@/components/usage/SkillInvocationDialog'
import { ModelsSection } from '@/components/usage/ModelsSection'
import { ReportPresetToggle, ReportsSection } from '@/components/usage/ReportsSection'
import type { ReportSettings } from '@/lib/reports-view'
import { useUsageReport } from '@/lib/use-usage-report'
import { McpUsageSection } from '@/components/usage/McpUsageSection'
import { ResidentTaxRefresh, ResidentTaxSection } from '@/components/usage/ResidentTaxSection'
import { formatCount, formatUsd } from '@/components/usage/chart-utils'
import { atLeastUsd, isMinimumCost, MISSING_COST_NOTE } from '@/components/usage/minimum-usd'
import { formatExactTokenCount } from '../../../shared/token-format'
import { promptCount } from '@/components/usage/coverage-copy'
import type { UsagePanel } from '@/components/UsageSidebar'
import type {
  ActivityHour,
  ActivityStats,
  ActivityWindow,
  CostWindowKey,
  SkillStatsWindowKey,
  UsageOverview
} from '../../../shared/ipc'

export type ActivityWindowKey = '24h' | '7d' | '30d'

const ACTIVITY_WINDOWS: { value: ActivityWindowKey; label: string }[] = [
  { value: '24h', label: '24 hours' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' }
]

// Scan sources that write the usage archive: one failing is the other sign of a damaged file.
const ARCHIVE_SOURCES = new Set(['archiveTokens', 'archivePrompts', 'archivePluginSkills'])

const PANEL_META = {
  activity: { label: 'Activity', Icon: Activity },
  history: { label: 'History', Icon: CalendarDays },
  reports: { label: 'Reports', Icon: FileChartColumn },
  tokens: { label: 'Tokens', Icon: Binary },
  cost: { label: 'Cost', Icon: CircleDollarSign },
  models: { label: 'Models', Icon: Cpu },
  skills: { label: 'Skills', Icon: BrainCircuit },
  mcp: { label: 'MCP servers', Icon: Plug },
  'resident-tax': { label: 'Resident tax', Icon: Layers3 }
} as const

export function UsageView({
  panel,
  projectId,
  onBackToProject,
  onShowAllProjects,
  activityWindow,
  onActivityWindowChange,
  tokenWindow,
  onTokenWindowChange,
  calendarYear,
  onCalendarYearChange,
  costWindow,
  onCostWindowChange,
  modelWindow,
  onModelWindowChange,
  skillWindow,
  onSkillWindowChange,
  mcpWindow,
  onMcpWindowChange,
  reportSettings,
  onReportSettingsChange,
  onSelectSkill,
  onSelectMcpServer,
  onShowInvocations
}: {
  panel: UsagePanel
  projectId: string | null
  onBackToProject: () => void
  onShowAllProjects: () => void
  activityWindow: ActivityWindowKey
  onActivityWindowChange: (window: ActivityWindowKey) => void
  tokenWindow: SkillStatsWindowKey
  onTokenWindowChange: (window: SkillStatsWindowKey) => void
  calendarYear: number
  onCalendarYearChange: (year: number) => void
  costWindow: CostWindowKey
  onCostWindowChange: (window: CostWindowKey) => void
  modelWindow: SkillStatsWindowKey
  onModelWindowChange: (window: SkillStatsWindowKey) => void
  skillWindow: SkillStatsWindowKey
  onSkillWindowChange: (window: SkillStatsWindowKey) => void
  mcpWindow: SkillStatsWindowKey
  onMcpWindowChange: (window: SkillStatsWindowKey) => void
  reportSettings: ReportSettings
  onReportSettingsChange: (settings: ReportSettings) => void
  onSelectSkill?: (skillId: number) => void
  onSelectMcpServer: (id: string) => void
  onShowInvocations: (selection: SkillInvocationSelection) => void
}): React.JSX.Element {
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const reduceMotion = useReducedMotion() === true
  const projects = useUsageProjects()
  // Here because the header's Refresh and the panel body both wait on it.
  const [residentTaxConfirmed, setResidentTaxConfirmed] = useState(() =>
    window.api.getInitialResidentTaxConfirmed()
  )
  function confirmResidentTax(): void {
    setResidentTaxConfirmed(true)
    void window.api.confirmResidentTax()
  }

  const { data, isPending, isFetching, isError, failureCount, refetch } =
    useQuery(usageOverviewQuery)
  const calendar = useQuery({
    queryKey: ['usage', 'calendar', calendarYear],
    queryFn: () => window.api.getUsageCalendar(calendarYear),
    enabled: panel === 'history' && data?.scanComplete === true,
    placeholderData: keepPreviousData
  })
  const { refetch: refetchCalendar } = calendar

  useEffect(() => {
    scrollContainerRef.current?.scrollTo({ top: 0 })
  }, [panel, projectId])

  // One identity for both panels, so a model's tint never differs between Cost and Models.
  const identifyModel = useMemo(
    () =>
      buildModelIdentity([
        ...(data?.cost?.last30d.byModel ?? []).map((entry) => entry.model),
        ...(data?.models?.last30d.byModel ?? []).map((row) => row.model),
        ...(data?.tokens?.last30d.byModel ?? []).map((row) => row.key)
      ]),
    [data?.cost, data?.models, data?.tokens]
  )

  const { resolveProjectLabel } = projects

  const loading = isPending || !data?.scanComplete || projects.isPending
  const mcp = useQuery({
    ...mcpUsageQuery,
    enabled: panel === 'mcp' && data?.scanComplete === true
  })
  const report = useUsageReport(reportSettings, panel === 'reports' && data?.scanComplete === true)
  // Kept apart from `loading` and the overview's error, which also gate the retained History.
  const mcpLoading = panel === 'mcp' && mcp.isPending
  const mcpError = panel === 'mcp' && mcp.isError
  // Checked at the first failed read, not after the last retry, and only then: it reads the file.
  const archiveSuspect =
    failureCount > 0 ||
    isError ||
    projects.isError ||
    calendar.isError ||
    report.isError ||
    mcpError ||
    (data?.scanSummary?.sources.some(
      (source) => ARCHIVE_SOURCES.has(source.name) && source.status === 'failed'
    ) ??
      false)
  const usageHistory = useUsageHistory(archiveSuspect)
  const damaged =
    (archiveSuspect && usageHistory.status?.health === 'damaged') ||
    usageHistory.confirmation !== null
  const { label, Icon } = PANEL_META[panel]
  const history = useMemo(
    () => (
      <HistorySection
        key={calendarYear}
        data={calendar.data}
        pending={calendar.isPending || calendar.isPlaceholderData}
        loadError={calendar.isError}
        onRetry={() => void refetchCalendar()}
      />
    ),
    [
      calendarYear,
      calendar.data,
      calendar.isPending,
      calendar.isPlaceholderData,
      calendar.isError,
      refetchCalendar
    ]
  )

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <header className="flex h-10 shrink-0 items-center justify-between border-b border-border px-4">
        <h2
          {...SCREEN_TITLE_PROPS}
          className="flex items-center gap-1.5 text-[13px] font-semibold outline-none"
        >
          <Icon aria-hidden="true" className="size-3.5" />
          {projectId ? 'Project activity' : label}
        </h2>
        <div className="flex min-w-0 items-center gap-3">
          {/* Resident tax reads Claude Code's /context, not the index, so it never waits on a scan
            and its freshness is its own measurement, not the overview's. */}
          {panel === 'resident-tax' ? (
            <ResidentTaxRefresh confirmed={residentTaxConfirmed} />
          ) : (
            !loading && (
              <div className="flex min-w-0 items-center gap-3">
                {panel === 'history' && (
                  <HistoryYearToggle
                    year={calendarYear}
                    years={calendar.data?.years ?? [calendarYear]}
                    onChange={onCalendarYearChange}
                  />
                )}
                {panel === 'reports' && (
                  <ReportPresetToggle settings={reportSettings} onChange={onReportSettingsChange} />
                )}
                {panel === 'activity' && (
                  <ActivityWindowToggle value={activityWindow} onChange={onActivityWindowChange} />
                )}
                {panel === 'tokens' && (
                  <SkillWindowToggle
                    value={tokenWindow}
                    onChange={onTokenWindowChange}
                    ariaLabel="Token usage window"
                  />
                )}
                {panel === 'cost' && (
                  <ActivityWindowToggle
                    value={costWindow}
                    onChange={onCostWindowChange}
                    ariaLabel="Cost window"
                  />
                )}
                {panel === 'skills' && (
                  <SkillWindowToggle value={skillWindow} onChange={onSkillWindowChange} />
                )}
                {panel === 'models' && (
                  <SkillWindowToggle
                    value={modelWindow}
                    onChange={onModelWindowChange}
                    ariaLabel="Model activity window"
                  />
                )}
                {panel === 'mcp' && !mcpLoading && !mcpError && (
                  <SkillWindowToggle
                    value={mcpWindow}
                    onChange={onMcpWindowChange}
                    ariaLabel="MCP activity window"
                  />
                )}
                {data?.activity && (
                  // One cell for both, so the words that stand in for the pulse move nothing.
                  <span className="grid shrink-0 justify-items-end text-[11px] text-muted-foreground *:col-start-1 *:row-start-1">
                    <span className={cn(isFetching && 'animate-pulse motion-reduce:invisible')}>
                      Updated {formatRelativeTime(data.activity.generatedAt)}
                    </span>
                    {isFetching && <span className="hidden motion-reduce:inline">Updating…</span>}
                  </span>
                )}
              </div>
            )
          )}
        </div>
      </header>

      <div ref={scrollContainerRef} className="flex-1 overflow-y-auto">
        <div className="w-full px-6">
          {projectId && (
            <div className="flex items-center justify-between gap-3 pt-4 text-[13px]">
              <TextLink onClick={onBackToProject} className="gap-1.5">
                <ArrowLeft aria-hidden="true" className="size-3.5" />
                Back to project
              </TextLink>
              <TextLink onClick={onShowAllProjects}>All projects</TextLink>
            </div>
          )}
          {damaged && panel !== 'resident-tax' && <DamagedHistoryNotice controls={usageHistory} />}
          {!isError && !projects.isError && !loading && (
            // Retain the dense calendar and its tooltip effects instead of reconnecting them on return.
            <div hidden={panel !== 'history'}>{history}</div>
          )}
          {(panel !== 'history' || isError || projects.isError || loading) && (
            <motion.div
              key={panel}
              initial={reduceMotion ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: reduceMotion ? 0 : 0.15, ease: 'easeOut' }}
            >
              {panel === 'resident-tax' ? (
                <ResidentTaxSection
                  confirmed={residentTaxConfirmed}
                  onConfirm={confirmResidentTax}
                />
              ) : damaged &&
                (isError || projects.isError || mcpError || loading) ? null : isError ||
                projects.isError ||
                mcpError ? (
                <div role="alert" className="py-6 text-sm text-muted-foreground">
                  <p>Could not load usage data.</p>
                  <button
                    type="button"
                    className="mt-2 rounded-[2px] underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => {
                      void refetch()
                      void projects.refetch()
                      if (mcpError) void mcp.refetch()
                      usageHistory.refreshStatus()
                    }}
                  >
                    Retry
                  </button>
                </div>
              ) : loading || mcpLoading ? (
                <UsageSkeleton panel={panel} />
              ) : projectId ? (
                <ProjectActivityPanel
                  projectId={projectId}
                  overview={data}
                  period={activityWindow}
                />
              ) : panel === 'mcp' ? (
                mcp.data && mcp.data.last30d.calls > 0 ? (
                  <McpUsageSection
                    stats={mcp.data}
                    windowKey={mcpWindow}
                    onSelectServer={onSelectMcpServer}
                    resolveProjectLabel={resolveProjectLabel}
                  />
                ) : (
                  <McpUsageEmpty />
                )
              ) : panel === 'reports' ? (
                <ReportsSection
                  settings={reportSettings}
                  onChange={onReportSettingsChange}
                  query={report}
                  resolveProjectLabel={resolveProjectLabel}
                />
              ) : panel === 'activity' ? (
                <ActivityPanel
                  activity={data?.activity ?? null}
                  windowKey={activityWindow}
                  resolveProjectLabel={resolveProjectLabel}
                />
              ) : panel === 'tokens' ? (
                <TokensSection
                  key={tokenWindow}
                  stats={data.tokens}
                  windowKey={tokenWindow}
                  identifyModel={identifyModel}
                  resolveProjectLabel={resolveProjectLabel}
                />
              ) : panel === 'cost' ? (
                <CostSection
                  key={costWindow}
                  cost={data?.cost ?? null}
                  windowKey={costWindow}
                  identifyModel={identifyModel}
                  resolveProjectLabel={resolveProjectLabel}
                />
              ) : panel === 'models' ? (
                data?.models && data.models.last30d.turnCount > 0 ? (
                  <ModelsSection
                    stats={data.models}
                    windowKey={modelWindow}
                    identifyModel={identifyModel}
                  />
                ) : (
                  <ModelsEmpty />
                )
              ) : panel === 'skills' && data?.skills ? (
                <SkillsSection
                  stats={data.skills}
                  windowKey={skillWindow}
                  onSelectSkill={onSelectSkill}
                  onShowInvocations={onShowInvocations}
                />
              ) : (
                <SkillsEmpty />
              )}
            </motion.div>
          )}
        </div>
      </div>
    </div>
  )
}

function ProjectActivityPanel({
  projectId,
  overview,
  period
}: {
  projectId: string
  overview: UsageOverview
  period: ActivityWindowKey
}): React.JSX.Element {
  const { list, isError, retry } = useWorkspaceProjects()
  const project = list?.projects.find(({ id }) => id === projectId)
  const detail = useMemo(
    () => project && projectUsageDetail(project, overview, period),
    [project, overview, period]
  )
  if (isError)
    return (
      <p role="alert" className="py-6 text-[13px]">
        Could not load this project. <TextLink onClick={retry}>Retry</TextLink>
      </p>
    )
  if (!list) return <Skeleton className="my-6 h-32" />
  if (!project || !detail)
    return (
      <p role="alert" className="py-6 text-[13px]">
        This project no longer has separate usage.
      </p>
    )

  const { summary, rows } = detail
  const hourly = period === '24h'
  const cost = overview.cost?.[USAGE_WINDOW_KEY[period]]
  const date = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    ...(hourly && { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
  })
  const figures = (
    prompts: number | null,
    tokens: number | null,
    costUsd: number | null,
    isCostMinimum: boolean
  ): React.JSX.Element => (
    <>
      <td>{prompts === null ? '—' : formatCount(prompts)}</td>
      <td>{tokens === null ? '—' : formatExactTokenCount(tokens)}</td>
      <td>
        {costUsd === null
          ? '—'
          : isCostMinimum
            ? atLeastUsd(costUsd)
            : formatUsd(costUsd, { cents: true })}
      </td>
    </>
  )

  return (
    <section className="flex flex-col gap-4 py-5">
      <h3 className="flex text-[15px] font-semibold" title={project.label}>
        <ProjectName label={project.label} />
      </h3>
      <div className="flex flex-col gap-1 text-xs text-muted-foreground">
        <p>
          Estimated API-equivalent cost may not match your bill. A dash means no data was recorded.
        </p>
        {summary.coverage !== 'available' && (
          <p>
            {summary.coverage === 'unavailable'
              ? 'Prompt history is unavailable for this period.'
              : 'Prompt history is incomplete for this period.'}
          </p>
        )}
        {summary.costUsd !== null && cost?.hasPartialCost && <p>{MISSING_COST_NOTE}</p>}
        {summary.costUsd !== null && cost?.hasUnknownModelCost && (
          <p>Claude Code couldn’t price every model in this period. Cost may be too low.</p>
        )}
      </div>
      <table
        aria-label={`Usage for ${project.label}`}
        className="w-full text-right text-[13px] tabular-nums [&_tr]:border-b [&_th]:py-2 [&_th]:font-medium [&_th:first-child]:text-left"
      >
        <thead className="text-[11px] tracking-wide text-muted-foreground uppercase">
          <tr>
            <th scope="col">{hourly ? 'Hour starting' : 'Day'}</th>
            <th scope="col">Prompts</th>
            <th scope="col">Tokens</th>
            <th scope="col">Cost</th>
          </tr>
        </thead>
        <tbody>
          <tr className="font-semibold">
            <th scope="row">Total</th>
            {figures(
              summary.coverage === 'unavailable' ? null : summary.prompts,
              summary.tokens?.total ?? null,
              summary.costUsd,
              cost ? isMinimumCost(cost) : false
            )}
          </tr>
          {rows.map((row) => (
            <tr key={row.startAt}>
              <th scope="row">
                <time dateTime={row.startAt}>{date.format(new Date(row.startAt))}</time>
              </th>
              {figures(row.prompts, row.tokens, row.costUsd, row.isCostMinimum)}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-muted-foreground">
        {rows.length === 0
          ? 'No usage recorded for this project in this period.'
          : hourly
            ? 'Only hours with recorded usage are shown.'
            : 'Only days with recorded usage are shown.'}
      </p>
    </section>
  )
}

function ActivityWindowToggle({
  value,
  onChange,
  ariaLabel = 'Activity window'
}: {
  value: ActivityWindowKey
  onChange: (value: ActivityWindowKey) => void
  ariaLabel?: string
}): React.JSX.Element {
  return (
    <SegmentedControl
      label={ariaLabel}
      value={value}
      options={ACTIVITY_WINDOWS}
      onChange={onChange}
      className="flex gap-1 rounded-md border border-border p-0.5"
      optionClassName="px-2 py-0.5 text-[12px]"
    />
  )
}

function selectActivityWindow(activity: ActivityStats, key: ActivityWindowKey): ActivityWindow {
  if (key === '24h') return activity.last24h
  if (key === '7d') return activity.last7d
  return activity.last30d
}

function ActivityPanel({
  activity,
  windowKey,
  resolveProjectLabel
}: {
  activity: ActivityStats | null
  windowKey: ActivityWindowKey
  resolveProjectLabel: ProjectLabelResolver
}): React.JSX.Element {
  if (
    activity === null ||
    (activity.last30d.prompts === 0 && activity.last30d.slashCommands === 0)
  ) {
    return <NoHistory unavailable={activity?.last30d.coverage === 'unavailable'} />
  }

  const window = selectActivityWindow(activity, windowKey)
  return (
    <ActivitySection
      win={window}
      windowKey={windowKey}
      hourlyTrend={activity.last24h.hourlyTrend}
      resolveProjectLabel={resolveProjectLabel}
    />
  )
}

function ActivitySection({
  win,
  windowKey,
  hourlyTrend,
  resolveProjectLabel
}: {
  win: ActivityWindow
  windowKey: ActivityWindowKey
  hourlyTrend: ActivityHour[]
  resolveProjectLabel: ProjectLabelResolver
}): React.JSX.Element {
  // An hour is captured whole: rolling hourly buckets shift on every refresh, so re-finding it by
  // key would drop or change an open dialog. A date stays stable and is re-read (as in Cost).
  const [selectedBucket, setSelectedBucket] = useState<
    { kind: 'day'; date: string } | { kind: 'hour'; hour: ActivityHour } | null
  >(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const windowEmpty = win.prompts === 0 && win.slashCommands === 0
  const windowLabel = windowKey === '24h' ? '24 hours' : `${win.days} days`
  const emptyMessage = `No prompts in the last ${windowLabel}`
  const selectedDetails =
    selectedBucket?.kind === 'day'
      ? (win.byDay.find((day) => day.date === selectedBucket.date) ?? null)
      : selectedBucket?.kind === 'hour'
        ? selectedBucket.hour
        : null

  if (win.coverage === 'unavailable' && windowEmpty) return <NoHistory unavailable />

  return (
    <section className="flex flex-col gap-6 py-8">
      {win.coverage && win.coverage !== 'available' && (
        <p className="text-[11px] text-muted-foreground">
          {win.coverage === 'unavailable'
            ? 'Prompt history is unavailable for this period.'
            : 'Partial prompt history for this period.'}{' '}
          Counts describe retained records.
        </p>
      )}
      <StatCells
        activeDays={win.activeDays}
        sessions={win.sessions}
        prompts={win.prompts}
        slashCommands={win.slashCommands}
        days={win.days}
      />

      {windowKey === '24h' ? (
        <ChartBlock label="By hour" empty={windowEmpty} emptyMessage={emptyMessage}>
          <InvocationTrend
            data={hourlyTrend}
            window="24h"
            nounSingular="prompt"
            onSelectBucket={(bucket, _label, trigger) => {
              const hour = hourlyTrend.find((candidate) => candidate.key === bucket.key)
              if (!hour) return
              triggerRef.current = trigger
              setSelectedBucket({ kind: 'hour', hour })
              setDialogOpen(true)
            }}
          />
        </ChartBlock>
      ) : (
        <>
          <ChartBlock label="By day" empty={windowEmpty} emptyMessage={emptyMessage}>
            <DayStrip
              data={win.byDay.map((day) => ({
                date: day.date,
                value: day.count,
                weekday: day.weekday,
                partial: day.partial
              }))}
              days={win.days}
              formatValue={promptCount}
              onSelectDay={(day, trigger) => {
                triggerRef.current = trigger
                setSelectedBucket({ kind: 'day', date: day.date })
                setDialogOpen(true)
              }}
            />
          </ChartBlock>

          <ChartBlock label="By time of day" empty={windowEmpty} emptyMessage={emptyMessage}>
            <Punchcard
              byHourWeekday={win.byHourWeekday}
              byHour={win.byHour}
              byWeekday={win.byWeekday}
            />
          </ChartBlock>
        </>
      )}

      <ChartBlock label="By project" empty={win.byProject.length === 0} emptyMessage={emptyMessage}>
        <ProjectRankedList
          items={win.byProject.map((project) => ({
            label: resolveProjectLabel(project.project),
            value: project.count,
            fullLabel: project.project
          }))}
          formatValue={formatCount}
          noun="projects"
        />
      </ChartBlock>
      <ActivityDetailsDialog
        bucket={selectedDetails}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onRestoreFocus={() => triggerRef.current?.focus()}
        resolveProjectLabel={resolveProjectLabel}
        coverage={selectedDetails?.coverage}
      />
    </section>
  )
}

function NoHistory({ unavailable = false }: { unavailable?: boolean }): React.JSX.Element {
  return (
    <div className="flex flex-col items-center gap-2 py-24 text-center">
      <Activity className="size-8 text-muted-foreground" />
      <p className="text-[13px] font-medium">
        {unavailable
          ? 'Prompt history unavailable for this period'
          : 'No recorded activity in the last 30 days'}
      </p>
      <p className="max-w-[380px] text-[13px] text-muted-foreground">
        Activity and History share your retained Claude Code prompt history. New prompts appear
        after a rescan; History may contain earlier activity.
      </p>
    </div>
  )
}

function SkillsEmpty(): React.JSX.Element {
  return (
    <div className="flex flex-col items-center gap-2 py-24 text-center">
      <BrainCircuit className="size-8 text-muted-foreground" />
      <p className="text-[13px] font-medium">No skill usage yet</p>
      <p className="max-w-[380px] text-[13px] text-muted-foreground">
        Skill invocations will appear here after they are recorded and Megatron rescans your
        sessions.
      </p>
    </div>
  )
}

function McpUsageEmpty(): React.JSX.Element {
  return (
    <div className="flex flex-col items-center gap-2 py-24 text-center">
      <Plug className="size-8 text-muted-foreground" />
      <p className="text-[13px] font-medium">No MCP tool calls in the last 30 days</p>
      <p className="max-w-[380px] text-[13px] text-muted-foreground">
        Calls to MCP servers appear here after Megatron rescans a Claude Code session that used one.
      </p>
    </div>
  )
}

function ModelsEmpty(): React.JSX.Element {
  return (
    <div className="flex flex-col items-center gap-2 py-24 text-center">
      <Cpu className="size-8 text-muted-foreground" />
      <p className="text-[13px] font-medium">No model activity yet</p>
      <p className="max-w-[380px] text-[13px] text-muted-foreground">
        Model and effort usage will appear after Megatron rescans a Claude Code session containing
        assistant turns.
      </p>
    </div>
  )
}

function UsageSkeleton({ panel }: { panel: UsagePanel }): React.JSX.Element {
  if (panel === 'history') {
    return <HistorySkeleton />
  }
  if (panel === 'cost') {
    return (
      <div className="flex flex-col gap-6 py-8">
        <Skeleton className="h-8 w-28" />
        <Skeleton className="h-2 w-full" />
        <Skeleton className="h-3 w-64" />
        <SkeletonRows count={5} />
        <Skeleton className="h-[72px] w-full" />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-6 py-8">
      <div className="flex gap-10">
        {[0, 1, 2].map((index) => (
          <div key={index} className="flex flex-col gap-2">
            <Skeleton className="h-7 w-16" />
            <Skeleton className="h-3 w-20" />
          </div>
        ))}
      </div>
      <Skeleton className="h-[72px] w-full" />
      <Skeleton className="h-40 w-full" />
      <SkeletonRows count={6} />
    </div>
  )
}

function SkeletonRows({ count }: { count: number }): React.JSX.Element {
  return (
    <div className="flex flex-col gap-2">
      {Array.from({ length: count }).map((_, index) => (
        <Skeleton key={index} className="h-5 w-full" />
      ))}
    </div>
  )
}
