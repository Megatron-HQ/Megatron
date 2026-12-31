import { FrontmatterLimitError, parseBoundedFrontmatter } from '../../shared/frontmatter'
import type { AgentProblem, AgentStatus } from '../../shared/ipc'
import { redactRule } from '../config/redact'
import { extractFrontmatterBlock } from './skill-parser'

// Reads an agent file the way Claude Code does: docs/agents.md, How a file is read.

export interface AgentDefinition {
  name: string
  description: string | null
  status: AgentStatus
  problem: AgentProblem | null
  model: string | null
  tools: string[] | null
  disallowedTools: string[] | null
  skills: string[] | null
  permissionMode: string | null
  memory: string | null
  // Every setting's name, never the value of one without a field above: hooks and MCP servers can
  // hold credentials.
  fields: string[]
}

type Settings =
  | { state: 'none' }
  | { state: 'unreadable' | 'over-limit'; declaredName: string | null }
  | { state: 'read'; values: Record<string, unknown> }

const MAX_AGENT_NAME_CHARS = 256
const MAX_DESCRIPTION_CHARS = 4_000
const MAX_VALUE_CHARS = 200
const MAX_LIST_ITEMS = 100
const MAX_FIELDS = 64

const SETTING_LINE = /^([a-zA-Z_-]+):[ \t]+(.+)$/
const NEEDS_QUOTES = /[{}[\]*&#!|>%@`]|: /

function isQuoted(value: string): boolean {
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

function declaredName(block: string): string | null {
  const value = /^name:[ \t]+(.+)$/m.exec(block)?.[1].trim() ?? ''
  const name = isQuoted(value) ? value.slice(1, -1) : value
  return name === '' ? null : name.slice(0, MAX_AGENT_NAME_CHARS)
}

function readSettings(content: string): Settings {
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
      if (error instanceof FrontmatterLimitError)
        return { state: 'over-limit', declaredName: declaredName(block) }
    }
  }
  return { state: 'unreadable', declaredName: declaredName(block) }
}

function text(value: unknown, maximumChars = MAX_VALUE_CHARS): string | null {
  return typeof value === 'string' && value.trim() !== ''
    ? value.trim().slice(0, maximumChars)
    : null
}

// A comma inside parentheses belongs to the rule: Bash(git log, git diff).
function splitList(value: string): string[] {
  const items: string[] = []
  let depth = 0
  let start = 0
  for (let index = 0; index < value.length && items.length < MAX_LIST_ITEMS; index++) {
    const character = value[index]
    if (character === '(') depth++
    else if (character === ')') depth = Math.max(0, depth - 1)
    else if (character === ',' && depth === 0) {
      items.push(value.slice(start, index))
      start = index + 1
    }
  }
  return [...items, value.slice(start)]
}

function list(value: unknown): string[] | null {
  if (typeof value !== 'string' && !Array.isArray(value)) return null
  const items = typeof value === 'string' ? splitList(value) : value.slice(0, MAX_LIST_ITEMS)
  return items
    .flatMap((item) => text(item) ?? [])
    .slice(0, MAX_LIST_ITEMS)
    .map((item) => redactRule(item).text)
}

function definition(
  name: string,
  values: Record<string, unknown>,
  status: AgentStatus,
  problem: AgentProblem | null
): AgentDefinition {
  return {
    name,
    description: text(values.description, MAX_DESCRIPTION_CHARS),
    status,
    problem,
    model: text(values.model),
    tools: list(values.tools),
    disallowedTools: list(values.disallowedTools),
    skills: list(values.skills),
    permissionMode: text(values.permissionMode),
    memory: text(values.memory),
    fields: Object.keys(values)
      .slice(0, MAX_FIELDS)
      .map((field) => field.slice(0, MAX_VALUE_CHARS))
  }
}

function nameProblem(name: string): AgentProblem | null {
  return name.startsWith('-') || name.includes(':') || name.length > MAX_AGENT_NAME_CHARS
    ? 'invalid-name'
    : null
}

// Null for a file Claude Code takes for a note: one that gives no name. A user or project agent.
export function parseAgentFile(content: string): AgentDefinition | null {
  const settings = readSettings(content)
  if (settings.state === 'none') return null
  if (settings.state !== 'read') {
    if (settings.declaredName === null) return null
    return settings.state === 'over-limit'
      ? definition(settings.declaredName, {}, 'unknown', 'over-limit')
      : definition(settings.declaredName, {}, 'skipped', 'settings-unreadable')
  }
  const { values } = settings
  const name = text(values.name, Infinity)
  if (name === null) return null
  const problem =
    nameProblem(name) ??
    (text(values.description) === null ? ('missing-description' as const) : null)
  return definition(
    name.slice(0, MAX_AGENT_NAME_CHARS),
    values,
    problem === null ? 'loaded' : 'skipped',
    problem
  )
}

// A plugin's agent always loads: under its file name when the file gives no usable one.
export function parsePluginAgentFile(content: string, fileName: string): AgentDefinition {
  const settings = readSettings(content)
  if (settings.state === 'none') return definition(fileName, {}, 'loaded', null)
  if (settings.state !== 'read')
    return definition(
      fileName,
      {},
      'loaded',
      settings.state === 'over-limit' ? 'over-limit' : 'settings-unreadable'
    )
  const name = text(settings.values.name, Infinity)
  const isUsable = name !== null && name.length <= MAX_AGENT_NAME_CHARS
  return definition(isUsable ? name : fileName, settings.values, 'loaded', null)
}
