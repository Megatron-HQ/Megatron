import { describe, expect, it } from 'vitest'
import type { HealthFinding, HealthReport, HealthSource } from '../../../shared/health'
import {
  findingSubject,
  findingType,
  healthFilterCounts,
  healthStatus,
  offeredFilter,
  shownFindings
} from './health-view'

function finding(id: string, over: Partial<HealthFinding> = {}): HealthFinding {
  return {
    id,
    ruleId: 'broken-file-paths',
    severity: 'warning',
    resource: { kind: 'skill', key: id },
    resourceName: id,
    scope: { level: 'user', projectPath: null, plugin: null },
    projectPaths: [],
    title: id,
    details: [],
    moreDetails: 0,
    recommendation: '',
    observedAt: null,
    coverage: 'checked',
    target: { kind: 'resource', ref: { kind: 'skill', key: id } },
    dismissal: null,
    ...over
  }
}
const inProject = (projectPath: string): Partial<HealthFinding> => ({
  scope: { level: 'project', projectPath, plugin: null }
})
const HIDDEN = { dismissal: { until: null } }
const SOURCES: HealthSource[] = (
  ['skills', 'agents', 'plugins', 'mcp', 'hooks', 'unused-skills'] as const
).map((name) => ({ name, state: 'checked', checkedAt: '2026-12-30T10:00:00.000Z' }))
const report = (over: Partial<HealthReport> = {}): HealthReport => ({
  findings: [],
  omittedFindings: 0,
  sources: SOURCES,
  gaps: { everywhere: false, files: [], folders: [] },
  problemGaps: { everywhere: false, files: [], folders: [] },
  contextMeasuredAt: null,
  ...over
})
const withState = (
  name: HealthSource['name'],
  state: HealthSource['state']
): Partial<HealthReport> => ({
  sources: SOURCES.map((source) => (source.name === name ? { ...source, state } : source))
})

describe('what a finding is about', () => {
  it('is its resource, or where it leads when it has none', () => {
    const about = (target: HealthFinding['target']): string =>
      findingType(finding('a', { resource: null, target }))
    expect(findingType(finding('a', { resource: { kind: 'mcp', key: 'x' } }))).toBe('mcp')
    expect(findingType(finding('a', { resource: { kind: 'agent', key: 'x' } }))).toBe('agent')
    expect(about({ kind: 'section', section: 'skills' })).toBe('skill')
    expect(about({ kind: 'settings', pane: 'claude-code' })).toBe('source')
    expect(about({ kind: 'hooks', project: null })).toBe('hook')
  })
})

describe('what a finding is about', () => {
  const hook = (over: Partial<HealthFinding>): HealthFinding =>
    finding('h', {
      resource: null,
      resourceName: null,
      target: { kind: 'hooks', project: null },
      ...over
    })

  it('names a resource, or whose hook it is', () => {
    expect(findingSubject(finding('deploy'))).toEqual({ kind: 'Skill', name: 'deploy' })
    expect(findingSubject(hook({}))).toEqual({ kind: 'Hook', name: 'User settings' })
    expect(findingSubject(hook(inProject('/repo')))).toEqual({
      kind: 'Hook',
      name: 'Project settings'
    })
    expect(findingSubject(hook({ resourceName: 'demo' }))).toEqual({ kind: 'Hook', name: 'demo' })
  })

  it('is null for a finding about several things', () => {
    const target = { kind: 'section', section: 'skills' } as const
    expect(findingSubject(finding('x', { resource: null, resourceName: null, target }))).toBeNull()
  })
})

