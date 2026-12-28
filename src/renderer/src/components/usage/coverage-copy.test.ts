import { describe, expect, it } from 'vitest'
import { costCoverage, missingTokenTotals, promptCount } from './coverage-copy'

describe('missingTokenTotals', () => {
  it('agrees with one session and with several', () => {
    expect(missingTokenTotals(1)).toBe('1 archived session has no usable token totals.')
    expect(missingTokenTotals(1200)).toBe(
      `${(1200).toLocaleString()} archived sessions have no usable token totals.`
    )
  })
})

describe('costCoverage', () => {
  it('agrees with each count on its own', () => {
    expect(costCoverage(1, 1)).toBe(
      '1 session predates cost tracking and 1 has no usable cost data.'
    )
    expect(costCoverage(2, 1)).toBe(
      '2 sessions predate cost tracking and 1 has no usable cost data.'
    )
    expect(costCoverage(1, 3)).toBe(
      '1 session predates cost tracking and 3 have no usable cost data.'
    )
  })

  it('treats zero as plural', () => {
    expect(costCoverage(0, 2)).toBe(
      '0 sessions predate cost tracking and 2 have no usable cost data.'
    )
  })
})

describe('promptCount', () => {
  it('agrees with the count', () => {
    expect(promptCount(1)).toBe('1 prompt')
    expect(promptCount(0)).toBe('0 prompts')
    expect(promptCount(1234)).toBe(`${(1234).toLocaleString()} prompts`)
  })
})
