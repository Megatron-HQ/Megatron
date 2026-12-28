import { chartSummary, type ChartPoint } from './chart-summary'

export function ChartSummary({
  points,
  unit,
  marks = 'bars'
}: {
  points: ChartPoint[]
  unit: 'day' | 'hour'
  marks?: 'bars' | 'squares'
}): React.JSX.Element {
  return (
    <p className="sr-only">
      {chartSummary(points, unit)} Arrow keys move between {marks}.
    </p>
  )
}
