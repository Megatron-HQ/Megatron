export const MISSING_COST_NOTE =
  'Some sessions have cost that was never recorded. These figures leave it out.'

// An estimate can be too high, so a figure that holds one is no floor even when cost is missing.
export function isMinimumCost({
  hasPartialCost,
  hasEstimatedCost
}: {
  hasPartialCost: boolean
  hasEstimatedCost: boolean
}): boolean {
  return hasPartialCost && !hasEstimatedCost
}

// Sums of recorded cost can end a hair below the amount they add up to.
const ROUNDING_EPSILON = 0.000001

const floorToCents = (amount: number): string =>
  `$${(Math.floor(amount * 100 + ROUNDING_EPSILON) / 100).toFixed(2)}`

// Rounding up after "at least" would make it false.
export const atLeastUsd = (amount: number): string => `at least ${floorToCents(amount)}`

// The hero numeral after "At least", where `<$1` would be false too.
export function formatMinimumUsd(amount: number): string {
  if (amount < 1) return floorToCents(amount)
  return `$${Math.floor(amount + ROUNDING_EPSILON).toLocaleString()}`
}
