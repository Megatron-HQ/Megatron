import { useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CircleX,
  Info,
  Loader2,
  Search,
  TriangleAlert
} from 'lucide-react'
import { motion } from 'motion/react'
import { ProjectName } from '@/components/ProjectName'
import { SegmentedControl } from '@/components/SegmentedControl'
import { TextLink } from '@/components/TextLink'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import {
  findingSubject,
  findingType,
  healthFilterCounts,
  healthStatus,
  offeredFilter,
  shownFindings,
  type HealthFilter,
  type HealthLevel,
  type HealthType
} from '@/lib/health-view'
import { formatRelativeTime } from '@/lib/relative-time'
import { SCREEN_TITLE_PROPS } from '@/lib/screen-focus'
import { useSettle } from '@/lib/transitions'
import { HEALTH_QUERY_KEY, useHealth } from '@/lib/use-health'
import { useProjectLabel } from '@/lib/use-project-label'
import { cn } from '@/lib/utils'
import {
  HEALTH_SNOOZE_DAYS,
  type HealthFinding,
  type HealthSeverity,
  type HealthSnoozeDays
} from '../../../shared/health'
import type { AppSection } from '../../../shared/ipc'

const SKELETON_ROWS = 5
const LEVELS: readonly { value: HealthLevel; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'problems', label: 'Problems' },
  { value: 'suggestions', label: 'Suggestions' }
]
const TYPE_TITLES: Record<HealthType, string> = {
  skill: 'Skills',
  agent: 'Agents',
  plugin: 'Plugins',
  mcp: 'MCP servers',
  hook: 'Hooks',
  source: 'Folders and scans'
}
const SEVERITY: Record<HealthSeverity, { Icon: typeof Info; label: string; className: string }> = {
  error: { Icon: CircleX, label: 'Error', className: 'text-destructive' },
  warning: { Icon: TriangleAlert, label: 'Warning', className: 'text-warning' },
  info: { Icon: Info, label: 'Suggestion', className: 'text-muted-foreground' }
}
const STATUS_ICON = {
  attention: { Icon: TriangleAlert, className: 'text-muted-foreground' },
  clear: { Icon: CircleCheck, className: 'text-success' },
  incomplete: { Icon: CircleDashed, className: 'text-muted-foreground' },
  checking: { Icon: Loader2, className: 'animate-spin text-muted-foreground' }
} as const

type Change = {
  finding: HealthFinding
  action: 'restore' | { snoozeDays: HealthSnoozeDays | null }
}

const days = (count: number): string => (count === 1 ? '1 day' : `${count} days`)

function hiddenUntil(until: string | null): string {
  return until === null
    ? 'Acknowledged. It comes back if something new is found.'
    : `Snoozed until ${new Date(until).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}, or until something new is found.`
}

interface OverviewViewProps {
  filter: HealthFilter
  level: HealthLevel
  onLevelChange: (level: HealthLevel) => void
  counts: { section: AppSection; label: string; count: number | null }[]
  lastScanAt: string | null
  scanning: boolean
  onOpenSection: (section: AppSection) => void
  // False when what the finding is about has gone.
  onOpenFinding: (finding: HealthFinding) => Promise<boolean>
  onOpenSearch: () => void
  onHidden: (message: string, undo: () => void) => void
  // The finding Back returns from, so its row is open and focused again.
  returnFindingId: string | null
}

