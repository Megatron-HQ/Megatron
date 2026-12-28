import { ManageFoldersButton } from '@/components/ManageFoldersButton'
import { ProjectAvailabilityNotice } from '@/components/ProjectAvailabilityNotice'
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
import {
  AlertTriangle,
  BotOff,
  CircleAlert,
  Clock,
  FolderOpen,
  Info,
  Power,
  Search,
  Webhook
} from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { ClaudeIcon } from '@/components/ClaudeIcon'
import { GlideTitle } from '@/components/GlideTitle'
import { SortButton } from '@/components/SortButton'
import { LintStatusBadge } from '@/components/LintStatusBadge'
import { SourceBadge } from '@/components/SourceBadge'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader as TableHeadGroup,
  TableRow
} from '@/components/ui/table'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ENTER, skillTitleGlideId, useSettle } from '@/lib/transitions'
import { ariaSort } from '@/lib/aria-sort'
import { useGlideHighlight } from '@/lib/use-glide-highlight'
import { cn } from '@/lib/utils'
import { skippedGrantMessage, useFolderGrant } from '@/lib/folder-grant'
import { parseHookEvents } from '@/lib/hook-events'
import {
  getFilterHeaderTitle,
  projectRootForSkill,
  shouldShowSourceColumn,
  type SourceFilter
} from '@/lib/source-filter'
import { SYNCED_ICON } from '@/lib/source-icon'
import { useProjectLabel } from '@/lib/use-project-label'
import { usesSinceTitle } from '@/lib/usage-since'
import { describeSkillUses } from '@/lib/skill-uses'
import type { ProjectLabelResolver } from '@/lib/project-tree'
import { ProjectName } from '@/components/ProjectName'
import {
  getPluginBareName,
  getSkillDisplayName,
  getSourceDisplayName,
  getSourceSortKey,
  getSourceTooltip
} from '@/lib/source-name'
import type { InventorySkillRow, SkippedGrant } from '../../../shared/ipc'

const ROW_HEIGHT = 40
const HEADER_HEIGHT = 40
const NARROW_VIEWPORT_DESCRIPTION_CLASS = 'max-[1000px]:hidden'

const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: { text: sortFn_text, number: sortFn_basic }
})

const columnHelper = createColumnHelper<typeof features, InventorySkillRow>()

const COLUMN_WIDTH: Record<string, string> = {
  // At the 860px minimum window, these narrow widths must fit beside the 56px rail, the pinned
  // sidebar and a vertical scrollbar, or Uses clips. Source badges and repo names truncate.
  repository: 'w-[220px] max-[1000px]:w-[164px]',
  name: 'w-[200px] max-[1000px]:w-[160px]',
  status: 'w-[100px] max-[1000px]:w-[90px]',
  source: 'w-[220px] max-[1000px]:w-[164px]',
  est_listing_tokens: 'w-[90px] max-[1000px]:w-[75px]',
  total_invocations: 'w-[80px] max-[1000px]:w-[65px]'
}

// What a screen reader says for a focused row. Two sources can each hold a skill of the same name.
function rowName(skill: InventorySkillRow, resolveProjectLabel: ProjectLabelResolver): string {
  const source =
    skill.source_type === 'project'
      ? resolveProjectLabel(projectRootForSkill(skill))
      : getSourceDisplayName(
          skill.source_type,
          skill.source_path,
          skill.plugin_name,
          skill.is_synced === 1
        )
  return `${getSkillDisplayName(skill.name, skill.source_type, skill.plugin_name)}, ${source}`
}

const SYNCED_TOOLTIP = getSourceTooltip('global', undefined, undefined, true)

