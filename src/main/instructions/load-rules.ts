import { normalizeProjectPath } from '../../shared/project-path'
import { readSources, type SourceContent } from '../config/config-inspector'
import { isRecord, readJson } from '../ingest/claude-settings'
import { allowedRealpathSync, claudeConfig } from '../permissions'
import { matchesPathGlob } from './path-glob'

// What the user's settings and approvals change about which files load: docs/instructions.md.

const AGENTS_PLUGIN = 'cc-plugin-agents-md@builtin'

type AgentsMode = 'fallback' | 'always' | 'off'

export interface LoadRules {
  isExcluded: (path: string) => boolean
  agentsMode: AgentsMode
  isExternalApproved: boolean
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

function isExternalApproved(projectPath: string | null): boolean {
  if (projectPath === null) return false
  const { value } = readJson(claudeConfig().claudeJson)
  const projects = isRecord(value) ? value.projects : undefined
  if (!isRecord(projects)) return false
  const key = normalizeProjectPath(projectPath)
  return Object.entries(projects).some(
    ([path, state]) =>
      normalizeProjectPath(path) === key &&
      isRecord(state) &&
      state.hasClaudeMdExternalIncludesApproved === true
  )
}

export function readLoadRules(projectPath: string | null): LoadRules {
  const { sources } = readSources(projectPath, claudeConfig().settings)
  const patterns = sources.flatMap(({ settings }) =>
    Array.isArray(settings.claudeMdExcludes)
      ? settings.claudeMdExcludes.filter((entry): entry is string => typeof entry === 'string')
      : []
  )
  return {
    isExcluded: (path) => {
      const target = allowedRealpathSync(path) ?? path
      return patterns.some(
        (pattern) => matchesPathGlob(pattern, path) || matchesPathGlob(pattern, target)
      )
    },
    agentsMode: agentsModeOf(sources.find(({ scope }) => scope === 'user')),
    isExternalApproved: isExternalApproved(projectPath),
    isComplete: sources.every(({ status }) => status === 'read' || status === 'missing')
  }
}
