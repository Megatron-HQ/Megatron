import { FrontmatterLimitError, parseBoundedFrontmatter } from '../../shared/frontmatter'
import { extractFrontmatterBlock } from './skill-parser'

// Reads a file's settings block the way Claude Code does, repairing YAML it would repair:
// docs/agents.md, How a file is read.

export type ClaudeFrontmatter =
  | { state: 'none' }
  | { state: 'unreadable' | 'over-limit'; block: string }
  | { state: 'read'; values: Record<string, unknown> }

const SETTING_LINE = /^([a-zA-Z_-]+):[ \t]+(.+)$/
const NEEDS_QUOTES = /[{}[\]*&#!|>%@`]|: /

export function isQuoted(value: string): boolean {
  return /^(?:"[\s\S]*"|'[\s\S]*')$/.test(value)
}

// Claude Code's second attempt at a block that isn't valid YAML: put each awkward one-line value
// in quotes. A line that continues another is left alone, so a problem there stays one.
function quoteAwkwardValues(block: string): string {
  return block
    .split('\n')
    .map((line) => {
      const setting = SETTING_LINE.exec(line)
      if (!setting) return line
      const [, key, value] = setting
      if (isQuoted(value.trim()) || !NEEDS_QUOTES.test(value)) return line
      return `${key}: ${JSON.stringify(value)}`
    })
    .join('\n')
}

// Claude Code's YAML reader takes a tab as indentation and keeps the last of a repeated key.
function parseBlock(block: string): unknown {
  const indented = block.replace(/^\t+/gm, (tabs) => '  '.repeat(tabs.length))
  return parseBoundedFrontmatter(indented, { uniqueKeys: false })
}

// The text after the settings block, with plain line endings and no byte order mark.
export function withoutFrontmatter(content: string): string {
  const text = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const block = extractFrontmatterBlock(text)
  if (block === null) return text
  const closing = text.indexOf('\n', text.indexOf('\n') + block.length + 2)
  return closing === -1 ? '' : text.slice(closing + 1)
}

export function readClaudeFrontmatter(content: string): ClaudeFrontmatter {
  const block = extractFrontmatterBlock(content)
  if (block === null) return { state: 'none' }
  for (const attempt of [block, quoteAwkwardValues(block)]) {
    try {
      const values = parseBlock(attempt)
      return typeof values === 'object' && values !== null && !Array.isArray(values)
        ? { state: 'read', values: values as Record<string, unknown> }
        : { state: 'none' }
    } catch (error) {
      // Megatron's own limit, which says nothing about what Claude Code makes of the file.
      if (error instanceof FrontmatterLimitError) return { state: 'over-limit', block }
    }
  }
  return { state: 'unreadable', block }
}
