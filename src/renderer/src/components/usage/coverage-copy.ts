const formatCount = (count: number): string => count.toLocaleString()

export function promptCount(count: number): string {
  return `${formatCount(count)} ${count === 1 ? 'prompt' : 'prompts'}`
}

export function missingTokenTotals(sessions: number): string {
  return `${formatCount(sessions)} archived ${sessions === 1 ? 'session has' : 'sessions have'} no usable token totals.`
}

export function costCoverage(preTracking: number, unusable: number): string {
  const predate = preTracking === 1 ? 'session predates' : 'sessions predate'
  const have = unusable === 1 ? 'has' : 'have'
  return `${formatCount(preTracking)} ${predate} cost tracking and ${formatCount(unusable)} ${have} no usable cost data.`
}
