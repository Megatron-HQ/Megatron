import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readAgentInstructions } from './agent-instructions'
import { grantPath, resetGrantedPaths } from './permissions'

let folder: string
const file = (content: string | Buffer): string => {
  const path = join(folder, 'agent.md')
  writeFileSync(path, content)
  return path
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'megatron-agent-instructions-'))
  resetGrantedPaths()
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

describe('readAgentInstructions', () => {
  it('returns the instructions without the settings above them', () => {
    grantPath(folder)
    expect(readAgentInstructions(file('---\nname: a\nKEY: secret\n---\nCheck it.\n'))).toEqual({
      status: 'read',
      text: 'Check it.\n'
    })
  })

  it('reads nothing outside the allowed folders', () => {
    expect(readAgentInstructions(file('Check it.'))).toEqual({ status: 'unreadable' })
  })

  it('says why there is nothing to show', () => {
    grantPath(folder)
    expect(readAgentInstructions(join(folder, 'gone.md'))).toEqual({ status: 'missing' })
    expect(readAgentInstructions(file('x'.repeat(256 * 1024 + 1)))).toEqual({ status: 'too-large' })
    expect(readAgentInstructions(file(Buffer.from([65, 0, 66])))).toEqual({ status: 'unreadable' })
    expect(readAgentInstructions(file('---\nname: a\nKEY: secret\n'))).toEqual({
      status: 'settings-not-closed'
    })
    mkdirSync(join(folder, 'folder.md'))
    expect(readAgentInstructions(join(folder, 'folder.md'))).toEqual({ status: 'unreadable' })
  })
})
