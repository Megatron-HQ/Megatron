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
  // `git push` for `git push *`, which Claude Code matches too. Only for shell tools, and only when
  // that star is the rule's only one (permissions documentation, 2026-12-30).
  bareCommand: string | null
  // The text before the first star, or null without one.
  fixedStart: string | null
  // `mcp__github__` for a rule that names a whole MCP server.
  serverPrefix: string | null
}

const CHECK_ORDER: readonly PermissionList[] = ['deny', 'ask', 'allow']
const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])
const MAX_OVERLAPS = 20
// Characters and pairs compared for one report. Real files need a small part of it; ones built to be
// slow would hold up the main process for minutes.
const MAX_STEPS = 20_000_000

interface Work {
  stepsLeft: number
}

// Everything that reads a whole rule happens here, once, not again for every pair.
function parseRule(value: unknown): ParsedRule | null {
  const parts = typeof value === 'string' ? /^([\w.*-]+)(?:\(([\s\S]+)\))?$/.exec(value) : null
  if (!parts) return null
  const [, tool] = parts
  const content = parts[2] ?? '*'
  const isShell = SHELL_TOOLS.has(tool)
  // `git:*` is the older spelling of `git *`. A path means the same without `./`, a command doesn't.
  const pattern = isShell ? content.replace(/:\*$/, ' *') : content.replace(/^\.\//, '')
  const star = pattern.indexOf('*')
  const isBarePrefix = isShell && pattern.endsWith(' *') && star === pattern.length - 1
  return {
    tool,
    content: content === '*' ? null : pattern,
    bareCommand: isBarePrefix ? pattern.slice(0, -2) : null,
    fixedStart: star === -1 ? null : pattern.slice(0, star),
    serverPrefix: /^mcp__(?!.*__)/.test(tool) ? `${tool}__` : null
  }
}

// `*` matches anything. Not a regular expression on purpose: patterns come from files a cloned
// repository can bring, and one with many stars could hang the main process. The answer means
// nothing once `work` has run out.
function globCovers(pattern: string, text: string, work: Work): boolean {
  let at = 0
  let next = 0
  let star = -1
  let resume = 0
  while (at < text.length) {
    if (--work.stepsLeft < 0) return false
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

const toolCovers = (a: ParsedRule, b: ParsedRule, work: Work): boolean =>
  globCovers(a.tool, b.tool, work) || (a.serverPrefix !== null && b.tool.startsWith(a.serverPrefix))

// Whether `earlier` matches calls that `later` matches too.
function extentOf(
  earlier: ParsedRule,
  later: ParsedRule,
  work: Work
): PermissionOverlap['extent'] | null {
  if (!toolCovers(earlier, later, work))
    return toolCovers(later, earlier, work) && later.content === null ? 'possible' : null
  if (earlier.content === null || earlier.content === later.content) return 'overruled'
  if (later.content === null) return 'possible'
  if (earlier.bareCommand === later.content) return 'overruled'
  if (later.bareCommand === earlier.content) return 'possible'
  // Only shell patterns are plain text; paths and domains have anchors this doesn't resolve.
  if (globCovers(earlier.content, later.content, work))
    return SHELL_TOOLS.has(later.tool) ? 'overruled' : 'possible'
  if (globCovers(later.content, earlier.content, work)) return 'possible'
  const [a, b] = [earlier.fixedStart, later.fixedStart]
  if (a === null || b === null) return null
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
  const work: Work = { stepsLeft: MAX_STEPS }
  return parsed.map(({ input, rule, shown }) => {
    const found: Record<PermissionOverlap['extent'], PermissionOverlap[]> = {
      overruled: [],
      possible: []
    }
    let isCompared = true
    for (const earlier of rule === null ? [] : parsed) {
      if (earlier.input.list === input.list || found.overruled.length === MAX_OVERLAPS) break
      const extent = earlier.rule && rule && extentOf(earlier.rule, rule, work)
      if (--work.stepsLeft < 0) {
        isCompared = false
        break
      }
      if (extent && found[extent].length < MAX_OVERLAPS)
        found[extent].push({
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
          : []),
        ...(isCompared ? [] : (['not-compared'] as const))
      ],
      overlaps: [...found.overruled, ...found.possible].slice(0, MAX_OVERLAPS)
    }
  })
}
