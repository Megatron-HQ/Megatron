import { describe, expect, it } from 'vitest'
import type { ArchiveErrorCode, ArchiveSummary } from '../../../shared/usage-archive'
import { folderQuestion, usageHistoryFailure } from './usage-history-messages'

const summary = (overrides: Partial<ArchiveSummary>): ArchiveSummary => ({
  createdAt: '2026-12-24T12:00:00.000Z',
  appVersion: '0.7.0',
  claudeFolder: '/home/ada/.claude',
  sameClaudeFolder: true,
  hasUnknownData: false,
  firstActivityAt: null,
  lastActivityAt: null,
  prompts: 0,
  sessions: 0,
  responses: 0,
  skillUses: 0,
  mcpCalls: 0,
  agentRuns: 0,
  ...overrides
})

describe('usage history messages', () => {
  it('always says the current history is unchanged, unless it is the problem itself', () => {
    const codes: ArchiveErrorCode[] = ['not_an_archive', 'damaged', 'newer_version', 'disk_full']
    for (const code of codes) expect(usageHistoryFailure(code)).toMatch(/history is unchanged\.$/)
    expect(usageHistoryFailure('archive_damaged')).toMatch(/Start fresh/)
  })

  it('never says so once the damaged history was replaced', () => {
    const text = usageHistoryFailure('disk_full', true)
    expect(text).toMatch(/free disk space/)
    expect(text).toMatch(/started a new one/)
    expect(text).not.toMatch(/unchanged/)
  })

  it('asks nothing more about a backup of the same folder', () => {
    expect(folderQuestion(summary({}), '/home/ada/.claude')).toBeNull()
  })

  it('names both folders when they differ', () => {
    const question = folderQuestion(summary({ sameClaudeFolder: false }), '/home/ada/.claude-work')
    expect(question).toContain('/home/ada/.claude-work')
    expect(question).toContain('/home/ada/.claude,')
  })

  it('says so when a file does not record its folder', () => {
    const question = folderQuestion(
      summary({ sameClaudeFolder: null, claudeFolder: null }),
      '/home/ada/.claude'
    )
    expect(question).toMatch(/doesn't say which Claude Code folder/)
    expect(question).toContain('/home/ada/.claude')
  })
})
