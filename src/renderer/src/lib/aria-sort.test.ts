import { describe, expect, it } from 'vitest'
import { ariaSort } from './aria-sort'

describe('ariaSort', () => {
  it('names the direction a column is sorted in', () => {
    expect(ariaSort('asc')).toBe('ascending')
    expect(ariaSort('desc')).toBe('descending')
  })

  it('says a sortable column is not the one sorted', () => {
    expect(ariaSort(false)).toBe('none')
  })
})
