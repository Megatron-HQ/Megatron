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
import { Blocks, Search } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { GlideTitle } from '@/components/GlideTitle'
import { SortButton } from '@/components/SortButton'
import {
  MarketplaceBadge,
  PluginScopeLabel,
  PluginStatusBadge,
  PluginUpdateBadge
} from '@/components/PluginBadges'
import { pluginUpdateDetails } from '@/lib/plugin-update'
import { useProjectLabel } from '@/lib/use-project-label'
import { ProjectName } from '@/components/ProjectName'
import {
  getPluginFilterHeaderTitle,
  pluginGrantGap,
  shouldShowScopeColumn,
  showsMissingProjectStatus,
  type PluginRepositoryRow as PluginRow,
  type PluginFilter
} from '@/lib/plugin-filter'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader as TableHeadGroup,
  TableRow
} from '@/components/ui/table'
import { ENTER, pluginTitleGlideId, useSettle } from '@/lib/transitions'
import { ariaSort } from '@/lib/aria-sort'
import { useGlideHighlight } from '@/lib/use-glide-highlight'
import { cn } from '@/lib/utils'
import { ManageFoldersButton } from '@/components/ManageFoldersButton'
import { ProjectAvailabilityNotice } from '@/components/ProjectAvailabilityNotice'
import type { AllowedPathRow, PluginScope, ProjectFolder, SkippedGrant } from '../../../shared/ipc'

const ROW_HEIGHT = 40
const HEADER_HEIGHT = 40

const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: { text: sortFn_text, number: sortFn_basic }
})

function pluginKey(plugin: PluginRow): string {
  return plugin.rowKey
}

const SCOPE_SORT_ORDER: Record<PluginScope, number> = { user: 0, project: 1, local: 2 }

// One entry per distinct scope+project pair, so two projects installing the same plugin each
// get their own line rather than collapsing into a single ambiguous "project".
function distinctInstallScopes(
  plugin: PluginRow
): { scope: PluginScope; projectPath: string | null }[] {
  const seen = new Map<string, { scope: PluginScope; projectPath: string | null }>()
  for (const install of plugin.installs) {
    seen.set(`${install.scope}:${install.project_path ?? ''}`, {
      scope: install.scope,
      projectPath: install.project_path
    })
  }
  return [...seen.values()].sort(
    (a, b) =>
      SCOPE_SORT_ORDER[a.scope] - SCOPE_SORT_ORDER[b.scope] ||
      (a.projectPath ?? '').localeCompare(b.projectPath ?? '')
  )
}

function scopeSortKey(plugin: PluginRow): string {
  return distinctInstallScopes(plugin)
    .map((entry) => `${SCOPE_SORT_ORDER[entry.scope]}${entry.projectPath ?? ''}`)
    .join(',')
}

// The single Version column can only be the whole truth when every install agrees; a user
function formatVersionDisplay(version: string): string {
  const normalized = version.trim().replace(/^v/i, '')
  if (/^[0-9a-f]{12,40}$/i.test(normalized)) {
    return normalized.slice(0, 7)
  }
  return normalized
}

function displayVersionLabel(version: string): string {
  return `v${formatVersionDisplay(version)}`
}

// install at one version alongside a project install at another is a real state the issue calls
// out, and showing just the highest would quietly hide it.
function installVersionLabel(plugin: PluginRow): string {
  const versions = [...new Set(plugin.installs.map((install) => install.installed_version))]
  if (versions.length > 1) return 'Mixed'
  return formatVersionDisplay(versions[0] ?? plugin.installed_version)
}

// Unknown only when nothing is knowable — one readable install is enough to state the plugin's
// status, so a granted project alongside an ungranted one still reports a real answer.
function enablementKnown(plugin: PluginRow): boolean {
  return plugin.installs.length === 0 || plugin.installs.some((install) => install.enablement_known)
}

const columnHelper = createColumnHelper<typeof features, PluginRow>()

const nameColumn = columnHelper.accessor('name', {
  header: 'Name',
  sortFn: 'text',
  cell: (info) => (
    <GlideTitle
      glideId={pluginTitleGlideId(info.row.original.rowKey)}
      level="list"
      className="block truncate font-medium"
    >
      {info.getValue()}
    </GlideTitle>
  )
})

const marketplaceColumn = columnHelper.accessor('marketplace', {
  header: 'Marketplace',
  sortFn: 'text',
  cell: (info) => <MarketplaceBadge marketplace={info.getValue()} />
})

