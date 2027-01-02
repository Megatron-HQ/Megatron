// Glob patterns as claudeMdExcludes uses them: against a full path, case-sensitive on every system
// (docs/instructions.md, Leaving files out). A repository can supply the pattern, so the work is
// bounded instead of left to a regular expression. What it can't judge it says so about.

const MAX_PATTERN_CHARS = 4_096
const MAX_EXPANSIONS = 1_000
// Pattern characters after expansion times path characters.
const MAX_STEPS = 5_000_000

// What all the patterns and files of one report may use up together, in the same unit.
export interface MatchBudget {
  steps: number
}

export const createMatchBudget = (): MatchBudget => ({ steps: 50_000_000 })

type Token =
  | { kind: 'text'; character: string }
  | { kind: 'any' }
  | { kind: 'star' }
  | { kind: 'folders' } // `**/`: nothing, or whole folders
  | { kind: 'everything' }
  | { kind: 'set'; isNegated: boolean; ranges: [string, string][] }

// `@(a|b)`, `{1..3}` and `[[:digit:]]`, which Claude Code's matcher knows and this one doesn't.
const UNSUPPORTED = /\(|\{[^{}]*\.\.[^{}]*\}|\[:/

// Null past the limit.
function expandBraces(pattern: string): string[] | null {
  const pending = [pattern]
  const expanded: string[] = []
  while (pending.length > 0) {
    if (pending.length + expanded.length > MAX_EXPANSIONS) return null
    const next = pending.pop()!
    const group = [...next.matchAll(/\{([^{}]*)\}/g)].find(([, options]) => options.includes(','))
    if (group === undefined) expanded.push(next)
    else {
      const options = group[1].split(',')
      if (options.length > MAX_EXPANSIONS) return null
      for (const option of options)
        pending.push(
          next.slice(0, group.index) + option + next.slice(group.index + group[0].length)
        )
    }
  }
  return expanded
}

function readSet(pattern: string, start: number): { token: Token; end: number } | null {
  const isNegated = pattern[start + 1] === '!' || pattern[start + 1] === '^'
  const first = start + (isNegated ? 2 : 1)
  const end = pattern.indexOf(']', first + 1)
  if (end === -1) return null
  const ranges: [string, string][] = []
  for (let index = first; index < end; index++) {
    const isRange = pattern[index + 1] === '-' && index + 2 < end
    ranges.push([pattern[index], isRange ? pattern[index + 2] : pattern[index]])
    if (isRange) index += 2
  }
  return { token: { kind: 'set', isNegated, ranges }, end }
}

// Null for a bracket that never closes, which matches nothing.
function tokenize(pattern: string, areBracketsText = false): Token[] | null {
  const tokens: Token[] = []
  for (let index = 0; index < pattern.length; index++) {
    const character = pattern[index]
    const startsFolder = index === 0 || pattern[index - 1] === '/'
    if (startsFolder && pattern.startsWith('**/', index)) {
      if (tokens.at(-1)?.kind !== 'folders') tokens.push({ kind: 'folders' })
      index += 2
    } else if (startsFolder && pattern.slice(index) === '**') {
      tokens.push({ kind: 'everything' })
      index += 1
    } else if (character === '*') {
      if (tokens.at(-1)?.kind !== 'star') tokens.push({ kind: 'star' })
    } else if (character === '?') tokens.push({ kind: 'any' })
    else if (character === '[' && !areBracketsText) {
      const set = readSet(pattern, index)
      if (set === null) return null
      tokens.push(set.token)
      index = set.end
    } else tokens.push({ kind: 'text', character })
  }
  return tokens
}

function matchesOne(token: Token, character: string): boolean {
  if (token.kind === 'text') return token.character === character
  if (character === '/') return false
  if (token.kind !== 'set') return true
  const isInSet = token.ranges.some(([from, to]) => from <= character && character <= to)
  return isInSet !== token.isNegated
}

// reached[i] says whether the tokens so far can use up the first i characters.
function matchesTokens(tokens: Token[], path: string): boolean {
  let reached = new Array<boolean>(path.length + 1).fill(false)
  reached[0] = true
  for (const token of tokens) {
    const next = new Array<boolean>(path.length + 1).fill(false)
    let isOpen = false
    for (let index = 0; index <= path.length; index++) {
      const previous = path[index - 1]
      if (token.kind === 'star') {
        isOpen = reached[index] || (isOpen && previous !== '/')
        next[index] = isOpen
      } else if (token.kind === 'everything') {
        isOpen ||= reached[index]
        next[index] = isOpen
      } else if (token.kind === 'folders') {
        next[index] = reached[index] || (isOpen && previous === '/')
        isOpen ||= reached[index]
      } else if (index > 0) next[index] = reached[index - 1] && matchesOne(token, previous)
    }
    reached = next
  }
  return reached[path.length]
}

// A bracket that never closes makes a pattern match nothing.
export function canMatchPath(pattern: string): boolean {
  if (pattern.length > MAX_PATTERN_CHARS) return true
  return (expandBraces(pattern) ?? [pattern]).some((expanded) => tokenize(expanded) !== null)
}

// Null when the pattern is beyond what this matcher can judge.
export function matchesPathGlob(
  pattern: string,
  path: string,
  budget = createMatchBudget()
): boolean | null {
  if (pattern === '') return false
  budget.steps -= pattern.length + path.length
  if (budget.steps <= 0) return null
  const target = path.replaceAll('\\', '/')
  const written = pattern.replaceAll('\\', '/')
  if (written === target) return true
  if (written.length > MAX_PATTERN_CHARS || UNSUPPORTED.test(written)) return null
  if (written.startsWith('!')) {
    const isMatch = matchesPathGlob(written.slice(1), path, budget)
    return isMatch === null ? null : !isMatch
  }
  const patterns = expandBraces(written)
  if (patterns === null) {
    budget.steps -= MAX_STEPS
    return null
  }
  const characters = patterns.reduce((sum, { length }) => sum + length, 0)
  const steps = characters * target.length
  budget.steps -= Math.min(steps, MAX_STEPS)
  if (steps > MAX_STEPS || budget.steps <= 0) return null
  // A folder can be named `[id]`, so brackets also match as they are written.
  return patterns.some((expanded) =>
    (expanded.includes('[') ? [false, true] : [false]).some((areBracketsText) => {
      const tokens = tokenize(expanded, areBracketsText)
      return tokens !== null && matchesTokens(tokens, target)
    })
  )
}
