import { useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { folderQuestion, formatMoment } from '@/lib/usage-history-messages'
import type { UsageHistoryConfirmation, UsageHistoryControls } from '@/lib/use-usage-history'
import type { ArchiveSummary } from '../../../shared/usage-archive'

function describe(confirmation: UsageHistoryConfirmation): {
  title: string
  description: string
  action: string
  running: string
} {
  switch (confirmation.kind) {
    case 'restore':
      return {
        title: 'Restore this backup?',
        description: confirmation.backup.archiveDamaged
          ? 'Your current usage history is damaged, so Megatron starts a new one from this backup. The damaged file is kept in the data folder.'
          : 'Megatron adds this backup to your current usage history. What was recorded since stays, and a copy from before the restore is kept so you can undo it.',
        action: 'Restore',
        running: 'Restoring…'
      }
    case 'undo':
      return {
        title: 'Undo the restore?',
        description: `Usage history goes back to how it was on ${formatMoment(confirmation.createdAt)}. History recorded after that is removed, except what Claude Code still has on disk. A copy of the current history is kept.`,
        action: 'Undo restore',
        running: 'Undoing…'
      }
    case 'start-fresh':
      return {
        title: 'Start a new usage history?',
        description:
          'Megatron sets the damaged file aside and starts again from what Claude Code still has on disk. Older usage stays missing until you restore a backup. The damaged file is kept in the data folder.',
        action: 'Start fresh',
        running: 'Starting fresh…'
      }
  }
}

function BackupFacts({ summary }: { summary: ArchiveSummary }): React.JSX.Element {
  const { createdAt, appVersion, firstActivityAt, lastActivityAt } = summary
  const day = (iso: string): string =>
    new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' })
  const facts = [
    [
      'Made',
      createdAt === null
        ? 'Unknown: a copy made by hand'
        : `${formatMoment(createdAt)}, Megatron ${appVersion}`
    ],
    [
      'Covers',
      firstActivityAt === null || lastActivityAt === null
        ? 'No activity'
        : `${day(firstActivityAt)} – ${day(lastActivityAt)}`
    ],
    ['Prompts', summary.prompts.toLocaleString()],
    ['Sessions', summary.sessions.toLocaleString()],
    ['Responses', summary.responses.toLocaleString()],
    ['Skill uses', summary.skillUses.toLocaleString()],
    ['MCP calls', summary.mcpCalls.toLocaleString()],
    ['Agent runs', summary.agentRuns.toLocaleString()]
  ]
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md border border-border p-3 text-sm">
      {facts.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="text-right tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function RestoreDialogBody({
  controls,
  confirmation
}: {
  controls: UsageHistoryControls
  confirmation: UsageHistoryConfirmation
}): React.JSX.Element {
  const [folderConfirmed, setFolderConfirmed] = useState(false)
  const { title, description, action, running } = describe(confirmation)
  const backup = confirmation.kind === 'restore' ? confirmation.backup : null
  const question = backup && folderQuestion(backup.summary, backup.currentClaudeFolder)
  const busy = controls.job !== null
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      {backup && <BackupFacts summary={backup.summary} />}
      {backup?.summary.hasUnknownData && (
        <p className="text-xs text-muted-foreground">
          This file also holds data this version of Megatron can&apos;t restore.
        </p>
      )}
      {question && (
        <div className="flex flex-col gap-2 rounded-md border border-warning/30 bg-warning/10 p-3 text-xs">
          <p className="flex gap-2">
            <TriangleAlert className="mt-px size-3.5 shrink-0 text-warning" aria-hidden />
            <span className="min-w-0 break-words">{question}</span>
          </p>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4 accent-foreground"
              checked={folderConfirmed}
              disabled={busy}
              onChange={(event) => setFolderConfirmed(event.target.checked)}
            />
            Combine them anyway
          </label>
        </div>
      )}
      {controls.notice?.failed && (
        <p role="alert" className="text-sm text-destructive">
          {controls.notice.text}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={controls.cancel}>
          Cancel
        </Button>
        <Button
          type="button"
          variant={confirmation.kind === 'restore' ? 'default' : 'destructive'}
          disabled={busy || (question !== null && !folderConfirmed)}
          onClick={() => controls.confirm(folderConfirmed)}
        >
          {busy ? running : action}
        </Button>
      </DialogFooter>
    </>
  )
}

// Every change to the usage history is confirmed here, from Settings and from the Usage view.
export function UsageRestoreDialog({
  controls
}: {
  controls: UsageHistoryControls
}): React.JSX.Element {
  const { confirmation, job } = controls
  return (
    <Dialog
      open={confirmation !== null}
      onOpenChange={(open) => {
        // A running change finishes either way, so its dialog stays to say how it went.
        if (!open && job === null) controls.cancel()
      }}
    >
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md"
        showCloseButton={job === null}
      >
        {confirmation && <RestoreDialogBody controls={controls} confirmation={confirmation} />}
      </DialogContent>
    </Dialog>
  )
}
