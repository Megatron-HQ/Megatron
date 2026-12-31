import { useEffect, useId, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronRight, Copy, FolderOpen, RotateCw, Search } from 'lucide-react'
import { motion } from 'motion/react'
import { ProjectName } from '@/components/ProjectName'
import { TextLink } from '@/components/TextLink'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import {
  compareWithOwn,
  definitionState,
  displayText,
  effectiveValue,
  permissionTag,
  SCOPE_LABELS,
  SETTING_NOTES,
  settingSummary,
  SOURCE_STATUS,
  UNKNOWN_REASONS,
  type Comparison,
  type ConfigPanel,
  type DefinitionState
} from '@/lib/config-view'
import { SCREEN_TITLE_PROPS } from '@/lib/screen-focus'
import { useSettle } from '@/lib/transitions'
import { CONFIG_QUERY_KEY, useConfig } from '@/lib/use-config'
import { useProjectLabel } from '@/lib/use-project-label'
import { cn } from '@/lib/utils'
import type {
  ConfigCopyTarget,
  ConfigReport,
  ConfigSetting,
  PermissionList,
  PermissionRuleRow,
  SettingDisplay,
  SettingsScope,
  SettingsSource
} from '../../../shared/config-inspector'

const SKELETON_ROWS = 6
const PANEL_TITLES: Record<ConfigPanel, string> = {
  settings: 'Settings',
  permissions: 'Permissions'
}
const DEFINITION_STATES: Record<DefinitionState, string> = {
  'in-effect': 'In effect',
  overridden: 'Overridden',
  ignored: 'No effect',
  undecided: 'Undecided'
}
const LIST_TITLES: Record<PermissionList, { title: string; hint: string }> = {
  deny: { title: 'Deny', hint: 'Checked first. Claude Code refuses these.' },
  ask: { title: 'Ask', hint: 'Checked next. Claude Code asks you first.' },
  allow: { title: 'Allow', hint: 'Checked last. Claude Code doesn’t ask.' }
}
const PERMISSION_LISTS: readonly PermissionList[] = ['deny', 'ask', 'allow']
const SETTING_COLUMNS = 'grid-cols-[minmax(0,5fr)_minmax(0,6fr)_7rem]'
const COMPARED_COLUMNS = 'grid-cols-[minmax(0,5fr)_minmax(0,4fr)_minmax(0,4fr)_7rem]'
const ROW_BUTTON =
  'flex w-full cursor-pointer items-center gap-2 px-4 py-2 text-left outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset'

interface ConfigurationViewProps {
  panel: ConfigPanel
  // Null for the user's own settings.
  project: string | null
  onManageFolders: () => void
  onOpenSearch: () => void
}

export function ConfigurationView({
  panel,
  project,
  onManageFolders,
  onOpenSearch
}: ConfigurationViewProps): React.JSX.Element {
  const queryClient = useQueryClient()
  const resolveProjectLabel = useProjectLabel()
  const [comparing, setComparing] = useState(false)
  const { data, isPending, isError, isFetching, refetch } = useConfig(project)
  const isComparing = comparing && project !== null && panel === 'settings'
  const own = useConfig(null, isComparing)
  const ownReport = own.data?.ok ? own.data.report : null
  const settle = useSettle(isPending)

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-border px-4">
        <h2
          {...SCREEN_TITLE_PROPS}
          title={project ?? undefined}
          className="flex min-w-0 items-baseline gap-1.5 rounded-[2px] text-[13px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="shrink-0">{PANEL_TITLES[panel]}</span>
          <span className="flex min-w-0 font-normal text-muted-foreground">
            {project === null ? (
              'for every project'
            ) : (
              <>
                <span className="mr-1 shrink-0">in</span>
                <ProjectName label={resolveProjectLabel(project)} />
              </>
            )}
          </span>
        </h2>
        <div className="flex shrink-0 items-center gap-2">
          {project !== null && panel === 'settings' && (
            <Button
              type="button"
              variant={comparing ? 'secondary' : 'ghost'}
              size="xs"
              aria-pressed={comparing}
              title="Show the value every other project gets beside this one"
              onClick={() => setComparing((current) => !current)}
            >
              Compare
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={isFetching}
            onClick={() => void queryClient.invalidateQueries({ queryKey: CONFIG_QUERY_KEY })}
          >
            <RotateCw
              aria-hidden="true"
              className={cn('size-3.5', isFetching && 'animate-spin motion-reduce:animate-none')}
            />
            Refresh
          </Button>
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
        <Message>
          <p>Could not read the settings.</p>
          <TextLink onClick={() => void refetch()}>Retry</TextLink>
        </Message>
      ) : isPending ? (
        <div aria-hidden="true" className="flex flex-col gap-4 px-4 py-3">
          {Array.from({ length: SKELETON_ROWS }).map((_, index) => (
            <Skeleton key={index} className="h-7 w-full" />
          ))}
        </div>
      ) : !data.ok ? (
        <Message>
          {data.reason === 'missing' ? (
            <p>This folder is no longer there.</p>
          ) : (
            <>
              <p>Megatron needs access to this folder to read its settings.</p>
              <TextLink onClick={onManageFolders}>Open Project folders</TextLink>
            </>
          )}
        </Message>
      ) : (
        <motion.div {...settle} className="flex-1 overflow-y-auto">
          <Sources panel={panel} report={data.report} onManageFolders={onManageFolders} />
          {panel === 'settings' ? (
            <SettingsPanel report={data.report} own={isComparing ? ownReport : null} />
          ) : (
            <PermissionsPanel report={data.report} />
          )}
        </motion.div>
      )}
    </div>
  )
}

