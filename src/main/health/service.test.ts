import Store from 'electron-store'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HealthFinding } from '../../shared/health'
import type { InventorySkillRow, LintFindingRow } from '../../shared/ipc'
import type { ThemeStore } from '../theme'
import type { HealthInput } from './findings'
import { createHealthService, type HealthService } from './service'

const AT = '2026-12-30T10:00:00.000Z'
const skill = {
  id: 1,
  name: 'a',
  source_type: 'global',
  source_path: '/home/a/.claude/skills/a',
  plugin_name: null,
  project_root: null,
  stale: false
} as InventorySkillRow
const broken = (message: string): LintFindingRow =>
  ({
    skill_id: 1,
    rule_id: 'broken-file-paths',
    severity: 'warning',
    message,
    detected_at: AT
  }) as LintFindingRow
const scan = (status: 'complete' | 'partial' = 'complete'): HealthInput['scan'] =>
  ['scanSkills', 'runLinter', 'scanPluginRegistry', 'scanMcpDeclarations', 'scanAgents'].map(
    (name) => ({
      source: {
        name,
        status,
        issues: status === 'partial' ? [{ code: 'scan_limit', path: '/x' }] : []
      },
      finishedAt: AT
    })
  )

let directory: string
let store: ThemeStore
let input: HealthInput
let now: Date
let folder: string
let health: HealthService
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'megatron-health-'))
  store = new Store({ name: 'preferences', cwd: directory })
  now = new Date(AT)
  folder = 'usage-history.db'
  input = {
    skills: [skill],
    agents: [],
    lint: [broken('x.md')],
    staleJudged: true,
    mcp: [],
    plugins: [],
    catalogUpdatedAt: new Map(),
    scan: scan(),
    unavailableFolder: null,
    scanRunning: false,
    context: null,
    hooks: { readAt: AT, hooks: [], unread: [], complete: true, incompleteIn: [] }
  }
  health = createHealthService({
    store,
    folder: () => folder,
    read: async () => input,
    now: () => now
  })
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

const finding = async (ruleId = 'broken-file-paths'): Promise<HealthFinding> => {
  const match = (await health.get()).findings.find((candidate) => candidate.ruleId === ruleId)
  if (!match) throw new Error(`No ${ruleId}`)
  return match
}

describe('health', () => {
  it('sends a hidden finding marked as hidden, and never the stored facts', async () => {
    const { id, dismissal } = await finding()
    expect(dismissal).toBeNull()
    health.dismiss(id, null)
    const hidden = await finding()
    expect(hidden.dismissal).toEqual({ until: null })
    expect(hidden).not.toHaveProperty('facts')
    health.restore(id)
    expect((await finding()).dismissal).toBeNull()
  })

  it('snoozes for whole days from now', async () => {
    health.dismiss((await finding()).id, 7)
    expect((await finding()).dismissal).toEqual({ until: '2027-01-06T10:00:00.000Z' })
    now = new Date('2027-01-06T10:00:00.000Z')
    expect((await finding()).dismissal).toBeNull()
  })

  it('hides what was on screen, not a problem that appeared since', async () => {
    const { id } = await finding()
    input = { ...input, lint: [broken('x.md'), broken('new.md')] }
    health.dismiss(id, null)
    expect((await finding()).dismissal).toBeNull()
  })

  it('refuses a finding it never showed', async () => {
    await health.get()
    expect(() => health.dismiss('unused-skills:0000000000000000', null)).toThrow(/no longer/)
  })

  it('refuses a finding that has gone since it was shown', async () => {
    const { id } = await finding()
    input = { ...input, lint: [] }
    await health.get()
    expect(() => health.dismiss(id, null)).toThrow(/no longer/)
  })

  it('remembers a fixed problem until a complete scan confirms it', async () => {
    const { id } = await finding()
    health.dismiss(id, null)
    const lint = input.lint
    input = { ...input, lint: [], scan: scan('partial') }
    await health.get()
    input = { ...input, lint, scan: scan() }
    expect((await finding()).dismissal).not.toBeNull()

    input = { ...input, lint: [] }
    await health.get()
    input = { ...input, lint }
    expect((await finding()).dismissal).toBeNull()
  })

  it('keeps a hidden /context finding through a launch that has not measured', async () => {
    const context = { measuredAt: AT, strippedSkillIds: [1] }
    input = { ...input, context }
    expect((await health.get()).contextMeasuredAt).toBe(AT)
    health.dismiss((await finding('skill-descriptions-cut')).id, null)
    input = { ...input, context: null }
    expect((await health.get()).contextMeasuredAt).toBeNull()
    input = { ...input, context }
    expect((await finding('skill-descriptions-cut')).dismissal).not.toBeNull()
  })

  it('shares nothing between two Claude Code folders', async () => {
    health.dismiss((await finding()).id, null)
    folder = 'usage-history-0123456789abcdef.db'
    expect((await finding()).dismissal).toBeNull()
  })
})
