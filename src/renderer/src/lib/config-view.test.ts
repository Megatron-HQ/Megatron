import { describe, expect, it } from 'vitest'
import type {
  ConfigSetting,
  PermissionRuleRow,
  SettingDefinition,
  SettingDisplay
} from '../../../shared/config-inspector'
import {
  compareWithOwn,
  definitionState,
  displayText,
  effectiveValue,
  offeredProject,
  permissionTag,
  settingSummary
} from './config-view'

const value = (text: string): SettingDisplay => ({ kind: 'value', text, redacted: false })

function definition(
  path: string,
  display: SettingDisplay,
  notes: SettingDefinition['notes'] = []
): SettingDefinition {
  return { path, scope: path === '/user' ? 'user' : 'project', display, notes }
}

function setting(
  result: ConfigSetting['result'],
  ...definitions: SettingDefinition[]
): ConfigSetting {
  return { key: 'model', result, definitions }
}

describe('displayText', () => {
  it('writes each kind of value', () => {
    expect(displayText(value('opus'))).toBe('opus')
    expect(displayText(value(''))).toBe('Empty')
    expect(displayText({ kind: 'list', items: ['a', 'b'], redacted: false })).toBe('a, b')
    expect(displayText({ kind: 'list', items: [], redacted: false })).toBe('Empty list')
    expect(displayText({ kind: 'names', names: ['Stop', 'PreToolUse'] })).toBe('Stop, PreToolUse')
    expect(displayText({ kind: 'names', names: [] })).toBe('Empty')
    expect(displayText({ kind: 'withheld' })).toBe('Set, value hidden')
  })
})

describe('effectiveValue', () => {
  it('is the winning file’s value', () => {
    const row = setting(
      { state: 'in-effect', from: ['/user'] },
      definition('/project', value('opus'), ['ignored-in-scope']),
      definition('/user', value('haiku'))
    )
    expect(effectiveValue(row)).toEqual(value('haiku'))
    expect(settingSummary(row)).toEqual({ text: 'haiku', source: 'User', isValue: true })
  })

  it('joins lists and names that combine, each entry once', () => {
    const list = (...items: string[]): SettingDisplay => ({ kind: 'list', items, redacted: false })
    const from = ['/project', '/user']
    expect(
      effectiveValue(
        setting(
          { state: 'in-effect', from },
          definition('/project', list('a', 'b')),
          definition('/user', list('b', 'c'))
        )
      )
    ).toEqual(list('a', 'b', 'c'))
    const names = setting(
      { state: 'in-effect', from },
      definition('/project', { kind: 'names', names: ['Stop'] }),
      definition('/user', { kind: 'names', names: ['Stop', 'Start'] })
    )
    expect(settingSummary(names)).toEqual({
      text: 'Stop, Start',
      source: 'Project + User',
      isValue: true
    })
  })

  it('names a source once when both local files hold a combined list', () => {
    const local = (path: string): SettingDefinition => ({
      ...definition(path, { kind: 'withheld' }),
      scope: 'local'
    })
    const row = setting({ state: 'in-effect', from: ['/a', '/b'] }, local('/a'), local('/b'))
    expect(settingSummary(row)).toEqual({
      text: 'Set, value hidden',
      source: 'Local',
      isValue: false
    })
  })

  it('claims no value where the answer is unknown or nothing applies', () => {
    const row = setting(
      { state: 'unknown', reason: 'unlisted-key' },
      definition('/user', { kind: 'withheld' })
    )
    expect(effectiveValue(row)).toBeNull()
    expect(settingSummary(row)).toEqual({ text: 'Unknown', source: 'User', isValue: false })
    expect(
      settingSummary(setting({ state: 'ignored' }, definition('/project', value('x'))))
    ).toEqual({ text: 'No effect', source: 'Project', isValue: false })
  })
})

describe('definitionState', () => {
  it('says what becomes of each file’s value', () => {
    const winner = definition('/project', value('opus'))
    const loser = definition('/user', value('haiku'))
    const ignored = definition('/other', value('x'), ['ignored-value'])
    const row = setting({ state: 'in-effect', from: ['/project'] }, winner, loser, ignored)
    expect(row.definitions.map((entry) => definitionState(row, entry))).toEqual([
      'in-effect',
      'overridden',
      'ignored'
    ])
    const unknown = setting({ state: 'unknown', reason: 'unread-source' }, winner, loser)
    expect(definitionState(unknown, winner)).toBe('undecided')
  })
})

