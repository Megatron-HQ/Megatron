import { useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { useRovingFocus } from '@/lib/use-roving-focus'
import { cn } from '@/lib/utils'
import type { UsageReport } from '../../../../shared/usage-report'
import {
  bucketLabel,
  bucketText,
  metricValue,
  trendSummary,
  type ReportMetric
} from '@/lib/reports-view'

const PLOT_HEIGHT = 96
const LABEL_COUNT = 4
// Up to this many bars, a date fits under its own bar even at the chart's edges.
const WIDE_BAR_COUNT = 12

// One bar for each day or month. Time that wasn't recorded has a hatched floor, so it can't be read
// as a day without use; time still to come has nothing.
export function ReportTrend({
  report,
  metric
}: {
  report: UsageReport
  metric: ReportMetric
}): React.JSX.Element {
  const reduceMotion = useReducedMotion() === true
  const [active, setActive] = useState<number | null>(null)
  const bars = report.trend.map((bucket) => ({
    ...bucket,
    label: bucketLabel(bucket.startAt, report.bucketSize),
    value: metricValue(bucket, metric),
    text: bucketText(bucket, metric),
    isFuture: bucket.coverage[metric] === 'future'
  }))
  const past = bars.filter((bar) => !bar.isFuture)
  const max = Math.max(...past.map((bar) => bar.value ?? 0), 0) || 1
  const { containerProps, itemProps } = useRovingFocus({
    count: bars.length,
    initialIndex: Math.max(0, past.length - 1)
  })
  const labelEvery = Math.max(1, Math.ceil(bars.length / LABEL_COUNT))

  return (
    <div className="relative">
      <p className="sr-only">{trendSummary(report, metric)} Arrow keys move between bars.</p>
      <div
        {...containerProps}
        className="flex items-end gap-px border-b border-border sm:gap-[3px]"
        style={{ height: PLOT_HEIGHT }}
        onMouseLeave={() => setActive(null)}
      >
        {bars.map((bar, index) => (
          <div
            key={bar.key}
            {...itemProps(index)}
            role="img"
            aria-label={`${bar.label}: ${bar.text}`}
            onFocus={() => setActive(index)}
            onBlur={() => setActive(null)}
            onMouseEnter={() => setActive(index)}
            className="flex h-full min-w-0 flex-1 items-end outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            {bar.value === null ? (
              !bar.isFuture && (
                <span aria-hidden className="usage-fill-unrecorded mx-auto h-1.5 w-full max-w-10" />
              )
            ) : (
              <motion.span
                aria-hidden
                className={cn(
                  'mx-auto w-full max-w-10 rounded-[1px] transition-opacity',
                  bar.isRunning ? 'border border-usage-bar' : 'bg-usage-bar',
                  active !== null && active !== index && 'opacity-50'
                )}
                style={{ transformOrigin: 'bottom' }}
                initial={reduceMotion ? false : { scaleY: 0 }}
                animate={{
                  scaleY: 1,
                  height: `${bar.value === 0 ? 0 : Math.max(3, (bar.value / max) * 100)}%`
                }}
                transition={{ duration: reduceMotion ? 0 : 0.32, ease: 'easeOut' }}
              />
            )}
          </div>
        ))}
      </div>
      <div aria-hidden className="mt-1 flex h-4 font-mono text-[11px] text-muted-foreground">
        {active !== null && bars[active] ? (
          <span>
            {bars[active].label} · {bars[active].text}
          </span>
        ) : (
          // A cell for every bar, so each date stays under its own.
          bars.map((bar, index) => (
            <span
              key={bar.key}
              className={cn(
                'flex min-w-0 flex-1 justify-center whitespace-nowrap',
                bars.length > WIDE_BAR_COUNT && index === 0 && 'justify-start',
                bars.length > WIDE_BAR_COUNT && index >= bars.length * 0.9 && 'justify-end'
              )}
            >
              {index % labelEvery === 0 && bar.label}
            </span>
          ))
        )}
      </div>
    </div>
  )
}
