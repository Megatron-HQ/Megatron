import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { delimiter, join } from 'path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resolveClaudeCommand } from './claude-cli'

// Creating a link to a real network share needs a server, so only where the link leads is faked.
const links = vi.hoisted(() => new Map<string, string>())
vi.mock('fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('fs')>()
  const localCopy = (path: unknown): unknown =>
    [...links].find(([, target]) => target === path)?.[0] ?? path
  return {
    ...fs,
    realpathSync: Object.assign(
      (path: string) => links.get(path) ?? fs.realpathSync(path),
      fs.realpathSync
    ),
    statSync: (path: string) => fs.statSync(localCopy(path) as string)
  }
})

let root: string
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'megatron-network-cli-')))
})
afterEach(() => {
  links.clear()
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

it.runIf(process.platform === 'win32')(
  'skips a program whose local path is a link to a network share',
  () => {
    const linked = join(root, 'linked')
    const local = join(root, 'local')
    mkdirSync(linked)
    mkdirSync(local)
    writeFileSync(join(linked, 'claude.exe'), 'on a share')
    writeFileSync(join(local, 'claude.exe'), 'on this computer')
    vi.stubEnv('PATH', [linked, local].join(delimiter))
    expect(resolveClaudeCommand()?.executable).toBe(join(linked, 'claude.exe'))

    links.set(join(linked, 'claude.exe'), '\\\\server\\share\\claude.exe')
    expect(resolveClaudeCommand()?.executable).toBe(join(local, 'claude.exe'))
  }
)
