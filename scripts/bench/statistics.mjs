// A spread above this means something else was using the computer, so more runs are taken.
export const STEADY_SPREAD = 0.25
const EXTRA_RUNS_FACTOR = 2

export function median(values) {
  if (values.length === 0) throw new Error('No values to take a median of')
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function quantile(sorted, share) {
  const position = (sorted.length - 1) * share
  const below = Math.floor(position)
  const above = Math.min(below + 1, sorted.length - 1)
  return sorted[below] + (sorted[above] - sorted[below]) * (position - below)
}

// `spread` is the range of the middle half of the runs as a share of the median, so one interrupted
// run doesn't call for more. `min` and `max` still show it.
export function summarize(samples) {
  const middle = median(samples)
  const sorted = [...samples].sort((a, b) => a - b)
  return {
    median: middle,
    min: sorted[0],
    max: sorted.at(-1),
    spread: middle === 0 ? 0 : (quantile(sorted, 0.75) - quantile(sorted, 0.25)) / middle,
    runs: samples.length
  }
}

// Runs `once` at least `runs` times, and up to twice as often while the spread is large.
export async function repeat(once, runs) {
  const samples = []
  while (
    samples.length < runs ||
    (samples.length < runs * EXTRA_RUNS_FACTOR && summarize(samples).spread > STEADY_SPREAD)
  )
    samples.push(await once(samples.length))
  return samples
}
