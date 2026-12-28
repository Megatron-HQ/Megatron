import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, Gauge, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { TextLink } from '@/components/TextLink'
import { contextBaselineQuery } from '@/lib/context-baseline'
import { heaviestBudgetSkills } from '@/lib/context-budget'
import { formatRelativeTime } from '@/lib/relative-time'
import { SOURCE_ICON, SYNCED_ICON } from '@/lib/source-icon'
import { getSkillDisplayName } from '@/lib/source-name'
import { cn } from '@/lib/utils'
import type { ContextBudget, MeasuredSkillListing, SkillRow } from '../../../shared/ipc'
import { formatTokenCount } from '../../../shared/token-format'

interface ContextBudgetDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  budget: ContextBudget
  skills: SkillRow[]
  onSelectSkill: (id: number) => void
  onViewDisabled: () => void
  onViewUserInvocableOnly: () => void
}

export function ContextBudgetDialog({
  open,
  onOpenChange,
  budget,
  skills,
  onSelectSkill,
  onViewDisabled,
  onViewUserInvocableOnly
}: ContextBudgetDialogProps): React.JSX.Element {
  const heaviest = heaviestBudgetSkills(skills)
  const measured = budget.measured
  const selectSkill = (id: number): void => {
    onSelectSkill(id)
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="font-mono text-base font-semibold tabular-nums">
            {measured === null
              ? `${budget.used.toLocaleString()} estimated tokens`
              : `${formatTokenCount(measured.totalTokens)} tokens`}
          </DialogTitle>
          <DialogDescription>What this number means?</DialogDescription>
          {measured === null ? (
            <p className="max-w-[72ch] text-left text-[13px] leading-relaxed text-muted-foreground">
              Megatron&apos;s estimate of every <em>enabled, model-invocable</em> global and plugin
              skill&apos;s name and description: the part of a skill Claude Code always keeps in
              context, whether or not the skill ever runs. It leaves out the skills built into
              Claude Code, and project skills.
            </p>
          ) : (
            <p className="max-w-[72ch] text-left text-[13px] leading-relaxed text-muted-foreground">
              Claude Code&apos;s own skill listing, measured by /context: the name and description
              of every <em>enabled, model-invocable</em> skill, kept in context whether or not the
              skill ever runs.{' '}
              <span className="font-mono tabular-nums text-foreground">
                {formatTokenCount(Math.max(0, measured.totalTokens - measured.builtInTokens))}
              </span>{' '}
              is your global and plugin skills,{' '}
              <span className="font-mono tabular-nums text-foreground">
                {formatTokenCount(measured.builtInTokens)}
              </span>{' '}
              the skills built into Claude Code. Project skills aren&apos;t counted here.
            </p>
          )}
          <p className="max-w-[72ch] text-left text-[13px] leading-relaxed text-muted-foreground">
            Claude Code budgets this listing. Over budget it doesn&apos;t drop skills: it lists your
            least-used ones by name only, which makes them harder for Claude to find or route to.
            The budget depends on your Claude Code version and settings, so only /context can tell
            whether yours is over.
          </p>
        </DialogHeader>

        <div className="flex flex-col gap-2 border-t border-border pt-2">
          <ListingCheckStatus />
          <ListingVerdict measured={measured} skills={skills} onSelectSkill={selectSkill} />
          {budget.excludedCount > 0 && (
            <p className="flex flex-wrap items-center gap-x-1.5 text-[13px] text-muted-foreground">
              <span>
                {budget.excludedCount.toLocaleString()}{' '}
                {budget.excludedCount === 1 ? 'disabled skill' : 'disabled skills'} (
                {budget.excludedTokens.toLocaleString()} tokens) excluded.
              </span>
              <TextLink
                onClick={() => {
                  onViewDisabled()
                  onOpenChange(false)
                }}
                className="font-medium text-foreground"
              >
                View disabled skills
              </TextLink>
            </p>
          )}
          {budget.userInvocableOnlyCount > 0 && (
            <p className="flex flex-wrap items-center gap-x-1.5 text-[13px] text-muted-foreground">
              <span>
                {budget.userInvocableOnlyCount.toLocaleString()}{' '}
                {budget.userInvocableOnlyCount === 1
                  ? 'user-invocable-only skill'
                  : 'user-invocable-only skills'}{' '}
                ({budget.userInvocableOnlyTokens.toLocaleString()} tokens) excluded.
              </span>
              <TextLink
                onClick={() => {
                  onViewUserInvocableOnly()
                  onOpenChange(false)
                }}
                className="font-medium text-foreground"
              >
                View user-invocable skills
              </TextLink>
            </p>
          )}
        </div>

        {heaviest.length > 0 ? (
          <div className="border-t border-border pt-2">
            <p className="px-1 pb-1 text-[11px] font-medium tracking-[0.04em] text-muted-foreground uppercase">
              Never used, heaviest first
            </p>
            <SkillRows skills={heaviest} showUses onSelectSkill={selectSkill} />
          </div>
        ) : (
          <p className="border-t border-border pt-2 text-sm text-muted-foreground">
            No skills scanned yet.
          </p>
        )}
      </DialogContent>
    </Dialog>
  )
}

// Apart from the verdict, whose whole layout changes with the first result: a screen reader only
// announces text that changes inside a region that stays.
function ListingCheckStatus(): React.JSX.Element {
  const { data, isFetching, isSuccess } = useQuery({ ...contextBaselineQuery, enabled: false })
  return (
    <p role="status" className="sr-only">
      {isFetching ? 'Checking the skill listing…' : isSuccess && data.ok ? 'Check finished.' : ''}
    </p>
  )
}

