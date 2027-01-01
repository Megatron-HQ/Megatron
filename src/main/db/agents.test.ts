import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { isAgentFile } from './agents'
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

it('knows the files the last Scan found agents in, and no other', () => {
  expect(isAgentFile(db, '/home/a/.claude/agents/review.md')).toBe(true)
  expect(isAgentFile(db, '/home/a/.claude/agents')).toBe(false)
  expect(isAgentFile(db, '/etc/passwd')).toBe(false)
})