describe('filters', () => {
  const findings = [
    finding('global'),
    finding('api', { ...inProject('C:\\Work\\Api'), severity: 'error' }),
    finding('api-too', { ...inProject('c:/work/api'), severity: 'info' }),
    finding('gone', { ...inProject('C:\\Work\\Old'), ...HIDDEN })
  ]
  const ids = (
    ...args: [Parameters<typeof shownFindings>[1], 'all' | 'problems' | 'suggestions']
  ): string[] => shownFindings(findings, ...args).map(({ id }) => id)

  it('keep hidden findings in their own list only', () => {
    expect(ids({ kind: 'all' }, 'all')).toEqual(['global', 'api', 'api-too'])
    expect(ids({ kind: 'hidden' }, 'all')).toEqual(['gone'])
    expect(ids({ kind: 'project', path: 'C:\\Work\\Old' }, 'all')).toEqual([])
  })

  it('match one project however its path is written', () => {
    expect(ids({ kind: 'project', path: 'C:\\Work\\Api' }, 'all')).toEqual(['api', 'api-too'])
  })

  it('split problems from suggestions', () => {
    expect(ids({ kind: 'all' }, 'problems')).toEqual(['global', 'api'])
    expect(ids({ kind: 'all' }, 'suggestions')).toEqual(['api-too'])
  })

  it('offer only the types and projects that lead somewhere', () => {
    expect(healthFilterCounts(findings)).toEqual({
      all: 3,
      hidden: 1,
      types: [{ type: 'skill', count: 3 }],
      projects: [{ path: 'C:\\Work\\Api', count: 2 }]
    })
  })
})

describe('a filter whose last finding is gone', () => {
  it('falls back to everything, and one that still leads somewhere stays', () => {
    const counts = healthFilterCounts([finding('api', inProject('C:\\Work\\Api'))])
    for (const filter of [
      { kind: 'type', type: 'skill' },
      { kind: 'project', path: 'c:/work/api' }
    ] as const)
      expect(offeredFilter(filter, counts)).toBe(filter)
    for (const filter of [
      { kind: 'hidden' },
      { kind: 'type', type: 'mcp' },
      { kind: 'project', path: 'C:\\Work\\Old' }
    ] as const)
      expect(offeredFilter(filter, counts)).toEqual({ kind: 'all' })
  })
})

describe('the headline', () => {
  it('counts what is not hidden', () => {
    const findings = [
      finding('a'),
      finding('b', { severity: 'error' }),
      finding('c', { severity: 'info' }),
      finding('d', HIDDEN)
    ]
    expect(healthStatus(report({ findings }), false)).toMatchObject({
      kind: 'attention',
      title: '2 problems and 1 suggestion'
    })
    expect(healthStatus(report({ findings: [findings[0]] }), false).title).toBe('1 problem')
    expect(healthStatus(report({ findings: [findings[2]] }), false).title).toBe('1 suggestion')
  })

  it('is all clear only when everything was checked', () => {
    expect(healthStatus(report(), false)).toEqual({
      kind: 'clear',
      title: 'Nothing needs attention',
      notes: []
    })
    for (const name of ['skills', 'agents', 'plugins', 'mcp', 'hooks', 'unused-skills'] as const)
      for (const state of ['partial', 'not-checked'] as const) {
        const status = healthStatus(report(withState(name, state)), false)
        expect(status).toMatchObject({
          kind: 'incomplete',
          title: 'Nothing found in what was checked'
        })
        expect(status.notes).toHaveLength(1)
      }
  })

  it('does not call it clear while a scan runs or findings are left out', () => {
    expect(healthStatus(report(), true).kind).toBe('checking')
    expect(
      healthStatus(report({ omittedFindings: 2, findings: [finding('a')] }), false).notes
    ).toEqual(['2 more findings are not listed.'])
  })

  it('says something is hidden, so clear never means forgotten', () => {
    expect(healthStatus(report({ findings: [finding('a', HIDDEN)] }), false)).toEqual({
      kind: 'clear',
      title: 'Nothing else needs attention',
      notes: []
    })
  })

  it('names what was missed beside real findings too', () => {
    const status = healthStatus(
      report({ findings: [finding('a')], ...withState('mcp', 'partial') }),
      false
    )
    expect(status.kind).toBe('attention')
    expect(status.notes).toEqual(['MCP servers were only partly read.'])
  })
})
