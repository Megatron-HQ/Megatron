import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowLeft,
  CircleHelp,
  CircleX,
  Folder,
  FolderGit2,
  Info,
  Power,
  TriangleAlert
} from 'lucide-react'
import { motion } from 'motion/react'
import { GlideTitle } from '@/components/GlideTitle'
import { ProjectAvailabilityNotice } from '@/components/ProjectAvailabilityNotice'
import { ProjectName } from '@/components/ProjectName'
import { ProjectStateBadge } from '@/components/ProjectStateBadge'
import { SegmentedControl } from '@/components/SegmentedControl'
import { TextLink } from '@/components/TextLink'
import { formatUsd } from '@/components/usage/chart-utils'
import { atLeastUsd, isMinimumCost, MISSING_COST_NOTE } from '@/components/usage/minimum-usd'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { offeredProject, type ConfigPanel } from '@/lib/config-view'
import { findingSubject } from '@/lib/health-view'
import { USAGE_WINDOW_KEY } from '@/lib/project-usage'
import {
  findingTargetIn,
  isCheckedForProblems,
  isOpenFinding,
  pluginNotes,
  projectAgentRows,
  projectNote,
  resourceGroups,
  type ListedResources,
  type ResourceGroup,
  type ResourceItem,
  type ResourceNote
} from '@/lib/project-view'
import { formatRelativeTime } from '@/lib/relative-time'
import { projectTitleGlideId, useSettle } from '@/lib/transitions'
import { usageOverviewQuery } from '@/lib/usage-overview-query'
import { useConfig } from '@/lib/use-config'
import { useHealth } from '@/lib/use-health'
import { useProjectActivity, useWorkspaceProjects } from '@/lib/use-workspace-projects'
import { cn } from '@/lib/utils'
import type { HealthFinding, HealthSeverity, HealthTarget } from '../../../shared/health'
import type { AgentRow, ProjectFolder, SkippedGrant } from '../../../shared/ipc'
import type { NavigationTarget } from '../../../shared/navigation-target'
import {
  projectFindings,
  projectPluginState,
  projectResources,
  projectUsage,
  type ProjectState,
  type WorkspaceProject
} from '../../../shared/project-workspace'
import { pluginKey } from '../../../shared/resource'
import { formatExactTokenCount, formatTokenCount } from '../../../shared/token-format'
import type { UsageProjectCatalog } from '../../../shared/usage-projects'

export type ProjectUsageWindow = '24h' | '7d' | '30d'
export const PROJECT_USAGE_LINK = 'project-usage'

export interface ProjectInventoryLists extends ListedResources {
  // Every file, where `agents` has one line per agent: which copy a project uses depends on it.
  agentFiles: AgentRow[]
}

const NOT_FOUND_MESSAGE =
  'This folder wasn’t found. It may be deleted, moved, or on a drive that isn’t connected. Showing what Megatron last knew.'

const AVAILABILITY: Record<ProjectState, ProjectFolder['status'] | undefined> = {
  ready: 'available',
  'needs-access': 'needs_access',
  missing: 'missing',
  unavailable: 'unavailable',
  hidden: undefined
}

interface ProjectDetailProps {
  id: string
  // Undefined until every list is loaded.
  inventory: ProjectInventoryLists | undefined
  inventoryError: boolean
  onRetryInventory: () => void
  projectCatalog: readonly ProjectFolder[]
  scanning: boolean
  usageWindow: ProjectUsageWindow
  onUsageWindowChange: (window: ProjectUsageWindow) => void
  onBack: () => void
  // The key comes back as `returnItemKey` when Back leads here again.
  onOpenItem: (target: NavigationTarget, itemKey: string) => void
  // False when what the finding is about has gone since.
  onOpenFinding: (target: HealthTarget, itemKey: string) => boolean
  onOpenProject: (id: string) => void
  onOpenConfiguration: (panel: ConfigPanel, project: string) => void
  onOpenUsage: () => void
  onAddFolders: (target?: string) => Promise<SkippedGrant[]>
  onHideFolder: (path: string) => Promise<void>
  onManageFolders: () => void
  returnItemKey: string | null
}

