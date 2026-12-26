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
import type { QuitState } from '../../../shared/ipc'

// Main holds the quit while a `claude` change runs and decides the phase (src/main/quit-guard.ts).
export function QuitDialog({ state }: { state: QuitState | null }): React.JSX.Element {
  return (
    <Dialog open={state !== null} onOpenChange={() => void window.api.keepWaitingToQuit()}>
      {state && (
        <DialogContent className="sm:max-w-md" showCloseButton={false}>
          <DialogHeader role="status">
            {state.phase === 'asking' ? (
              <>
                <DialogTitle>A change is still running</DialogTitle>
                <DialogDescription>Quitting now could leave it half-done.</DialogDescription>
              </>
            ) : (
              <>
                <DialogTitle className="flex items-center justify-center gap-2 sm:justify-start">
                  <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
                  Finishing {state.action}…
                </DialogTitle>
                <DialogDescription>
                  Megatron closes by itself when it&apos;s done.
                </DialogDescription>
              </>
            )}
          </DialogHeader>
          {state.phase !== 'waiting' && (
            <DialogFooter>
              <Button
                type="button"
                variant="destructive"
                onClick={() => void window.api.quitAnyway()}
              >
                Quit anyway
              </Button>
              {state.phase === 'asking' && (
                <Button type="button" autoFocus onClick={() => void window.api.keepWaitingToQuit()}>
                  Keep waiting
                </Button>
              )}
            </DialogFooter>
          )}
        </DialogContent>
      )}
    </Dialog>
  )
}
