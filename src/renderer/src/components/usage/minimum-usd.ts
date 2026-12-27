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

// The hero numeral after "At least": rounding up would make that false, and so would `<$1`.
export function formatMinimumUsd(amount: number): string {
  if (amount < 1) return `$${(Math.floor(amount * 100 + ROUNDING_EPSILON) / 100).toFixed(2)}`
  return `$${Math.floor(amount + ROUNDING_EPSILON).toLocaleString()}`
}