describe('compareWithOwn', () => {
  const inEffect = (display: SettingDisplay): ConfigSetting =>
    setting({ state: 'in-effect', from: ['/user'] }, definition('/user', display))

  it('says whether the project changes the user’s own value', () => {
    expect(compareWithOwn(inEffect(value('a')), inEffect(value('a')))).toBe('same')
    expect(compareWithOwn(inEffect(value('a')), inEffect(value('b')))).toBe('different')
    expect(compareWithOwn(inEffect(value('a')), undefined)).toBe('not-set')
    // The file that would say so couldn't be read.
    expect(compareWithOwn(inEffect(value('a')), undefined, false)).toBe('unknown')
  })

  it.each<[string, SettingDisplay]>([
    ['names without their values', { kind: 'names', names: ['Stop'] }],
    ['a value with a hidden part', { kind: 'value', text: 'https://a/…', redacted: true }],
    ['a list with a hidden part', { kind: 'list', items: ['x …'], redacted: true }]
  ])('does not call %s the same unless one file sets both', (_case, display) => {
    const own = inEffect(display)
    const project = setting(
      { state: 'in-effect', from: ['/project', '/user'] },
      definition('/project', display),
      definition('/user', display)
    )
    expect(compareWithOwn(project, own)).toBe('different-file')
    expect(compareWithOwn(own, own)).toBe('same')
    expect(compareWithOwn(inEffect(value('b')), own)).toBe('different')
  })

  it('does not call a shortened value from another file the same', () => {
    const shown: SettingDisplay = { kind: 'value', text: 'https://a/…', redacted: true }
    const project = setting(
      { state: 'in-effect', from: ['/project'] },
      definition('/project', shown)
    )
    expect(compareWithOwn(project, inEffect(shown))).toBe('different-file')
  })

  it('does not call two hidden values the same, nor one it cannot decide', () => {
    const own = setting(
      { state: 'in-effect', from: ['/user'] },
      definition('/user', { kind: 'withheld' })
    )
    const project = setting(
      { state: 'in-effect', from: ['/project'] },
      definition('/project', { kind: 'withheld' })
    )
    expect(compareWithOwn(project, own)).toBe('different-file')
    expect(compareWithOwn(own, own)).toBe('same')
    const unknown = setting(
      { state: 'unknown', reason: 'unread-source' },
      definition('/user', value('a'))
    )
    expect(compareWithOwn(unknown, inEffect(value('a')))).toBe('unknown')
  })
})

describe('permissionTag', () => {
  const rule = (change: Partial<PermissionRuleRow>): PermissionRuleRow => ({
    list: 'allow',
    rule: 'Edit',
    redacted: false,
    path: '/user',
    scope: 'user',
    notes: [],
    overlaps: [],
    ...change
  })
  const overlap = (extent: 'overruled' | 'possible'): PermissionRuleRow['overlaps'][number] => ({
    list: 'deny',
    path: '/user',
    rule: 'Edit',
    extent
  })

  it('shows the note that matters most', () => {
    expect(permissionTag(rule({}))).toBeNull()
    expect(permissionTag(rule({ notes: ['unrecognized'] }))).toBe('Not recognized')
    expect(
      permissionTag(
        rule({
          overlaps: [overlap('possible'), overlap('overruled')],
          notes: ['allows-every-command']
        })
      )
    ).toBe('Overruled')
    expect(permissionTag(rule({ notes: ['waits-for-trust', 'allows-every-command'] }))).toBe(
      'Allows every command'
    )
    expect(permissionTag(rule({ overlaps: [overlap('possible')] }))).toBe('Partly overruled')
    expect(permissionTag(rule({ notes: ['waits-for-trust', 'not-compared'] }))).toBe('Not compared')
    expect(permissionTag(rule({ notes: ['waits-for-trust'] }))).toBe('Once trusted')
  })
})

describe('offeredProject', () => {
  it('falls back to the user’s own settings once the project is gone', () => {
    const projects = [{ path: 'C:\\Repo', kind: 'repository', status: 'available' } as const]
    expect(offeredProject('C:\\Repo', projects)).toBe('C:\\Repo')
    expect(offeredProject('C:\\Gone', projects)).toBeNull()
    expect(offeredProject(null, projects)).toBeNull()
  })
})
