import type Database from 'better-sqlite3'
import { join } from 'path'
import { isRecord, readJson } from '../ingest/claude-settings'
import { createMarketplaceLookup, type MarketplaceEntry } from '../ingest/plugin-registry'
import { claudeConfig } from '../permissions'
import type { HookOwners } from './hook-inspector'

interface InstallRow {
  name: string
  marketplace: string
  installPath: string
  projectPath: string | null
}

// The installed plugins and skills the last Scan found: everything besides settings that can
// carry hooks.
export function listHookOwners(
  db: Database.Database,
  pluginsDirectory: string = claudeConfig().plugins
): HookOwners {
  const marketplaces = readJson(join(pluginsDirectory, 'known_marketplaces.json')).value
  const entryOf = createMarketplaceLookup(
    isRecord(marketplaces) ? (marketplaces as Record<string, MarketplaceEntry>) : {}
  )
  const installs = db
    .prepare(
      `SELECT name, marketplace, install_path AS installPath,
              NULLIF(project_path, '') AS projectPath
       FROM plugin_registry ORDER BY name, marketplace, project_path`
    )
    .all() as InstallRow[]
  return {
    plugins: installs.map(({ name, marketplace, installPath, projectPath }) => {
      const found = entryOf(marketplace, name)
      return {
        plugin: `${name}@${marketplace}`,
        installPath,
        projectPath,
        entry: found === null || found === 'unavailable' ? null : found.entry
      }
    }),
    skills: db
      .prepare(
        `SELECT name AS skill, source_path AS folder, plugin_name AS plugin,
                project_root AS projectPath
         FROM skills ORDER BY name, source_path`
      )
      .all() as HookOwners['skills']
  }
}
