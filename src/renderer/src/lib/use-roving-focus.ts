import { useRef, useState, type FocusEvent, type HTMLAttributes, type KeyboardEvent } from 'react'
import { nextGridIndex } from './roving-index'

const INDEX_ATTRIBUTE = 'data-roving-index'

function indexOf(target: EventTarget): number | null {
  const value = (target as HTMLElement).getAttribute(INDEX_ATTRIBUTE)
  return value === null ? null : Number(value)
}

// Makes a chart one tab stop whose marks the arrow keys walk, so a month of bars or a week of hours
// isn't a wall of Tab presses. The marks keep their own handlers: these sit on the container.
export function useRovingFocus({
  count,
  columns = count,
  initialIndex
}: {
  count: number
  columns?: number
  initialIndex: number
}): {
  containerProps: Pick<HTMLAttributes<HTMLElement>, 'onFocus' | 'onKeyDown'> & {
    ref: React.RefObject<HTMLDivElement | null>
  }
  itemProps: (index: number) => { tabIndex: number; [INDEX_ATTRIBUTE]: number }
} {
  const ref = useRef<HTMLDivElement>(null)
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null)
  const tabIndex = focusedIndex !== null && focusedIndex < count ? focusedIndex : initialIndex

  return {
    containerProps: {
      ref,
      onFocus: (event: FocusEvent) => {
        const index = indexOf(event.target)
        if (index !== null) setFocusedIndex(index)
      },
      onKeyDown: (event: KeyboardEvent) => {
        const index = indexOf(event.target)
        if (index === null) return
        const next = nextGridIndex(event.key, index, count, columns)
        if (next === null) return
        event.preventDefault()
        ref.current?.querySelector<HTMLElement>(`[${INDEX_ATTRIBUTE}="${next}"]`)?.focus()
      }
    },
    itemProps: (index) => ({ tabIndex: index === tabIndex ? 0 : -1, [INDEX_ATTRIBUTE]: index })
  }
}
