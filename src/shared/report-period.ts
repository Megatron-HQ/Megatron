// The periods a usage report covers, in local calendar days. Date does the arithmetic, so a day with
// 23 or 25 hours and a leap day need no special case.

export type ReportPeriodKind = 'month' | 'year' | 'custom'

// Both dates are local, as YYYY-MM-DD, and both are included.
export interface ReportPeriod {
  kind: ReportPeriodKind
  from: string
  to: string
}

export interface PeriodBounds {
  start: Date
  end: Date // exclusive
  isRunning: boolean
}

const FIRST_YEAR = 1970
const MAX_YEARS = 10
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/
const PERIOD_KEYS = ['from', 'kind', 'to']

export function localDate(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function dateFrom(key: string): Date {
  const [year, month, day] = key.split('-').map(Number)
  return new Date(year, month - 1, day)
}

// Midnight of a day, or the first moment of one whose clocks go forward at midnight.
export function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days)
}

function monthPeriod(year: number, month: number): ReportPeriod {
  return {
    kind: 'month',
    from: localDate(new Date(year, month, 1)),
    to: localDate(new Date(year, month + 1, 0))
  }
}

export const thisMonth = (now: Date): ReportPeriod => monthPeriod(now.getFullYear(), now.getMonth())

export const lastMonth = (now: Date): ReportPeriod =>
  monthPeriod(now.getFullYear(), now.getMonth() - 1)

export function thisYear(now: Date): ReportPeriod {
  const year = now.getFullYear()
  return { kind: 'year', from: `${year}-01-01`, to: `${year}-12-31` }
}

const afterNow = (now: Date): Date => new Date(now.getTime() + 1)

const earlier = (first: Date, second: Date): Date => (first < second ? first : second)

export function periodBounds({ from, to }: ReportPeriod, now: Date): PeriodBounds {
  const start = dateFrom(from)
  const end = addDays(dateFrom(to), 1)
  const isRunning = end > now
  if (!isRunning) return { start, end, isRunning }
  return { start, end: start > now ? start : afterNow(now), isRunning }
}

function daysIn({ from, to }: ReportPeriod): number {
  const utc = (key: string): number => Date.parse(`${key}T00:00:00Z`)
  return (utc(to) - utc(from)) / 86_400_000 + 1
}

// The same moment one period earlier, on the clock rather than in elapsed hours.
function onePeriodEarlier(period: ReportPeriod, date: Date): Date {
  const shifted = new Date(date)
  if (period.kind === 'year') shifted.setFullYear(date.getFullYear() - 1)
  else if (period.kind === 'month') shifted.setMonth(date.getMonth() - 1)
  else shifted.setDate(date.getDate() - daysIn(period))
  return shifted
}

// The period of the same kind before this one. A running period is compared with as much of the one
// before as has passed of it, or the first days of every month would look like a collapse.
export function previousBounds(period: ReportPeriod, now: Date): PeriodBounds {
  const { start, isRunning } = periodBounds(period, now)
  const previousStart = addDays(onePeriodEarlier(period, start), 0)
  if (!isRunning || start > now) return { start: previousStart, end: start, isRunning: false }
  const reached = afterNow(onePeriodEarlier(period, now))
  return { start: previousStart, end: earlier(reached, lastMomentBefore(period, now)), isRunning }
}

// The 31st has no counterpart in a shorter month, and February 29 none in most years. Date would
// carry them into the next month.
function lastMomentBefore({ kind, from }: ReportPeriod, now: Date): Date {
  if (kind === 'year') return new Date(now.getFullYear() - 1, now.getMonth() + 1, 1)
  return dateFrom(from)
}

function isLocalDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return (
    Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value &&
    date.getUTCFullYear() >= FIRST_YEAR
  )
}

export function isReportPeriod(value: unknown): value is ReportPeriod {
  if (value === null || typeof value !== 'object') return false
  if (Object.keys(value).sort().join() !== PERIOD_KEYS.join()) return false
  const { kind, from, to } = value as Record<string, unknown>
  if (!isLocalDate(from) || !isLocalDate(to) || from > to) return false
  const [year, month] = from.split('-').map(Number)
  switch (kind) {
    case 'month':
      return from === monthPeriod(year, month - 1).from && to === monthPeriod(year, month - 1).to
    case 'year':
      return from === `${year}-01-01` && to === `${year}-12-31`
    case 'custom':
      return to < `${year + MAX_YEARS}${from.slice(4)}`
    default:
      return false
  }
}