function installedVersionTooltip(
  plugin: PluginRow,
  hasUpdate: boolean,
  availableVersion: string | null
): string {
  const versions = [...new Set(plugin.installs.map((i) => i.installed_version))]
  if (versions.length > 1) {
    const list = plugin.installs
      .map(
        (i) =>
          `${i.scope}${i.project_path ? ` (${plugin.repositoryLabel})` : ''}: ${displayVersionLabel(i.installed_version)}`
      )
      .join(', ')
    return `Mixed versions: ${list}`
  }
  const installed = plugin.installed_version
  const target = availableVersion ?? plugin.available_version
  const versionLabel = displayVersionLabel
  if (hasUpdate && target) {
    return `Installed: ${versionLabel(installed)} · Update available: ${versionLabel(target)}`
  }
  if (target) {
    return `Installed: ${displayVersionLabel(installed)} (matches marketplace)`
  }
  return `Installed: ${displayVersionLabel(installed)}`
}

function marketplaceVersionTooltip(plugin: PluginRow, hasUpdate: boolean): string {
  if (!plugin.available_version) {
    return 'Marketplace version unavailable'
  }
  if (hasUpdate) {
    return `Marketplace version: ${displayVersionLabel(plugin.available_version)} (newer version available)`
  }
  return `Marketplace version: ${displayVersionLabel(plugin.available_version)} (up to date)`
}

const installedVersionColumn = columnHelper.accessor(installVersionLabel, {
  id: 'installed_version',
  header: () => (
    <span>
      Install<span className="max-[1400px]:hidden"> Version</span>
    </span>
  ),
  sortFn: 'text',
  cell: (info) => {
    const plugin = info.row.original
    const { hasUpdate, message, availableVersion: updateTarget } = pluginUpdateDetails(plugin)
    const availableVersion = plugin.available_version ?? updateTarget
    const tooltipText = installedVersionTooltip(plugin, hasUpdate, availableVersion)
    return (
      <div className="flex items-center gap-1.5 min-w-0">
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="min-w-0 truncate font-mono text-xs tabular-nums text-foreground cursor-default">
              {info.getValue()}
            </span>
          </TooltipTrigger>
          <TooltipContent side="top">{tooltipText}</TooltipContent>
        </Tooltip>
        {hasUpdate && (
          <PluginUpdateBadge
            availableVersion={availableVersion}
            tooltipMessage={message}
            className="max-[1400px]:gap-0 max-[1400px]:px-1 max-[1400px]:[&>span]:sr-only"
          />
        )}
      </div>
    )
  }
})

const marketplaceVersionColumn = columnHelper.accessor((plugin) => plugin.available_version ?? '', {
  id: 'marketplace_version',
  header: () => (
    <span>
      Marketplace<span className="max-[1400px]:hidden"> Version</span>
    </span>
  ),
  sortFn: 'text',
  cell: (info) => {
    const plugin = info.row.original
    const { hasUpdate } = pluginUpdateDetails(plugin)
    const available = plugin.available_version
    const tooltipText = marketplaceVersionTooltip(plugin, hasUpdate)
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="block shrink-0 font-mono text-xs tabular-nums text-muted-foreground cursor-default">
            {available ? formatVersionDisplay(available) : '—'}
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">{tooltipText}</TooltipContent>
      </Tooltip>
    )
  }
})

const scopeColumn = columnHelper.accessor(scopeSortKey, {
  id: 'scope',
  header: 'Scope',
  sortFn: 'text',
  // First install only, plus a count of the rest. Rows are a fixed 40px — the glide highlight
  // positions itself arithmetically off ROW_HEIGHT — so the cell can't grow to stack them; the
  // detail view is where every install is listed in full.
  cell: (info) => {
    const scopes = distinctInstallScopes(info.row.original)
    const [first, ...rest] = scopes
    if (first === undefined) return null
    return (
      <div className="flex min-w-0 items-center gap-1">
        <PluginScopeLabel scope={first.scope} projectPath={null} />
        {rest.length > 0 && (
          <span className="shrink-0 text-xs text-muted-foreground">+{rest.length}</span>
        )}
      </div>
    )
  }
})

const repositoryColumn = columnHelper.accessor('repositoryLabel', {
  id: 'repository',
  header: 'Repository',
  sortFn: 'text',
  cell: (info) => (
    <span
      title={info.row.original.repositoryPath ?? info.getValue()}
      className="block text-left text-xs text-muted-foreground"
    >
      <ProjectName label={info.getValue()} />
    </span>
  )
})

