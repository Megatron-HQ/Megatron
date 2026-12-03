import type { WhatsNewAnchorId } from '../../../../shared/whats-new'
import { useWhatsNewDot } from '@/lib/whats-new'
import { cn } from '@/lib/utils'

// Sits inline after a new control's label until the user first interacts with that control. It
// takes normal layout space only while shown, and never restyles the control it marks. An
// icon-only control has no label to follow, so it pins the dot to its corner via `className`.
export function WhatsNewDot({
  anchor,
  className
}: {
  anchor: WhatsNewAnchorId
  className?: string
}): React.JSX.Element | null {
  if (!useWhatsNewDot(anchor)) return null
  return (
    <>
      <span
        aria-hidden
        data-whats-new-dot={anchor}
        className={cn('ml-1.5 inline-block size-1.5 rounded-full bg-ring align-middle', className)}
      />
      <span className="sr-only"> (new)</span>
    </>
  )
}
