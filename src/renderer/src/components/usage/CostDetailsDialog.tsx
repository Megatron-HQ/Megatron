import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import type { ProjectLabelResolver } from '@/lib/project-tree'
import type { ModelIdentity } from '@/lib/model-identity'
import type { CostDay, CostHour } from '../../../../shared/ipc'
import { ChartBlock } from './ChartBlock'
import { ProjectRankedList } from './ProjectRankedList'
import { SpendBar } from './SpendBar'
import { formatUsd } from './chart-utils'
import { isMinimumCost, MISSING_COST_NOTE } from './minimum-usd'

export const COST_ATTRIBUTION_NOTE =
  'Recorded session cost is spread across activity timestamps proportionally. Time and model/project breakdowns are approximate.'

export function CostDetailsDialog({
  bucket,
  open,
  onOpenChange,
  onRestoreFocus,
  identifyModel,
  resolveProjectLabel
}: {
  bucket: CostDay | CostHour | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onRestoreFocus: () => void
  identifyModel: (key: string) => ModelIdentity
  resolveProjectLabel: ProjectLabelResolver
}): React.JSX.Element | null {
  if (!bucket) return null
  const isDay = 'date' in bucket
  const start = new Date(bucket.startAt)
  const date = isDay ? new Date(`${bucket.date}T00:00:00`) : start
  const dateLabel = date.toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  })
  const formatHour = (timestamp: string): string =>
    new Date(timestamp).toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short'
    })
  const label = isDay
    ? dateLabel
    : `${dateLabel} · ${formatHour(bucket.startAt)}–${formatHour(bucket.endAt)}`
  const formatBoundary = (timestamp: string): string =>
    new Date(timestamp).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short'
    })
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[85vh] overflow-y-auto sm:max-w-2xl"
        // Radix would focus the first spend segment, popping its tooltip on open and making the
        // first Escape close the tooltip instead of the dialog. Land on the close button instead.
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          // Radix dispatches this on the content element, typed as a bare Event.
          const content = event.currentTarget as HTMLElement
          content.querySelector<HTMLElement>('[data-slot="dialog-close"]')?.focus()
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          onRestoreFocus()
        }}
      >
        <DialogHeader>
          <DialogTitle className="pr-6 text-[16px]">{label} · Cost details</DialogTitle>
          <DialogDescription className="text-[12px]">
            {formatBoundary(bucket.startAt)}–{formatBoundary(bucket.endAt)}
            {isDay && bucket.partial && ' · partial day'}
          </DialogDescription>
        </DialogHeader>
        <SpendBar
          total={bucket.costUsd}
          isMinimum={isMinimumCost(bucket)}
          byModel={bucket.byModel}
          identifyModel={identifyModel}
        />
        <p className="text-[11px] text-muted-foreground">
          {bucket.pricedSessionCount.toLocaleString()} contributing session
          {bucket.pricedSessionCount === 1 ? '' : 's'}. {COST_ATTRIBUTION_NOTE} API-equivalent
          estimate, not a charge.
        </p>
        {bucket.hasUnknownModelCost && (
          <p className="text-[11px] text-muted-foreground">
            Some usage ran on a model Claude Code couldn&apos;t price; this is a low estimate.
          </p>
        )}
        {bucket.hasPartialCost && (
          <p className="text-[11px] text-muted-foreground">
            {isMinimumCost(bucket)
              ? 'Some sessions have cost that was never recorded, so this is a minimum.'
              : MISSING_COST_NOTE}
          </p>
        )}
        {bucket.hasEstimatedCost && (
          <p className="text-[11px] text-muted-foreground">
            Part of a branched conversation was cleaned up by Claude Code; its cost is an estimate.
          </p>
        )}
        <ChartBlock label="By project">
          <ProjectRankedList
            key={bucket.startAt}
            items={bucket.byProject.map((project) => ({
              label: resolveProjectLabel(project.project),
              fullLabel: project.project,
              value: project.costUsd
            }))}
            formatValue={(value) => formatUsd(value, { cents: true })}
            noun="projects"
          />
        </ChartBlock>
      </DialogContent>
    </Dialog>
  )
}
