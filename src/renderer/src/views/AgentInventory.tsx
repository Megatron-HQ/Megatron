import { useCallback, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  createColumnHelper,
  createSortedRowModel,
  rowSortingFeature,
  sortFn_basic,
  sortFn_text,
  tableFeatures,
  useTable
} from '@tanstack/react-table'
import type { ColumnDef, SortingState } from '@tanstack/react-table'
import { Search, Workflow } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { GlideTitle } from '@/components/GlideTitle'
import { SortButton } from '@/components/SortButton'
import { AgentStatusBadge } from '@/components/AgentStatusBadge'
import { ManageFoldersButton } from '@/components/ManageFoldersButton'
import { ProjectAvailabilityNotice } from '@/components/ProjectAvailabilityNotice'
import { ProjectName } from '@/components/ProjectName'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader as TableHeadGroup,
  TableRow
} from '@/components/ui/table'
import {
  agentFilterTitle,
  agentSourceLabel,
  otherRunText,
  type AgentFilter,
  type AgentListRow
} from '@/lib/agent-filter'
import { ENTER, agentTitleGlideId, useSettle } from '@/lib/transitions'
import { ariaSort } from '@/lib/aria-sort'
import { useGlideHighlight } from '@/lib/use-glide-highlight'
import { formatRelativeTime } from '@/lib/relative-time'
import { formatUsageSince } from '@/lib/usage-since'
import { useProjectLabel } from '@/lib/use-project-label'
import { cn } from '@/lib/utils'
import type { OtherAgentActivity, ProjectFolder, SkippedGrant } from '../../../shared/ipc'

const ROW_HEIGHT = 40
const HEADER_HEIGHT = 40
const SKELETON_ROWS = 6

const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: { text: sortFn_text, number: sortFn_basic }
})

const COLUMN_WIDTH: Record<string, string> = {
  // The description gives way first: below 1000px its column goes, and the detail page has it.
  name: 'w-[26%] max-[1000px]:w-auto',
  description: 'w-auto max-[1000px]:hidden',
  source: 'w-[16%] max-[1000px]:w-[130px]',
  runs: 'w-[80px]',
  lastRun: 'w-[130px]'
}

// Rows carry their source's text, so sorting reads what the column shows.
type InventoryRow = AgentListRow & { source: string }

const columnHelper = createColumnHelper<typeof features, InventoryRow>()

const columns: ColumnDef<typeof features, InventoryRow, unknown>[] = columnHelper.columns([
  columnHelper.accessor((row) => row.agent.name, {
    id: 'name',
    header: 'Name',
    sortFn: 'text',
    cell: (info) => (
      <span className="flex min-w-0 items-center gap-2">
        <GlideTitle
          glideId={agentTitleGlideId(info.row.original.key)}
          level="list"
          className="block truncate font-medium"
        >
          {info.getValue()}
        </GlideTitle>
        <AgentStatusBadge agent={info.row.original.agent} />
      </span>
    )
  }),
  columnHelper.accessor((row) => row.agent.description ?? '', {
    id: 'description',
    header: 'Description',
    sortFn: 'text',
    cell: (info) => (
      <span className="block truncate text-muted-foreground">{info.getValue() || '—'}</span>
    )
  }),
  columnHelper.accessor('source', {
    header: 'Source',
    sortFn: 'text',
    cell: (info) =>
      info.row.original.agent.scope === 'project' ? (
        <ProjectName label={info.getValue()} className="text-muted-foreground" />
      ) : (
        <span className="block truncate text-muted-foreground">{info.getValue()}</span>
      )
  }),
  columnHelper.accessor((row) => row.runs ?? 0, {
    id: 'runs',
    header: 'Runs',
    sortFn: 'number',
    cell: (info) => (
      <span className="font-mono text-xs tabular-nums">
        {info.getValue() === 0 ? '—' : info.getValue().toLocaleString()}
      </span>
    )
  }),
  columnHelper.accessor((row) => (row.lastRunAt === null ? 0 : Date.parse(row.lastRunAt)), {
    id: 'lastRun',
    header: 'Last run',
    sortFn: 'number',
    cell: ({ row: { original } }) => (
      <span className="text-xs text-muted-foreground">
        {original.lastRunAt ? formatRelativeTime(original.lastRunAt) : '—'}
      </span>
    )
  })
])

