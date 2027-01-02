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
import { FolderGit2, Search, TriangleAlert } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { GlideTitle } from '@/components/GlideTitle'
import { ManageFoldersButton } from '@/components/ManageFoldersButton'
import { ProjectName } from '@/components/ProjectName'
import { ProjectStateBadge } from '@/components/ProjectStateBadge'
import { SortButton } from '@/components/SortButton'
import { TextLink } from '@/components/TextLink'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader as TableHeadGroup,
  TableRow
} from '@/components/ui/table'
import { ariaSort } from '@/lib/aria-sort'
import {
  offeredProjectFilter,
  PROJECT_STATE_LABELS,
  projectFilterCounts,
  projectListRows,
  shownProjects,
  type ProjectFilter,
  type ProjectListRow
} from '@/lib/project-view'
import { formatRelativeTime } from '@/lib/relative-time'
import { ENTER, projectTitleGlideId, useSettle } from '@/lib/transitions'
import { useGlideHighlight } from '@/lib/use-glide-highlight'
import { useHealth } from '@/lib/use-health'
import { useProjectActivity, useWorkspaceProjects } from '@/lib/use-workspace-projects'
import { cn } from '@/lib/utils'

const ROW_HEIGHT = 40
const HEADER_HEIGHT = 40
const SKELETON_ROWS = 6

const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: { text: sortFn_text, number: sortFn_basic }
})

const COLUMN_WIDTH: Record<string, string> = {
  name: 'w-auto',
  state: 'w-[150px]',
  problems: 'w-[110px]',
  lastActive: 'w-[140px]'
}

const columnHelper = createColumnHelper<typeof features, ProjectListRow>()

const columns: ColumnDef<typeof features, ProjectListRow, unknown>[] = columnHelper.columns([
  columnHelper.accessor((row) => row.project.label, {
    id: 'name',
    header: 'Project',
    sortFn: 'text',
    cell: ({ row: { original } }) => (
      <span title={original.project.path} className="flex min-w-0">
        <GlideTitle
          glideId={projectTitleGlideId(original.project.id)}
          level="list"
          className="flex min-w-0 font-medium"
        >
          <ProjectName label={original.project.label} />
        </GlideTitle>
      </span>
    )
  }),
  columnHelper.accessor((row) => PROJECT_STATE_LABELS[row.project.state], {
    id: 'state',
    header: 'State',
    sortFn: 'text',
    cell: ({ row: { original } }) => <ProjectStateBadge state={original.project.state} />
  }),
  columnHelper.accessor((row) => row.problems ?? -1, {
    id: 'problems',
    header: 'Problems',
    sortFn: 'number',
    cell: ({ row: { original } }) =>
      original.problems ? (
        <span className="flex items-center gap-1.5 font-mono text-xs tabular-nums">
          <TriangleAlert aria-hidden="true" className="size-3 text-warning" />
          {original.problems.toLocaleString()}
        </span>
      ) : (
        <span
          className="text-xs text-muted-foreground"
          title={original.problems === null ? 'Not checked' : undefined}
        >
          {original.problems === null ? '—' : 'None'}
        </span>
      )
  }),
  columnHelper.accessor((row) => (row.lastActiveAt === null ? 0 : Date.parse(row.lastActiveAt)), {
    id: 'lastActive',
    header: 'Last active',
    sortFn: 'number',
    cell: ({ row: { original } }) => (
      <span
        title={
          original.countedWith !== null
            ? `You combined it with ${original.countedWith} in Usage, so their activity is counted together.`
            : original.lastActiveAt
              ? new Date(original.lastActiveAt).toLocaleString()
              : undefined
        }
        className="block truncate text-xs text-muted-foreground"
      >
        {original.countedWith !== null
          ? `With ${original.countedWith}`
          : original.lastActiveAt
            ? formatRelativeTime(original.lastActiveAt)
            : '—'}
      </span>
    )
  })
])

const TITLE: Record<ProjectFilter, string> = {
  all: 'All projects',
  ready: 'Ready projects',
  'needs-access': 'Projects that need access',
  missing: 'Projects not found',
  unavailable: 'Projects that can’t be read',
  hidden: 'Hidden projects'
}

