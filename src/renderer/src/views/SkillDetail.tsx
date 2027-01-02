import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { animate, motion, useReducedMotion } from 'motion/react'
import {
  AlertTriangle,
  ArrowLeft,
  BotOff,
  FileText,
  FolderOpen,
  Power,
  Webhook
} from 'lucide-react'
import { EntityGlyph } from '@/components/EntityGlyph'
import { GlideTitle } from '@/components/GlideTitle'
import { InvocationGroupRow } from '@/components/InvocationGroupRow'
import { InvocationRow } from '@/components/InvocationRow'
import { LintFindingsPanel } from '@/components/LintFindingsPanel'
import { LintStatusBadge } from '@/components/LintStatusBadge'
import { SkillActivityDialog, type TriggerFilter } from '@/components/SkillActivityDialog'
import { SourceBadge } from '@/components/SourceBadge'
import { TextLink } from '@/components/TextLink'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { parseHookEvents } from '@/lib/hook-events'
import { hasDisableModelInvocationFrontmatter, parseExtraFrontmatterFields } from '@/lib/markdown'
import { groupInvocationEntries } from '@/lib/invocation-grouping'
import { getSkillDisplayName } from '@/lib/source-name'
import { useProjectLabel } from '@/lib/use-project-label'
import { describeSkillUses } from '@/lib/skill-uses'
import { ProjectName } from '@/components/ProjectName'
import { projectRootForSkill } from '@/lib/source-filter'
import { TRIGGER_META } from '@/lib/trigger-meta'
import { skillTitleGlideId, useSettle } from '@/lib/transitions'
import { cn } from '@/lib/utils'
import type { ProjectCount, SkillRow, SkillUsageDetail, TriggerType } from '../../../shared/ipc'

interface SkillDetailProps {
  skillId: number
  // The list's row for this skill. The header renders from it before the query returns, so the
  // title can glide in from the row (GlideTitle needs both ends in one commit).
  summary?: SkillRow
  // Since when Uses counts every use (SkillsListResult.usesSince), named in its tooltip.
  usesSince?: string | null
  onBack: () => void
  backLabel?: string
  onViewFiles: () => void
  onNavigate: (id: number) => void
}

// Fixed render order + texture fill for each trigger-mix segment. The bar stays monochrome
// (DESIGN.md forbids color-as-category) and tells the three types apart by pattern over one
// common ink shade — solid / faint diagonal hatch / faint dot grid, defined in main.css — plus
// each segment's own centered TRIGGER_META icon, inverted to read against the ink fill, and a
// hairline background-tinted rule between adjacent segments so the boundaries read at a glance.
const TRIGGER_BAR: { type: TriggerType; barClass: string }[] = [
  { type: 'user_invoked', barClass: 'trigger-fill-solid' },
  { type: 'autonomous', barClass: 'trigger-fill-hatch' },
  { type: 'subagent', barClass: 'trigger-fill-dots' }
]

// Every nonzero segment is floored to this minimum width so a skewed mix (e.g. 2/188/2) never
// collapses a minority trigger type into an invisible sliver. The dominant segment still shrinks
// to make room — widths always sum to 100%.
const SEGMENT_MIN_PERCENT = 8

const PROJECT_ROW_CAP = 6