export function ProjectDetail(props: ProjectDetailProps): React.JSX.Element {
  const { id, onBack } = props
  const { list, isError, retry } = useWorkspaceProjects()
  const project = list?.projects.find((entry) => entry.id === id)
  if (list && project)
    return (
      <Workspace {...props} project={project} projects={list.projects} catalog={list.catalog} />
    )
  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <DetailHeader id={id} onBack={onBack}>
        Project
      </DetailHeader>
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-sm text-muted-foreground">
        {isError ? (
          <div role="alert" className="flex flex-col items-center gap-2">
            <p>Could not load this project.</p>
            <TextLink onClick={retry}>Retry</TextLink>
          </div>
        ) : list === undefined ? (
          'Loading…'
        ) : (
          <>
            <p className="font-medium text-foreground">Project not found</p>
            <p className="max-w-[320px]">Megatron no longer has a record of this folder.</p>
            <Button
              onClick={onBack}
              className="mt-2 bg-accent-lime text-accent-lime-foreground hover:bg-accent-lime hover:opacity-90"
            >
              Back
            </Button>
          </>
        )}
      </div>
    </div>
  )
}

function DetailHeader({
  id,
  onBack,
  Icon = FolderGit2,
  children,
  badges
}: {
  id: string
  onBack: () => void
  Icon?: typeof Folder
  children: React.ReactNode
  badges?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-3">
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={onBack}
        aria-label="Back"
        className="shrink-0 text-muted-foreground"
      >
        <ArrowLeft className="size-4" />
      </Button>
      <Icon aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
      <GlideTitle
        as="h2"
        glideId={projectTitleGlideId(id)}
        level="detail"
        className="flex min-w-0 text-base font-semibold"
      >
        {children}
      </GlideTitle>
      {badges}
    </div>
  )
}

const NOTHING_KNOWN = { everywhere: true, files: [], folders: [] }

