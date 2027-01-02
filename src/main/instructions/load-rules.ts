import { isWithinProjectPath, normalizeProjectPath } from '../../shared/project-path'
import { readSources, type SourceContent } from '../config/config-inspector'
import { isRecord, readJson } from '../ingest/claude-settings'
import { repositoryRootOf } from '../ingest/local-settings'
import { allowedRealpathSync, claudeConfig, isPathAllowed } from '../permissions'
import { matchesPathGlob } from './path-glob'

// What the user's settings and approvals change about which files load: docs/instructions.md.

const AGENTS_PLUGIN = 'cc-plugin-agents-md@builtin'

type AgentsMode = 'fallback' | 'always' | 'off'
type Approval = 'given' | 'missing' | 'unknown'

export interface LoadRules {
  // Null when a pattern can't be judged.
  isExcluded: (path: string) => boolean | null
  agentsMode: AgentsMode
  // For imports from outside the project.
  approval: Approval
  // False when a settings file that could change the answer wasn't read.
  isComplete: boolean
}

function agentsModeOf(user: SourceContent | undefined): AgentsMode {
  const configs = user?.settings.pluginConfigs
  const plugin = isRecord(configs) ? configs[AGENTS_PLUGIN] : undefined
  const options = isRecord(plugin) ? plugin.options : undefined
  const value = isRecord(options) ? options.instructionFiles : undefined
  if (value === 'claude-md-and-agents-md') return 'always'
  return value === 'claude-md' || value === 'managed-only' ? 'off' : 'fallback'
}

// Kept under the repository's root, or the folder itself outside one.
function readApproval(projectPath: string | null): Approval {
  if (projectPath === null) return 'missing'
  const { status, value } = readJson(claudeConfig().claudeJson)
  if (status === 'missing') return 'missing'
  if (status !== 'ok') return 'unknown'
  const projects = isRecord(value) ? value.projects : undefined
  if (!isRecord(projects)) return 'missing'
  const approved = Object.entries(projects)
    .filter(([, state]) => isRecord(state) && state.hasClaudeMdExternalIncludesApproved === true)
    .map(([path]) => path)
  const root = repositoryRootOf(projectPath)
  const key = normalizeProjectPath(root ?? projectPath)
  if (approved.some((path) => normalizeProjectPath(path) === key)) return 'given'
  // One of them may be the root of a repository around this folder that can't be seen from here.
  const mayBeInside = approved.some(
    (path) => isWithinProjectPath(projectPath, path) && !isPathAllowed(path)
  )
  return root === null && mayBeInside ? 'unknown' : 'missing'
}

export function readLoadRules(projectPath: string | null): LoadRules {
  const { sources } = readSources(projectPath, claudeConfig().settings)
  const patterns = sources.flatMap(({ settings }) =>
    Array.isArray(settings.claudeMdExcludes)
      ? settings.claudeMdExcludes.filter((entry): entry is string => typeof entry === 'string')
      : []
  )
  const approval = readApproval(projectPath)
  return {
    isExcluded: (path) => {
      const targets = new Set([path, allowedRealpathSync(path) ?? path])
      const answers = patterns.flatMap((pattern) =>
        [...targets].map((target) => matchesPathGlob(pattern, target))
      )
      if (answers.includes(true)) return true
      return answers.includes(null) ? null : false
    },
    agentsMode: agentsModeOf(sources.find(({ scope }) => scope === 'user')),
    approval,
    isComplete:
      approval !== 'unknown' &&
      sources.every(({ status }) => status === 'read' || status === 'missing')
  }
}