export function ProjectInventory({
  filter,
  scanning,
  onSelect,
  onOpenSearch,
  onManageFolders,
  restoreFocusId
}: {
  filter: ProjectFilter
  scanning: boolean
  onSelect: (id: string) => void
  onOpenSearch: () => void
  onManageFolders: () => void
  // The row Back left from, focused when the list mounts so Back returns to where the user was.
  restoreFocusId: string | null
}): React.JSX.Element {
  const { list, isError, retry } = useWorkspaceProjects()
  const { data: health } = useHealth()
  const { data: activity, isError: activityFailed } = useProjectActivity()
  const [sorting, setSorting] = useState<SortingState>([])
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const { hoveredId, setHoveredId, onMouseLeave, reduceMotion, transition } =
    useGlideHighlight<string>()

  const counts = projectFilterCounts(list?.projects ?? [])
  const active = offeredProjectFilter(filter, counts)
  const data = useMemo(
    () =>
      list
        ? projectListRows(shownProjects(list.projects, active), list.catalog, health, activity)
        : [],
    [list, active, health, activity]
  )
  const table = useTable({
    features,
    columns,
    data,
    getRowId: (row) => row.project.id,
    state: { sorting },
    onSortingChange: setSorting
  })
  const rows = table.getRowModel().rows
  const hasRows = rows.length > 0
  const loading = list === undefined || (!hasRows && scanning)
  const title = TITLE[active]
  // By id: the order changes when activity arrives, and focus must stay on the same project.
  const focusedIndex = Math.max(
    rows.findIndex((row) => row.id === focusedId),
    0
  )
  const highlightIndex = hoveredId !== null ? rows.findIndex((row) => row.id === hoveredId) : -1
  const settle = useSettle(loading)

  const focusRow = useCallback(
    (index: number): void => {
      const id = rows[Math.max(0, Math.min(index, rows.length - 1))]?.id
      if (id === undefined) return
      setFocusedId(id)
      const rowEl = [
        ...(containerRef.current?.querySelectorAll<HTMLElement>('tbody tr') ?? [])
      ].find((element) => element.dataset.rowKey === id)
      rowEl?.focus()
    },
    [rows]
  )

  const pendingRestoreId = useRef(restoreFocusId)
  const focusShownRows = useEffectEvent(() => {
    if (containerRef.current?.contains(document.activeElement)) return
    const restoreIndex = rows.findIndex((row) => row.id === pendingRestoreId.current)
    pendingRestoreId.current = null
    focusRow(Math.max(restoreIndex, 0))
  })
  useLayoutEffect(() => {
    if (hasRows) focusShownRows()
  }, [hasRows, active])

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
          {loading ? (
            <table.FlexRender header={header} />
          ) : (
            <SortButton
              sorted={header.column.getIsSorted()}
              onClick={header.column.getToggleSortingHandler()}
            >
              <table.FlexRender header={header} />
            </SortButton>
          )}
        </TableHead>
      ))}
    </TableRow>
  )

  let body: React.JSX.Element
  if (isError) {
    body = (
      <div
        role="alert"
        className="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-muted-foreground"
      >
        <p>Could not load projects.</p>
        <TextLink onClick={retry}>Retry</TextLink>
      </div>
    )
  } else if (loading) {
    body = (
      <div className="flex-1 overflow-auto">
        <Table className="table-fixed">
          <TableHeadGroup>{headers}</TableHeadGroup>
          <TableBody>
            {Array.from({ length: SKELETON_ROWS }).map((_, index) => (
              <TableRow key={index} className="h-10 border-b-0">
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
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-8 text-center">
        <FolderGit2 aria-hidden="true" className="size-8 text-muted-foreground" />
        <p className="text-sm font-medium">
          {counts.hidden > 0 ? 'All projects are hidden' : 'No projects yet'}
        </p>
        <p className="max-w-[380px] text-sm text-muted-foreground">
          {counts.hidden > 0
            ? 'They are under Hidden in the sidebar.'
            : 'A project shows here once you use Claude Code in its folder, or give Megatron access to a folder that holds it.'}
        </p>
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
        <Table aria-label={title} className="relative z-10 table-fixed">
          <TableHeadGroup>{headers}</TableHeadGroup>
          <TableBody>
            <AnimatePresence initial={false}>
              {rows.map((row, index) => (
                <motion.tr
                  key={row.id}
                  data-slot="table-row"
                  data-row-key={row.id}
                  tabIndex={index === focusedIndex ? 0 : -1}
                  aria-label={`${row.original.project.label}, ${PROJECT_STATE_LABELS[row.original.project.state]}`}
                  className="h-10 cursor-pointer border-b-0 text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  initial={reduceMotion ? false : { opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={reduceMotion ? { duration: 0 } : ENTER}
                  onFocus={() => setFocusedId(row.id)}
                  onMouseEnter={() => setHoveredId(row.id)}
                  onClick={() => onSelect(row.id)}
                  onKeyDown={(event) => {
                    const next = {
                      ArrowDown: index + 1,
                      ArrowUp: index - 1,
                      Home: 0,
                      End: rows.length - 1
                    }[event.key]
                    const opens = event.key === 'Enter' || event.key === ' '
                    if (next === undefined && !opens) return
                    event.preventDefault()
                    if (next === undefined) onSelect(row.id)
                    else focusRow(next)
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
      </motion.div>
    )
  }

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-border px-4">
        <h2 title={title} className="truncate text-[13px] font-semibold">
          {title}
          {!loading && !isError && (
            <span className="font-normal text-muted-foreground"> · {rows.length}</span>
          )}
        </h2>
        <div className="flex shrink-0 items-center gap-3">
          <ManageFoldersButton onClick={onManageFolders} />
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
      {activityFailed && (
        <p
          role="alert"
          className="shrink-0 border-b border-border bg-destructive/10 px-4 py-1.5 text-[11px] text-destructive"
        >
          Could not read when projects were last active. The next scan tries again.
        </p>
      )}
      {body}
    </div>
  )
}
