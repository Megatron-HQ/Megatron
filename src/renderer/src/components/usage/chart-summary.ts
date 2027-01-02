export interface ChartPoint {
  label: string
  value: number
  text: string // the value as the chart words it
}

// What a sighted reader takes from a bar chart at a glance, for someone who can't see it.
export function chartSummary(points: ChartPoint[], unit: 'month' | 'day' | 'hour'): string {
  const active = points.filter((point) => point.value > 0)
  if (active.length === 0) return 'No activity.'
  const highest = active.reduce((top, point) => (point.value > top.value ? point : top))
  const units = `${unit}${points.length === 1 ? '' : 's'}`
  return `Highest: ${highest.label}, ${highest.text}. ${active.length} of ${points.length} ${units} ${active.length === 1 ? 'has' : 'have'} activity.`
}