function emptyTitle(filter: AgentFilter): string {
  if (filter.kind === 'all') return 'No agents yet'
  if (filter.kind === 'projects' && filter.projectPath) return 'No agents in this folder'
  return `No ${agentFilterTitle(filter).toLowerCase()}`
}

const EMPTY_DETAIL: Record<AgentFilter['kind'], string> = {
  all: 'An agent is a Markdown file in .claude/agents that tells Claude Code how to do one kind of task.',
  user: 'Your own agents live in the agents folder of your Claude Code folder and work in every project.',
  projects:
    'Project agents live in a repository’s .claude/agents. Megatron reads the folders you allow.',
  plugins: 'Plugin agents come with installed plugins.'
}

const NOT_SEEN =
  'Megatron can’t see agents your organization manages, or ones given to a single session with --agents or --add-dir.'

// Runs that belong to no line above. Nothing to open: there is no single file behind them.
function OtherRuns({ others }: { others: OtherAgentActivity[] }): React.JSX.Element | null {
  if (others.length === 0) return null
  return (
    <section className="flex flex-col gap-2 px-3 pt-6">
      <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
        Also ran · {others.length.toLocaleString()}
      </h3>
      <ul aria-label="Other agents that ran" className="flex flex-col rounded-md bg-muted">
        {others.map((other) => {
          const { label, detail } = otherRunText(other)
          return (
            <li
              key={`${other.kind}:${other.name}`}
              className="flex items-center gap-3 px-3 py-1.5 text-[13px]"
            >
              <span className="min-w-0 flex-1 truncate font-medium" title={other.name}>
                {other.name}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground" title={detail}>
                {label}
              </span>
              <span className="w-[80px] shrink-0 text-right font-mono text-xs tabular-nums">
                {other.runs.toLocaleString()} {other.runs === 1 ? 'run' : 'runs'}
              </span>
              <span className="w-[110px] shrink-0 text-right text-xs text-muted-foreground">
                {formatRelativeTime(other.lastRunAt)}
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

interface AgentInventoryProps {
  agents: AgentListRow[]
  // Runs of no listed agent, for the list of all of them only.
  others: OtherAgentActivity[]
  loading: boolean
  activityFailed: boolean
  filter: AgentFilter
  // Since when every run is counted (AgentActivityList.runsSince).
  runsSince: string | null
  availability?: ProjectFolder['status']
  onSelect: (key: string) => void
  onOpenSearch: () => void
  onAddFolders: (target?: string) => Promise<SkippedGrant[]>
  onHideFolder: (path: string) => Promise<void>
  onManageFolders: () => void
  // The row Back left from, focused when the list mounts so Back returns to where the user was.
  restoreFocusKey?: string | null
}

export function AgentInventory({
  agents,
  others,
  loading,
  activityFailed,
  filter,
  runsSince,
  availability,
  onSelect,
  onOpenSearch,
  onAddFolders,
  onHideFolder,
  onManageFolders,
  restoreFocusKey = null
}: AgentInventoryProps): React.JSX.Element {
  const resolveProjectLabel = useProjectLabel()
  const [sorting, setSorting] = useState<SortingState>([])
  const [focusedIndex, setFocusedIndex] = useState(0)
  const containerRef = useRef<HTMLDivElement>(null)
  const { hoveredId, setHoveredId, onMouseLeave, reduceMotion, transition } =
    useGlideHighlight<string>()

  const data = useMemo(
    () =>
      agents.map((row) => ({ ...row, source: agentSourceLabel(row.agent, resolveProjectLabel) })),
    [agents, resolveProjectLabel]
  )
  const table = useTable({
    features,
    columns,
    data,
    getRowId: (row) => row.key,
    state: { sorting },
    onSortingChange: setSorting
  })

  const rows = table.getRowModel().rows
  const headerTitle =
    filter.kind === 'projects' && filter.projectPath
      ? `Projects / ${resolveProjectLabel(filter.projectPath)} agents`
      : agentFilterTitle(filter)
  const hasRows = rows.length > 0
  const runsSinceLabel = formatUsageSince(runsSince)
  const safeFocusedIndex = Math.min(focusedIndex, Math.max(rows.length - 1, 0))
  const highlightIndex = hoveredId !== null ? rows.findIndex((row) => row.id === hoveredId) : -1
  const settle = useSettle(loading)

  const focusRow = useCallback(
    (index: number): void => {
      const clamped = Math.max(0, Math.min(index, rows.length - 1))
      setFocusedIndex(clamped)
      const key = rows[clamped]?.id
      const rowEl = [
        ...(containerRef.current?.querySelectorAll<HTMLElement>('tbody tr') ?? [])
      ].find((el) => el.dataset.rowKey === key)
      rowEl?.focus()
    },
    [rows]
  )

  const pendingRestoreKey = useRef(restoreFocusKey)
  const focusShownRows = useEffectEvent(() => {
    if (containerRef.current?.contains(document.activeElement)) return
    const restoreIndex = rows.findIndex((row) => row.id === pendingRestoreKey.current)
    pendingRestoreKey.current = null
    focusRow(Math.max(restoreIndex, 0))
  })

  useLayoutEffect(() => {
    if (hasRows) focusShownRows()
  }, [hasRows, rows.length])

  const headers = (
    <TableRow className="h-10">
      {table.getHeaderGroups()[0].headers.map((header) => (
        <TableHead
          key={header.id}
          aria-sort={ariaSort(header.column.getIsSorted())}
          className={cn(
            'px-3 py-2 text-[11px] font-medium tracking-wide text-muted-foreground uppercase',
            COLUMN_WIDTH[header.column.id]
          )}
        >
          {header.column.getCanSort() && !loading ? (
            <SortButton
              sorted={header.column.getIsSorted()}
              onClick={header.column.getToggleSortingHandler()}
            >
              <table.FlexRender header={header} />
            </SortButton>
          ) : (
            <table.FlexRender header={header} />
          )}
        </TableHead>
      ))}
    </TableRow>
  )

  const footnote = <p className="px-3 pt-4 text-[11px] text-muted-foreground">{NOT_SEEN}</p>

  let body: React.JSX.Element
  if (loading) {
    body = (
      <div className="flex-1 overflow-auto">
        <Table className="table-fixed">
          <TableHeadGroup>{headers}</TableHeadGroup>
          <TableBody>
            {Array.from({ length: SKELETON_ROWS }).map((_, i) => (
              <TableRow key={i} className="h-10 border-b-0">
                {Object.entries(COLUMN_WIDTH).map(([id, width]) => (
                  <TableCell key={id} className={cn('px-3 py-2', width)}>
                    <Skeleton className={cn('h-4', id === 'name' ? 'w-32' : 'w-12')} />
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    )
  } else if (!hasRows) {
    body = (
      <div className="flex flex-1 flex-col overflow-y-auto pb-4">
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-8 text-center">
          <Workflow aria-hidden="true" className="size-8 text-muted-foreground" />
          <p className="text-sm font-medium">{emptyTitle(filter)}</p>
          <p className="max-w-[380px] text-sm text-muted-foreground">{EMPTY_DETAIL[filter.kind]}</p>
        </div>
        <OtherRuns others={others} />
        {footnote}
      </div>
    )
  } else {
    body = (
      <motion.div
        ref={containerRef}
        layoutScroll
        {...settle}
        className="relative flex-1 overflow-auto pb-4"
        onMouseLeave={onMouseLeave}
      >
        {highlightIndex >= 0 && (
          <motion.div
            className="pointer-events-none absolute inset-x-0 z-0 bg-accent"
            initial={false}
            animate={{ top: HEADER_HEIGHT + highlightIndex * ROW_HEIGHT, height: ROW_HEIGHT }}
            transition={transition}
          />
        )}
        <Table aria-label={headerTitle} className="relative z-10 table-fixed">
          <TableHeadGroup>{headers}</TableHeadGroup>
          <TableBody>
            <AnimatePresence initial={false}>
              {rows.map((row, index) => (
                <motion.tr
                  key={row.id}
                  data-slot="table-row"
                  data-row-key={row.id}
                  tabIndex={index === safeFocusedIndex ? 0 : -1}
                  aria-label={`${row.original.agent.name}, ${row.original.source}`}
                  className="h-10 cursor-pointer border-b-0 text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  initial={reduceMotion ? false : { opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={reduceMotion ? { duration: 0 } : ENTER}
                  onFocus={() => setFocusedIndex(index)}
                  onMouseEnter={() => setHoveredId(row.id)}
                  onClick={() => onSelect(row.original.key)}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowDown') {
                      event.preventDefault()
                      focusRow(index + 1)
                    } else if (event.key === 'ArrowUp') {
                      event.preventDefault()
                      focusRow(index - 1)
                    } else if (event.key === 'Home') {
                      event.preventDefault()
                      focusRow(0)
                    } else if (event.key === 'End') {
                      event.preventDefault()
                      focusRow(rows.length - 1)
                    } else if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      onSelect(row.original.key)
                    }
                  }}
                >
                  {row.getAllCells().map((cell) => (
                    <TableCell
                      key={cell.id}
                      className={cn('px-3 py-2', COLUMN_WIDTH[cell.column.id])}
                    >
                      <table.FlexRender cell={cell} />
                    </TableCell>
                  ))}
                </motion.tr>
              ))}
            </AnimatePresence>
          </TableBody>
        </Table>
        <OtherRuns others={others} />
        {footnote}
      </motion.div>
    )
  }

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <ProjectAvailabilityNotice
        status={availability}
        message={
          filter.kind === 'projects' && filter.projectPath
            ? `${resolveProjectLabel(filter.projectPath)} needs folder access to read its agents.`
            : undefined
        }
        projects={
          filter.kind === 'projects' && filter.projectPath ? [filter.projectPath] : undefined
        }
        onAddFolders={onAddFolders}
        onHideFolder={onHideFolder}
      />
      <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-border px-4">
        <h2 title={headerTitle} className="truncate text-[13px] font-semibold">
          {headerTitle}
          {!loading && <span className="font-normal text-muted-foreground"> · {rows.length}</span>}
        </h2>
        <div className="flex shrink-0 items-center gap-3">
          {runsSinceLabel && (
            <span
              title={`Every run since ${runsSinceLabel}, including ones whose transcripts Claude Code has since deleted.`}
              className="text-[11px] text-muted-foreground max-[1000px]:hidden"
            >
              Runs since {runsSinceLabel}
            </span>
          )}
          {filter.kind === 'projects' && <ManageFoldersButton onClick={onManageFolders} />}
          <button
            type="button"
            onClick={onOpenSearch}
            className="flex shrink-0 items-center gap-2 rounded-md border border-border bg-muted px-2.5 py-1 text-[13px] text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Search className="size-3.5" />
            Search
            <kbd className="rounded border border-border bg-background px-1 font-mono text-[11px]">
              {window.api?.platform === 'darwin' ? '⌘K' : 'Ctrl+K'}
            </kbd>
          </button>
        </div>
      </div>
      {activityFailed && (
        <p
          role="alert"
          className="shrink-0 border-b border-border bg-destructive/10 px-4 py-1.5 text-[11px] text-destructive"
        >
          Could not count runs. The next scan tries again.
        </p>
      )}
      {body}
    </div>
  )
}
