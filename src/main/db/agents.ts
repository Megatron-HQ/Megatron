import type Database from 'better-sqlite3'
import type { AgentRow } from '../../shared/ipc'
import { agentRef } from '../../shared/resource'
import type { AgentDefinition } from '../ingest/agent-parser'

export interface AgentPlace {
  scope: AgentRow['scope']
  source_path: string
  project_path: string | null
  install_path: string | null // plugin agents only
}

type StoredAgent = Omit<AgentRow, 'tools' | 'disallowed_tools' | 'skills' | 'fields'> & {
  tools: string | null
  disallowed_tools: string | null
  skills: string | null
  fields: string
}

const toJson = (list: string[] | null): string | null => list && JSON.stringify(list)
const fromJson = (list: string | null): string[] | null =>
  list === null ? null : (JSON.parse(list) as string[])

export function writeAgents(
  db: Database.Database,
  agents: { place: AgentPlace; definition: AgentDefinition }[]
): void {
  const insert = db.prepare(`
    INSERT OR REPLACE INTO agents
      (scope, source_path, project_path, install_path, name, description, status, problem, model,
       tools, disallowed_tools, skills, permission_mode, memory, fields)
    VALUES
      (@scope, @source_path, @project_path, @install_path, @name, @description, @status, @problem,
       @model, @tools, @disallowed_tools, @skills, @permission_mode, @memory, @fields)`)
  for (const { place, definition } of agents)
    insert.run({
      ...place,
      name: definition.name,
      description: definition.description,
      status: definition.status,
      problem: definition.problem,
      model: definition.model,
      tools: toJson(definition.tools),
      disallowed_tools: toJson(definition.disallowedTools),
      skills: toJson(definition.skills),
      permission_mode: definition.permissionMode,
      memory: definition.memory,
      fields: JSON.stringify(definition.fields)
    })
}

export interface AgentFile {
  scope: 'user' | 'project'
  source_path: string
}

// Plugin agents are written and removed with their plugin (plugin-registry.ts).
export function listAgentFiles(db: Database.Database): AgentFile[] {
  return db
    .prepare("SELECT scope, source_path FROM agents WHERE scope != 'plugin'")
    .all() as AgentFile[]
}

export function deleteAgentFiles(db: Database.Database, agents: AgentFile[]): void {
  const remove = db.prepare(
    'DELETE FROM agents WHERE scope = @scope AND source_path = @source_path'
  )
  for (const { scope, source_path } of agents) remove.run({ scope, source_path })
}

// Before the replacement Scan, so a revoked folder's agents don't stay listed until it ends.
export function deleteUnreadableAgents(
  db: Database.Database,
  isReadable: (path: string) => boolean
): void {
  deleteAgentFiles(
    db,
    listAgentFiles(db).filter((agent) => !isReadable(agent.source_path))
  )
}

export function listAgents(db: Database.Database): AgentRow[] {
  const rows = db
    .prepare(
      `SELECT scope, project_path, name, description, source_path, status, problem, model, tools,
              disallowed_tools, skills, permission_mode, memory, fields,
              (SELECT r.name || '@' || r.marketplace FROM plugin_registry r
               WHERE r.install_path = agents.install_path
               ORDER BY r.name, r.marketplace LIMIT 1) AS plugin
       FROM agents
       ORDER BY name COLLATE NOCASE, scope, source_path`
    )
    .all() as StoredAgent[]
  return rows.map((row) => ({
    ...row,
    tools: fromJson(row.tools),
    disallowed_tools: fromJson(row.disallowed_tools),
    skills: fromJson(row.skills),
    fields: JSON.parse(row.fields) as string[]
  }))
}

// The window names an agent by its key, so main opens only a file the last Scan found.
export function agentFilePath(db: Database.Database, key: string): string | null {
  return listAgents(db).find((agent) => agentRef(agent).key === key)?.source_path ?? null
}
