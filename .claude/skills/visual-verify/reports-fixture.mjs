// Invented usage reports, always for November 2026 so a screenshot stays the same on any day.
const WINDOWS = process.platform === 'win32'
const SEPARATOR = WINDOWS ? '\\' : '/'
const HOME = WINDOWS ? 'C:\\Fixture' : '/Users/fixture'
const at = (...parts) => [HOME, ...parts].join(SEPARATOR)
const DAYS = 30
const UNRECORDED_DAYS = 9
const HIDDEN_GROUPS = 100

const KEYS = {
  project: [
    at('team-app'),
    at('work', 'website'),
    at('a-project-with-a-rather-long-folder-name-that-has-to-be-cut'),
    'claude-app-chats',
    at('notes'),
    at('mobile'),
    at('search'),
    at('infrastructure'),
    at('prototype'),
    at('docs'),
    at('scripts'),
    ''
  ],
  model: ['claude-opus-5', 'claude-sonnet-5', 'claude-haiku-4-5'],
  effort: ['xhigh', 'high', 'medium', 'not_recorded']
}

const tokens = (total) => ({
  input: 0,
  output: total,
  cacheRead: 0,
  cacheWrite: 0,
  total
})
const cost = (usd, isFloor = false) => ({
  usd,
  hasUnknownModelCost: false,
  hasEstimatedCost: false,
  hasPartialCost: isFloor
})
const coverage = (state) => ({ prompts: state, tokens: state, cost: state, responses: state })
const day = (month, date) => new Date(2026, month, date).toISOString()

function bucket(index, isPartial) {
  const isRecorded = !isPartial || index >= UNRECORDED_DAYS
  const prompts = (index * 7) % 11 === 0 ? 0 : 12 + ((index * 17) % 41)
  return {
    key: `2026-11-${String(index + 1).padStart(2, '0')}`,
    startAt: day(10, index + 1),
    endAt: day(10, index + 2),
    isRunning: false,
    coverage: coverage(isRecorded ? 'available' : 'unavailable'),
    prompts: isRecorded ? prompts : null,
    tokens: isRecorded ? tokens(prompts * 61_300) : null,
    cost: isRecorded ? cost(prompts * 0.42) : null
  }
}

function group(key, index, groupBy) {
  const size = Math.round(400 / (index + 1))
  const isEffort = groupBy === 'effort'
  return {
    key,
    prompts: groupBy === 'project' ? size : null,
    tokens: isEffort ? null : tokens(size * 58_000),
    cost: isEffort ? null : cost(size * 0.4, index === 1),
    responses: isEffort ? { count: size * 9, outputTokens: size * 4_200 } : null
  }
}

export function reportsFixture({ groupBy }, mode) {
  const isPartial = mode === 'reports-partial'
  const trend = Array.from({ length: DAYS }, (_, index) => bucket(index, isPartial))
  const prompts = trend.reduce((sum, { prompts: count }) => sum + (count ?? 0), 0)
  const total = tokens(trend.reduce((sum, { tokens: count }) => sum + (count?.total ?? 0), 0))
  const state = coverage(isPartial ? 'partial' : 'available')
  return {
    startAt: day(10, 1),
    endAt: day(11, 1),
    isRunning: false,
    prompts,
    tokens: total,
    cost: cost(prompts * 0.42, isPartial),
    responses: null,
    coverage: state,
    sessionsWithoutCost: isPartial ? 3 : 0,
    groups: KEYS[groupBy].map((key, index) => group(key, index, groupBy)),
    others:
      groupBy === 'project'
        ? { ...group('', 9, groupBy), key: undefined, count: HIDDEN_GROUPS }
        : null,
    bucketSize: 'day',
    trend,
    previous: {
      startAt: day(9, 1),
      endAt: day(10, 1),
      prompts: isPartial ? null : Math.round(prompts * 0.8),
      tokens: isPartial ? null : tokens(Math.round(total.total * 1.3)),
      cost: isPartial ? null : cost(prompts * 0.42),
      responses: null,
      coverage: isPartial ? coverage('unavailable') : state,
      sessionsWithoutCost: isPartial ? 1 : 0
    },
    costSince: day(7, 20),
    undated: isPartial ? { tokens: 48_200, costUsd: 0.37 } : null
  }
}