const nameColumn = columnHelper.accessor(
  (row) => getSkillDisplayName(row.name, row.source_type, row.plugin_name),
  {
    id: 'name',
    header: 'Name',
    sortFn: 'text',
    cell: (info) => {
      const row = info.row.original
      return (
        <span className="flex min-w-0 items-center gap-1.5">
          <GlideTitle glideId={skillTitleGlideId(row.id)} level="list" className="truncate">
            {info.getValue()}
          </GlideTitle>
          {row.is_synced === 1 && (
            <Tooltip>
              <TooltipTrigger asChild>
                <SYNCED_ICON
                  role="img"
                  aria-label="Synced"
                  className="size-3 shrink-0 text-muted-foreground"
                />
              </TooltipTrigger>
              <TooltipContent>{SYNCED_TOOLTIP}</TooltipContent>
            </Tooltip>
          )}
          {row.hook_events !== null && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Webhook
                  role="img"
                  aria-label="Runs via hooks"
                  className="size-3 shrink-0 text-muted-foreground"
                />
              </TooltipTrigger>
              <TooltipContent>
                Also runs via hooks: {parseHookEvents(row.hook_events).join(', ')}
              </TooltipContent>
            </Tooltip>
          )}
          {row.model_invocable === 0 && (
            <Tooltip>
              <TooltipTrigger asChild>
                <BotOff
                  role="img"
                  aria-label="User-invocable only"
                  className="size-3 shrink-0 text-muted-foreground"
                />
              </TooltipTrigger>
              <TooltipContent>
                User-invocable only — Claude won&apos;t auto-invoke this. Run it with{' '}
                <span className="font-mono">/{row.name}</span>.
              </TooltipContent>
            </Tooltip>
          )}
          {row.shadowed_by_skill_id !== null && (
            <Tooltip>
              <TooltipTrigger asChild>
                <AlertTriangle
                  role="img"
                  aria-label="Shadowed by a global skill"
                  className="size-3 shrink-0 text-warning"
                />
              </TooltipTrigger>
              <TooltipContent>
                A global skill with the same name always wins. This one can never run.
              </TooltipContent>
            </Tooltip>
          )}
          {row.disabled_reason !== null && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Power role="img" aria-label="Disabled" className="size-3 shrink-0 text-dormant" />
              </TooltipTrigger>
              <TooltipContent>
                {row.disabled_reason === 'plugin'
                  ? 'Plugin is disabled — not loaded into context.'
                  : 'Disabled via /skills — not loaded into context.'}
              </TooltipContent>
            </Tooltip>
          )}
          {row.stale && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Clock
                  role="img"
                  aria-label="Not run in the last 30 days"
                  className="size-3 shrink-0 text-dormant"
                />
              </TooltipTrigger>
              <TooltipContent>Not run in the last 30 days of recorded sessions.</TooltipContent>
            </Tooltip>
          )}
        </span>
      )
    }
  }
)

const statusColumn = columnHelper.accessor('lint_status', {
  id: 'status',
  header: 'Status',
  sortFn: (rowA, rowB) => {
    const order: Record<string, number> = { error: 0, warning: 1, clean: 2 }
    const aVal = order[rowA.original.lint_status] ?? 3
    const bVal = order[rowB.original.lint_status] ?? 3
    return aVal - bVal
  },
  cell: (info) => {
    const row = info.row.original
    return (
      <LintStatusBadge
        status={row.lint_status}
        errorCount={row.error_count}
        warningCount={row.warning_count}
      />
    )
  }
})

const sourceColumn = (
  resolveProjectLabel: ProjectLabelResolver
): ColumnDef<typeof features, InventorySkillRow, string> =>
  columnHelper.accessor(
    (row) =>
      row.source_type === 'project'
        ? `1_${resolveProjectLabel(projectRootForSkill(row)).toLowerCase()}`
        : getSourceSortKey(row.source_type, row.source_path, row.plugin_name, false),
    {
      id: 'source',
      header: 'Source',
      sortFn: 'text',
      cell: (info) => {
        const row = info.row.original
        return (
          <SourceBadge
            label={
              row.source_type === 'project'
                ? resolveProjectLabel(projectRootForSkill(row))
                : undefined
            }
            type={row.source_type}
            sourcePath={row.source_path}
            pluginName={row.plugin_name}
          />
        )
      }
    }
  )

const descriptionColumn = columnHelper.accessor('description', {
  header: 'Description',
  sortFn: 'text',
  sortUndefined: 'last',
  cell: (info) => (
    <span className="block truncate text-muted-foreground">{info.getValue() ?? '—'}</span>
  )
})

