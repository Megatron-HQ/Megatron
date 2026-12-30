import Store from 'electron-store'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ThemeStore } from '../theme'
import {
  dismissalOf,
  dismissFinding,
  readDismissals,
  restoreFinding,
  settleDismissals
} from './dismissals'

const HOME = 'usage-history.db'
const WORK = 'usage-history-0123456789abcdef.db'
const A = 'broken-file-paths:aaaaaaaaaaaaaaaa'
const B = 'unused-skills:bbbbbbbbbbbbbbbb'
const ONE = '1111111111111111'
const TWO = '2222222222222222'
const NOW = new Date('2026-12-30T12:00:00.000Z')

let directory: string
let store: ThemeStore
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'megatron-dismissals-'))
  store = new Store({ name: 'preferences', cwd: directory })
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

const acknowledge = (id: string, facts: string[], folder = HOME): void =>
  dismissFinding(store, folder, { id, facts, until: null })
const hides = (id: string, facts: string[], now = NOW): boolean =>
  dismissalOf({ id, facts }, readDismissals(store, HOME), now) !== null

describe('acknowledging', () => {
  it('hides the facts that were shown, and any part of them', () => {
    acknowledge(A, [ONE, TWO])
    expect(hides(A, [ONE, TWO])).toBe(true)
    expect(hides(A, [TWO])).toBe(true)
    expect(hides(B, [ONE])).toBe(false)
  })

  it('shows the finding again once it holds a fact that was not there', () => {
    acknowledge(A, [ONE])
    expect(hides(A, [ONE, TWO])).toBe(false)
  })

  it('stays in the folder it was made in', () => {
    acknowledge(A, [ONE], WORK)
    expect(readDismissals(store, HOME)).toEqual([])
    acknowledge(B, [TWO])
    expect(readDismissals(store, WORK).map(({ id }) => id)).toEqual([A])
  })

  it('replaces an earlier choice for the same finding', () => {
    dismissFinding(store, HOME, { id: A, facts: [ONE], until: '2026-12-31T12:00:00.000Z' })
    acknowledge(A, [TWO])
    expect(readDismissals(store, HOME)).toEqual([{ id: A, facts: [TWO], until: null }])
  })

  it('can be undone', () => {
    acknowledge(A, [ONE])
    acknowledge(B, [ONE])
    restoreFinding(store, HOME, A)
    expect(readDismissals(store, HOME).map(({ id }) => id)).toEqual([B])
  })

  it('refuses the 1001st instead of forgetting an earlier one', () => {
    const id = (n: number): string => `unused-skills:${n.toString(16).padStart(16, '0')}`
    store.set('healthDismissals', {
      [HOME]: Array.from({ length: 1000 }, (_, n) => ({ id: id(n), facts: [ONE], until: null }))
    })
    expect(() => acknowledge(A, [ONE])).toThrow(/too many/i)
    acknowledge(id(3), [TWO])
    expect(readDismissals(store, HOME)).toHaveLength(1000)
  })
})

describe('snoozing', () => {
  it('ends at its time', () => {
    dismissFinding(store, HOME, { id: A, facts: [ONE], until: '2026-12-31T12:00:00.000Z' })
    expect(hides(A, [ONE])).toBe(true)
    expect(hides(A, [ONE], new Date('2026-12-31T11:59:59.999Z'))).toBe(true)
    expect(hides(A, [ONE], new Date('2026-12-31T12:00:00.000Z'))).toBe(false)
  })
})

describe('after a complete scan', () => {
  it('forgets a finding that is gone, so it shows if it ever returns', () => {
    acknowledge(A, [ONE])
    acknowledge(B, [ONE])
    settleDismissals(store, HOME, [{ id: B, facts: [ONE] }], () => true)
    expect(readDismissals(store, HOME).map(({ id }) => id)).toEqual([B])
  })

  it('forgets a fact that is gone', () => {
    acknowledge(A, [ONE, TWO])
    settleDismissals(store, HOME, [{ id: A, facts: [TWO] }], () => true)
    expect(hides(A, [TWO])).toBe(true)
    expect(hides(A, [ONE, TWO])).toBe(false)
  })

  it('keeps what the scan cannot speak for, and what another folder holds', () => {
    acknowledge(A, [ONE])
    acknowledge(B, [ONE])
    acknowledge(A, [ONE], WORK)
    settleDismissals(store, HOME, [], (id) => id !== B)
    expect(readDismissals(store, HOME).map(({ id }) => id)).toEqual([B])
    expect(readDismissals(store, WORK)).toHaveLength(1)
  })
})

describe('reading what is stored', () => {
  it('drops anything malformed and keeps the rest', () => {
    const good = { id: A, facts: [ONE], until: null }
    store.set('healthDismissals', {
      [HOME]: [
        null,
        'text',
        { ...good, id: 'C:\\some\\path' },
        { ...good, facts: 'x' },
        { ...good, facts: [42] },
        { ...good, facts: [] },
        { ...good, until: 'soon' },
        good,
        { ...good, facts: [TWO] }
      ]
    } as never)
    expect(readDismissals(store, HOME)).toEqual([good])
  })

  it('reads nothing from a damaged preference, and can still write', () => {
    for (const damaged of ['text', [], { [HOME]: 'text' }]) {
      store.set('healthDismissals', damaged as never)
      expect(readDismissals(store, HOME)).toEqual([])
    }
    acknowledge(A, [ONE])
    expect(readDismissals(store, HOME)).toHaveLength(1)
  })
})