const skillCountColumn = columnHelper.accessor('skill_count', {
  header: 'Skills',
  sortFn: 'number',
  cell: (info) => (
    <span className="block text-right font-mono text-xs tabular-nums text-muted-foreground">
      {info.getValue().toLocaleString()}
    </span>
  )
})

const statusColumn = columnHelper.accessor('disabled_reason', {
  id: 'status',
  header: 'Status',
  sortFn: (rowA, rowB) => {
    const aVal = rowA.original.disabled_reason === null ? 0 : 1
    const bVal = rowB.original.disabled_reason === null ? 0 : 1
    return aVal - bVal
  },
  cell: (info) => (
    <PluginStatusBadge
      disabledReason={info.getValue()}
      known={enablementKnown(info.row.original)}
      projectMissing={showsMissingProjectStatus(info.row.original.installs)}
    />
  )
})

const columns: ColumnDef<typeof features, PluginRow, unknown>[] = columnHelper.columns([
  nameColumn,
  marketplaceColumn,
  installedVersionColumn,
  marketplaceVersionColumn,
  scopeColumn,
  skillCountColumn,
  statusColumn
])

const columnsWithRepository: ColumnDef<typeof features, PluginRow, unknown>[] =
  columnHelper.columns([
    nameColumn,
    repositoryColumn,
    marketplaceColumn,
    installedVersionColumn,
    marketplaceVersionColumn,
    scopeColumn,
    skillCountColumn,
    statusColumn
  ])

const columnsWithoutScope: ColumnDef<typeof features, PluginRow, unknown>[] = columnHelper.columns([
  nameColumn,
  marketplaceColumn,
  installedVersionColumn,
  marketplaceVersionColumn,
  skillCountColumn,
  statusColumn
])

const COLUMN_WIDTH: Record<string, string> = {
  // Percentages above 1000px so a wide window shares its extra width across every column,
  // instead of table-fixed piling all of it into whichever column lacks an explicit width (Name,
  // previously). Below 1000px there's no slack to share — percentages of a shrinking table
  // eventually undercut a badge's own min-content width (the Status pill, first), pushing the
  // table wider than its pane and reintroducing the horizontal scroll DESIGN.md rules out. Pixel
  // widths sized to each column's actual content take over instead, same as before this column
  // shrank Name; Marketplace source drops out entirely there too, since it carries the least
  // information on this table and a 220px sidebar plus seven columns don't fit an 860px window.
  // Status keeps its pixel width at every size: 10% cuts the pill off at the default window. The
  // percentages leave room for it, in both sets below.
  name: 'w-[22%] max-[1000px]:w-auto',
  marketplace: 'w-[13%] max-[1000px]:hidden',
  installed_version: 'w-[13%] max-[1000px]:w-[100px]',
  marketplace_version: 'w-[13%] max-[1000px]:w-[100px]',
  scope: 'w-[16%] max-[1000px]:w-[90px]',
  skill_count: 'w-[6%] max-[1000px]:w-[45px]',
  status: 'w-[105px]'
}

// "All Plugins" being empty means nothing is installed at all; any other filter being empty means
// this scope has nothing, which is an ordinary state rather than a setup problem.
function emptyTitle(filter: PluginFilter): string {
  if (filter.kind === 'all') return 'No plugins installed'
  if (filter.kind === 'user') return 'No user-scope plugins'
  if (filter.kind === 'unknown') return 'No plugins with an unknown project'
  if (filter.kind === 'projects')
    return filter.projectPath ? 'No plugins in this folder' : 'No project plugins'
  if (filter.projectPath) return `No ${filter.kind}-scope plugins in this project`
  return `No ${filter.kind}-scope plugins`
}

function emptyDetail(filter: PluginFilter): string {
  switch (filter.kind) {
    case 'all':
      return 'Plugins are discovered from your installed Claude Code plugins.'
    case 'user':
      return 'User-scope plugins are installed for you across every project.'
    case 'project':
      return 'Project-scope plugins are installed by a repo, in its .claude/settings.json.'
    case 'projects':
      return "Project and local plugins are listed from Claude Code's installed plugin records."
    case 'unknown':
      return 'These plugin records have no project location. Their actions are unavailable.'
    case 'local':
      return 'Local-scope plugins are installed for one project on this machine, in its .claude/settings.local.json.'
  }
}