function Message({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div
      role="alert"
      className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-sm text-muted-foreground"
    >
      {children}
    </div>
  )
}

type FileAction = 'reveal' | 'copy'
const COPIED_MESSAGE_MS = 2_000
const ACTION_FAILURES: Record<FileAction, string> = {
  reveal: 'The file is no longer there.',
  copy: 'Could not copy. Refresh and try again.'
}

function FileActions({
  project,
  path,
  copy
}: {
  project: string | null
  path: string
  // Absent when there is nothing to copy, such as a hidden value.
  copy?: ConfigCopyTarget
}): React.JSX.Element {
  const [failure, setFailure] = useState<FileAction | null>(null)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), COPIED_MESSAGE_MS)
    return () => clearTimeout(timer)
  }, [copied])

  async function run(action: FileAction, request: Promise<boolean>): Promise<void> {
    const succeeded = await request.catch(() => false)
    setFailure(succeeded ? null : action)
    setCopied(succeeded && action === 'copy')
  }

  return (
    <span className="flex shrink-0 items-center gap-3 text-[11px]">
      {failure && (
        <span role="alert" className="text-destructive">
          {ACTION_FAILURES[failure]}
        </span>
      )}
      {copy && (
        <>
          <span role="status" className="text-muted-foreground">
            {copied && 'Copied.'}
          </span>
          <TextLink
            onClick={() => void run('copy', window.api.copyConfigText(project, copy))}
            className="gap-1"
          >
            <Copy aria-hidden="true" className="size-3" />
            Copy
            <span className="sr-only">{copy.kind === 'rule' ? copy.rule : copy.key}</span>
          </TextLink>
        </>
      )}
      <TextLink
        onClick={() => void run('reveal', window.api.revealConfigSource(project, path))}
        title={path}
        className="gap-1"
      >
        <FolderOpen aria-hidden="true" className="size-3" />
        Reveal file
        <span className="sr-only">{path}</span>
      </TextLink>
    </span>
  )
}

const ScopeBadge = ({ scope }: { scope: SettingsScope }): React.JSX.Element => (
  <Badge variant="outline" className="w-16 shrink-0 text-[11px] font-normal text-muted-foreground">
    {SCOPE_LABELS[scope]}
  </Badge>
)

function Sources({
  panel,
  report,
  onManageFolders
}: {
  panel: ConfigPanel
  report: ConfigReport
  onManageFolders: () => void
}): React.JSX.Element {
  const isProblem = ({ status }: SettingsSource): boolean =>
    status !== 'read' && status !== 'missing'
  return (
    <section aria-label="Settings files" className="border-b border-border px-4 py-3">
      {/* Permission rules don't follow file order: a deny wins from any file. */}
      {panel === 'settings' && report.projectPath !== null && (
        <p className="mb-2 text-[13px] text-muted-foreground">
          When files disagree, the higher one usually wins.
        </p>
      )}
      <ul className="flex flex-col gap-1.5">
        {report.sources.map((source) => (
          <li key={source.path} className="flex min-w-0 items-center gap-2">
            <ScopeBadge scope={source.scope} />
            <span
              className="min-w-0 truncate font-mono text-[11px] text-muted-foreground select-text"
              title={source.path}
            >
              {source.path}
            </span>
            <span
              className={cn(
                'ml-auto shrink-0 text-xs',
                isProblem(source) ? 'text-warning' : 'text-muted-foreground'
              )}
            >
              {SOURCE_STATUS[source.status]}
            </span>
            {source.status === 'needs-access' ? (
              <TextLink onClick={onManageFolders} className="shrink-0 text-[11px]">
                Open Project folders
              </TextLink>
            ) : (
              source.status !== 'missing' && (
                <FileActions project={report.projectPath} path={source.path} />
              )
            )}
          </li>
        ))}
      </ul>
      {!report.complete && (
        <p role="status" className="mt-2 text-[13px]">
          Some settings couldn’t be read, so this page may be missing something.
        </p>
      )}
      <p className="mt-2 text-xs text-muted-foreground">
        Organization-managed settings: not read by Megatron. Command-line options and shell
        variables can also change what applies.
      </p>
    </section>
  )
}

