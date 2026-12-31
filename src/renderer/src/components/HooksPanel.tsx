import { useState } from 'react'
import { DisclosureRow, FileActions } from '@/components/ConfigurationParts'
import { SegmentedControl } from '@/components/SegmentedControl'
import { TextLink } from '@/components/TextLink'
import { Badge } from '@/components/ui/badge'
import { SOURCE_STATUS } from '@/lib/config-view'
import {
  fromSource,
  groupByEvent,
  hookTag,
  isTargetFromFile,
  offeredSource,
  SOURCE_FILTER_LABELS,
  sourceKinds,
  sourceName,
  STATE_REASONS,
  targetText,
  type HookSourceFilter
} from '@/lib/hooks-view'
import { cn } from '@/lib/utils'
import {
  describeHookProblem,
  type HookRow,
  type HookScript,
  type HooksReport
} from '../../../shared/hook-inspector'

const HOOK_COLUMNS = 'grid-cols-[minmax(0,4fr)_minmax(0,6fr)_7rem_minmax(0,3fr)]'
const TYPE_LABELS: Record<HookRow['target']['type'], string> = {
  command: 'Command',
  http: 'Web request',
  mcp_tool: 'MCP tool',
  prompt: 'Prompt',
  agent: 'Agent',
  unknown: 'Not recognized'
}
const SCRIPT_LABELS: Record<HookScript, string> = {
  found: 'Found',
  missing: 'Not found',
  'not-checked':
    'Not checked: it’s outside the folders Megatron reads, or its path is worked out later'
}