const tokensColumn = columnHelper.accessor('est_listing_tokens', {
  header: 'Tokens',
  sortFn: 'number',
  cell: (info) => (
    <span className="block text-right font-mono text-xs tabular-nums text-muted-foreground">
      {info.getValue().toLocaleString()}
    </span>
  )
})

// Sorts by the count shown: Megatron's own, else Claude Code's counter (#85), so a skill used only
// before Megatron's history began doesn't sort with the ones never used at all.
const usesColumn = (
  usesSince: string | null
): ColumnDef<typeof features, InventorySkillRow, number> =>
  columnHelper.accessor((skill) => describeSkillUses(skill, usesSince).count, {
    id: 'total_invocations',
    header: 'Uses',
    sortFn: 'number',
    cell: (info) => {
      const uses = describeSkillUses(info.row.original, usesSince)
      return (
        <span
          className={cn(
            'block text-right font-mono text-xs tabular-nums text-muted-foreground',
            uses.source === 'claude-code' && 'italic'
          )}
          title={uses.source === 'megatron' ? undefined : uses.title}
        >
          {uses.label}
        </span>
      )
    }
  })

const allColumns = (
  resolveProjectLabel: ProjectLabelResolver,
  usesSince: string | null
): ColumnDef<typeof features, InventorySkillRow, unknown>[] =>
  columnHelper.columns([
    nameColumn,
    statusColumn,
    sourceColumn(resolveProjectLabel),
    descriptionColumn,
    tokensColumn,
    usesColumn(usesSince)
  ])

const repositoryColumn = (
  resolveProjectLabel: ProjectLabelResolver
): ColumnDef<typeof features, InventorySkillRow, string> =>
  columnHelper.accessor((skill) => resolveProjectLabel(projectRootForSkill(skill)), {
    id: 'repository',
    header: 'Repository',
    sortFn: 'text',
    cell: (info) => (
      <span
        className="block text-left text-xs text-muted-foreground"
        title={projectRootForSkill(info.row.original)}
      >
        <ProjectName label={info.getValue()} />
      </span>
    )
  })

function buildColumns(
  showSource: boolean,
  showRepository: boolean,
  resolveProjectLabel: ProjectLabelResolver,
  usesSince: string | null
): ColumnDef<typeof features, InventorySkillRow, unknown>[] {
  if (showRepository)
    return columnHelper.columns([
      nameColumn,
      statusColumn,
      repositoryColumn(resolveProjectLabel),
      descriptionColumn,
      tokensColumn,
      usesColumn(usesSince)
    ])
  const columns = allColumns(resolveProjectLabel, usesSince)
  return showSource ? columns : columns.filter((column) => column.id !== 'source')
}

interface SkillInventoryProps {
  availability?: import('../../../shared/ipc').ProjectFolder['status']
  skills: InventorySkillRow[]
  // Since when Uses counts every use (SkillsListResult.usesSince), named in its header tooltip.
  usesSince?: string | null
  loading: boolean
  filter: SourceFilter
  onSelect: (id: number) => void
  onOpenSearch: () => void
  onManageFolders?: () => void
  onGrantFolder?: (target?: string) => Promise<SkippedGrant[]>
  onHideFolder?: (path: string) => Promise<void>
  // The row Back left from: focused (and so scrolled into view) when the list mounts, so Back
  // returns to where the user was instead of row 0 at the top.
  restoreFocusId?: number | null
}

