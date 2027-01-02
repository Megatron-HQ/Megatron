import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defaultConfigRoot, grantPath, resetGrantedPaths, setClaudeConfig } from '../permissions'
import { memoryFolderName } from './auto-memory'
import { createInstructionFiles, type InstructionFiles } from './listed-file'

let root: string
let project: string
let files: InstructionFiles
let showsAutoMemory: boolean

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'megatron-listed-')))
  const home = join(root, 'home')
  project = join(root, 'repo')
  mkdirSync(project)
  setClaudeConfig(defaultConfigRoot(home))
  grantPath(project)
  showsAutoMemory = false
  files = createInstructionFiles(() => showsAutoMemory, { home })
})

afterEach(() => {
  resetGrantedPaths()
  setClaudeConfig(defaultConfigRoot(homedir()))
  rmSync(root, { recursive: true, force: true })
})

function write(path: string, content: string | Buffer = 'Use tabs.'): string {
  const file = join(root, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
  return file
}

it('lists files below the project too', async () => {
  const nested = write('repo/web/CLAUDE.md')
  const inspection = await files.inspect(project)
  expect(inspection).toMatchObject({ ok: true, report: { files: [{ path: nested }] } })
})

describe('auto-memory', () => {
  it('stays closed until the user turns it on, and again once turned off', async () => {
    const note = write(`home/.claude/projects/${memoryFolderName(project)}/memory/MEMORY.md`)
    expect(await files.inspect(project)).toMatchObject({
      report: { autoMemory: { status: 'not-shown' } }
    })
    expect(files.read(project, note)).toEqual({ status: 'missing' })

    showsAutoMemory = true
    expect(await files.inspect(project)).toMatchObject({
      report: { autoMemory: { status: 'shown', index: { path: note } } }
    })
    expect(files.read(project, note)).toEqual({ status: 'read', text: 'Use tabs.' })
    expect(files.revealable(project, note)).toBe(note)

    showsAutoMemory = false
    expect(files.read(project, note)).toEqual({ status: 'missing' })
    expect(files.revealable(project, note)).toBeNull()
  })

  it('belongs to a project, so the user’s own files have none', async () => {
    showsAutoMemory = true
    expect(await files.inspect(null)).toMatchObject({ report: { autoMemory: null } })
  })
})

describe('opening one file', () => {
  it('gives its whole text, settings block included', async () => {
    const rule = write('repo/.claude/rules/r.md', '---\npaths: src/**\n---\nUse tabs.')
    await files.inspect(project)
    expect(files.read(project, rule)).toEqual({
      status: 'read',
      text: '---\npaths: src/**\n---\nUse tabs.'
    })
    expect(files.revealable(project, rule)).toBe(rule)
  })

  it('refuses a readable file that the project’s last list didn’t hold', async () => {
    const shared = write('repo/CLAUDE.md')
    const other = write('repo/.env', 'TOKEN=1')
    expect(files.read(project, shared)).toEqual({ status: 'missing' })
    await files.inspect(project)
    expect(files.read(project, shared).status).toBe('read')
    expect(files.read(null, shared)).toEqual({ status: 'missing' })
    expect(files.read(project, other)).toEqual({ status: 'missing' })
    expect(files.revealable(project, other)).toBeNull()
  })

  it('stops once the folder’s access is taken away', async () => {
    const shared = write('repo/CLAUDE.md')
    await files.inspect(project)
    resetGrantedPaths()
    expect(files.read(project, shared).status).not.toBe('read')
    expect(files.revealable(project, shared)).toBeNull()
    await files.inspect(project)
    grantPath(project)
    expect(files.read(project, shared)).toEqual({ status: 'missing' })
  })

  it('never opens a listed import from a folder Megatron may not read', async () => {
    write('repo/CLAUDE.md', '@../secret.md')
    const secret = write('secret.md', 'token')
    await files.inspect(project)
    expect(files.read(project, secret)).toEqual({ status: 'unreadable' })
    expect(files.revealable(project, secret)).toBeNull()
  })

  it.each([
    ['too-large', 'a'.repeat(256 * 1024 + 1)],
    ['unreadable', Buffer.from([0x61, 0, 0x62])]
  ])('says a file is %s', async (status, content) => {
    const file = write('repo/CLAUDE.md', content)
    await files.inspect(project)
    expect(files.read(project, file)).toEqual({ status })
  })
})