function Workspace({
  project,
  projects,
  catalog,
  inventory,
  inventoryError,
  onRetryInventory,
  projectCatalog,
  scanning,
  usageWindow,
  onUsageWindowChange,
  onBack,
  onOpenItem,
  onOpenFinding,
  onOpenProject,
  onOpenConfiguration,
  onOpenUsage,
  onAddFolders,
  onHideFolder,
  onManageFolders,
  returnItemKey
}: ProjectDetailProps & {
  project: WorkspaceProject
  projects: WorkspaceProject[]
  catalog: UsageProjectCatalog
}): React.JSX.Element {
  const { id, path, label, state, isRepository, worktrees } = project
  const isHidden = state === 'hidden'
  const { data: health, isError: healthError, refetch: retryHealth } = useHealth()
  const config = useConfig(path, !isHidden)
  const inspection = config.data
  // Until the settings are read, a plugin that is off here would show as on.
  const isConfigPending = !isHidden && config.isPending
  const scrollRef = useRef<HTMLDivElement>(null)
  const settle = useSettle(inventory === undefined)

  const resources = useMemo(() => {
    if (!inventory || isHidden || isConfigPending) return undefined
    const { skills, agents, agentFiles, plugins, mcpServers } = inventory
    const split = projectResources(
      project,
      catalog,
      { skills, agents: agentFiles, plugins, mcpServers },
      health?.gaps ?? NOTHING_KNOWN
    )
    const agentRows = projectAgentRows(agents, split.agents)
    const notes = pluginNotes([...split.plugins.own, ...split.plugins.inherited], (plugin) =>
      inspection ? projectPluginState(inspection, plugin) : 'unknown'
    )
    const listed = [...split.plugins.own, ...split.plugins.inherited]
    return {
      isComplete: split.isComplete,
      hasUnknownPlugin: listed.some(
        ({ name, marketplace }) => notes.get(pluginKey(name, marketplace)) === 'unknown'
      ),
      own: resourceGroups(
        {
          skills: split.skills.own,
          agents: agentRows.own,
          plugins: split.plugins.own,
          mcpServers: split.mcpServers.own
        },
        notes,
        listed
      ),
      inherited: resourceGroups(
        {
          skills: split.skills.inherited,
          agents: agentRows.inherited,
          plugins: split.plugins.inherited,
          mcpServers: split.mcpServers.inherited
        },
        notes,
        listed
      )
    }
  }, [inventory, isHidden, isConfigPending, project, catalog, health, inspection])

  const pendingItem = useRef(returnItemKey === PROJECT_USAGE_LINK ? null : returnItemKey)
  const isHealthPending = health === undefined && !healthError
  const isReady = resources !== undefined && !isHealthPending
  useLayoutEffect(() => {
    if (!isReady || pendingItem.current === null) return
    const item = [
      ...(scrollRef.current?.querySelectorAll<HTMLElement>('[data-item-key]') ?? [])
    ].find((element) => element.dataset.itemKey === pendingItem.current)
    pendingItem.current = null
    item?.focus()
  }, [isReady])

  const note = resources
    ? projectNote(project, {
        isComplete: resources.isComplete,
        // Without the health report nobody can say yet whether everything was read.
        scanning: scanning || isHealthPending,
        ownCount: resources.own.reduce((sum, { items }) => sum + items.length, 0)
      })
    : null
  const configPath = isHidden ? null : offeredProject(path, projectCatalog)

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <DetailHeader
        id={id}
        onBack={onBack}
        Icon={isRepository ? FolderGit2 : Folder}
        badges={
          <>
            <ProjectStateBadge state={state} />
            {!isRepository && state === 'ready' && (
              <Badge
                variant="outline"
                className="shrink-0 text-[11px] font-normal text-muted-foreground"
              >
                Not a Git repository
              </Badge>
            )}
          </>
        }
      >
        <ProjectName label={label} />
      </DetailHeader>
      <ProjectAvailabilityNotice
        status={AVAILABILITY[state]}
        message={`Megatron needs folder access to read what ${label} has.`}
        missingMessage={NOT_FOUND_MESSAGE}
        projects={[path]}
        onAddFolders={onAddFolders}
        onHideFolder={onHideFolder}
      />
      <motion.div {...settle} ref={scrollRef} className="flex-1 overflow-y-auto">
        <div className="flex flex-col gap-5 px-4 py-4">
          <p title={path} className="truncate font-mono text-[11px] text-muted-foreground">
            {path}
          </p>
          {isHidden && (
            <p className="text-[13px] text-muted-foreground">
              You hid this project, so Megatron doesn’t look into it. Only its past usage shows.{' '}
              <TextLink onClick={onManageFolders} className="text-foreground">
                Show it again in Settings
              </TextLink>
            </p>
          )}
          {healthError && !health && (
            <LoadError onRetry={() => void retryHealth()}>
              Could not check this project for problems.
            </LoadError>
          )}
          {health && (
            <Problems
              findings={projectFindings(project, catalog, health.findings)}
              project={project}
              // While a scan runs, or without access, the page says so elsewhere.
              mayMissSome={
                state === 'ready' && !scanning && !isCheckedForProblems(project, catalog, health)
              }
              onOpenFinding={onOpenFinding}
            />
          )}
          {!isHidden && (
            <section aria-label="In this project" className="flex flex-col gap-3">
              <SectionTitle>In this project</SectionTitle>
              {inventoryError && inventory === undefined ? (
                <LoadError onRetry={onRetryInventory}>Could not load what it has.</LoadError>
              ) : resources === undefined ? (
                <Skeleton className="h-16 w-full" />
              ) : (
                <>
                  {note !== null && <p className="text-[13px] text-muted-foreground">{note}</p>}
                  <Resources
                    groups={resources.own}
                    returnItemKey={returnItemKey}
                    onOpenItem={onOpenItem}
                  />
                </>
              )}
            </section>
          )}
          {resources && resources.inherited.length > 0 && (
            <section aria-label="From your setup" className="flex flex-col gap-3">
              <div>
                <SectionTitle>From your setup</SectionTitle>
                <p className="text-[11px] text-muted-foreground">
                  Every project gets these, unless one turns them off.
                </p>
              </div>
              <Resources
                groups={resources.inherited}
                returnItemKey={returnItemKey}
                onOpenItem={onOpenItem}
              />
            </section>
          )}
          {resources?.hasUnknownPlugin && (
            <p className="text-[11px] text-muted-foreground">
              Megatron couldn’t read every settings file, so it can’t tell whether the plugins
              marked Unknown are on in this project.
            </p>
          )}
          <Usage
            project={project}
            projects={projects}
            window={usageWindow}
            onWindowChange={onUsageWindowChange}
            onOpenProject={onOpenProject}
            onOpenUsage={onOpenUsage}
            restoreFocus={returnItemKey === PROJECT_USAGE_LINK}
          />
          {worktrees.length > 0 && (
            <section aria-label="Worktrees" className="flex flex-col gap-2">
              <SectionTitle count={worktrees.length}>Worktrees</SectionTitle>
              <ul className="flex flex-col gap-1.5">
                {worktrees.map((tree) => (
                  <li key={tree.path} className="flex min-w-0 items-center gap-2">
                    <span
                      title={tree.path}
                      className="min-w-0 truncate font-mono text-[11px] text-muted-foreground"
                    >
                      {tree.path}
                    </span>
                    {tree.state !== 'ready' && <ProjectStateBadge state={tree.state} />}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {configPath !== null && (
            <section aria-label="Configuration" className="flex flex-col gap-2">
              <SectionTitle>Configuration</SectionTitle>
              <div className="flex flex-wrap gap-2">
                {CONFIG_PANELS.map(({ panel, name }) => (
                  <Button
                    key={panel}
                    type="button"
                    variant="outline"
                    size="xs"
                    aria-label={`${name} for ${label}`}
                    onClick={() => onOpenConfiguration(panel, configPath)}
                  >
                    {name}
                  </Button>
                ))}
              </div>
            </section>
          )}
        </div>
      </motion.div>
    </div>
  )
}

function LoadError({
  onRetry,
  children
}: {
  onRetry: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <p role="alert" className="text-[13px] text-muted-foreground">
      {children}{' '}
      <TextLink onClick={onRetry} className="text-foreground">
        Retry
      </TextLink>
    </p>
  )
}

const CONFIG_PANELS: { panel: ConfigPanel; name: string }[] = [
  { panel: 'settings', name: 'Settings' },
  { panel: 'permissions', name: 'Permissions' },
  { panel: 'hooks', name: 'Hooks' },
  { panel: 'instructions', name: 'Instructions' }
]

function SectionTitle({
  count,
  children
}: {
  count?: number
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <h3 className="text-[13px] font-semibold">
      {children}
      {count !== undefined && (
        <span className="font-normal text-muted-foreground"> · {count.toLocaleString()}</span>
      )}
    </h3>
  )
}

const SEVERITY: Record<HealthSeverity, { Icon: typeof Info; label: string; className: string }> = {
  error: { Icon: CircleX, label: 'Error', className: 'text-destructive' },
  warning: { Icon: TriangleAlert, label: 'Warning', className: 'text-warning' },
  info: { Icon: Info, label: 'Suggestion', className: 'text-muted-foreground' }
}

function Problems({
  findings,
  project,
  mayMissSome,
  onOpenFinding
}: {
  findings: HealthFinding[]
  project: WorkspaceProject
  mayMissSome: boolean
  onOpenFinding: ProjectDetailProps['onOpenFinding']
}): React.JSX.Element | null {
  const [goneId, setGoneId] = useState<string | null>(null)
  const open = findings.filter(isOpenFinding)
  const hiddenCount = findings.length - open.length
  if (findings.length === 0 && !mayMissSome) return null
  return (
    <section aria-label="Problems" className="flex flex-col gap-2">
      <SectionTitle count={open.length || undefined}>Problems and suggestions</SectionTitle>
      {open.length > 0 && (
        <ul className="divide-y divide-border rounded-md border border-border">
          {open.map((finding) => {
            const { Icon, label, className } = SEVERITY[finding.severity]
            const subject = findingSubject(finding)
            const itemKey = `finding:${finding.id}`
            return (
              <li key={finding.id} className="flex items-start gap-2 px-3 py-2 text-[13px]">
                <Icon aria-label={label} className={cn('mt-0.5 size-3.5 shrink-0', className)} />
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="font-medium">{finding.title}</span>
                  {subject && (
                    <span className="truncate text-xs text-muted-foreground">
                      {subject.kind} · {subject.name}
                    </span>
                  )}
                  <span className="text-muted-foreground">{finding.recommendation}</span>
                  {goneId === finding.id && (
                    <span role="alert" className="text-xs text-destructive">
                      This is no longer here. Rescan to update the list.
                    </span>
                  )}
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  data-item-key={itemKey}
                  aria-label={`Open: ${finding.title}${subject ? `, ${subject.name}` : ''}`}
                  onClick={() => {
                    const isOpened = onOpenFinding(findingTargetIn(finding, project), itemKey)
                    setGoneId(isOpened ? null : finding.id)
                  }}
                >
                  Open
                </Button>
              </li>
            )
          })}
        </ul>
      )}
      {mayMissSome && (
        <p className="text-[13px] text-muted-foreground">
          Megatron couldn’t check everything here, so there may be{' '}
          {open.length > 0 ? 'more' : 'some'}.
        </p>
      )}
      {hiddenCount > 0 && (
        <p className="text-[11px] text-muted-foreground">
          {hiddenCount.toLocaleString()} {hiddenCount === 1 ? 'is' : 'are'} hidden in Overview.
        </p>
      )}
    </section>
  )
}

const KIND_LABELS: Record<ResourceGroup['kind'], string> = {
  skills: 'Skills',
  agents: 'Agents',
  plugins: 'Plugins',
  mcp: 'MCP servers'
}

const NOTES: Record<ResourceNote, { Icon: typeof Info; label: string; className: string }> = {
  'off-here': { Icon: Power, label: 'Off in this project', className: 'text-dormant' },
  disabled: { Icon: Power, label: 'Disabled', className: 'text-dormant' },
  skipped: { Icon: CircleX, label: 'Skipped', className: 'text-destructive' },
  unknown: { Icon: CircleHelp, label: 'Unknown', className: 'text-muted-foreground' }
}

function Resources({
  groups,
  returnItemKey,
  onOpenItem
}: {
  groups: ResourceGroup[]
  returnItemKey: string | null
  onOpenItem: ProjectDetailProps['onOpenItem']
}): React.JSX.Element | null {
  if (groups.length === 0) return null
  return (
    <div className="grid grid-cols-2 items-start gap-4 max-[1000px]:grid-cols-1">
      {groups.map((group) => (
        <ResourceList
          key={group.kind}
          group={group}
          returnItemKey={returnItemKey}
          onOpenItem={onOpenItem}
        />
      ))}
    </div>
  )
}

const PREVIEW_ITEMS = 8

function ResourceList({
  group: { kind, items },
  returnItemKey,
  onOpenItem
}: {
  group: ResourceGroup
  returnItemKey: string | null
  onOpenItem: ProjectDetailProps['onOpenItem']
}): React.JSX.Element {
  // Open when Back returns to an item past the first few.
  const [showAll, setShowAll] = useState(
    () => items.findIndex(({ key }) => key === returnItemKey) >= PREVIEW_ITEMS
  )
  const shown = showAll ? items : items.slice(0, PREVIEW_ITEMS)
  const label = KIND_LABELS[kind]
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <h4 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
        {label} · {items.length.toLocaleString()}
      </h4>
      <ul aria-label={label} className="flex flex-col rounded-md bg-muted py-1">
        {shown.map((item) => (
          <li key={item.key}>
            <ResourceRow item={item} onOpen={() => onOpenItem(item.target, item.key)} />
          </li>
        ))}
      </ul>
      {items.length > PREVIEW_ITEMS && (
        <TextLink
          aria-expanded={showAll}
          aria-label={`${showAll ? 'Show fewer' : 'Show all'} ${label}`}
          onClick={() => setShowAll(!showAll)}
          className="self-start text-[11px] tracking-wide text-muted-foreground uppercase hover:text-foreground"
        >
          {showAll ? 'Show fewer' : `Show all ${items.length.toLocaleString()}`}
        </TextLink>
      )}
    </div>
  )
}

function ResourceRow({
  item: { key, name, source, note },
  onOpen
}: {
  item: ResourceItem
  onOpen: () => void
}): React.JSX.Element {
  const shownNote = note && NOTES[note]
  return (
    <button
      type="button"
      data-item-key={key}
      onClick={onOpen}
      className="flex w-full cursor-pointer items-center gap-3 px-3 py-1 text-left text-[13px] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <span
        title={name}
        className={cn('min-w-0 flex-1 truncate font-medium', note && 'text-muted-foreground')}
      >
        {name}
      </span>
      {shownNote && (
        <span className="flex shrink-0 items-center gap-1 text-[11px]">
          <shownNote.Icon aria-hidden="true" className={cn('size-3', shownNote.className)} />
          {shownNote.label}
        </span>
      )}
      <span className="max-w-[40%] shrink-0 truncate text-[11px] text-muted-foreground">
        {source}
      </span>
    </button>
  )
}

const USAGE_WINDOWS: { value: ProjectUsageWindow; label: string }[] = [
  { value: '24h', label: '24h' },
  { value: '7d', label: '7d' },
  { value: '30d', label: '30d' }
]

function Stat({
  label,
  value,
  title
}: {
  label: string
  value: string
  title?: string
}): React.JSX.Element {
  return (
    <div className="min-w-0" title={title}>
      <p className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
        {label}
      </p>
      <p className="min-w-0 truncate font-mono text-xs tabular-nums">{value}</p>
    </div>
  )
}

function Usage({
  project,
  projects,
  window: shownWindow,
  onWindowChange,
  onOpenProject,
  onOpenUsage,
  restoreFocus
}: {
  project: WorkspaceProject
  projects: WorkspaceProject[]
  window: ProjectUsageWindow
  onWindowChange: (window: ProjectUsageWindow) => void
  onOpenProject: (id: string) => void
  onOpenUsage: () => void
  restoreFocus: boolean
}): React.JSX.Element {
  // The usage link can mount after the resource rows, or without them for a hidden project.
  const focusLink = useRef(restoreFocus)
  const overviewQuery = useQuery(usageOverviewQuery)
  const activityQuery = useProjectActivity()
  const overview = overviewQuery.data
  const activity = activityQuery.data
  const key = USAGE_WINDOW_KEY[shownWindow]
  const countedBy = projects.find(({ id }) => id === project.usageProjectId)

  let body: React.ReactNode
  if (project.usageProjectId !== project.id)
    body = (
      <p className="text-[13px] text-muted-foreground">
        You combined this project with another in Usage, so its usage counts there
        {countedBy ? ': ' : '.'}
        {countedBy && (
          <TextLink onClick={() => onOpenProject(countedBy.id)} className="text-foreground">
            {countedBy.label}
          </TextLink>
        )}
      </p>
    )
  else if ((overviewQuery.isError && !overview) || (activityQuery.isError && !activity))
    body = (
      <LoadError
        onRetry={() => {
          void overviewQuery.refetch()
          void activityQuery.refetch()
        }}
      >
        Could not load this project’s usage.
      </LoadError>
    )
  // Totals of a scan that is still reading would pass for the final ones.
  else if (!overview?.scanComplete || !activity) body = <Skeleton className="h-16 w-full" />
  else {
    const usage = projectUsage(project, overview, key)!
    const active = activity.projects.find(({ id }) => id === project.id)
    const hasHistory = usage.coverage !== 'unavailable'
    const cost = overview.cost?.[key]
    const isCostPartial = usage.costUsd !== null && cost !== undefined && cost.hasPartialCost
    const isFloor = cost !== undefined && isMinimumCost(cost)
    body = (
      <>
        <Card className="py-4 shadow-none">
          <CardContent className="grid grid-cols-5 gap-x-6 gap-y-4 px-4 max-[1000px]:grid-cols-3">
            <Stat label="Prompts" value={hasHistory ? usage.prompts.toLocaleString() : '—'} />
            <Stat
              label="Sessions"
              value={hasHistory ? (active?.sessions[key] ?? 0).toLocaleString() : '—'}
            />
            <Stat
              label="Tokens"
              value={usage.tokens ? formatTokenCount(usage.tokens.total) : '—'}
              title={
                usage.tokens
                  ? `${formatExactTokenCount(usage.tokens.total)} tokens`
                  : 'No tokens are recorded for this period.'
              }
            />
            <Stat
              label="Cost"
              value={
                usage.costUsd === null
                  ? '—'
                  : isFloor
                    ? atLeastUsd(usage.costUsd)
                    : formatUsd(usage.costUsd, { cents: true })
              }
              title={usage.costUsd === null ? 'No cost is recorded for this period.' : undefined}
            />
            <Stat
              label="Last active"
              value={active ? formatRelativeTime(active.lastActiveAt) : '—'}
              title={active ? new Date(active.lastActiveAt).toLocaleString() : undefined}
            />
          </CardContent>
        </Card>
        {usage.coverage !== 'available' && (
          <p className="text-[11px] text-muted-foreground">
            {hasHistory
              ? 'Megatron doesn’t have the whole prompt history for this period, so there may be more.'
              : 'Megatron has no prompt history for this period.'}
          </p>
        )}
        {usage.costUsd !== null && cost?.hasUnknownModelCost && (
          <p className="text-[11px] text-muted-foreground">
            Some usage ran on a model Claude Code couldn’t price, so the cost may be too low.
          </p>
        )}
        {isCostPartial && <p className="text-[11px] text-muted-foreground">{MISSING_COST_NOTE}</p>}
        <TextLink
          ref={(link) => {
            if (link && focusLink.current) {
              focusLink.current = false
              link.focus()
            }
          }}
          onClick={onOpenUsage}
          className="self-start text-[13px] text-muted-foreground hover:text-foreground"
        >
          See usage for this project
        </TextLink>
      </>
    )
  }

  return (
    <section aria-label="Usage" className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <SectionTitle>Usage</SectionTitle>
        {project.usageProjectId === project.id && (
          <SegmentedControl
            label="Period"
            value={shownWindow}
            options={USAGE_WINDOWS}
            onChange={onWindowChange}
            className="flex items-center gap-0.5 rounded-md border border-border p-0.5"
            optionClassName="px-2 py-0.5 text-xs"
          />
        )}
      </div>
      {body}
    </section>
  )
}