export function SkillInventory({
  skills,
  usesSince = null,
  loading,
  filter,
  availability,
  onSelect,
  onOpenSearch,
  onManageFolders,
  onGrantFolder,
  onHideFolder,
  restoreFocusId = null
}: SkillInventoryProps): React.JSX.Element {
  const resolveProjectLabel = useProjectLabel()
  const [sorting, setSorting] = useState<SortingState>([])
  const [focusedIndex, setFocusedIndex] = useState(0)
  const containerRef = useRef<HTMLDivElement>(null)
  const { hoveredId, setHoveredId, onMouseLeave, reduceMotion, transition } =
    useGlideHighlight<number>()

  const showRepository = filter.kind === 'project' && !filter.exact
  const showSource = shouldShowSourceColumn(filter) && !showRepository
  const columns = useMemo(
    () => buildColumns(showSource, showRepository, resolveProjectLabel, usesSince),
    [showSource, showRepository, resolveProjectLabel, usesSince]
  )

  const table = useTable({
    features,
    columns,
    data: skills,
    state: { sorting },
    onSortingChange: setSorting
  })

  const rows = table.getRowModel().rows
  const hasRows = rows.length > 0
  const safeFocusedIndex = Math.min(focusedIndex, Math.max(rows.length - 1, 0))
  const highlightIndex =
    hoveredId !== null ? rows.findIndex((row) => row.original.id === hoveredId) : -1

  const settle = useSettle(loading)
  const headerTitle =
    filter.kind === 'project' && filter.projectRoot
      ? `Project / ${resolveProjectLabel(filter.projectRoot)} Skills`
      : getFilterHeaderTitle(filter)

  const focusRow = useCallback(
    (index: number): void => {
      const clamped = Math.max(0, Math.min(index, rows.length - 1))
      setFocusedIndex(clamped)
      // AnimatePresence keeps a leaving row mounted at its old position for a beat after the rows
      // change, so a DOM position can name a row on its way out. The key can't.
      const key = rows[clamped]?.id
      const rowEl = [
        ...(containerRef.current?.querySelectorAll<HTMLElement>('tbody tr') ?? [])
      ].find((el) => el.dataset.rowKey === key)
      rowEl?.focus()
    },
    [rows]
  )

  // Spent by the first focus; every later run (a filter change) starts at row 0.
  const pendingRestoreId = useRef(restoreFocusId)
  // An effect event, so the effect below keeps today's triggers rather than re-running whenever
  // a poll hands back new rows.
  const focusShownRows = useEffectEvent(() => {
    if (containerRef.current?.contains(document.activeElement)) return
    const restoreIndex = rows.findIndex((row) => row.original.id === pendingRestoreId.current)
    pendingRestoreId.current = null
    focusRow(Math.max(restoreIndex, 0))
  })

  // A layout effect, so Back's scroll to the opened row lands before the first paint rather than
  // a frame after the list shows at the top.
  useLayoutEffect(() => {
    if (hasRows) focusShownRows()
  }, [filter, hasRows, rows.length])

  let body: React.JSX.Element
  if (loading) {
    body = (
      <div className="flex-1 overflow-auto">
        <Table className="table-fixed">
          <TableHeadGroup>
            <TableRow className="h-10">
              <TableHead className={cn('px-3 py-2', COLUMN_WIDTH.name)}>Name</TableHead>
              <TableHead className={cn('px-3 py-2', COLUMN_WIDTH.status)}>Status</TableHead>
              {showSource && (
                <TableHead className={cn('px-3 py-2', COLUMN_WIDTH.source)}>Source</TableHead>
              )}
              {showRepository && (
                <TableHead className={cn('px-3 py-2', COLUMN_WIDTH.repository)}>
                  Repository
                </TableHead>
              )}
              <TableHead className={cn('px-3 py-2', NARROW_VIEWPORT_DESCRIPTION_CLASS)}>
                Description
              </TableHead>
              <TableHead className={cn('px-3 py-2', COLUMN_WIDTH.est_listing_tokens)}>
                Tokens
              </TableHead>
              <TableHead className={cn('px-3 py-2', COLUMN_WIDTH.total_invocations)}>
                Uses
              </TableHead>
            </TableRow>
          </TableHeadGroup>
          <TableBody>
            {Array.from({ length: 8 }).map((_, i) => (
              <TableRow key={i} className="h-10 border-b-0">
                <TableCell className="px-3 py-2">
                  <Skeleton className="h-4 w-32" />
                </TableCell>
                <TableCell className="px-3 py-2">
                  <Skeleton className="h-4 w-12" />
                </TableCell>
                {showRepository && (
                  <TableCell className={cn('px-3 py-2', COLUMN_WIDTH.repository)}>
                    <Skeleton className="h-4 w-20" />
                  </TableCell>
                )}
                {showSource && (
                  <TableCell className="px-3 py-2">
                    <Skeleton className="h-4 w-16" />
                  </TableCell>
                )}
                <TableCell className={cn('px-3 py-2', NARROW_VIEWPORT_DESCRIPTION_CLASS)}>
                  <Skeleton className="h-4 w-48" />
                </TableCell>
                <TableCell className="px-3 py-2">
                  <Skeleton className="ml-auto h-4 w-10" />
                </TableCell>
                <TableCell className="px-3 py-2">
                  <Skeleton className="ml-auto h-4 w-8" />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    )
  } else if (rows.length === 0) {
    body = <EmptyState filter={filter} onGrantFolder={onGrantFolder} />
  } else {
    body = (
      <motion.div
        ref={containerRef}
        layoutScroll
        {...settle}
        className="relative flex-1 overflow-auto"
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
          <TableHeadGroup>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id} className="h-10">
                {headerGroup.headers.map((header) => (
                  <TableHead
                    key={header.id}
                    aria-sort={ariaSort(header.column.getIsSorted())}
                    className={cn(
                      'px-3 py-2 text-[11px] font-medium tracking-wide text-muted-foreground uppercase',
                      COLUMN_WIDTH[header.column.id],
                      header.column.id === 'description' && NARROW_VIEWPORT_DESCRIPTION_CLASS
                    )}
                    title={
                      header.column.id === 'total_invocations'
                        ? usesSinceTitle(usesSince)
                        : undefined
                    }
                  >
                    {header.column.getCanSort() ? (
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
            ))}
          </TableHeadGroup>
          <TableBody>
            {/* Rows on screen when the list mounts arrive with it; rows added later fade in. */}
            <AnimatePresence initial={false}>
              {rows.map((row, index) => (
                <motion.tr
                  key={row.id}
                  data-slot="table-row"
                  data-row-key={row.id}
                  tabIndex={index === safeFocusedIndex ? 0 : -1}
                  aria-label={rowName(row.original, resolveProjectLabel)}
                  className="h-10 cursor-pointer border-b-0 text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  initial={reduceMotion ? false : { opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={reduceMotion ? { duration: 0 } : ENTER}
                  onFocus={() => setFocusedIndex(index)}
                  onMouseEnter={() => setHoveredId(row.original.id)}
                  onClick={() => onSelect(row.original.id)}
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
                      onSelect(row.original.id)
                    }
                  }}
                >
                  {row.getAllCells().map((cell) => (
                    <TableCell
                      key={cell.id}
                      className={cn(
                        'px-3 py-2',
                        COLUMN_WIDTH[cell.column.id],
                        cell.column.id === 'description' && NARROW_VIEWPORT_DESCRIPTION_CLASS
                      )}
                    >
                      <table.FlexRender cell={cell} />
                    </TableCell>
                  ))}
                </motion.tr>
              ))}
            </AnimatePresence>
          </TableBody>
        </Table>
      </motion.div>
    )
  }

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <ProjectAvailabilityNotice
        status={availability}
        message={
          filter.kind === 'project' && filter.projectRoot
            ? `${resolveProjectLabel(filter.projectRoot)} needs folder access to show its project skills.`
            : undefined
        }
        projects={
          filter.kind === 'project' && filter.projectRoot ? [filter.projectRoot] : undefined
        }
        onAddFolders={onGrantFolder}
        onHideFolder={onHideFolder}
      />
      <TableHeader
        title={headerTitle}
        count={loading ? null : rows.length}
        filter={filter}
        onOpenSearch={onOpenSearch}
        onManageFolders={onManageFolders}
      />
      {body}
    </div>
  )
}

