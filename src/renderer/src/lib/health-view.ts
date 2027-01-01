import type { HealthFinding, HealthReport, HealthSource } from '../../../shared/health'
import { normalizeProjectPath } from '../../../shared/project-path'

export type HealthType = 'skill' | 'agent' | 'plugin' | 'mcp' | 'hook' | 'source'
export type HealthFilter =
  | { kind: 'all' }
  | { kind: 'hidden' }
  | { kind: 'type'; type: HealthType }
  | { kind: 'project'; path: string }
export type HealthLevel = 'all' | 'problems' | 'suggestions'

const TYPES: HealthType[] = ['skill', 'agent', 'plugin', 'mcp', 'hook', 'source']
const SECTION_TYPE = { skills: 'skill', plugins: 'plugin', mcp: 'mcp' } as const

export function findingType({ resource, target }: HealthFinding): HealthType {
  if (resource) return resource.kind
  if (target.kind === 'hooks') return 'hook'
  if (target.kind === 'section' && target.section in SECTION_TYPE)
    return SECTION_TYPE[target.section as keyof typeof SECTION_TYPE]
  return 'source'
}

const RESOURCE_NAMES = {
  skill: 'Skill',
  agent: 'Agent',
  plugin: 'Plugin',
  mcp: 'MCP server'
} as const
const SETTINGS_NAMES: Record<HealthFinding['scope']['level'], string> = {
  user: 'User settings',
  project: 'Project settings',
  local: 'Local settings',
  plugin: 'Plugin'
}

// Null for a finding about several things, which a count describes better.
export function findingSubject({
  resource,
  resourceName,
  scope,
  target
}: HealthFinding): { kind: string; name: string } | null {
  if (target.kind === 'hooks')
    return { kind: 'Hook', name: resourceName ?? SETTINGS_NAMES[scope.level] }
  return resource && resourceName
    ? { kind: RESOURCE_NAMES[resource.kind], name: resourceName }
    : null
}

const isProblem = ({ severity }: HealthFinding): boolean => severity !== 'info'

function matches(finding: HealthFinding, filter: HealthFilter): boolean {
  if (filter.kind === 'hidden') return finding.dismissal !== null
  if (finding.dismissal !== null) return false
  switch (filter.kind) {
    case 'all':
      return true
    case 'type':
      return findingType(finding) === filter.type
    case 'project':
      return (
        finding.scope.projectPath !== null &&
        normalizeProjectPath(finding.scope.projectPath) === normalizeProjectPath(filter.path)
      )
  }
}

export function shownFindings(
  findings: HealthFinding[],
  filter: HealthFilter,
  level: HealthLevel
): HealthFinding[] {
  return findings.filter(
    (finding) =>
      matches(finding, filter) && (level === 'all' || isProblem(finding) === (level === 'problems'))
  )
}

export interface HealthFilterCounts {
  all: number
  hidden: number
  types: { type: HealthType; count: number }[]
  projects: { path: string; count: number }[]
}

export function healthFilterCounts(findings: HealthFinding[]): HealthFilterCounts {
  const count = (filter: HealthFilter): number => shownFindings(findings, filter, 'all').length
  const projects = new Map<string, string>()
  for (const { scope, dismissal } of findings) {
    if (scope.projectPath === null || dismissal !== null) continue
    const key = normalizeProjectPath(scope.projectPath)
    if (!projects.has(key)) projects.set(key, scope.projectPath)
  }
  return {
    all: count({ kind: 'all' }),
    hidden: count({ kind: 'hidden' }),
    types: TYPES.map((type) => ({ type, count: count({ kind: 'type', type }) })).filter(
      (entry) => entry.count > 0
    ),
    projects: [...projects.values()].map((path) => ({
      path,
      count: count({ kind: 'project', path })
    }))
  }
}

export function offeredFilter(filter: HealthFilter, counts: HealthFilterCounts): HealthFilter {
  const isOffered =
    filter.kind === 'all' ||
    (filter.kind === 'hidden' && counts.hidden > 0) ||
    (filter.kind === 'type' && counts.types.some(({ type }) => type === filter.type)) ||
    (filter.kind === 'project' &&
      counts.projects.some(
        ({ path }) => normalizeProjectPath(path) === normalizeProjectPath(filter.path)
      ))
  return isOffered ? filter : { kind: 'all' }
}

const SOURCE_NAMES = {
  skills: 'Skills',
  agents: 'Agents',
  plugins: 'Plugins',
  mcp: 'MCP servers',
  hooks: 'Hooks'
} as const

function coverageNote({ name, state }: HealthSource): string | null {
  if (state === 'checked') return null
  if (name === 'unused-skills') return 'There isn’t enough usage history to judge unused skills.'
  return state === 'partial'
    ? `${SOURCE_NAMES[name]} were only partly read.`
    : `${SOURCE_NAMES[name]} weren’t checked.`
}

const counted = (count: number, noun: string): string[] =>
  count === 0 ? [] : [`${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`]

// "Nothing needs attention" is a claim about everything, so it needs every source fully read
// (docs/health.md).
export function healthStatus(
  { findings, omittedFindings, sources }: HealthReport,
  scanning: boolean
): { kind: 'attention' | 'clear' | 'incomplete' | 'checking'; title: string; notes: string[] } {
  const open = findings.filter(({ dismissal }) => dismissal === null)
  const missed = sources.flatMap((source) => coverageNote(source) ?? [])
  const notes =
    omittedFindings > 0
      ? [
          `${omittedFindings.toLocaleString()} more finding${omittedFindings === 1 ? ' is' : 's are'} not listed.`,
          ...missed
        ]
      : missed
  if (open.length > 0) {
    const problems = open.filter(isProblem).length
    return {
      kind: 'attention',
      title: [
        ...counted(problems, 'problem'),
        ...counted(open.length - problems, 'suggestion')
      ].join(' and '),
      notes: scanning ? [] : notes
    }
  }
  if (scanning) return { kind: 'checking', title: 'Checking…', notes: [] }
  if (notes.length > 0)
    return { kind: 'incomplete', title: 'Nothing found in what was checked', notes }
  return {
    kind: 'clear',
    title: findings.length > 0 ? 'Nothing else needs attention' : 'Nothing needs attention',
    notes
  }
}
