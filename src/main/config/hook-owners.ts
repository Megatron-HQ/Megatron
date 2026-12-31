import type Database from 'better-sqlite3'
import { join } from 'path'
import { isWithinProjectPath, normalizeProjectPath } from '../../shared/project-path'
import { isRecord, readJson } from '../ingest/claude-settings'
import {
  createMarketplaceLookup,
  isUnreadManifest,
  type MarketplaceEntry
} from '../ingest/plugin-registry'
import { listAgents } from '../db/agents'
import { claudeConfig } from '../permissions'
import type { HookAgentOwner, HookOwners, HookPluginOwner, HookSkillOwner } from './hook-inspector'

interface InstallRow {
  name: string
  marketplace: string
  installPath: string
  projectPath: string | null
}

// A plugin's skill is indexed once, with no project, so its installs say where it loads. A plugin
// synced from claude.ai has none and loads everywhere.
function placeSkill(skill: HookSkillOwner, plugins: HookPluginOwner[]): HookSkillOwner[] {
  if (skill.plugin === null) return [skill]
  const places = plugins
    .filter(
      ({ plugin, installPath }) =>
        plugin === skill.plugin && isWithinProjectPath(skill.folder, installPath)
    )
    .map(({ projectPath }) => projectPath)
  const projects = places.filter((place) => place !== null)
  if (projects.length === 0 || projects.length < places.length) return [skill]
  // One folder can be recorded in several spellings.
  const folders = projects.map(normalizeProjectPath)
  return projects
    .filter((_path, index) => folders.indexOf(folders[index]) === index)
    .map((projectPath) => ({ ...skill, projectPath }))
}

// Without a plugin's agents, whose hooks Claude Code ignores, and those it skips.
function agentOwners(db: Database.Database): HookAgentOwner[] {
  return listAgents(db)
    .filter(({ scope, status }) => scope !== 'plugin' && status !== 'skipped')
    .map(({ name, source_path, project_path, status, fields }) => ({
      agent: name,
      path: source_path,
      projectPath: project_path,
      mayHaveHooks: status === 'unknown' || fields.includes('hooks')
    }))
}

// The installed plugins, skills and agents the last Scan found: everything besides settings that can
// carry hooks.
export function listHookOwners(
  db: Database.Database,
  pluginsDirectory: string = claudeConfig().plugins
): HookOwners {
  const marketplaces = readJson(join(pluginsDirectory, 'known_marketplaces.json')).value
  const lookUp = createMarketplaceLookup(
    isRecord(marketplaces) ? (marketplaces as Record<string, MarketplaceEntry>) : {}
  )
  const entryOf = (marketplace: string, name: string): HookPluginOwner['entry'] => {
    const found = lookUp(marketplace, name)
    return found === null || isUnreadManifest(found) ? found : found.entry
  }
  const installs = db
    .prepare(
      `SELECT name, marketplace, install_path AS installPath,
              NULLIF(project_path, '') AS projectPath
       FROM plugin_registry ORDER BY name, marketplace, project_path`
    )
    .all() as InstallRow[]
  const plugins = installs.map(({ name, marketplace, installPath, projectPath }) => ({
    plugin: `${name}@${marketplace}`,
    installPath,
    projectPath,
    entry: entryOf(marketplace, name)
  }))
  const skills = db
    .prepare(
      `SELECT name AS skill, source_path AS folder, plugin_name AS plugin,
              project_root AS projectPath
       FROM skills ORDER BY name, source_path`
    )
    .all() as HookSkillOwner[]
  return {
    plugins,
    skills: skills.flatMap((skill) => placeSkill(skill, plugins)),
    agents: agentOwners(db)
  }
}