function TableHeader({
  title,
  count,
  filter,
  onOpenSearch,
  onManageFolders
}: {
  title: string
  count: number | null
  filter: SourceFilter
  onOpenSearch: () => void
  onManageFolders?: () => void
}): React.JSX.Element {
  return (
    <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-border px-4">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="flex shrink-0 items-center gap-1.5 text-[13px] text-muted-foreground">
          <ClaudeIcon className="size-3.5" />
          <span className="max-[1000px]:hidden">Claude Code</span>
        </span>
        <span className="h-4 w-px shrink-0 bg-border" />
        <h2 className="truncate text-[13px] font-semibold" title={title}>
          {title}
          {count !== null && <span className="font-normal text-muted-foreground"> · {count}</span>}
        </h2>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {count !== null && count > 0 && (
          <span className="hidden shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground min-[901px]:flex">
            <kbd className="rounded border border-border bg-background px-1 font-mono text-[11px]">
              ↑↓
            </kbd>
            navigate
            <span className="text-border">·</span>
            <kbd className="rounded border border-border bg-background px-1 font-mono text-[11px]">
              ↵
            </kbd>
            open
          </span>
        )}
        {filter.kind === 'project' && onManageFolders && (
          <ManageFoldersButton onClick={onManageFolders} />
        )}
        <button
          type="button"
          onClick={onOpenSearch}
          className="flex shrink-0 items-center gap-2 rounded-md border border-border bg-muted px-2.5 py-1 text-[13px] text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Search className="size-3.5" />
          Search skills
          <kbd className="rounded border border-border bg-background px-1 font-mono text-[11px]">
            {window.api?.platform === 'darwin' ? '⌘K' : 'Ctrl+K'}
          </kbd>
        </button>
      </div>
    </div>
  )
}