function DisclosureRow({
  summary,
  children
}: {
  summary: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const panelId = useId()
  return (
    <li>
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={expanded ? panelId : undefined}
        onClick={() => setExpanded((current) => !current)}
        className={ROW_BUTTON}
      >
        <ChevronRight
          aria-hidden="true"
          className={cn(
            'size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none',
            expanded && 'rotate-90'
          )}
        />
        {summary}
      </button>
      {expanded && (
        <div id={panelId} className="flex flex-col gap-3 px-4 pt-1 pb-3 pl-10 text-[13px]">
          {children}
        </div>
      )}
    </li>
  )
}

function ValueText({ display }: { display: SettingDisplay }): React.JSX.Element {
  if (display.kind === 'list' && display.items.length > 1)
    return (
      <ul className="font-mono text-xs break-words select-text">
        {display.items.map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ul>
    )
  return (
    <p
      className={cn(
        'text-xs break-words select-text',
        display.kind === 'withheld' ? 'text-muted-foreground' : 'font-mono'
      )}
    >
      {displayText(display)}
    </p>
  )
}

const COMPARISONS: Record<Comparison, string | null> = {
  same: 'Same',
  different: null,
  'different-file': 'Different file',
  'not-set': 'Not set',
  unknown: 'Can’t compare'
}

function SettingsPanel({
  report,
  own
}: {
  report: ConfigReport
  own: ConfigReport | null
}): React.JSX.Element {
  if (report.settings.length === 0)
    return (
      <p className="px-4 py-8 text-center text-sm text-muted-foreground">
        {report.complete ? 'No settings here.' : 'No settings could be read.'}
      </p>
    )
  const ownSettings = own && new Map(own.settings.map((setting) => [setting.key, setting]))
  const columns = ownSettings ? COMPARED_COLUMNS : SETTING_COLUMNS
  return (
    <>
      <div
        aria-hidden="true"
        className="flex items-center gap-2 border-b border-border px-4 py-1.5 text-xs text-muted-foreground"
      >
        <span className="size-4 shrink-0" />
        <span className={cn('grid min-w-0 flex-1 gap-4', columns)}>
          <span>Setting</span>
          <span>{ownSettings ? 'This project' : 'In effect'}</span>
          {ownSettings && <span>Every project</span>}
          <span>Set in</span>
        </span>
      </div>
      <ul aria-label="Settings" className="divide-y divide-border">
        {report.settings.map((setting) => (
          <SettingRow
            key={setting.key}
            setting={setting}
            project={report.projectPath}
            columns={columns}
            own={ownSettings ? (ownSettings.get(setting.key) ?? 'not-set') : null}
          />
        ))}
      </ul>
    </>
  )
}

function SettingRow({
  setting,
  project,
  columns,
  own
}: {
  setting: ConfigSetting
  project: string | null
  columns: string
  // Null when not comparing.
  own: ConfigSetting | 'not-set' | null
}): React.JSX.Element {
  const { result, definitions } = setting
  const summary = settingSummary(setting)
  const comparison = own && compareWithOwn(setting, own === 'not-set' ? undefined : own)
  const ownValue = own && own !== 'not-set' ? effectiveValue(own) : null
  const ownText = comparison && (COMPARISONS[comparison] ?? (ownValue && displayText(ownValue)))
  return (
    <DisclosureRow
      summary={
        <span className={cn('grid min-w-0 flex-1 items-baseline gap-4', columns)}>
          <span className="truncate font-mono text-xs font-medium" title={setting.key}>
            {setting.key}
          </span>
          <span
            className={cn(
              'truncate text-xs',
              summary.isValue ? 'font-mono' : 'text-muted-foreground'
            )}
          >
            <span className="sr-only">: </span>
            {summary.text}
          </span>
          {comparison && (
            <span
              className={cn(
                'truncate text-xs',
                comparison === 'different' ? 'font-mono' : 'text-muted-foreground'
              )}
            >
              <span className="sr-only">, every project: </span>
              {ownText}
            </span>
          )}
          <span className="truncate text-xs text-muted-foreground">
            <span className="sr-only">, set in </span>
            {summary.source}
          </span>
        </span>
      }
    >
      {result.state === 'unknown' && <p>{UNKNOWN_REASONS[result.reason]}</p>}
      <ul className="flex flex-col gap-3">
        {definitions.map((definition) => {
          const state = definitionState(setting, definition)
          return (
            <li key={definition.path} className="flex min-w-0 items-start gap-3">
              <ScopeBadge scope={definition.scope} />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5 pt-0.5">
                <ValueText display={definition.display} />
                {definition.notes.map((note) => (
                  <p key={note} className="text-xs text-muted-foreground">
                    {SETTING_NOTES[note]}
                  </p>
                ))}
              </div>
              <span
                className={cn(
                  'shrink-0 pt-0.5 text-xs',
                  state === 'in-effect' ? 'text-foreground' : 'text-muted-foreground'
                )}
              >
                {DEFINITION_STATES[state]}
              </span>
              <span className="pt-0.5">
                <FileActions
                  project={project}
                  path={definition.path}
                  copy={
                    definition.display.kind === 'withheld'
                      ? undefined
                      : { kind: 'setting', key: setting.key, path: definition.path }
                  }
                />
              </span>
            </li>
          )
        })}
      </ul>
    </DisclosureRow>
  )
}

function PermissionsPanel({ report }: { report: ConfigReport }): React.JSX.Element {
  return (
    <>
      <p className="border-b border-border px-4 py-3 text-[13px] text-muted-foreground">
        This explains the rules in your files. It isn’t a guarantee of what Claude Code will allow:
        a deny rule wins over ask, and ask over allow, whichever file each is in.
      </p>
      {report.permissions.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-muted-foreground">
          {report.complete ? 'No permission rules here.' : 'No permission rules could be read.'}
        </p>
      ) : (
        PERMISSION_LISTS.map((list) => {
          const rows = report.permissions.filter((row) => row.list === list)
          if (rows.length === 0) return null
          const { title, hint } = LIST_TITLES[list]
          return (
            <section key={list} aria-label={title}>
              <h3 className="flex items-baseline gap-2 border-b border-border bg-muted/50 px-4 py-1.5 text-xs font-medium">
                {title}
                <span className="font-mono text-muted-foreground tabular-nums">
                  {rows.length.toLocaleString()}
                </span>
                <span className="font-normal text-muted-foreground">{hint}</span>
              </h3>
              <ul className="divide-y divide-border border-b border-border">
                {rows.map((row, index) => (
                  <PermissionRow
                    key={`${row.path} ${index}`}
                    row={row}
                    project={report.projectPath}
                  />
                ))}
              </ul>
            </section>
          )
        })
      )}
    </>
  )
}

function PermissionRow({
  row,
  project
}: {
  row: PermissionRuleRow
  project: string | null
}): React.JSX.Element {
  const tag = permissionTag(row)
  const isUnrecognized = row.notes.includes('unrecognized')
  const rule = row.rule || 'A rule that isn’t text'
  return (
    <DisclosureRow
      summary={
        <>
          <span className="min-w-0 truncate font-mono text-xs">{rule}</span>
          {tag && (
            <Badge
              variant="outline"
              className="shrink-0 text-[11px] font-normal text-muted-foreground"
            >
              {tag}
            </Badge>
          )}
          <span className="ml-auto shrink-0 text-xs text-muted-foreground">
            {SCOPE_LABELS[row.scope]}
          </span>
        </>
      }
    >
      <div className="flex min-w-0 items-start justify-between gap-3">
        <p className="min-w-0 font-mono text-xs break-words select-text">{rule}</p>
        <FileActions
          project={project}
          path={row.path}
          copy={
            row.rule ? { kind: 'rule', list: row.list, rule: row.rule, path: row.path } : undefined
          }
        />
      </div>
      {row.redacted && !isUnrecognized && (
        <p className="text-muted-foreground">
          Part of this rule is hidden because it may hold a credential.
        </p>
      )}
      {isUnrecognized && (
        <p>This isn’t written as Tool or Tool(content), so Claude Code skips it.</p>
      )}
      {row.notes.includes('allows-every-command') && (
        <p>
          This names no command, so it allows every one that no deny or ask rule matches. Check that
          you meant it.
        </p>
      )}
      {row.notes.includes('waits-for-trust') && <p>{SETTING_NOTES['waits-for-trust']}</p>}
      {row.overlaps.length > 0 && (
        <ul className="flex flex-col gap-1">
          {row.overlaps.map((overlap, index) => (
            <li key={index} className="min-w-0 break-words">
              {overlap.extent === 'overruled'
                ? `The ${overlap.list} rule `
                : `Some of what this matches may also match the ${overlap.list} rule `}
              <code className="font-mono text-xs select-text">{overlap.rule}</code>
              {overlap.extent === 'overruled' && ' is checked first and covers this one'}.
            </li>
          ))}
        </ul>
      )}
      {!tag && !row.redacted && (
        <p className="text-muted-foreground">No earlier rule here matches the same calls.</p>
      )}
    </DisclosureRow>
  )
}