export function OverviewView({
  filter,
  level,
  onLevelChange,
  counts,
  lastScanAt,
  scanning,
  onOpenSection,
  onOpenFinding,
  onOpenSearch,
  onHidden,
  returnFindingId
}: OverviewViewProps): React.JSX.Element {
  const queryClient = useQueryClient()
  const resolveProjectLabel = useProjectLabel()
  const { data, isPending, isError, refetch } = useHealth()
  const [expanded, setExpanded] = useState(
    () => new Set<string>(returnFindingId === null ? [] : [returnFindingId])
  )
  const [failure, setFailure] = useState<{ id: string; message: string } | null>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  // The row to focus once it shows: the one Back returns to, or the one after a row just hidden.
  const pendingFocus = useRef(returnFindingId)
  const settle = useSettle(isPending)

  const findings = data?.findings ?? []
  const active = offeredFilter(filter, healthFilterCounts(findings))
  const shown = shownFindings(findings, active, level)
  const status = data ? healthStatus(data, scanning) : null
  const title =
    active.kind === 'type'
      ? TYPE_TITLES[active.type]
      : active.kind === 'project'
        ? resolveProjectLabel(active.path)
        : active.kind === 'hidden'
          ? 'Hidden'
          : 'Overview'

  const focusPending = useEffectEvent(() => {
    const id = pendingFocus.current
    if (id === null || !data) return
    pendingFocus.current = null
    const row = [...(listRef.current?.children ?? [])].find(
      (element) => (element as HTMLElement).dataset.findingId === id
    )
    const target = row?.querySelector<HTMLElement>('button') ?? titleRef.current
    target?.focus()
  })
  useLayoutEffect(() => focusPending(), [data])

  const change = useMutation({
    mutationFn: ({ finding, action }: Change) =>
      action === 'restore'
        ? window.api.restoreHealthFinding(finding.id)
        : window.api.dismissHealthFinding(finding.id, action.snoozeDays),
    onSuccess: async (_result, { finding, action }) => {
      setFailure(null)
      const index = shown.findIndex(({ id }) => id === finding.id)
      const neighbour = shown[index + 1] ?? shown[index - 1]
      pendingFocus.current = neighbour?.id ?? finding.id
      await queryClient.invalidateQueries({ queryKey: HEALTH_QUERY_KEY })
      if (action === 'restore') return
      onHidden(
        action.snoozeDays === null
          ? `Acknowledged “${finding.title}”.`
          : `Snoozed “${finding.title}” for ${days(action.snoozeDays)}.`,
        () => {
          void window.api
            .restoreHealthFinding(finding.id)
            .finally(() => queryClient.invalidateQueries({ queryKey: HEALTH_QUERY_KEY }))
        }
      )
    },
    // Refused when the finding has changed or gone since it was listed, so show what is there now.
    onError: (_error, { finding }) => {
      setFailure({ id: finding.id, message: 'That didn’t work. Try again.' })
      void queryClient.invalidateQueries({ queryKey: HEALTH_QUERY_KEY })
    }
  })

  function toggle(id: string): void {
    setExpanded((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }

  async function open(finding: HealthFinding): Promise<void> {
    const isOpened = await onOpenFinding(finding).catch(() => false)
    setFailure(
      isOpened
        ? null
        : { id: finding.id, message: 'This is no longer here. Rescan to update the list.' }
    )
  }

  const statusIcon = status && STATUS_ICON[status.kind]

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-border px-4">
        <h2
          ref={titleRef}
          {...SCREEN_TITLE_PROPS}
          title={active.kind === 'project' ? active.path : undefined}
          className="min-w-0 truncate rounded-[2px] text-[13px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {title}
        </h2>
        <div className="flex shrink-0 items-center gap-3">
          <SegmentedControl
            label="Show"
            value={level}
            options={LEVELS}
            onChange={onLevelChange}
            className="flex items-center gap-0.5 rounded-md border border-border p-0.5"
            optionClassName="px-2 py-0.5 text-xs"
          />
          <button
            type="button"
            onClick={onOpenSearch}
            className="flex shrink-0 items-center gap-2 rounded-md border border-border bg-muted px-2.5 py-1 text-[13px] text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Search aria-hidden="true" className="size-3.5" />
            Search
            <kbd className="rounded border border-border bg-background px-1 font-mono text-[11px]">
              {window.api?.platform === 'darwin' ? '⌘K' : 'Ctrl+K'}
            </kbd>
          </button>
        </div>
      </div>

      {isError ? (
        <div
          role="alert"
          className="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-muted-foreground"
        >
          <p>Could not load the overview.</p>
          <TextLink onClick={() => void refetch()}>Retry</TextLink>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto">
          {active.kind === 'all' && (
            <section aria-label="Summary" className="border-b border-border px-4 py-3">
              {status && statusIcon ? (
                <div role="status" className="flex items-start gap-2">
                  <statusIcon.Icon
                    aria-hidden="true"
                    className={cn('mt-0.5 size-4 shrink-0', statusIcon.className)}
                  />
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{status.title}</p>
                    {status.notes.map((note) => (
                      <p key={note} className="text-[13px] text-muted-foreground">
                        {note}
                      </p>
                    ))}
                  </div>
                </div>
              ) : (
                <Skeleton className="h-5 w-48" />
              )}
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 pl-6 text-[13px] text-muted-foreground">
                {counts.map(({ section, label, count }) => (
                  <TextLink
                    key={section}
                    onClick={() => onOpenSection(section)}
                    className="gap-1.5 hover:text-foreground"
                  >
                    <span className="font-mono text-xs text-foreground tabular-nums">
                      {count === null ? '—' : count.toLocaleString()}
                    </span>
                    {label}
                  </TextLink>
                ))}
                {lastScanAt && (
                  <span title={new Date(lastScanAt).toLocaleString()}>
                    Scanned {formatRelativeTime(lastScanAt)}
                  </span>
                )}
              </div>
            </section>
          )}

          {isPending ? (
            <div aria-hidden="true" className="flex flex-col gap-4 px-4 py-3">
              {Array.from({ length: SKELETON_ROWS }).map((_, index) => (
                <Skeleton key={index} className="h-8 w-full" />
              ))}
            </div>
          ) : shown.length === 0 ? (
            (active.kind !== 'all' || level !== 'all') && (
              <p className="px-4 py-8 text-center text-sm text-muted-foreground">
                {level === 'problems' ? 'No problems here.' : 'No suggestions here.'}
              </p>
            )
          ) : (
            <motion.div {...settle}>
              <ul ref={listRef} aria-label="Findings" className="divide-y divide-border">
                {shown.map((finding) => (
                  <FindingRow
                    key={finding.id}
                    finding={finding}
                    expanded={expanded.has(finding.id)}
                    onToggle={() => toggle(finding.id)}
                    onOpen={() => void open(finding)}
                    busy={change.isPending}
                    onChange={(action) => change.mutate({ finding, action })}
                    failure={failure?.id === finding.id ? failure.message : null}
                  />
                ))}
              </ul>
            </motion.div>
          )}
        </div>
      )}
    </div>
  )
}

function FindingRow({
  finding,
  expanded,
  onToggle,
  onOpen,
  busy,
  onChange,
  failure
}: {
  finding: HealthFinding
  expanded: boolean
  onToggle: () => void
  onOpen: () => void
  busy: boolean
  onChange: (action: Change['action']) => void
  failure: string | null
}): React.JSX.Element {
  const resolveProjectLabel = useProjectLabel()
  const panelId = useId()
  const { Icon, label, className } = SEVERITY[finding.severity]
  const { resource, resourceName, scope, target, details, moreDetails } = finding
  const subject = findingSubject(finding)
  const count = details.length + moreDetails
  const openLabel =
    target.kind === 'settings'
      ? 'Open Settings'
      : target.kind === 'agent-file'
        ? 'Reveal file'
        : 'Open'
  // A plugin's hook opens the Hooks panel, not the plugin.
  const openName =
    target.kind === 'hooks' && subject
      ? `Open: ${finding.title}, ${subject.name}`
      : resourceName
        ? `${openLabel} ${resourceName}`
        : `${openLabel}: ${finding.title}`

  return (
    <li data-finding-id={finding.id}>
      <div className="flex items-center gap-2 pr-4 transition-colors hover:bg-accent/50">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={expanded ? panelId : undefined}
          onClick={onToggle}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-2 pl-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <ChevronRight
            aria-hidden="true"
            className={cn(
              'size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none',
              expanded && 'rotate-90'
            )}
          />
          <Icon aria-hidden="true" className={cn('size-4 shrink-0', className)} />
          <span className="sr-only">{label}: </span>
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-[13px] font-medium">{finding.title}</span>
            <span className="flex min-w-0 gap-1 text-xs text-muted-foreground">
              {subject ? (
                <>
                  <span className="shrink-0">{subject.kind}</span>
                  <span aria-hidden="true">·</span>
                  <span className="truncate text-foreground">{subject.name}</span>
                  {scope.projectPath && (
                    <>
                      <span aria-hidden="true">·</span>
                      <ProjectName label={resolveProjectLabel(scope.projectPath)} />
                    </>
                  )}
                </>
              ) : (
                <span>
                  {count.toLocaleString()} {count === 1 ? 'item' : 'items'}
                </span>
              )}
            </span>
          </span>
        </button>
        <Button type="button" variant="outline" size="xs" onClick={onOpen} aria-label={openName}>
          {openLabel}
        </Button>
      </div>
      {failure && (
        <p role="alert" className="px-4 pb-2 pl-16 text-xs text-destructive">
          {failure}
        </p>
      )}
      {expanded && (
        <div id={panelId} className="flex flex-col gap-2 px-4 pt-1 pb-3 pl-16 text-[13px]">
          <ul
            className={cn(
              'flex text-muted-foreground',
              // A finding about many skills lists their names, which are short.
              findingType(finding) === 'skill' && !resource
                ? 'flex-wrap gap-x-4 gap-y-0.5'
                : 'flex-col gap-0.5'
            )}
          >
            {details.map((detail) => (
              <li key={detail} className="min-w-0 break-words select-text">
                {detail}
              </li>
            ))}
            {moreDetails > 0 && <li>and {moreDetails.toLocaleString()} more</li>}
          </ul>
          <p>{finding.recommendation}</p>
          {(finding.observedAt || finding.coverage === 'partial') && (
            <p className="text-xs text-muted-foreground">
              {finding.observedAt &&
                `${finding.ruleId === 'plugin-update' ? 'Catalog from' : 'Checked'} ${formatRelativeTime(finding.observedAt)}. `}
              {finding.coverage === 'partial' &&
                'Some files couldn’t be read, so there may be more.'}
            </p>
          )}
          {finding.dismissal ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={busy}
                onClick={() => onChange('restore')}
              >
                Show again
              </Button>
              <span className="text-xs text-muted-foreground">
                {hiddenUntil(finding.dismissal.until)}
              </span>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={busy}
                title="Hide this until something new is found"
                onClick={() => onChange({ snoozeDays: null })}
              >
                Acknowledge
              </Button>
              {HEALTH_SNOOZE_DAYS.map((snoozeDays) => (
                <Button
                  key={snoozeDays}
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={busy}
                  onClick={() => onChange({ snoozeDays })}
                >
                  Snooze {days(snoozeDays)}
                </Button>
              ))}
            </div>
          )}
        </div>
      )}
    </li>
  )
}