function EmptyState({
  filter,
  onGrantFolder
}: {
  filter: SourceFilter
  onGrantFolder?: () => Promise<SkippedGrant[]>
}): React.JSX.Element {
  const resolveProjectLabel = useProjectLabel()
  const isProject = filter.kind === 'project'
  let title = 'No skills found'
  let message = 'Nothing was found for this filter.'

  if (filter.kind === 'project') {
    if (filter.projectRoot) {
      const projectName = resolveProjectLabel(filter.projectRoot)
      title = `No skills found in ${projectName}`
      message = `No skills were detected in ${projectName}'s .claude/skills folder.`
    } else {
      title = 'No project skills found'
      message = 'Project-level skills come from repos you grant Megatron access to.'
    }
  } else if (filter.kind === 'plugin') {
    if (filter.pluginName) {
      const pluginName = getPluginBareName(filter.pluginName)
      title = `No skills found for ${pluginName}`
      message = `No skills were detected for this plugin.`
    } else {
      title = 'No plugin skills found'
      message = 'Plugin skills are discovered from your installed Claude Code plugins.'
    }
  } else if (filter.kind === 'user-invocable-only') {
    title = 'No user-invocable-only skills'
    message =
      'Every global and plugin skill is model-invocable — Claude can route to all of them on its own.'
  }

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
      <FolderOpen className="size-8 text-muted-foreground" />
      <p className="text-sm font-medium">{title}</p>
      <p className="max-w-[360px] text-sm text-muted-foreground">{message}</p>
      {isProject && !filter.projectRoot && onGrantFolder && (
        <GrantFolderButton onGrantFolder={onGrantFolder} />
      )}
    </div>
  )
}

function GrantFolderButton({
  onGrantFolder
}: {
  onGrantFolder: () => Promise<SkippedGrant[]>
}): React.JSX.Element {
  const { grant, pending, skipped, error } = useFolderGrant(onGrantFolder)
  return (
    <>
      <button
        type="button"
        onClick={() => void grant()}
        disabled={pending}
        aria-busy={pending}
        className="mt-2 rounded-md bg-accent-lime px-3 py-1.5 text-sm font-medium text-accent-lime-foreground transition-opacity hover:opacity-90 active:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-wait disabled:opacity-70"
      >
        Grant a folder to scan for skills
      </button>
      {skipped.length > 0 && (
        <div
          role="status"
          className="flex max-w-[360px] gap-2 text-left text-xs text-muted-foreground"
        >
          <Info className="mt-px size-4 shrink-0" aria-hidden="true" />
          <ul className="min-w-0 space-y-0.5">
            {skipped.map((entry) => (
              <li key={entry.path} className="break-words">
                {skippedGrantMessage(entry)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && (
        <p role="alert" className="flex items-center gap-2 text-xs text-destructive">
          <CircleAlert className="size-4 shrink-0" aria-hidden="true" />
          Could not add folders. Please try again.
        </p>
      )}
    </>
  )
}