export function SkillDetail({
  skillId,
  summary,
  usesSince = null,
  onBack,
  backLabel,
  onViewFiles,
  onNavigate
}: SkillDetailProps): React.JSX.Element {
  const resolveProjectLabel = useProjectLabel()
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ['skill-meta', skillId],
    queryFn: () => window.api.openSkillMeta(skillId)
  })

  const extraFrontmatterFields = useMemo(
    () => (data?.skillMdContent ? parseExtraFrontmatterFields(data.skillMdContent) : []),
    [data]
  )
  const metadataEntries = useMemo(() => parseMetadataEntries(data?.skill.metadata_json), [data])
  const settle = useSettle(isPending)

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      onBack()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onBack])

  const titleSkill = data?.skill ?? summary
  if (isPending || isError || !data) {
    const status = isPending ? (
      <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
        Loading…
      </div>
    ) : isError ? (
      <div
        role="alert"
        className="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-muted-foreground"
      >
        <p>Could not load this skill.</p>
        <TextLink onClick={() => void refetch()}>Retry</TextLink>
        <TextLink onClick={onBack}>Back</TextLink>
      </div>
    ) : (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
        <p className="text-sm font-medium">Skill not found</p>
        <p className="max-w-[320px] text-sm text-muted-foreground">
          It may have been removed since the last scan.
        </p>
        <Button
          onClick={onBack}
          className="mt-2 bg-accent-lime text-accent-lime-foreground hover:bg-accent-lime hover:opacity-90"
        >
          Back to skills
        </Button>
      </div>
    )
    // Without a row to title it (opened before the list loaded), the state takes the whole page.
    if (!titleSkill) return status
    return (
      <div className="flex flex-1 flex-col overflow-hidden">
        <DetailHeader
          skill={titleSkill}
          onBack={onBack}
          backLabel={backLabel}
          onViewFiles={onViewFiles}
        />
        {status}
      </div>
    )
  }

  const { skill, usage, findings = [] } = data

  // Mechanism is derived client-side from the SKILL.md the page already loaded — no schema field
  // backs it. skillMdContent === null (unreadable) means we can't tell, so we say nothing.
  const invocationMechanism =
    data.skillMdContent === null
      ? null
      : hasDisableModelInvocationFrontmatter(data.skillMdContent)
        ? 'via SKILL.md frontmatter'
        : 'via your /skills override'
  const invocationValue =
    invocationMechanism === null
      ? 'User-invocable only'
      : `User-invocable only · ${invocationMechanism}`

  const hookEvents = parseHookEvents(skill.hook_events).join(', ')
  const userInvocableOnly = skill.model_invocable === 0
  const uses = describeSkillUses(skill, usesSince)

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <DetailHeader skill={skill} onBack={onBack} backLabel={backLabel} onViewFiles={onViewFiles} />

      <motion.div {...settle} className="flex min-h-0 flex-1 flex-col">
        {skill.shadowed_by_skill_id !== null && (
          <div className="flex shrink-0 items-center gap-2 border-b border-border bg-warning/10 px-4 py-2 text-sm text-warning">
            <AlertTriangle className="size-4 shrink-0" />
            <span className="flex-1">
              A global skill named &ldquo;{skill.name}&rdquo; always wins. This project skill can
              never run.
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => onNavigate(skill.shadowed_by_skill_id!)}
              className="shrink-0 border-warning/40 text-warning hover:bg-warning/20"
            >
              View global skill
            </Button>
          </div>
        )}

        <LintFindingsPanel key={skillId} skill={skill} findings={findings} />

        <div className="flex-1 overflow-y-auto">
          <div className="flex flex-col gap-6 px-4 py-5">
            <div className="flex flex-wrap items-center gap-1.5">
              <LintStatusBadge
                status={skill.lint_status}
                errorCount={skill.error_count}
                warningCount={skill.warning_count}
              />
              <SourceBadge
                label={
                  skill.source_type === 'project'
                    ? resolveProjectLabel(projectRootForSkill(skill))
                    : undefined
                }
                type={skill.source_type}
                sourcePath={skill.source_path}
                pluginName={skill.plugin_name}
                isSynced={skill.is_synced === 1}
              />
              {skill.disabled_reason !== null && (
                <InfoChip
                  icon={Power}
                  iconClass="text-dormant"
                  label="Disabled"
                  tooltip={
                    skill.disabled_reason === 'plugin'
                      ? 'Plugin is disabled — not loaded into context.'
                      : 'Disabled via /skills — not loaded into context.'
                  }
                />
              )}
              {userInvocableOnly && (
                <InfoChip
                  icon={BotOff}
                  iconClass="text-muted-foreground"
                  label="User-invocable only"
                  tooltip={
                    <>
                      User-invocable only — Claude won&apos;t auto-invoke this. Run it with{' '}
                      <span className="font-mono">/{skill.name}</span>.
                    </>
                  }
                />
              )}
              {skill.hook_events !== null && (
                <InfoChip
                  icon={Webhook}
                  iconClass="text-muted-foreground"
                  label="Hooks"
                  tooltip={`Also runs via hooks: ${hookEvents}`}
                />
              )}
            </div>

            {/* In a narrow window the two dates take the width they need, or their year is cut off. */}
            <div className="grid grid-cols-5 border-y border-border max-[1000px]:grid-cols-[repeat(3,minmax(0,1fr))_auto_auto]">
              <StatCell label="Uses" value={uses.label} title={uses.title} />
              <StatCell
                label="Listing tokens"
                // A user-invocable-only skill's description is kept out of the listing, so its
                // live listing cost is 0 — est_listing_tokens is only the hypothetical "if listed".
                value={userInvocableOnly ? '0' : skill.est_listing_tokens.toLocaleString()}
                title={
                  userInvocableOnly
                    ? 'Not listed — user-invocable only, so no idle token cost.'
                    : undefined
                }
              />
              <StatCell label="Body tokens" value={skill.est_body_tokens.toLocaleString()} />
              <StatCell
                label="Last used"
                value={uses.lastUsedAt ? new Date(uses.lastUsedAt).toLocaleDateString() : '—'}
                title={
                  uses.lastUsedAt === null
                    ? undefined
                    : uses.source === 'claude-code'
                      ? `${new Date(uses.lastUsedAt).toLocaleString()}, from Claude Code's own counter`
                      : new Date(uses.lastUsedAt).toLocaleString()
                }
              />
              {skill.modified_at ? (
                <StatCell
                  label="Modified"
                  value={new Date(skill.modified_at).toLocaleDateString()}
                  title={new Date(skill.modified_at).toLocaleString()}
                />
              ) : (
                <StatCell
                  label="Scanned"
                  value={new Date(skill.last_scanned_at).toLocaleDateString()}
                  title={new Date(skill.last_scanned_at).toLocaleString()}
                />
              )}
            </div>

            <section className="space-y-2" aria-labelledby="skill-description-heading">
              <h3
                id="skill-description-heading"
                className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase"
              >
                Description
              </h3>
              <p
                className={cn(
                  'text-[13px] leading-relaxed',
                  skill.description ? 'text-foreground' : 'text-muted-foreground'
                )}
              >
                {skill.description ?? 'No description provided.'}
              </p>
              {data.skillMdContent !== null && (
                <TextLink
                  onClick={onViewFiles}
                  className="gap-1.5 text-[13px] font-medium text-foreground"
                >
                  <FileText className="size-3.5 shrink-0" />
                  View SKILL.md
                </TextLink>
              )}
            </section>

            <UsageSection usage={usage} skill={skill} />

            <section className="space-y-2" aria-labelledby="skill-details-heading">
              <h3
                id="skill-details-heading"
                className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase"
              >
                Details
              </h3>
              <dl className="grid gap-x-8 gap-y-2 min-[900px]:grid-cols-2">
                <DetailRow label="Path" value={skill.source_path} mono breakAll />
                {data.linkTarget !== null && (
                  <DetailRow label="Links to" value={data.linkTarget} mono breakAll />
                )}
                {skill.hook_events !== null && <DetailRow label="Hooks" value={hookEvents} />}
                {userInvocableOnly && <DetailRow label="Invocation" value={invocationValue} />}
                {skill.disabled_reason !== null && (
                  <DetailRow
                    label="Disabled"
                    value={skill.disabled_reason === 'plugin' ? 'Plugin' : '/skills override'}
                  />
                )}
                {metadataEntries.map(([key, value]) => (
                  <DetailRow
                    key={`meta-${key}`}
                    label={key}
                    value={formatMetadataValue(value)}
                    mono
                  />
                ))}
                {extraFrontmatterFields.map(([key, value]) => (
                  <DetailRow key={`fm-${key}`} label={key} value={String(value)} mono />
                ))}
              </dl>
            </section>
          </div>
        </div>
      </motion.div>
    </div>
  )
}

