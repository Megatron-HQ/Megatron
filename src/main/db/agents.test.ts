import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { agentRef } from '../../shared/resource'
import { agentFilePath, listAgents } from './agents'
import { applySchema } from './schema'

let db: Database.Database

beforeEach(() => {
  db = new Database(':memory:')
  applySchema(db)
  db.prepare(
    `INSERT INTO agents (scope, source_path, name, status, fields)
     VALUES ('user', '/home/a/.claude/agents/review.md', 'review', 'loaded', '[]')`
  ).run()
})
afterEach(() => {
  db.close()
})

it('finds an agent’s file by its key, and nothing by any other text', () => {
  const [agent] = listAgents(db)
  expect(agentFilePath(db, agentRef(agent).key)).toBe(agent.source_path)
  expect(agentFilePath(db, 'user:/etc/passwd')).toBeNull()
  expect(agentFilePath(db, agent.source_path)).toBeNull()
})
