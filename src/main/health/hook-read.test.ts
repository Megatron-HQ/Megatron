import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { HookOwners } from '../config/hook-inspector'
import { grantPath, resetGrantedPaths } from '../permissions'
import { readHooksForHealth } from './hook-read'

let root: string
let userFile: string
let owners: HookOwners

const hooks = (command: string): object => ({ Stop: [{ hooks: [{ type: 'command', command }] }] })
function write(path: string, content: object): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(content))
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'megatron-hook-read-')))
  userFile = join(root, 'home', 'settings.json')
  owners = { plugins: [], skills: [] }
  grantPath(root)
  write(userFile, { hooks: hooks('from-user') })
})
afterEach(() => {
  resetGrantedPaths()
  rmSync(root, { recursive: true, force: true })
})

function addProject(name: string, content: object): string {
  const path = join(root, name)
  write(join(path, '.claude', 'settings.json'), content)
  return path
}
const read = async (projects: string[]): Promise<[string | null, string][]> => {
  const { hooks: found } = await readHooksForHealth(projects, owners, userFile)
  return found.map(({ project, hook }) => [
    project,
    hook.target.type === 'command' ? hook.target.program : ''
  ])
}

it('reads what every project shares once, then what each project adds', async () => {
  const one = addProject('one', { hooks: hooks('from-one') })
  const two = addProject('two', { hooks: hooks('from-two') })
  const plugin = join(root, 'plugin')
  write(join(plugin, 'hooks', 'hooks.json'), { hooks: hooks('from-plugin') })
  owners.plugins = [
    { plugin: 'shared@m', installPath: plugin, projectPath: null, entry: null },
    { plugin: 'only-two@m', installPath: plugin, projectPath: two, entry: null }
  ]
  expect(await read([one, two])).toEqual([
    [null, 'from-user'],
    [null, 'from-plugin'],
    [one, 'from-one'],
    [two, 'from-two'],
    [two, 'from-plugin']
  ])
})

it('is incomplete when a project can’t be read, but not when it is gone', async () => {
  const complete = async (projects: string[]): Promise<boolean> =>
    (await readHooksForHealth(projects, owners, userFile)).complete
  expect(await complete([join(root, 'gone')])).toBe(true)
  expect(await complete([join(dirname(root), 'never-granted')])).toBe(false)
  const broken = addProject('broken', {})
  writeFileSync(join(broken, '.claude', 'settings.json'), '{ broken')
  expect(await complete([broken])).toBe(false)
})