function DetailHeader({
  skill,
  onBack,
  backLabel = 'Back to skills',
  onViewFiles
}: {
  skill: SkillRow
  onBack: () => void
  backLabel?: string
  onViewFiles: () => void
}): React.JSX.Element {
  return (
    <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-3">
      <div className="flex min-w-0 items-center gap-2">
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onBack}
          aria-label={backLabel}
          className="shrink-0 text-muted-foreground"
        >
          <ArrowLeft className="size-4" />
        </Button>
        <EntityGlyph entity="skills" disabled={skill.disabled_reason !== null} />
        <GlideTitle
          as="h2"
          glideId={skillTitleGlideId(skill.id)}
          level="detail"
          className="min-w-0 truncate text-base font-semibold"
        >
          {getSkillDisplayName(skill.name, skill.source_type, skill.plugin_name)}
        </GlideTitle>
      </div>
      <Button
        onClick={onViewFiles}
        className="shrink-0 bg-accent-lime text-accent-lime-foreground hover:bg-accent-lime hover:opacity-90 active:opacity-80"
      >
        <FolderOpen className="size-4" />
        View files
      </Button>
    </div>
  )
}

function parseMetadataEntries(metadataJson: string | null | undefined): [string, unknown][] {
  if (!metadataJson) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(metadataJson)
  } catch {
    return []
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return []
  return Object.entries(parsed as Record<string, unknown>)
}

