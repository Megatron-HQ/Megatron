import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defaultConfigRoot, grantPath, resetGrantedPaths, setClaudeConfig } from '../permissions'
import { inspectProjectInstructions, readInstruction, revealableInstruction } from './listed-file'

let root: string
let home: string
let project: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'megatron-listed-')))
  home = join(root, 'home')
  project = join(root, 'repo')
  mkdirSync(project)
  setClaudeConfig(defaultConfigRoot(home))
  grantPath(project)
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
  const inspection = await inspectProjectInstructions(project, { home })
  expect(inspection).toMatchObject({ ok: true, report: { files: [{ path: nested }] } })
})

describe('opening one file', () => {
  it('gives its whole text, settings block included', async () => {
    const rule = write('repo/.claude/rules/r.md', '---\npaths: src/**\n---\nUse tabs.')
    expect(await readInstruction(project, rule, { home })).toEqual({
      status: 'read',
      text: '---\npaths: src/**\n---\nUse tabs.'
    })
    expect(await revealableInstruction(project, rule, { home })).toBe(rule)
  })

  it('refuses a readable file that the project’s list doesn’t hold', async () => {
    write('repo/CLAUDE.md')
    const other = write('repo/.env', 'TOKEN=1')
    expect(await readInstruction(project, other, { home })).toEqual({ status: 'missing' })
    expect(await revealableInstruction(project, other, { home })).toBeNull()
  })

  it('never opens a listed import from a folder Megatron may not read', async () => {
    write('repo/CLAUDE.md', '@../secret.md')
    const secret = write('secret.md', 'token')
    expect(await readInstruction(project, secret, { home })).toEqual({ status: 'unreadable' })
    expect(await revealableInstruction(project, secret, { home })).toBeNull()
  })

  it.each([
    ['too-large', 'a'.repeat(256 * 1024 + 1)],
    ['unreadable', Buffer.from([0x61, 0, 0x62])]
  ])('says a file is %s', async (status, content) => {
    const file = write('repo/CLAUDE.md', content)
    expect(await readInstruction(project, file, { home })).toEqual({ status })
  })
})
