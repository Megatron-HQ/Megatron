import Database from 'better-sqlite3'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applySchema } from '../db/schema'
import { grantPath, resetGrantedPaths } from '../permissions'
import { scanClaudeSkillUsage } from './claude-skill-usage'

let db: Database.Database
let tmpDir: string
let claudeJson: string

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'megatron-skill-usage-'))
  grantPath(tmpDir)
  claudeJson = join(tmpDir, '.claude.json')
  db = new Database(':memory:')
  applySchema(db)
})

afterEach(() => {
  db.close()
  resetGrantedPaths()
  rmSync(tmpDir, { recursive: true, force: true })
})

function counters(): unknown[] {
  return db.prepare('SELECT * FROM claude_skill_usage ORDER BY skill_name').all()
}

function writeClaudeJson(content: unknown): void {
  writeFileSync(claudeJson, typeof content === 'string' ? content : JSON.stringify(content))
}

describe('scanClaudeSkillUsage', () => {
  it('stores each skill’s lifetime count and last use from Claude Code’s own counter', () => {
    writeClaudeJson({
      numStartups: 3,
      skillUsage: {
        humanizer: { usageCount: 10, lastUsedAt: 1792035875539 },
        'anthropic-skills:docs': { usageCount: 1, lastUsedAt: 1794520277276 }
      }
    })

    expect(scanClaudeSkillUsage(db, claudeJson)).toEqual({ status: 'complete' })
    expect(counters()).toEqual([
      {
        skill_name: 'anthropic-skills:docs',
        usage_count: 1,
        last_used_at: '2026-11-12T21:51:17.276Z'
      },
      { skill_name: 'humanizer', usage_count: 10, last_used_at: '2026-10-15T03:44:35.539Z' }
    ])
  })

  it('skips an entry whose count or time is not a usable number', () => {
    writeClaudeJson({
      skillUsage: {
        good: { usageCount: 2, lastUsedAt: 1792035875539 },
        negative: { usageCount: -1, lastUsedAt: 1792035875539 },
        fractional: { usageCount: 1.5, lastUsedAt: 1792035875539 },
        text: { usageCount: '4', lastUsedAt: 1792035875539 },
        untimed: { usageCount: 3 },
        notAnObject: 7
      }
    })

    scanClaudeSkillUsage(db, claudeJson)

    expect(counters()).toEqual([
      { skill_name: 'good', usage_count: 2, last_used_at: '2026-10-15T03:44:35.539Z' },
      { skill_name: 'untimed', usage_count: 3, last_used_at: null }
    ])
  })

  it('clears the counters once Claude Code holds none', () => {
    writeClaudeJson({ skillUsage: { humanizer: { usageCount: 1, lastUsedAt: 1 } } })
    scanClaudeSkillUsage(db, claudeJson)

    writeClaudeJson({ numStartups: 4 })

    expect(scanClaudeSkillUsage(db, claudeJson)).toEqual({ status: 'complete' })
    expect(counters()).toEqual([])
  })

  it('keeps the last counters and names the file when it can’t be parsed', () => {
    writeClaudeJson({ skillUsage: { humanizer: { usageCount: 1, lastUsedAt: 1 } } })
    scanClaudeSkillUsage(db, claudeJson)

    writeClaudeJson('{not json')

    expect(scanClaudeSkillUsage(db, claudeJson)).toEqual({
      status: 'partial',
      issues: [{ code: 'settings_invalid', path: claudeJson }]
    })
    expect(counters()).toHaveLength(1)
  })
})