// Rendered inside DialogContent, which mounts on open, so the confirmation is re-read each time
// the dialog opens rather than frozen at app start.
function ListingVerdict({
  measured,
  skills,
  onSelectSkill
}: {
  measured: MeasuredSkillListing | null
  skills: SkillRow[]
  onSelectSkill: (id: number) => void
}): React.JSX.Element {
  const [confirmed, setConfirmed] = useState(() => window.api.getInitialResidentTaxConfirmed())
  // Never runs on its own: only the button below, Resident tax's first open, or its Refresh.
  const { data, isError, isFetching, refetch } = useQuery({
    ...contextBaselineQuery,
    enabled: false
  })
  const check = (): void => {
    if (!confirmed) {
      setConfirmed(true)
      void window.api.confirmResidentTax()
    }
    void refetch()
  }
  // Gone while checking, so the same failure twice is announced twice.
  const failure = isFetching
    ? null
    : isError
      ? "Megatron couldn't run Claude Code's /context."
      : data !== undefined && !data.ok
        ? data.error
        : null

  const checkButton = (
    <CheckButton
      checking={isFetching}
      label={
        measured === null ? (confirmed ? 'Check with /context' : 'Run /context') : 'Check again'
      }
      onClick={check}
    />
  )

  if (measured === null) {
    return (
      <>
        <p className="flex items-center gap-1.5 text-[13px] font-medium text-foreground">
          <Gauge className="size-3.5 shrink-0" />
          Not measured yet
        </p>
        <p className="max-w-[72ch] text-left text-[13px] leading-relaxed text-muted-foreground">
          {confirmed
            ? 'Check with Claude Code’s /context to see whether any description is stripped.'
            : 'Megatron runs Claude Code’s /context from an empty folder to see its real skill listing. That starts your user-level MCP servers and runs your SessionStart hooks, so it can take a few seconds. It makes no API call, costs nothing, and the result stays in memory.'}
        </p>
        {failure !== null && (
          <p role="alert" className="text-[13px] text-destructive">
            {failure}
          </p>
        )}
        <div>{checkButton}</div>
      </>
    )
  }

  const stripped = measured.strippedSkillIds.flatMap((id) => {
    const skill = skills.find((candidate) => candidate.id === id)
    return skill === undefined ? [] : [skill]
  })

  return (
    <>
      <p className="flex items-center gap-1.5 text-[13px] font-medium text-foreground">
        <Gauge className="size-3.5 shrink-0" />
        {stripped.length === 0
          ? 'All descriptions are intact'
          : `${stripped.length.toLocaleString()} ${stripped.length === 1 ? 'skill' : 'skills'} listed by name only`}
      </p>
      {stripped.length > 0 && (
        <>
          <SkillRows skills={stripped} showUses={false} onSelectSkill={onSelectSkill} />
          <p className="text-[13px] text-muted-foreground">
            Run <span className="font-mono text-foreground">/skills</span> to disable ones you
            don&apos;t use.
          </p>
          <p className="text-[13px] text-muted-foreground">
            Or raise <span className="font-mono text-foreground">skillListingBudgetFraction</span>{' '}
            in settings.json.
          </p>
        </>
      )}
      {failure !== null && (
        <p role="alert" className="text-[13px] text-destructive">
          {failure}
        </p>
      )}
      <p className="flex flex-wrap items-center gap-x-2 text-[13px] text-muted-foreground">
        <span>Checked {formatRelativeTime(measured.measuredAt)}</span>
        {checkButton}
      </p>
    </>
  )
}

function CheckButton({
  checking,
  label,
  onClick
}: {
  checking: boolean
  label: string
  onClick: () => void
}): React.JSX.Element {
  return (
    <Button type="button" variant="outline" size="sm" disabled={checking} onClick={onClick}>
      <RefreshCw
        aria-hidden
        className={cn('size-3', checking && 'animate-spin motion-reduce:animate-none')}
      />
      {checking ? 'Checking…' : label}
    </Button>
  )
}

function SkillRows({
  skills,
  showUses,
  onSelectSkill
}: {
  skills: SkillRow[]
  showUses: boolean
  onSelectSkill: (id: number) => void
}): React.JSX.Element {
  return (
    <div className="flex flex-col">
      {skills.map((skill) => {
        const isSynced = skill.is_synced === 1
        const Icon = isSynced ? SYNCED_ICON : SOURCE_ICON[skill.source_type]
        const uses = skill.total_invocations
        const usesLabel =
          uses === 0 ? 'Never' : `${uses.toLocaleString()} ${uses === 1 ? 'use' : 'uses'}`
        return (
          <button
            key={skill.id}
            type="button"
            onClick={() => onSelectSkill(skill.id)}
            className="flex items-center gap-2 rounded-md px-1 py-1.5 text-left text-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none"
          >
            <Icon className="size-4 shrink-0 text-muted-foreground" />
            <span className="flex-1 truncate">
              {getSkillDisplayName(skill.name, skill.source_type, skill.plugin_name)}
            </span>
            <span className="font-mono text-xs tabular-nums text-muted-foreground">
              {skill.est_listing_tokens.toLocaleString()} tokens
              {showUses && ` (${usesLabel})`}
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
          </button>
        )
      })}
    </div>
  )
}
