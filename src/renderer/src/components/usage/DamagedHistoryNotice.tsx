import { TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { UsageRestoreDialog } from '@/components/UsageRestoreDialog'
import type { UsageHistoryControls } from '@/lib/use-usage-history'

// Replaces "Could not load usage data", whose Retry can't repair a damaged file.
export function DamagedHistoryNotice({
  controls
}: {
  controls: UsageHistoryControls
}): React.JSX.Element {
  const busy = controls.job !== null
  return (
    <div role="alert" className="flex flex-col items-start gap-3 py-6 text-sm">
      <div className="flex gap-2">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
        <div className="flex max-w-prose flex-col gap-1">
          <p className="font-medium">Your usage history file is damaged</p>
          <p className="text-muted-foreground">
            Megatron can&apos;t read or add to it. Restore a backup, or start fresh from what Claude
            Code still has on disk. The damaged file is kept.
          </p>
        </div>
      </div>
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={controls.chooseBackup}
        >
          {controls.job === 'choose' ? 'Checking…' : 'Restore…'}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => controls.ask({ kind: 'start-fresh' })}
        >
          Start fresh…
        </Button>
      </div>
      {controls.notice?.failed && controls.confirmation === null && (
        <p className="text-destructive">{controls.notice.text}</p>
      )}
      <UsageRestoreDialog controls={controls} />
    </div>
  )
}
