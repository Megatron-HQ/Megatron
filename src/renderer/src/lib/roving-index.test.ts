import { describe, expect, it } from 'vitest'
import { nextGridIndex, nextRadioIndex } from './roving-index'

describe('nextRadioIndex', () => {
  it('moves with either arrow axis', () => {
    expect(nextRadioIndex('ArrowRight', 0, 3)).toBe(1)
    expect(nextRadioIndex('ArrowDown', 0, 3)).toBe(1)
    expect(nextRadioIndex('ArrowLeft', 2, 3)).toBe(1)
    expect(nextRadioIndex('ArrowUp', 2, 3)).toBe(1)
  })

  it('wraps at both ends', () => {
    expect(nextRadioIndex('ArrowRight', 2, 3)).toBe(0)
    expect(nextRadioIndex('ArrowLeft', 0, 3)).toBe(2)
  })

  it('jumps to the ends', () => {
    expect(nextRadioIndex('Home', 2, 3)).toBe(0)
    expect(nextRadioIndex('End', 0, 3)).toBe(2)
  })

  it('leaves every other key alone', () => {
    expect(nextRadioIndex('Tab', 1, 3)).toBeNull()
    expect(nextRadioIndex('a', 1, 3)).toBeNull()
  })

  it('has nowhere to go in an empty group', () => {
    expect(nextRadioIndex('ArrowRight', 0, 0)).toBeNull()
  })
})

describe('nextGridIndex', () => {
  const HOURS = 24
  const CELLS = 7 * HOURS

  it('moves one cell along a row and one row up or down', () => {
    expect(nextGridIndex('ArrowRight', 30, CELLS, HOURS)).toBe(31)
    expect(nextGridIndex('ArrowLeft', 30, CELLS, HOURS)).toBe(29)
    expect(nextGridIndex('ArrowDown', 30, CELLS, HOURS)).toBe(54)
    expect(nextGridIndex('ArrowUp', 30, CELLS, HOURS)).toBe(6)
  })

  it('stays put at every edge instead of wrapping', () => {
    expect(nextGridIndex('ArrowLeft', 24, CELLS, HOURS)).toBe(24)
    expect(nextGridIndex('ArrowRight', 23, CELLS, HOURS)).toBe(23)
    expect(nextGridIndex('ArrowUp', 5, CELLS, HOURS)).toBe(5)
    expect(nextGridIndex('ArrowDown', 150, CELLS, HOURS)).toBe(150)
  })

  it('jumps to the ends of the row', () => {
    expect(nextGridIndex('Home', 30, CELLS, HOURS)).toBe(24)
    expect(nextGridIndex('End', 30, CELLS, HOURS)).toBe(47)
  })

  it('stops at the last cell of a row that is not full', () => {
    expect(nextGridIndex('End', 5, 7, 5)).toBe(6)
    expect(nextGridIndex('ArrowRight', 6, 7, 5)).toBe(6)
  })

  it('leaves up and down to the page in a single row', () => {
    expect(nextGridIndex('ArrowUp', 3, 30, 30)).toBeNull()
    expect(nextGridIndex('ArrowDown', 3, 30, 30)).toBeNull()
  })

  it('leaves every other key alone', () => {
    expect(nextGridIndex('Tab', 3, 30, 30)).toBeNull()
    expect(nextGridIndex('Enter', 3, 30, 30)).toBeNull()
  })
})
