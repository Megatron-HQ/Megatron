import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { grantPath, readAllowedDirectory, readAllowedFile, resetGrantedPaths } from '../permissions'
import { readJson } from './claude-settings'
import { readStatusOf, scanIssueForRead } from './read-status'

let root: string
let granted: string
let denied: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'megatron-read-status-')))
  granted = join(root, 'granted')
  denied = join(root, 'denied')
  for (const folder of [granted, denied]) {
    mkdirSync(folder)
    writeFileSync(join(folder, 'settings.json'), '{}')
  }
  grantPath(granted)
})

afterEach(() => {
  resetGrantedPaths()
  rmSync(root, { recursive: true, force: true })
})

describe('a source read from disk', () => {
  it('is read, with nothing to report', () => {
    const path = join(granted, 'settings.json')
    expect(readStatusOf(path, readJson(path))).toBe('read')
    expect(scanIssueForRead(path, readJson(path))).toBeNull()
  })

  it('is missing, with nothing to report, when a granted folder does not hold it', () => {
    const path = join(granted, 'absent.json')
    expect(readStatusOf(path, readJson(path))).toBe('missing')
    expect(scanIssueForRead(path, readJson(path))).toBeNull()
  })

  it.each(['settings.json', 'absent.json'])(
    'needs access in an ungranted folder, whether or not %s exists',
    (name) => {
      const path = join(denied, name)
      expect(readStatusOf(path, readJson(path))).toBe('needs-access')
      expect(scanIssueForRead(path, readJson(path))).toEqual({ code: 'permission_required', path })
    }
  )

  it('is invalid when its JSON does not parse', () => {
    const path = join(granted, 'broken.json')
    writeFileSync(path, '{')
    expect(readStatusOf(path, readJson(path))).toBe('invalid')
    expect(scanIssueForRead(path, readJson(path))).toEqual({ code: 'settings_invalid', path })
  })

  it('is unreadable when something other than a file is there', () => {
    const path = join(granted, 'folder.json')
    mkdirSync(path)
    expect(readStatusOf(path, readJson(path))).toBe('unreadable')
    expect(scanIssueForRead(path, readJson(path))).toEqual({ code: 'source_unavailable', path })
  })

  it('is over the limit when the file is larger than the read allows', () => {
    const path = join(granted, 'settings.json')
    const read = readAllowedFile(path, 1)
    expect(readStatusOf(path, read)).toBe('over-limit')
    expect(scanIssueForRead(path, read)).toEqual({ code: 'scan_limit', path })
  })

  it('takes a folder listing too', () => {
    expect(readStatusOf(granted, readAllowedDirectory(granted))).toBe('read')
    expect(readStatusOf(denied, readAllowedDirectory(denied))).toBe('needs-access')
  })
})

describe('results a small fixture cannot produce', () => {
  it('reports a JSON file over the limit as such, not as unreadable', () => {
    const path = join(granted, 'settings.json')
    const read = { status: 'unavailable', reason: 'scan_limit' } as const
    expect(scanIssueForRead(path, read)).toEqual({ code: 'scan_limit', path })
  })

  it('names the folder an unapproved link leads to', () => {
    const path = join(granted, 'agent.md')
    const target = join(denied, 'agent.md')
    const read = { status: 'unavailable', reason: 'unapproved', target } as const
    expect(readStatusOf(path, read)).toBe('needs-access')
    expect(scanIssueForRead(path, read)).toEqual({ code: 'link_unapproved', path, target: denied })
  })
})