function formatMetadataValue(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value)
}

function InfoChip({
  icon: Icon,
  iconClass,
  label,
  tooltip
}: {
  icon: typeof Power
  iconClass: string
  label: string
  tooltip: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex cursor-default items-center gap-1.5 rounded-full border border-border bg-muted/40 px-2 py-0.5 text-[11px] font-medium text-foreground select-none">
          <Icon className={cn('size-3 shrink-0', iconClass)} />
          {label}
        </span>
      </TooltipTrigger>
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  )
}

function StatCell({
  label,
  value,
  title
}: {
  label: string
  value: string
  title?: string
}): React.JSX.Element {
  return (
    <div className="min-w-0 border-l border-border px-3 py-2.5 first:border-l-0 first:pl-0">
      <p className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
        {label}
      </p>
      <p
        className="truncate text-base font-semibold font-mono tabular-nums text-foreground"
        title={title}
      >
        {value}
      </p>
    </div>
  )
}

function DetailRow({
  label,
  value,
  mono,
  breakAll
}: {
  label: string
  value: string
  mono?: boolean
  breakAll?: boolean
}): React.JSX.Element {
  return (
    <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 text-[13px]">
      <dt className="break-words text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          'min-w-0 text-foreground',
          breakAll ? 'break-all' : 'break-words',
          mono && 'font-mono text-xs'
        )}
      >
        {value}
      </dd>
    </div>
  )
}

function UsageSection({
  usage,
  skill
}: {
  usage: SkillUsageDetail
  skill: SkillRow
}): React.JSX.Element {
  const [historyOpen, setHistoryOpen] = useState(false)
  const [initialTriggerFilter, setInitialTriggerFilter] = useState<TriggerFilter>('all')
  const isProjectSkill = skill.source_type === 'project'
  const hasUsage = usage.byTriggerType.length > 0
  const total = usage.byTriggerType.reduce((sum, t) => sum + t.count, 0)
  const countFor = (type: TriggerType): number =>
    usage.byTriggerType.find((t) => t.trigger_type === type)?.count ?? 0
  const openHistory = (filter: TriggerFilter): void => {
    setInitialTriggerFilter(filter)
    setHistoryOpen(true)
  }

  return (
    <section className="space-y-3" aria-labelledby="skill-usage-heading">
      <h3
        id="skill-usage-heading"
        className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase"
      >
        Usage
      </h3>

      {!hasUsage ? (
        <p className="text-[13px] text-muted-foreground">No recorded uses yet.</p>
      ) : (
        <div className="space-y-5">
          <div className="space-y-2">
            <div className="flex h-6 w-full origin-left overflow-hidden rounded-full bg-muted animate-bar-grow motion-reduce:animate-none">
              {(() => {
                const nonzero = TRIGGER_BAR.filter(({ type }) => countFor(type) > 0)
                const remaining = 100 - SEGMENT_MIN_PERCENT * nonzero.length
                return nonzero.map(({ type, barClass }) => {
                  const count = countFor(type)
                  const { label, Icon } = TRIGGER_META[type]
                  const width = SEGMENT_MIN_PERCENT + (count / total) * remaining
                  const description = `${count} ${label} ${count === 1 ? 'invocation' : 'invocations'}`
                  return (
                    <Tooltip key={type}>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          onClick={() => openHistory(type)}
                          aria-label={description}
                          className={cn(
                            'flex h-full items-center justify-center border-l border-background/30 transition-opacity first:border-l-0 hover:opacity-90 active:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
                            barClass
                          )}
                          style={{ width: `${width}%` }}
                        >
                          <Icon className="size-3 shrink-0 text-background animate-icon-fade motion-reduce:animate-none" />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="top">{description}</TooltipContent>
                    </Tooltip>
                  )
                })
              })()}
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {TRIGGER_BAR.map(({ type }) => {
                const count = countFor(type)
                if (count === 0) return null
                const { label, Icon } = TRIGGER_META[type]
                return (
                  <span
                    key={type}
                    className="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground"
                  >
                    <Icon className="size-3.5 shrink-0" />
                    {label}
                    <span className="font-mono tabular-nums text-foreground">{count}</span>
                  </span>
                )
              })}
            </div>
          </div>

          {/* A project skill lives in exactly one project and its usage is already scoped to
              that root — the by-project breakdown would be a single self-referential row. */}
          {!isProjectSkill && usage.byProject.length > 0 && <ByProject rows={usage.byProject} />}

          {usage.recentTriggers.length > 0 && (
            <div className="space-y-2">
              <h4 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                Recent activity
              </h4>
              <div className="divide-y divide-border">
                {groupInvocationEntries(usage.recentTriggers).map((item, index) =>
                  item.kind === 'group' ? (
                    <InvocationGroupRow key={index} entries={item.entries} />
                  ) : (
                    <InvocationRow key={index} entry={item.entry} />
                  )
                )}
              </div>
              {skill.total_invocations > usage.recentTriggers.length && (
                <TextLink
                  onClick={() => openHistory('all')}
                  className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase hover:text-foreground"
                >
                  View all {skill.total_invocations.toLocaleString()}
                </TextLink>
              )}
            </div>
          )}
        </div>
      )}

      <SkillActivityDialog
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        skillId={skill.id}
        skillName={getSkillDisplayName(skill.name, skill.source_type, skill.plugin_name)}
        initialTriggerFilter={initialTriggerFilter}
      />
    </section>
  )
}