export function HooksPanel({
  report,
  onManageFolders
}: {
  report: HooksReport
  onManageFolders: () => void
}): React.JSX.Element {
  const [chosen, setChosen] = useState<HookSourceFilter>('all')
  const filter = offeredSource(chosen, report.hooks)
  const kinds = sourceKinds(report.hooks)
  const options = (['all', ...kinds] as const).map((value) => ({
    value,
    label: SOURCE_FILTER_LABELS[value]
  }))
  return (
    <>
      <section aria-label="About these hooks" className="border-b border-border px-4 py-3">
        <div className="flex items-start justify-between gap-4">
          <p className="text-[13px] text-muted-foreground">
            Commands Claude Code runs by itself during a session. Hooks from every source add up.
            Arguments are hidden because they can hold credentials.
          </p>
          {kinds.length > 1 && (
            <SegmentedControl
              label="Hooks from"
              value={filter}
              options={options}
              onChange={setChosen}
              className="flex shrink-0 items-center gap-0.5 rounded-md border border-border p-0.5"
              optionClassName="px-2 py-0.5 text-xs"
            />
          )}
        </div>
        {report.turnedOffBy && (
          <div role="status" className="mt-2 flex min-w-0 items-center gap-3 text-[13px]">
            <p className="min-w-0 truncate" title={report.turnedOffBy}>
              Hooks are turned off here by{' '}
              <code className="font-mono text-xs">disableAllHooks</code> in{' '}
              <span className="font-mono text-xs select-text">{report.turnedOffBy}</span>
            </p>
            <FileActions project={report.projectPath} path={report.turnedOffBy} />
          </div>
        )}
        {report.unread.length > 0 && (
          <div role="status" className="mt-2 text-[13px]">
            <p>Some files couldn’t be read, so hooks may be missing here.</p>
            <ul className="mt-1.5 flex flex-col gap-1.5">
              {report.unread.map(({ source, status }) => (
                <li
                  key={`${source.path} ${sourceName(source)}`}
                  className="flex items-center gap-3"
                >
                  <span
                    className="min-w-0 truncate font-mono text-[11px] text-muted-foreground select-text"
                    title={source.path}
                  >
                    {source.path}
                  </span>
                  <span className="ml-auto shrink-0 text-xs text-warning">
                    {status === 'invalid' && (source.kind === 'skill' || source.kind === 'agent')
                      ? 'Not valid YAML'
                      : SOURCE_STATUS[status]}
                  </span>
                  {status === 'needs-access' ? (
                    <TextLink onClick={onManageFolders} className="shrink-0 text-[11px]">
                      Open Project folders
                    </TextLink>
                  ) : (
                    status !== 'missing' && (
                      <FileActions project={report.projectPath} path={source.path} />
                    )
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
        <p className="mt-2 text-xs text-muted-foreground">
          Not shown: organization-managed hooks, and hooks in plugins synced from claude.ai. Claude
          Code also waits until you trust a folder before it runs any.
        </p>
      </section>
      {report.hooks.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-muted-foreground">
          {report.unread.length === 0 ? 'No hooks here.' : 'No hooks could be read.'}
        </p>
      ) : (
        <>
          <div
            aria-hidden="true"
            className="flex items-center gap-2 border-b border-border px-4 py-1.5 text-xs text-muted-foreground"
          >
            <span className="size-4 shrink-0" />
            <span className={cn('grid min-w-0 flex-1 gap-4', HOOK_COLUMNS)}>
              <span>When it matches</span>
              <span>Runs</span>
              <span />
              <span>From</span>
            </span>
          </div>
          {groupByEvent(fromSource(report.hooks, filter)).map(({ event, hooks }) => (
            <section key={event} aria-label={event}>
              <h3 className="flex items-baseline gap-2 border-b border-border bg-muted/50 px-4 py-1.5 text-xs font-medium">
                {event}
                <span className="font-mono text-muted-foreground tabular-nums">
                  {hooks.length.toLocaleString()}
                </span>
              </h3>
              <ul className="divide-y divide-border border-b border-border">
                {hooks.map((hook, index) => (
                  <HookItem
                    key={`${hook.source.path} ${index}`}
                    hook={hook}
                    project={report.projectPath}
                  />
                ))}
              </ul>
            </section>
          ))}
        </>
      )}
    </>
  )
}

function HookItem({ hook, project }: { hook: HookRow; project: string | null }): React.JSX.Element {
  const { target, source } = hook
  const tag = hookTag(hook)
  const runs = targetText(target)
  const reason = STATE_REASONS[hook.state]
  const facts: [string, string | null, boolean][] = [
    ['Type', TYPE_LABELS[target.type], false],
    ['Matcher', hook.matcher, true],
    ['Only if', hook.condition, true],
    [
      'Headers',
      target.type === 'http' && target.headers.length ? target.headers.join(', ') : null,
      true
    ],
    [
      'Time limit',
      hook.timeoutSeconds === null ? null : `${hook.timeoutSeconds.toLocaleString()} s`,
      false
    ],
    ['Background', hook.runsInBackground ? 'Yes, Claude Code doesn’t wait for it' : null, false],
    ['Script', hook.script && SCRIPT_LABELS[hook.script], false]
  ]
  return (
    <DisclosureRow
      summary={
        <span className={cn('grid min-w-0 flex-1 items-center gap-4', HOOK_COLUMNS)}>
          <span
            className={cn(
              'truncate text-xs',
              hook.matcher === null ? 'text-muted-foreground' : 'font-mono'
            )}
          >
            {hook.matcher ?? 'Every time'}
          </span>
          <span
            className={cn(
              'truncate text-xs',
              isTargetFromFile(target) ? 'font-mono' : 'text-muted-foreground'
            )}
          >
            <span className="sr-only">, runs </span>
            {runs}
          </span>
          {/* Keeps a row with a pill as tall as one without. */}
          <span className="-my-1 flex min-w-0">
            {tag && (
              <Badge
                variant="outline"
                className={cn(
                  'text-[11px] font-normal',
                  tag.isProblem ? 'text-warning' : 'text-muted-foreground'
                )}
              >
                <span className="sr-only">, </span>
                {tag.text}
              </Badge>
            )}
          </span>
          <span className="truncate text-xs text-muted-foreground" title={sourceName(source)}>
            <span className="sr-only">, from </span>
            {sourceName(source)}
          </span>
        </span>
      }
    >
      {reason && <p>{reason}</p>}
      {hook.problems.map((problem) => (
        <p key={`${problem.code} ${problem.field}`}>{describeHookProblem(problem)}</p>
      ))}
      <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
        {facts.map(
          ([label, text, isFromFile]) =>
            text !== null && (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className={cn('break-words select-text', isFromFile && 'font-mono')}>{text}</dd>
              </div>
            )
        )}
      </dl>
      <div className="flex min-w-0 items-center justify-between gap-3">
        <span
          className="min-w-0 truncate font-mono text-[11px] text-muted-foreground select-text"
          title={source.path}
        >
          {source.path}
        </span>
        <FileActions project={project} path={source.path} />
      </div>
    </DisclosureRow>
  )
}
