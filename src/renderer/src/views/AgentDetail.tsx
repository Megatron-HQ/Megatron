import { useMemo } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { ArrowLeft, CircleX, FolderOpen, Info, TriangleAlert } from 'lucide-react'
import { motion } from 'motion/react'
import { AgentStatusBadge } from '@/components/AgentStatusBadge'
import { EntityGlyph } from '@/components/EntityGlyph'
import { GlideTitle } from '@/components/GlideTitle'
import { MarkdownView } from '@/components/MarkdownView'
import { ProjectName } from '@/components/ProjectName'
import { TextLink } from '@/components/TextLink'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { agentSourceLabel, isAgentOff, type AgentListRow } from '@/lib/agent-filter'
import { formatRelativeTime } from '@/lib/relative-time'
import { agentTitleGlideId, useSettle } from '@/lib/transitions'
import { formatUsageSince } from '@/lib/usage-since'
import { useHealth } from '@/lib/use-health'
import { useProjectLabel } from '@/lib/use-project-label'
import { useUsageProjects } from '@/lib/use-usage-projects'
import { cn } from '@/lib/utils'
import { formatExactTokenCount, formatTokenCount } from '../../../shared/token-format'
import type { HealthFinding, HealthSeverity } from '../../../shared/health'
import type { AgentInstructions, AgentRow, AgentRunDetail } from '../../../shared/ipc'

interface AgentDetailProps {
  agentKey: string
  row: AgentListRow | undefined
  loading: boolean
  onBack: () => void
  onOpenPlugin: (name: string, marketplace: string) => void
}

export function AgentDetail({
  agentKey,
  row,
  loading,
  onBack,
  onOpenPlugin
}: AgentDetailProps): React.JSX.Element {
  const settle = useSettle(loading)
  if (row === undefined)
    return (
      <div className="flex flex-1 flex-col overflow-hidden">
        <AgentHeader agentKey={agentKey} name="Agent" onBack={onBack} />
        {loading ? (
          <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
            Loading…
          </div>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
            <p className="text-sm font-medium">Agent not found</p>
            <p className="max-w-[320px] text-sm text-muted-foreground">
              Its file may have been renamed or deleted since the last scan.
            </p>
            <Button
              onClick={onBack}
              className="mt-2 bg-accent-lime text-accent-lime-foreground hover:bg-accent-lime hover:opacity-90"
            >
              Back
            </Button>
          </div>
        )}
      </div>
    )
  const { agent, files } = row
  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <AgentHeader agentKey={agentKey} name={agent.name} row={row} onBack={onBack} />
      <motion.div {...settle} className="flex-1 overflow-y-auto">
        <div className="flex flex-col gap-4 px-4 py-4">
          {agent.description && (
            <p className="max-w-[760px] text-[13px] leading-relaxed break-words whitespace-pre-line">
              {agent.description}
            </p>
          )}
          <Problems agentKey={agentKey} />
          <Runs agentKey={agentKey} />
          <Settings agent={agent} />
          <Files files={files} plugin={agent.plugin} onOpenPlugin={onOpenPlugin} />
          <Instructions path={agent.source_path} />
        </div>
      </motion.div>
    </div>
  )
}

function AgentHeader({
  agentKey,
  name,
  row,
  onBack
}: {
  agentKey: string
  name: string
  row?: AgentListRow
  onBack: () => void
}): React.JSX.Element {
  const resolveProjectLabel = useProjectLabel()
  const agent = row?.agent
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
      <EntityGlyph entity="agents" disabled={row !== undefined && isAgentOff(row)} />
      <GlideTitle
        as="h2"
        glideId={agentTitleGlideId(agentKey)}
        level="detail"
        className="min-w-0 truncate text-base font-semibold"
      >
        {name}
      </GlideTitle>
      {row && agent && (
        <>
          <Badge
            variant="outline"
            title={agent.project_path ?? undefined}
            className="max-w-[240px] shrink-0 text-[11px] font-normal text-muted-foreground"
          >
            <span className="truncate">{agentSourceLabel(agent, resolveProjectLabel)}</span>
          </Badge>
          <AgentStatusBadge row={row} />
        </>
      )}
    </div>
  )
}

function Caption({ label, count }: { label: string; count?: number }): React.JSX.Element {
  return (
    <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
      {label}
      {count !== undefined && ` · ${count.toLocaleString()}`}
    </h3>
  )
}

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