function ByProject({ rows }: { rows: ProjectCount[] }): React.JSX.Element {
  const resolveProjectLabel = useProjectLabel()
  const [showAll, setShowAll] = useState(false)
  const sorted = useMemo(() => [...rows].sort((a, b) => b.count - a.count), [rows])
  const max = sorted[0]?.count ?? 1
  const visible = showAll ? sorted : sorted.slice(0, PROJECT_ROW_CAP)

  return (
    <div className="space-y-2">
      <h4 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
        By project
      </h4>
      <div className="space-y-0.5">
        {visible.map((row, index) => {
          const label = resolveProjectLabel(row.cwd)
          const width = `${Math.max((row.count / max) * 100, 3)}%`
          return (
            <div
              key={row.cwd}
              className="grid grid-cols-[minmax(4rem,7rem)_1fr_auto] items-center gap-3 rounded-md px-2 py-1"
            >
              <span className="flex min-w-0 text-[13px] text-foreground" title={row.cwd}>
                <ProjectName label={label} />
              </span>
              <span className="flex h-1.5 min-w-0 overflow-hidden rounded-full bg-muted">
                <span
                  className={cn(
                    'rounded-full bg-muted-foreground/60',
                    // Only the rows present on mount grow in, matching the usage bar above.
                    // Gating on index rather than `showAll` keeps the class stable across
                    // toggles — removing then re-adding an `animation` re-fires it, so a
                    // "Show less" would replay the grow on the original rows.
                    index < PROJECT_ROW_CAP &&
                      'origin-left animate-bar-grow motion-reduce:animate-none'
                  )}
                  style={{ width }}
                />
              </span>
              <span className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                <CountUp value={row.count} animated={index < PROJECT_ROW_CAP} />
              </span>
            </div>
          )
        })}
      </div>
      {sorted.length > PROJECT_ROW_CAP && (
        <button
          type="button"
          aria-expanded={showAll}
          onClick={() => setShowAll((v) => !v)}
          className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase hover:text-foreground"
        >
          {showAll ? 'Show less' : `Show all ${sorted.length}`}
        </button>
      )}
    </div>
  )
}

// A number can't be tweened in CSS, so this is the Motion-Earns-Its-Keep carve-out (DESIGN.md):
// motion's animate() drives the tick-up, guarded by useReducedMotion() since JS animation doesn't
// get prefers-reduced-motion for free. Duration/easing mirror --animate-bar-grow so the number and
// its bar land together.
function CountUp({ value, animated }: { value: number; animated: boolean }): React.JSX.Element {
  const reduceMotion = useReducedMotion() === true
  const shouldAnimate = animated && !reduceMotion
  // The tween only backs the rendered number while it's running — the static case reads `value`
  // straight through, so the effect never has to set state synchronously to stay in sync.
  const [tweened, setTweened] = useState(0)

  useEffect(() => {
    if (!shouldAnimate) return
    const controls = animate(0, value, {
      duration: 0.5,
      ease: 'easeOut',
      onUpdate: (latest) => setTweened(Math.round(latest))
    })
    return () => controls.stop()
  }, [value, shouldAnimate])

  return <>{shouldAnimate ? tweened : value}</>
}
