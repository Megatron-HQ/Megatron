import { join } from 'path'
import { isRecord, readJson } from '../ingest/claude-settings'
import { claudeConfig } from '../permissions'

// When Claude Code last refreshed each marketplace's catalog, which is how old an "update
// available" is. Read when asked: a column in the index would make every user rescan for it.
export function readCatalogDates(
  path: string = join(claudeConfig().plugins, 'known_marketplaces.json')
): Map<string, string> {
  const { value } = readJson(path)
  const dates = new Map<string, string>()
  if (!isRecord(value)) return dates
  for (const [marketplace, entry] of Object.entries(value))
    if (
      isRecord(entry) &&
      typeof entry.lastUpdated === 'string' &&
      Number.isFinite(Date.parse(entry.lastUpdated))
    )
      dates.set(marketplace, entry.lastUpdated)
  return dates
}
