import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { SettingRow } from '@/components/settings/SettingsGroup'
import { cn } from '@/lib/utils'
import type { SupportReportSaveError } from '../../../../shared/support-report'

const SAVE_FAILURES: Record<SupportReportSaveError, string> = {
  inside_data_folder: "Choose a place outside Megatron's own data folder. Nothing was saved.",
  disk_full: "There isn't enough free disk space. Nothing was saved.",
  in_use: 'Another program is using that file. Close it and try again.',
  file_access: "Megatron couldn't write there. Choose another place.",
  unexpected: "Couldn't save the report. Try again."
}

interface Notice {
  failed: boolean
  text: string
}

function SupportReportBody(): React.JSX.Element {
  // Created once per opening and never refreshed behind the reader: main copies and saves the same
  // text this shows.
  const {
    data: report,
    isError,
    isFetching,
    refetch
  } = useQuery({
    queryKey: ['support-report'],
    queryFn: () => window.api.createSupportReport(),
    staleTime: Infinity,
    gcTime: 0,
    // Works offline: a failed update check is a reason to open this.
    networkMode: 'always',
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false
  })
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)

  async function copy(): Promise<void> {
    try {
      await window.api.copySupportReport()
      setNotice({ failed: false, text: 'Copied.' })
    } catch {
      setNotice({ failed: true, text: "Couldn't copy the report. Save it instead." })
    }
  }

  async function save(): Promise<void> {
    setSaving(true)
    setNotice(null)
    try {
      const result = await window.api.saveSupportReport()
      if (result.outcome === 'saved') setNotice({ failed: false, text: 'Saved.' })
      else if (result.outcome === 'failed')
        setNotice({ failed: true, text: SAVE_FAILURES[result.code] })
    } catch {
      setNotice({ failed: true, text: SAVE_FAILURES.unexpected })
    } finally {
      setSaving(false)
    }
  }

  const failedToCreate = isError && !isFetching
  return (
    <>
      <DialogHeader>
        <DialogTitle>Support report</DialogTitle>
        <DialogDescription>
          Read it, then copy it into a GitHub issue or save it as a file. Megatron sends nothing.
        </DialogDescription>
      </DialogHeader>
      <div className="h-[min(24rem,calc(100vh-17rem))] min-w-0 overflow-hidden rounded-lg border border-border bg-muted">
        {report === undefined ? (
          <div
            role={failedToCreate ? 'alert' : 'status'}
            className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground"
          >
            {failedToCreate ? (
              <>
                Couldn&apos;t create the report.
                <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
                  Try again
                </Button>
              </>
            ) : (
              <>
                <Loader2 className="size-4 animate-spin" aria-hidden />
                Creating report…
              </>
            )}
          </div>
        ) : (
          <pre
            role="region"
            aria-label="Report preview"
            tabIndex={0}
            className="h-full overflow-y-auto p-3 font-mono text-xs break-words whitespace-pre-wrap outline-none select-text focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
          >
            {report}
          </pre>
        )}
      </div>
      <DialogFooter className="items-center">
        {/* Always there, so the buttons don't move and a screen reader hears each result. */}
        <p
          role="status"
          className={cn(
            'mr-auto min-w-0 text-xs',
            notice?.failed ? 'text-destructive' : 'text-muted-foreground'
          )}
        >
          {notice?.text}
        </p>
        <Button
          type="button"
          variant="outline"
          disabled={report === undefined || saving}
          onClick={() => void copy()}
        >
          Copy
        </Button>
        <Button type="button" disabled={report === undefined || saving} onClick={() => void save()}>
          Save…
        </Button>
      </DialogFooter>
    </>
  )
}

// The dialog's state lives here rather than in SettingsDialog, which stays mounted: closing Settings
// by its shortcut also closes the report for good.
export function SupportReportRow(): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <SettingRow
      title="Support report"
      description="App, scan, and update details for a bug report, without names or file contents."
    >
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        Create…
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-xl">
          <SupportReportBody />
        </DialogContent>
      </Dialog>
    </SettingRow>
  )
}
