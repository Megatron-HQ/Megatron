const RADIO_STEP: Record<string, number> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1
}

// Which radio a key moves to, or null when the key isn't the group's to handle.
export function nextRadioIndex(key: string, index: number, count: number): number | null {
  if (count === 0) return null
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  const step = RADIO_STEP[key]
  return step === undefined ? null : (index + step + count) % count
}

// Where a key moves in a grid read left to right, top to bottom; an edge keeps the index. Null
// when the key isn't the grid's: with a single row, up and down still scroll the page.
export function nextGridIndex(
  key: string,
  index: number,
  count: number,
  columns: number
): number | null {
  const rowStart = index - (index % columns)
  const rowEnd = Math.min(rowStart + columns, count) - 1
  switch (key) {
    case 'ArrowLeft':
      return Math.max(index - 1, rowStart)
    case 'ArrowRight':
      return Math.min(index + 1, rowEnd)
    case 'Home':
      return rowStart
    case 'End':
      return rowEnd
    case 'ArrowUp':
    case 'ArrowDown': {
      if (count <= columns) return null
      const next = index + (key === 'ArrowUp' ? -columns : columns)
      return next < 0 || next >= count ? index : next
    }
    default:
      return null
  }
}
