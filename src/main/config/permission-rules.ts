import type {
  PermissionList,
  PermissionOverlap,
  PermissionRuleRow,
  SettingsScope
} from '../../shared/config-inspector'
import { redactRule } from './redact'

export interface PermissionInput {
  list: PermissionList
  // As found in the file: a rule should be a string, and may not be.
  value: unknown
  path: string
  scope: SettingsScope
}

interface ParsedRule {
  tool: string
  // Null when the rule covers every use of the tool.
  content: string | null
}

const CHECK_ORDER: readonly PermissionList[] = ['deny', 'ask', 'allow']
const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])
const MAX_OVERLAPS = 20

function parseRule(value: unknown): ParsedRule | null {
  const parts = typeof value === 'string' ? /^([\w.*-]+)(?:\(([\s\S]+)\))?$/.exec(value) : null
  if (!parts) return null
  const content = parts[2] ?? '*'
  // `git:*` is the older spelling of `git *`.
  const pattern = SHELL_TOOLS.has(parts[1]) ? content.replace(/:\*$/, ' *') : content
  return { tool: parts[1], content: pattern === '*' ? null : pattern.replace(/^\.\//, '') }
}

// `*` matches anything. Not a regular expression on purpose: patterns come from files a cloned
// repository can bring, and one with many stars could hang the main process.
function globCovers(pattern: string, text: string): boolean {
  let at = 0
  let next = 0
  let star = -1
  let resume = 0
  while (at < text.length) {
    if (pattern[next] === '*') {
      star = next++
      resume = at
    } else if (pattern[next] === text[at]) {
      next++
      at++
    } else if (star !== -1) {
      next = star + 1
      at = ++resume
    } else return false
  }
  while (pattern[next] === '*') next++
  return next === pattern.length
}

const toolCovers = (a: string, b: string): boolean =>
  globCovers(a, b) || (/^mcp__(?!.*__)/.test(a) && b.startsWith(`${a}__`))

const fixedStart = (pattern: string): string => pattern.split('*', 1)[0]

// Whether `earlier` matches calls that `later` matches too.
function extentOf(earlier: ParsedRule, later: ParsedRule): PermissionOverlap['extent'] | null {
  if (!toolCovers(earlier.tool, later.tool))
    return toolCovers(later.tool, earlier.tool) && later.content === null ? 'possible' : null
  if (earlier.content === null || earlier.content === later.content) return 'overruled'
  if (later.content === null) return 'possible'
  // Only shell patterns are plain text; paths and domains have anchors this doesn't resolve.
  if (globCovers(earlier.content, later.content))
    return SHELL_TOOLS.has(later.tool) ? 'overruled' : 'possible'
  if (globCovers(later.content, earlier.content)) return 'possible'
  if (!earlier.content.includes('*') || !later.content.includes('*')) return null
  const [a, b] = [fixedStart(earlier.content), fixedStart(later.content)]
  return a.startsWith(b) || b.startsWith(a) ? 'possible' : null
}

// `inputs` come highest precedence first, which orders rules within one list.
export function permissionRows(inputs: PermissionInput[]): PermissionRuleRow[] {
  const ordered = CHECK_ORDER.flatMap((list) => inputs.filter((input) => input.list === list))
  const parsed = ordered.map((input) => ({
    input,
    rule: parseRule(input.value),
    shown: redactRule(typeof input.value === 'string' ? input.value : '')
  }))
  return parsed.map(({ input, rule, shown }) => {
    const overlaps: PermissionOverlap[] = []
    for (const earlier of rule === null ? [] : parsed) {
      if (earlier.input.list === input.list || overlaps.length === MAX_OVERLAPS) break
      const extent = earlier.rule && rule && extentOf(earlier.rule, rule)
      if (extent)
        overlaps.push({
          list: earlier.input.list,
          path: earlier.input.path,
          rule: earlier.shown.text,
          extent
        })
    }
    const isAllow = input.list === 'allow'
    return {
      list: input.list,
      rule: shown.text,
      redacted: shown.redacted,
      path: input.path,
      scope: input.scope,
      notes: [
        ...(rule === null ? (['unrecognized'] as const) : []),
        ...(isAllow && input.scope === 'project' ? (['waits-for-trust'] as const) : []),
        ...(isAllow && rule?.content === null && SHELL_TOOLS.has(rule.tool)
          ? (['allows-every-command'] as const)
          : [])
      ],
      overlaps
    }
  })
}
