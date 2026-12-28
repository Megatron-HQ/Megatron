import { useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { useRovingFocus } from '@/lib/use-roving-focus'
import { cn } from '@/lib/utils'
import type { SkillStatsWindowKey } from '../../../../shared/ipc'
import { ChartSummary } from './ChartSummary'
import { formatCount } from './chart-utils'

function parseLocalDate(value: string): Date {
  const [year, month, day] = value.split('-').map(Number)
  return new Date(year, month - 1, day)
}

interface TrendBucket {
  key: string
  count: number
  startAt?: string
  endAt?: string
}

function shortLabel(bucket: TrendBucket, window: SkillStatsWindowKey): string {
  if (window === '24h') {
    return new Date(bucket.key).toLocaleTimeString(undefined, { hour: 'numeric' })
  }
  return parseLocalDate(bucket.key).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric'
  })
}

function detailLabel(bucket: TrendBucket, window: SkillStatsWindowKey): string {
  const date = window === '24h' ? new Date(bucket.key) : parseLocalDate(bucket.key)
  const options: Intl.DateTimeFormatOptions =
    window === '24h'
      ? { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric' }
      : { weekday: 'short', month: 'short', day: 'numeric' }
  return window === '24h'
    ? date.toLocaleString(undefined, options)
    : date.toLocaleDateString(undefined, options)
}

export function InvocationTrend({
  data,
  window,
  nounSingular = 'skill invocation',
  onSelectBucket
}: {
  data: TrendBucket[]
  window: SkillStatsWindowKey
  nounSingular?: string
  onSelectBucket?: (bucket: TrendBucket, label: string, trigger: HTMLButtonElement) => void
}): React.JSX.Element {
  const reduceMotion = useReducedMotion() === true
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null)
  const max = Math.max(1, ...data.map((bucket) => bucket.count))
  const dense = data.length > 24
  const { containerProps, itemProps } = useRovingFocus({
    count: data.length,
    initialIndex: data.length - 1
  })
  const countLabel = (count: number): string =>
    `${formatCount(count)} ${nounSingular}${count === 1 ? '' : 's'}`

  return (
    <div className="relative">
      <ChartSummary
        points={data.map((bucket) => ({
          label: detailLabel(bucket, window),
          value: bucket.count,
          text: countLabel(bucket.count)
        }))}
        unit={window === '24h' ? 'hour' : 'day'}
      />
      <div
        {...containerProps}
        className={cn(
          'flex h-[72px] items-end border-b border-border',
          dense ? 'gap-[3px]' : 'gap-1'
        )}
        onMouseLeave={() => setHoveredIndex(null)}
      >
        {data.map((bucket, index) => {
          const height = bucket.count === 0 ? 0 : Math.max(5, (bucket.count / max) * 100)
          const current = index === data.length - 1
          return (
            <button
              type="button"
              key={bucket.key}
              {...itemProps(index)}
              aria-label={`${detailLabel(bucket, window)}: ${countLabel(bucket.count)}`}
              aria-disabled={!onSelectBucket || bucket.count === 0}
              aria-haspopup={onSelectBucket && bucket.count > 0 ? 'dialog' : undefined}
              className={cn(
                'relative flex h-full flex-1 items-end outline-none focus-visible:ring-1 focus-visible:ring-ring',
                onSelectBucket && bucket.count > 0 && 'cursor-pointer'
              )}
              onClick={(event) => {
                if (bucket.count > 0)
                  onSelectBucket?.(bucket, detailLabel(bucket, window), event.currentTarget)
              }}
              onMouseEnter={() => setHoveredIndex(index)}
              onFocus={() => setHoveredIndex(index)}
              onBlur={() => setHoveredIndex(null)}
            >
              <motion.span
                aria-hidden
                className={cn(
                  'block w-full rounded-[1px]',
                  current ? 'border border-usage-bar' : 'bg-usage-bar',
                  hoveredIndex !== null && hoveredIndex !== index && 'opacity-40'
                )}
                style={{ height: `${height}%`, transformOrigin: 'bottom' }}
                initial={reduceMotion ? false : { scaleY: 0 }}
                animate={{ scaleY: 1 }}
                transition={
                  reduceMotion
                    ? { duration: 0 }
                    : { duration: 0.32, ease: 'easeOut', delay: Math.min(index * 0.012, 0.3) }
                }
              />
            </button>
          )
        })}
      </div>

      <div className="mt-1 min-h-4 text-[11px] font-mono text-muted-foreground">
        {hoveredIndex !== null && data[hoveredIndex] ? (
          <span>
            {detailLabel(data[hoveredIndex], window)} · {countLabel(data[hoveredIndex].count)}
          </span>
        ) : (
          <div className="flex">
            {data.map((bucket, index) => {
              const interval = window === '24h' ? 6 : window === '7d' ? 1 : 10
              const show = index === 0 || index === data.length - 1 || index % interval === 0
              return (
                <span key={bucket.key} className="flex-1 text-center">
                  {show ? shortLabel(bucket, window) : ''}
                </span>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
