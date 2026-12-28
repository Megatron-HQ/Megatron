import { useRef, useState } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

// Moving focus to a mark can scroll it into view, and Radix closes a tooltip when its trigger
// scrolls. The scroll event comes a moment after the focus that opened the tooltip, so the arrow
// keys would sometimes land on a mark with no tooltip. A frame's scroll events run before its
// animation callbacks, so the next callback is when the focus's own scroll is over.
//
// That scroll can also bring another mark under a resting pointer, which Windows then reports as a
// move of no distance. Only a pointer that really moved may open a tooltip over the focused one.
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
        onPointerMove={(event) => {
          if (event.movementX === 0 && event.movementY === 0) event.preventDefault()
        }}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{content}</TooltipContent>
    </Tooltip>
  )
}
