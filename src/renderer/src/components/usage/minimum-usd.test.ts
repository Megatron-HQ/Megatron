import { describe, expect, it } from 'vitest'
import { atLeastUsd, formatMinimumUsd, isMinimumCost } from './minimum-usd'

describe('isMinimumCost', () => {
  it.each([
    ['cost is missing', true, false, true],
    ['cost is missing but an estimate may be too high', true, true, false],
    ['nothing is missing', false, false, false]
  ])('when %s', (_when, hasPartialCost, hasEstimatedCost, expected) => {
    expect(isMinimumCost({ hasPartialCost, hasEstimatedCost })).toBe(expected)
  })
})

describe('atLeastUsd', () => {
  it.each([
    [1.996, 'at least $1.99'],
    [2.9999999999, 'at least $3.00'],
    [0.29, 'at least $0.29']
  ])('never says more than %d', (amount, label) => {
    expect(atLeastUsd(amount)).toBe(label)
  })
})

describe('formatMinimumUsd', () => {
  it.each([
    [1.65, '$1'],
    [1332.81, `$${(1332).toLocaleString()}`],
    [0.29, '$0.29'],
    [0.999, '$0.99'],
    [2.9999999999, '$3']
  ])('never says more than %d', (amount, label) => {
    expect(formatMinimumUsd(amount)).toBe(label)
  })
})