function tokenStat(detail: AgentRunDetail): { value: string; title: string } {
  const { tokens, runs } = detail
  if (tokens === null) return { value: '—', title: 'No tokens are recorded for this agent’s runs.' }
  const all = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheCreation
  const recorded =
    tokens.runs < runs ? ` Recorded for ${tokens.runs.toLocaleString()} of ${runs} runs.` : ''
  return {
    value: formatTokenCount(all),
    title: `${formatExactTokenCount(tokens.input)} input, ${formatExactTokenCount(tokens.output)} output, ${formatExactTokenCount(tokens.cacheRead)} cache read, ${formatExactTokenCount(tokens.cacheCreation)} cache write.${recorded}`
  }
}

function Runs({ agentKey }: { agentKey: string }): React.JSX.Element {
  const { data, isError, refetch } = useQuery({
    queryKey: ['agent-run-detail', agentKey],
    queryFn: () => window.api.getAgentRunDetail(agentKey)
  })
  if (isError)
    return (
      <p role="alert" className="text-sm text-muted-foreground">
        Could not load this agent’s runs.{' '}
        <TextLink onClick={() => void refetch()} className="text-foreground">
          Retry
        </TextLink>
      </p>
    )
  if (data === undefined) return <Skeleton className="h-16 w-full" />
  const since = formatUsageSince(data.runsSince)
  const tokens = tokenStat(data)
  return (
    <>
      <Card className="py-4 shadow-none">
        <CardContent className="grid grid-cols-2 gap-x-6 gap-y-4 px-4 sm:grid-cols-4">
          <Stat
            label="Runs"
            value={data.runs === 0 ? 'None' : data.runs.toLocaleString()}
            title={since === null ? undefined : `Every run since ${since}.`}
          />
          <Stat label="Sessions" value={data.sessions.toLocaleString()} />
          <Stat
            label="Last run"
            value={data.lastRunAt ? formatRelativeTime(data.lastRunAt) : '—'}
            title={data.lastRunAt ? new Date(data.lastRunAt).toLocaleString() : undefined}
          />
          <Stat label="Tokens" value={tokens.value} title={tokens.title} />
        </CardContent>
      </Card>
      {data.tokens !== null && (
        <p className="text-[11px] text-muted-foreground">
          These tokens are part of the session totals in Usage, not on top of them. Claude Code
          doesn’t record a cost for each agent.
        </p>
      )}
      {data.unclearRuns > 0 && (
        <p className="text-[11px] text-muted-foreground">
          {data.unclearRuns.toLocaleString()} more {data.unclearRuns === 1 ? 'run' : 'runs'} could
          be this agent or another with the same name, so{' '}
          {data.unclearRuns === 1 ? 'it counts' : 'they count'} for neither.
        </p>
      )}
      <Activity detail={data} />
    </>
  )
}

const TABLE_HEAD = 'py-1 text-right font-medium'

const MAX_PROJECTS = 10

