import { FrontmatterLimitError, parseBoundedFrontmatter } from '../../shared/frontmatter'
import type { AgentProblem, AgentStatus } from '../../shared/ipc'
import { HIDDEN, redactRule } from '../config/redact'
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
// YAML lets a whole map stand as a key, and its text could hold a value.
const SETTING_NAME = /^[\w.-]{1,100}$/
// A tool's name, or a rule closed by its last character.
const TOOL_RULE = /^[A-Za-z_*][\w.*:-]*(?:\([\s\S]*\))?$/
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

// Splits where the separator stands outside parentheses: Bash(git log, git diff) is one rule.
function splitList(value: string, separator: RegExp): string[] {
  const items: string[] = []
  let depth = 0
  let start = 0
  for (let index = 0; index <= value.length && items.length < MAX_LIST_ITEMS; index++) {
    const character = value[index]
    if (character === '(') depth++
    else if (character === ')') depth = Math.max(0, depth - 1)
    else if (index === value.length || (depth === 0 && separator.test(character))) {
      const item = value.slice(start, index).trim()
      if (item !== '') items.push(item)
      start = index + 1
    }
  }
  return items
}

// The repair above turns a flow list into text, and Claude Code still reads it as a list.
function written(value: unknown): unknown[] {
  if (Array.isArray(value)) return value.slice(0, MAX_LIST_ITEMS)
  if (typeof value !== 'string' || !/^\s*\[[\s\S]*\]\s*$/.test(value)) return [value]
  try {
    const list = parseBoundedFrontmatter(value)
    return Array.isArray(list) ? list.slice(0, MAX_LIST_ITEMS) : [value]
  } catch {
    return [value.trim().slice(1, -1)]
  }
}

function isWholeRule(item: string): boolean {
  const hasClosedQuotes = ['"', "'"].every((quote) => item.split(quote).length % 2 === 1)
  return TOOL_RULE.test(item) && hasClosedQuotes
}

// A stray parenthesis inside a command looks like the end of its rule, which leaves the rest of the
// command as loose words that no longer show which one is a password. So when something isn't a tool
// or a whole rule, nothing is kept from the rule it may have come from.
function wholeRules(items: string[]): string[] {
  const broken = items.findIndex((item) => !isWholeRule(item))
  if (broken < 0) return items
  const start = items.slice(0, broken + 1).findLastIndex((item) => item.includes('('))
  if (start < 0) return [...items.slice(0, broken), HIDDEN]
  const tool = /^([A-Za-z_][\w.:-]*)\(/.exec(items[start])?.[1]
  return [...items.slice(0, start), tool === undefined ? HIDDEN : `${tool}(${HIDDEN})`]
}

// Null when nothing is declared. A setting left empty is a list of nothing, which Claude Code takes
// at its word: `tools:` alone leaves an agent without any tool.
function toolRules(value: unknown): string[] | null {
  if (value === undefined) return null
  // Joined first: a YAML list cuts Bash(git log, git diff) at its comma.
  const declared = written(value).filter((item) => typeof item === 'string')
  return (
    wholeRules(splitList(declared.join(', '), /[\s,]/))
      // Before shortening: a rule cut in half no longer shows which of its words is a password.
      .map((rule) => redactRule(rule).text.slice(0, MAX_VALUE_CHARS))
  )
}

function allowedTools(value: unknown): string[] | null {
  const tools = toolRules(value)
  return tools?.includes('*') ? null : tools
}

function skillNames(value: unknown): string[] | null {
  if (value === undefined) return null
  return written(value)
    .flatMap((item) => (typeof item === 'string' ? splitList(item, /,/) : []))
    .slice(0, MAX_LIST_ITEMS)
    .map((name) => name.slice(0, MAX_VALUE_CHARS))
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
    tools: allowedTools(values.tools),
    disallowedTools: toolRules(values.disallowedTools),
    skills: skillNames(values.skills),
    permissionMode: text(values.permissionMode),
    memory: text(values.memory),
    fields: Object.keys(values)
      .filter((field) => SETTING_NAME.test(field))
      .slice(0, MAX_FIELDS)
  }
}

// The hooks an agent declares. Their values reach only the hooks inspector, which hides credentials.
export function readAgentHooks(content: string): { readable: boolean; hooks: unknown } {
  const settings = readSettings(content)
  return settings.state === 'read'
    ? { readable: true, hooks: settings.values.hooks }
    : { readable: settings.state === 'none', hooks: undefined }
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

// What the agent is told, without its settings, which can hold credentials. Null when the settings
// have no end, so nothing says where the instructions begin.
export function agentInstructions(content: string): string | null {
  const text = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  if (!/^---[ \t]*(?:\n|$)/.test(text)) return text
  const settings = extractFrontmatterBlock(text)
  if (settings === null) return null
  const closing = text.indexOf('\n---', text.indexOf('\n') + settings.length)
  const nextLine = text.indexOf('\n', closing + 1)
  return nextLine === -1 ? '' : text.slice(nextLine + 1)
}
