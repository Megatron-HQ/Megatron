import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  isReportPeriod,
  lastMonth,
  periodBounds,
  previousBounds,
  thisMonth,
  thisYear,
  type ReportPeriod
} from './report-period'

let previousTimezone: string | undefined
beforeAll(() => {
  previousTimezone = process.env.TZ
  process.env.TZ = 'America/Chicago'
})
afterAll(() => {
  if (previousTimezone === undefined) delete process.env.TZ
  else process.env.TZ = previousTimezone
})

const custom = (from: string, to: string): ReportPeriod => ({ kind: 'custom', from, to })
const month = (from: string, to: string): ReportPeriod => ({ kind: 'month', from, to })
const LATER = new Date(2030, 0, 1)

describe('a preset', () => {
  it('covers whole calendar months and years', () => {
    const now = new Date(2027, 0, 2, 10)
    expect(thisMonth(now)).toEqual(month('2027-01-01', '2027-01-31'))
    expect(lastMonth(now)).toEqual(month('2026-12-01', '2026-12-31'))
    expect(thisYear(now)).toEqual({ kind: 'year', from: '2027-01-01', to: '2027-12-31' })
  })

  it('knows a leap February', () => {
    expect(thisMonth(new Date(2028, 1, 10))).toEqual(month('2028-02-01', '2028-02-29'))
    expect(lastMonth(new Date(2027, 2, 31))).toEqual(month('2027-02-01', '2027-02-28'))
  })
})

describe('the limits of a period', () => {
  it('are local midnights, whatever the length of its days', () => {
    const hours = (day: string): number => {
      const { start, end } = periodBounds(custom(day, day), LATER)
      return (end.getTime() - start.getTime()) / 3_600_000
    }
    expect(hours('2027-03-13')).toBe(24)
    expect(hours('2027-03-14')).toBe(23)
    expect(hours('2027-11-07')).toBe(25)
  })

  it('stop just after now while it is running', () => {
    const now = new Date(2027, 0, 2, 10, 30)
    expect(periodBounds(thisMonth(now), now)).toEqual({
      start: new Date(2027, 0, 1),
      end: new Date(now.getTime() + 1),
      isRunning: true
    })
    expect(periodBounds(lastMonth(now), now)).toMatchObject({ isRunning: false })
  })

  it('hold no time at all in the future', () => {
    const { start, end } = periodBounds(custom('2027-05-01', '2027-05-02'), new Date(2027, 0, 2))
    expect(end).toEqual(start)
  })
})

describe('the period before', () => {
  const before = (period: ReportPeriod, now = LATER): Date[] => {
    const { start, end } = previousBounds(period, now)
    return [start, end]
  }

  it('is the whole month or year before a finished one', () => {
    expect(before(month('2027-03-01', '2027-03-31'))).toEqual([
      new Date(2027, 1, 1),
      new Date(2027, 2, 1)
    ])
    expect(before({ kind: 'year', from: '2027-01-01', to: '2027-12-31' })).toEqual([
      new Date(2026, 0, 1),
      new Date(2027, 0, 1)
    ])
  })

  it('is as many days before a finished custom range', () => {
    expect(before(custom('2027-03-10', '2027-03-16'))).toEqual([
      new Date(2027, 2, 3),
      new Date(2027, 2, 10)
    ])
  })

  it('starts at midnight, also before a day that has none', () => {
    process.env.TZ = 'America/Santiago'
    try {
      const clocksChange = custom('2026-09-06', '2026-09-07')
      expect(periodBounds(clocksChange, LATER).start.getHours()).toBe(1)
      expect(before(clocksChange)[0]).toEqual(new Date(2026, 8, 4))
    } finally {
      process.env.TZ = 'America/Chicago'
    }
  })

  it('goes only as far as a running one has come', () => {
    const now = new Date(2027, 0, 2, 10, 30)
    expect(before(thisMonth(now), now)).toEqual([
      new Date(2026, 11, 1),
      new Date(new Date(2026, 11, 2, 10, 30).getTime() + 1)
    ])
    expect(before(custom('2026-12-31', '2027-01-04'), now)).toEqual([
      new Date(2026, 11, 26),
      new Date(new Date(2026, 11, 28, 10, 30).getTime() + 1)
    ])
  })

  it('ends with a shorter month or year, never in the running one', () => {
    const march = new Date(2027, 2, 31, 9)
    expect(before(thisMonth(march), march)[1]).toEqual(new Date(2027, 2, 1))
    const leapDay = new Date(2028, 1, 29, 9)
    expect(before(thisYear(leapDay), leapDay)[1]).toEqual(new Date(2027, 2, 1))
  })
})

describe('a period from outside', () => {
  it.each([
    custom('2026-02-28', '2026-02-28'),
    custom('2017-01-02', '2027-01-01'),
    month('2028-02-01', '2028-02-29'),
    { kind: 'year', from: '2026-01-01', to: '2026-12-31' }
  ])('is taken when it is a real one: %o', (period) => {
    expect(isReportPeriod(period)).toBe(true)
  })

  it.each([
    null,
    'month',
    custom('2026-02-30', '2026-03-01'),
    custom('2026-3-1', '2026-03-02'),
    custom('2026-03-02', '2026-03-01'),
    custom('1969-12-31', '1970-01-02'),
    custom('2010-01-01', '2027-01-01'),
    month('2026-02-01', '2026-02-27'),
    month('2026-02-01', '2026-03-31'),
    { kind: 'year', from: '2026-01-01', to: '2027-12-31' },
    { kind: 'week', from: '2026-01-01', to: '2026-01-07' },
    { ...custom('2026-01-01', '2026-01-02'), path: 'x' }
  ])('is refused otherwise: %o', (period) => {
    expect(isReportPeriod(period)).toBe(false)
  })
})
