// Glob patterns as claudeMdExcludes uses them: against a full path, case-sensitive on every system
// (docs/instructions.md, Leaving files out). A repository can supply the pattern, so the work is
// bounded instead of left to a regular expression.

const MAX_PATTERN_CHARS = 4_096
const MAX_EXPANSIONS = 1_000
// Pattern characters after expansion times path characters.
const MAX_STEPS = 5_000_000

type Token =
  | { kind: 'text'; character: string }
  | { kind: 'any' }
  | { kind: 'star' }
  | { kind: 'folders' } // `**/`: nothing, or whole folders
  | { kind: 'everything' }
  | { kind: 'set'; isNegated: boolean; ranges: [string, string][] }

// Null past the limit.
function expandBraces(pattern: string): string[] | null {
  const pending = [pattern]
  const expanded: string[] = []
  while (pending.length > 0) {
    if (pending.length + expanded.length > MAX_EXPANSIONS) return null
    const next = pending.pop()!
    const group = /\{([^{}]*,[^{}]*)\}/.exec(next)
    if (group === null) expanded.push(next)
    else
      for (const option of group[1].split(','))
        pending.push(
          next.slice(0, group.index) + option + next.slice(group.index + group[0].length)
        )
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
function tokenize(pattern: string): Token[] | null {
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
    else if (character === '[') {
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
  return (expandBraces(pattern) ?? [pattern]).some((expanded) => tokenize(expanded) !== null)
}

export function matchesPathGlob(pattern: string, path: string): boolean {
  if (pattern === '' || pattern.length > MAX_PATTERN_CHARS) return false
  const target = path.replaceAll('\\', '/')
  const patterns = expandBraces(pattern.replaceAll('\\', '/')) ?? []
  const characters = patterns.reduce((sum, { length }) => sum + length, 0)
  if (characters * target.length > MAX_STEPS) return false
  return patterns.some((expanded) => {
    const tokens = tokenize(expanded)
    return tokens !== null && matchesTokens(tokens, target)
  })
}
