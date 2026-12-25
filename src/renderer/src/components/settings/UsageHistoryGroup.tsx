import { TriangleAlert } from 'lucide-react'
import { SettingRow, SettingsGroup } from '@/components/settings/SettingsGroup'
import { Button } from '@/components/ui/button'
import { UsageRestoreDialog } from '@/components/UsageRestoreDialog'
import { formatRelativeTime } from '@/lib/relative-time'
import { formatMoment } from '@/lib/usage-history-messages'
import { useUsageHistory } from '@/lib/use-usage-history'
import { cn } from '@/lib/utils'

export function UsageHistoryGroup(): React.JSX.Element {
  const controls = useUsageHistory(true)
  const { status, job, notice, confirmation } = controls
  const busy = job !== null
  const damaged = status?.health === 'damaged'
  return (
    <>
      <SettingsGroup title="Usage history">
        {damaged && (
          <SettingRow
            title={
              <span className="flex items-center gap-1.5">
                <TriangleAlert className="size-3.5 shrink-0 text-warning" aria-hidden />
                Usage history is damaged
              </span>
            }
            description="Megatron can't read or add to the file. Restore a backup, or start fresh. The damaged file is kept."
          >
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => controls.ask({ kind: 'start-fresh' })}
            >
              Start fresh…
            </Button>
          </SettingRow>
        )}
        <SettingRow
          title="Back up"
          description={
            <>
              Claude Code deletes old transcripts, so older usage exists only in Megatron. A backup
              is one file with project paths and skill and MCP server names. It holds no prompts,
              and nothing is uploaded.
              {/* Always one line, so the rows below don't move when the status arrives. */}
              <span className="mt-1 block min-h-lh">
                {status?.lastBackupAt === null && 'No backup yet.'}
                {status?.lastBackupAt && (
                  <span title={formatMoment(status.lastBackupAt)}>
                    Last backup {formatRelativeTime(status.lastBackupAt)}.
                  </span>
                )}
              </span>
            </>
          }
        >
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || damaged}
            onClick={controls.backUp}
          >
            {job === 'back-up' ? 'Backing up…' : 'Back up…'}
          </Button>
        </SettingRow>
        <SettingRow
          title="Restore"
          description="Adds a backup to your usage history. What was recorded since stays."
        >
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={controls.chooseBackup}
          >
            {job === 'choose' ? 'Checking…' : 'Restore…'}
          </Button>
        </SettingRow>
        {status?.safetyCopies.map((createdAt) => (
          <SettingRow
            key={createdAt}
            title="Undo a restore"
            description={`Go back to usage history as it was on ${formatMoment(createdAt)}.`}
          >
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={`Undo, back to ${formatMoment(createdAt)}`}
              disabled={busy || damaged}
              onClick={() => controls.ask({ kind: 'undo', createdAt })}
            >
              Undo…
            </Button>
          </SettingRow>
        ))}
        {notice && confirmation === null && (
          <p
            role={notice.failed ? 'alert' : 'status'}
            className={cn(
              'px-4 py-3 text-xs',
              notice.failed ? 'text-destructive' : 'text-muted-foreground'
            )}
          >
            {notice.text}
          </p>
        )}
      </SettingsGroup>
      <UsageRestoreDialog controls={controls} />
    </>
  )
}
