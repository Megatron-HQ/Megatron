import { describe, expect, it } from 'vitest'
import type { InstructionFile } from '../../../shared/instructions'
import {
  displayPath,
  groupByLoad,
  loadReason,
  loadSummary,
  matchesSearch,
  problemTag,
  splitPath
} from './instructions-view'

const file = (path: string, rest: Partial<InstructionFile> = {}): InstructionFile => ({
  path,
  scope: 'project',
  kind: 'claude-md',
  importedBy: [],
  status: 'read',
  load: { when: 'start' },
  characters: 300,
  estimatedTokens: 100,
  problems: [],
  ...rest
})

describe('the groups on the Instructions panel', () => {
  it('follow when a file loads, keep the order, and add up only their own sizes', () => {
    const files = [
      file('/p/b.md'),
      file('/p/x.md', { load: { when: 'never', reason: 'blank' } }),
      file('/p/r.md', { load: { when: 'matching-file', paths: ['src/**'] } }),
      file('/p/a.md', { estimatedTokens: null }),
      file('/p/w.md', { load: { when: 'folder-opened', folders: ['/p/web'] } })
    ]
    expect(
      groupByLoad(files).map((section) => [
        section.group,
        section.files.map(({ path }) => path),
        section.estimatedTokens
      ])
    ).toEqual([
      ['start', ['/p/b.md', '/p/a.md'], 100],
      ['later', ['/p/r.md', '/p/w.md'], 200],
      ['never', ['/p/x.md'], 100]
    ])
  })
})

describe('the path shown', () => {
  it.each([
    ['C:\\Work\\App\\.claude\\rules\\a.md', 'c:\\work\\app', '.claude/rules/a.md'],
    ['/work/app/CLAUDE.md', '/work/app', 'CLAUDE.md'],
    ['/work/CLAUDE.md', '/work/app', '/work/CLAUDE.md'],
    ['/CLAUDE.md', '/', 'CLAUDE.md'],
    ['C:\\İş\\app\\CLAUDE.md', 'C:\\İş\\app\\', 'CLAUDE.md'],
    ['/home/.claude/CLAUDE.md', null, '/home/.claude/CLAUDE.md']
  ])('of %s in %s is %s', (path, project, expected) => {
    expect(displayPath(path, project)).toBe(expected)
  })

  it('is what a search looks through, with either kind of slash', () => {
    const rule = file('C:\\Work\\App\\.claude\\rules\\Style.md')
    expect(matchesSearch(rule, 'C:\\Work\\App', 'rules\\style')).toBe(true)
    expect(matchesSearch(rule, 'C:\\Work\\App', 'work')).toBe(false)
    expect(matchesSearch(rule, 'C:\\Work\\App', '  ')).toBe(true)
  })
})

it.each([
  ['docs/style.md', ['docs/', 'style.md']],
  ['C:\\Work\\CLAUDE.md', ['C:\\Work\\', 'CLAUDE.md']],
  ['CLAUDE.md', ['', 'CLAUDE.md']]
])('splits %s so a narrow row can keep the file name', (path, expected) => {
  expect(splitPath(path)).toEqual(expected)
})

describe('why a file loads or not', () => {
  it('names every folder that brings it in', () => {
    const shared = file('/p/style.md', {
      load: { when: 'folder-opened', folders: ['/p/api', '/p/web'] }
    })
    expect(loadReason(shared, '/p')).toBe(
      'Claude Code adds it when Claude opens a file in api or web.'
    )
    expect(loadSummary(shared, '/p')).toBe('In api, web')
  })

  it('says access is missing rather than that nobody can tell', () => {
    const outside = file('/q/x.md', { load: { when: 'unknown' }, status: 'needs-access' })
    expect(loadSummary(outside, '/p')).toBe('Needs access')
    expect(loadReason(outside, '/p')).toMatch(/^Megatron may not read this folder/)
    const broken = file('/p/x.md', { load: { when: 'unknown' }, status: 'unreadable' })
    expect(loadSummary(broken, '/p')).toBe('Can’t be read')
  })
})

it('puts a broken import before a repeated text on the row', () => {
  expect(
    problemTag([
      { code: 'same-text', path: '/p/a.md' },
      { code: 'import-missing', path: 'b.md' }
    ])
  ).toEqual({ text: 'Import not found', isBroken: true })
  expect(problemTag([])).toBeNull()
})