function Activity({ detail }: { detail: AgentRunDetail }): React.JSX.Element | null {
  const { resolveProjectLabel, projectTooltip } = useUsageProjects()
  if (detail.runs === 0) return null
  const { projects, recent } = detail
  return (
    <div className="grid grid-cols-2 items-start gap-4 max-[1000px]:grid-cols-1">
      <section className="flex min-w-0 flex-col gap-2">
        <Caption label="Projects" count={projects.length} />
        <div className="rounded-md bg-muted px-3 py-2">
          <table aria-label="Projects" className="w-full table-fixed text-[12px]">
            <thead>
              <tr className="text-left text-[11px] text-muted-foreground">
                <th scope="col" className="w-auto py-1 font-medium">
                  Project
                </th>
                <th scope="col" className={cn('w-[70px]', TABLE_HEAD)}>
                  Runs
                </th>
              </tr>
            </thead>
            <tbody>
              {projects.slice(0, MAX_PROJECTS).map(({ project, count }) => (
                <tr key={project} title={projectTooltip(project)}>
                  <td className="py-1">
                    <ProjectName label={resolveProjectLabel(project)} />
                  </td>
                  <td className="py-1 text-right font-mono tabular-nums">
                    {count.toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {projects.length > MAX_PROJECTS && (
            <p className="pt-1 text-[11px] text-muted-foreground">
              and {(projects.length - MAX_PROJECTS).toLocaleString()} more
            </p>
          )}
        </div>
      </section>
      <section className="flex min-w-0 flex-col gap-2">
        <Caption
          label={recent.length < detail.runs ? 'Latest runs' : 'Runs'}
          count={recent.length}
        />
        <div className="rounded-md bg-muted px-3 py-2">
          <table aria-label="Latest runs" className="w-full table-fixed text-[12px]">
            <thead>
              <tr className="text-left text-[11px] text-muted-foreground">
                <th scope="col" className="w-auto py-1 font-medium">
                  Project
                </th>
                <th scope="col" className={cn('w-[90px]', TABLE_HEAD)}>
                  Output
                </th>
                <th scope="col" className={cn('w-[120px]', TABLE_HEAD)}>
                  When
                </th>
              </tr>
            </thead>
            <tbody>
              {recent.map((run) => (
                <tr key={run.id}>
                  <td className="py-1" title={projectTooltip(run.project)}>
                    <ProjectName label={resolveProjectLabel(run.project)} />
                  </td>
                  <td className="py-1 text-right font-mono tabular-nums">
                    {run.outputTokens === null ? '—' : `${formatTokenCount(run.outputTokens)} tok`}
                  </td>
                  <td
                    className="truncate py-1 text-right text-muted-foreground"
                    title={new Date(run.startedAt).toLocaleString()}
                  >
                    {formatRelativeTime(run.startedAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}

const SEVERITY: Record<HealthSeverity, { Icon: typeof Info; label: string; className: string }> = {
  error: { Icon: CircleX, label: 'Error', className: 'text-destructive' },
  warning: { Icon: TriangleAlert, label: 'Warning', className: 'text-warning' },
  info: { Icon: Info, label: 'Suggestion', className: 'text-muted-foreground' }
}

// The same findings as Overview's, including ones hidden there: this page is about one agent.
function Problems({ agentKey }: { agentKey: string }): React.JSX.Element | null {
  const { data } = useHealth()
  const findings = (data?.findings ?? []).filter(
    ({ resource }: HealthFinding) => resource?.kind === 'agent' && resource.key === agentKey
  )
  if (findings.length === 0) return null
  return (
    <section className="flex flex-col gap-2">
      <Caption label="Findings" count={findings.length} />
      <ul className="flex flex-col gap-2">
        {findings.map((finding) => {
          const { Icon, label, className } = SEVERITY[finding.severity]
          return (
            <li key={finding.id} className="flex items-start gap-2 text-[13px]">
              <Icon aria-label={label} className={cn('mt-0.5 size-3.5 shrink-0', className)} />
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="font-medium">{finding.title}</span>
                {finding.details.map((detail) => (
                  <span key={detail} className="break-words text-muted-foreground">
                    {detail}
                  </span>
                ))}
                <span className="text-muted-foreground">{finding.recommendation}</span>
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

// Settings with a line of their own below, or shown elsewhere on this page.
const SHOWN_SETTINGS = new Set([
  'name',
  'description',
  'model',
  'tools',
  'disallowedTools',
  'skills',
  'permissionMode',
  'memory'
])

function Chips({ values }: { values: string[] }): React.JSX.Element {
  return (
    <span className="flex flex-wrap gap-1.5">
      {values.map((value, index) => (
        <Badge
          key={`${value}:${index}`}
          variant="outline"
          className="max-w-full font-mono text-[11px] font-normal text-muted-foreground"
        >
          <span className="truncate" title={value}>
            {value}
          </span>
        </Badge>
      ))}
    </span>
  )
}

function Settings({ agent }: { agent: AgentRow }): React.JSX.Element | null {
  // Unread settings are not defaults.
  if (agent.problem === 'settings-unreadable' || agent.problem === 'over-limit') return null
  const others = agent.fields.filter((field) => !SHOWN_SETTINGS.has(field))
  const rows: [string, React.ReactNode][] = [
    ['Model', agent.model ?? 'Same as the session'],
    [
      'Tools',
      agent.tools === null ? (
        'Every tool'
      ) : agent.tools.length === 0 ? (
        'None'
      ) : (
        <Chips values={agent.tools} />
      )
    ]
  ]
  if (agent.disallowed_tools?.length)
    rows.push(['Blocked tools', <Chips key="blocked" values={agent.disallowed_tools} />])
  if (agent.skills?.length) rows.push(['Skills', <Chips key="skills" values={agent.skills} />])
  if (agent.permission_mode !== null) rows.push(['Permission mode', agent.permission_mode])
  if (agent.memory !== null) rows.push(['Memory', agent.memory])
  if (others.length > 0)
    rows.push([
      'Also set',
      <span key="others" className="flex flex-col gap-1">
        <Chips values={others} />
        <span className="text-[11px] text-muted-foreground">
          Megatron shows only the names of these, since they can hold passwords or keys.
        </span>
      </span>
    ])
  return (
    <section className="flex flex-col gap-2">
      <Caption label="Settings" />
      <dl className="grid grid-cols-[130px_minmax(0,1fr)] gap-x-4 gap-y-2 text-[13px]">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 break-words">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

function Files({
  files,
  plugin,
  onOpenPlugin
}: {
  files: string[]
  plugin: string | null
  onOpenPlugin: AgentDetailProps['onOpenPlugin']
}): React.JSX.Element {
  const separator = plugin?.lastIndexOf('@') ?? -1
  return (
    <section className="flex flex-col gap-2">
      <Caption label={files.length === 1 ? 'File' : 'Files'} />
      <ul className="flex flex-col gap-1">
        {files.map((path) => (
          <li key={path} className="flex items-center gap-3">
            <span
              title={path}
              className="min-w-0 truncate font-mono text-[11px] text-muted-foreground"
            >
              {path}
            </span>
            <RevealFile path={path} />
          </li>
        ))}
      </ul>
      {plugin !== null && (
        <p className="text-[13px] text-muted-foreground">
          Comes with the plugin{' '}
          <TextLink
            onClick={() => onOpenPlugin(plugin.slice(0, separator), plugin.slice(separator + 1))}
            className="text-foreground"
          >
            {plugin.slice(0, separator)}
          </TextLink>
        </p>
      )}
    </section>
  )
}

function RevealFile({ path }: { path: string }): React.JSX.Element {
  const { data: shown, mutate } = useMutation({
    networkMode: 'always',
    mutationFn: () => window.api.revealAgent(path)
  })
  return (
    <>
      <TextLink
        onClick={() => mutate()}
        aria-label={`Reveal file ${path}`}
        className="flex shrink-0 items-center gap-1 text-[11px]"
      >
        <FolderOpen aria-hidden="true" className="size-3" />
        Reveal file
      </TextLink>
      {shown === false && (
        <span role="alert" className="shrink-0 text-[11px] text-destructive">
          File not found
        </span>
      )}
    </>
  )
}

const NO_INSTRUCTIONS: Record<Exclude<AgentInstructions['status'], 'read'>, string> = {
  missing: 'The file is gone. The next scan updates this page.',
  'too-large': 'The file is too large to show here.',
  unreadable: 'Megatron can’t read this file right now.',
  'settings-not-closed':
    'The settings at the top of the file have no closing --- line, so Megatron can’t tell where the instructions begin.'
}

function Instructions({ path }: { path: string }): React.JSX.Element {
  const { data, isError } = useQuery({
    queryKey: ['agent-instructions', path],
    queryFn: () => window.api.getAgentInstructions(path)
  })
  return (
    <section className="flex flex-col gap-2">
      <Caption label="Instructions" />
      {isError ? (
        <p className="text-[13px] text-muted-foreground">{NO_INSTRUCTIONS.unreadable}</p>
      ) : data === undefined ? (
        <Skeleton className="h-24 w-full" />
      ) : data.status !== 'read' ? (
        <p className="text-[13px] text-muted-foreground">{NO_INSTRUCTIONS[data.status]}</p>
      ) : data.text.trim() === '' ? (
        <p className="text-[13px] text-muted-foreground">This agent has no instructions.</p>
      ) : (
        <InstructionsText text={data.text} />
      )}
    </section>
  )
}

function InstructionsText({ text }: { text: string }): React.JSX.Element {
  // MarkdownView takes a leading `---` for settings, which main has already removed.
  const content = useMemo(() => `\n${text}`, [text])
  return (
    <div className="max-w-[820px] rounded-md border border-border px-4 py-3">
      <MarkdownView content={content} currentPath="" files={[]} onSelectFile={() => undefined} />
    </div>
  )
}