// Rows come from installed_plugins.json with or without a grant, so the wording speaks only of
// what the grant unlocks: enablement, and the actions that run from the project folder.
function grantGapMessage(
  gap: { plugins: number; projects: string[] },
  label: (path: string) => string
): string {
  const where =
    gap.projects.length === 1 ? label(gap.projects[0]) : `${gap.projects.length} projects`
  return gap.plugins === 1
    ? `1 plugin in ${where} needs folder access to show whether it's enabled and to change it.`
    : `${gap.plugins} plugins in ${where} need folder access to show whether they're enabled and to change them.`
}

interface PluginInventoryProps {
  availability?: ProjectFolder['status']
  plugins: PluginRow[]
  loading: boolean
  filter: PluginFilter
  folders: AllowedPathRow[]
  onSelect: (plugin: PluginRow) => void
  onOpenSearch: () => void
  onAddFolders: (target?: string) => Promise<SkippedGrant[]>
  onHideFolder: (path: string) => Promise<void>
  onManageFolders: () => void
  // The row Back left from: focused (and so scrolled into view) when the list mounts, so Back
  // returns to where the user was instead of row 0 at the top.
  restoreFocusKey?: string | null
}

export function PluginInventory({
  plugins,
  loading,
  filter,
  availability,
  folders,
  onSelect,
  onOpenSearch,
  onAddFolders,
  onHideFolder,
  onManageFolders,
  restoreFocusKey = null
}: PluginInventoryProps): React.JSX.Element {
  const resolveProjectLabel = useProjectLabel()
  const grantGap = useMemo(() => pluginGrantGap(plugins, folders), [plugins, folders])
  const [sorting, setSorting] = useState<SortingState>([])
  const [focusedIndex, setFocusedIndex] = useState(0)
  const containerRef = useRef<HTMLDivElement>(null)
  const { hoveredId, setHoveredId, onMouseLeave, reduceMotion, transition } =
    useGlideHighlight<string>()
  const showScope = shouldShowScopeColumn(filter)
  const showRepository = filter.kind === 'all' || (filter.kind === 'projects' && !filter.exact)
  const columnWidth: Record<string, string> = {
    ...COLUMN_WIDTH,
    repository: 'w-[23%] max-[1000px]:w-[160px]',
    ...(showRepository
      ? {
          name: 'w-[18%] max-[1000px]:w-auto',
          marketplace: 'w-[8%] max-[1000px]:hidden',
          installed_version: 'w-[10%] max-[1000px]:w-[85px]',
          marketplace_version: 'w-[10%] max-[1000px]:hidden',
          scope: 'w-[10%] max-[1000px]:w-[80px]'
        }
      : {})
  }

  const table = useTable({
    features,
    columns: showRepository ? columnsWithRepository : showScope ? columns : columnsWithoutScope,
    data: plugins,
    getRowId: (row) => row.rowKey,
    state: { sorting },
    onSortingChange: setSorting
  })

  const rows = table.getRowModel().rows
  const headerTitle =
    (filter.kind === 'projects' || filter.kind === 'project' || filter.kind === 'local') &&
    filter.projectPath
      ? `${filter.kind === 'projects' ? 'Projects' : filter.kind === 'project' ? 'Project' : 'Local'} / ${resolveProjectLabel(filter.projectPath)} Plugins`
      : getPluginFilterHeaderTitle(filter)
  const hasRows = rows.length > 0
  const safeFocusedIndex = Math.min(focusedIndex, Math.max(rows.length - 1, 0))
  const highlightIndex =
    hoveredId !== null ? rows.findIndex((row) => pluginKey(row.original) === hoveredId) : -1

  const settle = useSettle(loading)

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

  // Spent by the first focus; every later run starts at row 0.
  const pendingRestoreKey = useRef(restoreFocusKey)
  // An effect event, so the effect below keeps today's triggers rather than re-running whenever
  // the plugin rows are rebuilt.
  const focusShownRows = useEffectEvent(() => {
    if (containerRef.current?.contains(document.activeElement)) return
    const restoreIndex = rows.findIndex((row) => row.id === pendingRestoreKey.current)
    pendingRestoreKey.current = null
    focusRow(Math.max(restoreIndex, 0))
  })

  // A layout effect, so Back's scroll to the opened row lands before the first paint rather than
  // a frame after the list shows at the top.
  useLayoutEffect(() => {
    if (hasRows) focusShownRows()
  }, [hasRows, rows.length])

  let body: React.JSX.Element
  if (loading) {
    body = (
      <div className="flex-1 overflow-auto">
        <Table className="table-fixed">
          <TableHeadGroup>
            <TableRow className="h-10">
              <TableHead className={cn('px-3 py-2', columnWidth.name)}>Name</TableHead>
              {showRepository && (
                <TableHead className={cn('px-3 py-2', columnWidth.repository)}>
                  Repository
                </TableHead>
              )}
              <TableHead className={cn('px-3 py-2', columnWidth.marketplace)}>
                Marketplace
              </TableHead>
              <TableHead className={cn('px-3 py-2', columnWidth.installed_version)}>
                Install<span className="max-[1400px]:hidden"> Version</span>
              </TableHead>
              <TableHead className={cn('px-3 py-2', columnWidth.marketplace_version)}>
                Marketplace<span className="max-[1400px]:hidden"> Version</span>
              </TableHead>
              {showScope && (
                <TableHead className={cn('px-3 py-2', columnWidth.scope)}>Scope</TableHead>
              )}
              <TableHead className={cn('px-3 py-2', columnWidth.skill_count)}>Skills</TableHead>
              <TableHead className={cn('px-3 py-2', columnWidth.status)}>Status</TableHead>
            </TableRow>
          </TableHeadGroup>
          <TableBody>
            {Array.from({ length: 6 }).map((_, i) => (
              <TableRow key={i} className="h-10 border-b-0">
                <TableCell className={cn('px-3 py-2', columnWidth.name)}>
                  <Skeleton className="h-4 w-32" />
                </TableCell>
                {showRepository && (
                  <TableCell className={cn('px-3 py-2', columnWidth.repository)}>
                    <Skeleton className="h-4 w-16" />
                  </TableCell>
                )}
                <TableCell className={cn('px-3 py-2', columnWidth.marketplace)}>
                  <Skeleton className="h-4 w-20" />
                </TableCell>
                <TableCell className={cn('px-3 py-2', columnWidth.installed_version)}>
                  <Skeleton className="h-4 w-12" />
                </TableCell>
                <TableCell className={cn('px-3 py-2', columnWidth.marketplace_version)}>
                  <Skeleton className="h-4 w-12" />
                </TableCell>
                {showScope && (
                  <TableCell className={cn('px-3 py-2', columnWidth.scope)}>
                    <Skeleton className="h-4 w-16" />
                  </TableCell>
                )}
                <TableCell className={cn('px-3 py-2', columnWidth.skill_count)}>
                  <Skeleton className="ml-auto h-4 w-8" />
                </TableCell>
                <TableCell className={cn('px-3 py-2', columnWidth.status)}>
                  <Skeleton className="h-4 w-16" />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    )
  } else if (rows.length === 0) {
    body = (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
        <Blocks className="size-8 text-muted-foreground" />
        <p className="text-sm font-medium">{emptyTitle(filter)}</p>
        <p className="max-w-[360px] text-sm text-muted-foreground">{emptyDetail(filter)}</p>
      </div>
    )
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
                      columnWidth[header.column.id]
                    )}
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
                  aria-label={`${row.original.name}, ${row.original.repositoryLabel}`}
                  className="h-10 cursor-pointer border-b-0 text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  initial={reduceMotion ? false : { opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={reduceMotion ? { duration: 0 } : ENTER}
                  onFocus={() => setFocusedIndex(index)}
                  onMouseEnter={() => setHoveredId(pluginKey(row.original))}
                  onClick={() => onSelect(row.original)}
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
                      onSelect(row.original)
                    }
                  }}
                >
                  {row.getAllCells().map((cell) => (
                    <TableCell
                      key={cell.id}
                      className={cn('px-3 py-2', columnWidth[cell.column.id])}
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
      {/* Above the header bar, outside the scroll container: the row highlight's arithmetic
          offset stays HEADER_HEIGHT. */}
      <ProjectAvailabilityNotice
        status={grantGap.plugins > 0 ? 'needs_access' : availability}
        message={grantGap.plugins > 0 ? grantGapMessage(grantGap, resolveProjectLabel) : undefined}
        projects={
          grantGap.plugins > 0
            ? grantGap.projects
            : filter.kind === 'projects' && filter.projectPath
              ? [filter.projectPath]
              : undefined
        }
        onAddFolders={onAddFolders}
        onHideFolder={onHideFolder}
      />
      <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-border px-4">
        <h2 title={headerTitle} className="truncate text-[13px] font-semibold">
          {headerTitle}
          {!loading && <span className="font-normal text-muted-foreground"> · {rows.length}</span>}
        </h2>
        <div className="flex shrink-0 items-center gap-2">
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
      {body}
    </div>
  )
}
