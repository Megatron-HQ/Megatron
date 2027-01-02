import { readClaudeFrontmatter } from '../ingest/claude-frontmatter'

const EVERY_FILE = '**'

// A comma inside braces belongs to the pattern.
function splitPatterns(text: string): string[] {
  const patterns: string[] = []
  let depth = 0
  let start = 0
  for (let index = 0; index <= text.length; index++) {
    const character = text[index]
    if (character === '{') depth++
    else if (character === '}') depth = Math.max(0, depth - 1)
    else if (index === text.length || (character === ',' && depth === 0)) {
      patterns.push(text.slice(start, index).trim())
      start = index + 1
    }
  }
  return patterns
}

// What a rule waits for, or null when it loads at the start: docs/instructions.md, Rules. Unknown for
// a settings block only Megatron finds too large.
export function rulePaths(content: string): string[] | null | 'unknown' {
  const settings = readClaudeFrontmatter(content)
  if (settings.state === 'over-limit') return 'unknown'
  if (settings.state !== 'read') return null
  const { paths } = settings.values
  const patterns = (Array.isArray(paths) ? paths : [paths])
    .filter((entry): entry is string => typeof entry === 'string')
    .flatMap(splitPatterns)
    .filter((pattern) => pattern !== '')
  return patterns.every((pattern) => pattern === EVERY_FILE) ? null : patterns
}
