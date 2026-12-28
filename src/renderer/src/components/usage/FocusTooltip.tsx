import { useRef, useState } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

// Moving focus to a mark can scroll it into view, and Radix closes a tooltip when its trigger
// scrolls. The scroll event comes a moment after the focus that opened the tooltip, so the arrow
// keys would sometimes land on a mark with no tooltip. A frame's scroll events run before its
// animation callbacks, so the next callback is when the focus's own scroll is over.
export function FocusTooltip({
  content,
  children
}: {
  content: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const settlingFrame = useRef<number | null>(null)

  const stopSettling = (): void => {
    if (settlingFrame.current !== null) cancelAnimationFrame(settlingFrame.current)
    settlingFrame.current = null
  }

  return (
    <Tooltip
      open={open}
      onOpenChange={(next) => {
        if (next || settlingFrame.current === null) setOpen(next)
      }}
    >
      <TooltipTrigger
        asChild
        onFocus={() => {
          stopSettling()
          settlingFrame.current = requestAnimationFrame(() => {
            settlingFrame.current = null
          })
        }}
        onBlur={stopSettling}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{content}</TooltipContent>
    </Tooltip>
  )
}
