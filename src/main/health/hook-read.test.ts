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
  owners = { plugins: [], skills: [], agents: [] }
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

it('reads an agent’s hooks where the agent belongs', async () => {
  const one = addProject('one', {})
  const two = addProject('two', {})
  const addAgent = (name: string, projectPath: string | null): void => {
    const path = join(root, 'agents', `${name}.md`)
    mkdirSync(dirname(path), { recursive: true })
    const declared = JSON.stringify(hooks(`from-${name}`))
    writeFileSync(path, `---\nname: ${name}\ndescription: ok\nhooks: ${declared}\n---\n`)
    owners.agents.push({ agent: name, path, projectPath, mayHaveHooks: true })
  }
  addAgent('mine', null)
  addAgent('review', two)
  expect(await read([one, two])).toEqual([
    [null, 'from-user'],
    [null, 'from-mine'],
    [two, 'from-review']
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

it('reads a shared hook again in a project that turns it on', async () => {
  const plugin = join(root, 'plugin')
  const skill = join(root, 'skills', 'guard')
  write(join(plugin, 'hooks', 'hooks.json'), { hooks: hooks('from-plugin') })
  mkdirSync(skill, { recursive: true })
  writeFileSync(
    join(skill, 'SKILL.md'),
    `---\nname: guard\nhooks: ${JSON.stringify(hooks('from-skill'))}\n---\n`
  )
  owners = {
    plugins: [{ plugin: 'demo@m', installPath: plugin, projectPath: null, entry: null }],
    skills: [{ skill: 'guard', folder: skill, plugin: null, projectPath: null }],
    agents: []
  }
  write(userFile, {
    hooks: hooks('from-user'),
    enabledPlugins: { 'demo@m': false },
    skillOverrides: { guard: 'off' }
  })
  const plain = addProject('plain', {})
  const on = addProject('on', {
    enabledPlugins: { 'demo@m': true },
    skillOverrides: { guard: 'on' }
  })
  const shared = [
    [null, 'from-user'],
    [null, 'from-plugin'],
    [null, 'from-skill']
  ]
  expect(await read([plain, on])).toEqual([...shared, [on, 'from-plugin'], [on, 'from-skill']])

  // A project whose settings can't be read turned nothing on that Megatron knows of.
  const broken = addProject('broken', {})
  writeFileSync(join(broken, '.claude', 'settings.json'), '{ broken')
  expect(await read([broken])).toEqual(shared)

  write(userFile, { hooks: hooks('from-user'), disableAllHooks: true })
  expect(await read([broken])).toEqual(shared)
  write(join(on, '.claude', 'settings.json'), { disableAllHooks: false })
  expect(await read([plain, on])).toEqual([
    ...shared,
    [on, 'from-user'],
    [on, 'from-plugin'],
    [on, 'from-skill']
  ])
})

it('names the projects whose hooks it couldn’t read fully', async () => {
  const fine = addProject('fine', {})
  const broken = addProject('broken', {})
  writeFileSync(join(broken, '.claude', 'settings.json'), '{')
  const ungranted = join(dirname(root), 'never-granted')
  const incompleteIn = async (): Promise<(string | null)[]> =>
    (await readHooksForHealth([fine, broken, ungranted, join(root, 'gone')], owners, userFile))
      .incompleteIn
  expect(await incompleteIn()).toEqual([broken, ungranted])
  writeFileSync(userFile, '{')
  expect((await incompleteIn())[0]).toBeNull()
})

it('is complete when the only file it can’t read belongs to a plugin that is off', async () => {
  const plugin = join(root, 'plugin')
  mkdirSync(join(plugin, 'hooks'), { recursive: true })
  writeFileSync(join(plugin, 'hooks', 'hooks.json'), '{ broken')
  owners.plugins = [{ plugin: 'demo@m', installPath: plugin, projectPath: null, entry: null }]
  write(userFile, { enabledPlugins: { 'demo@m': false } })
  const on = addProject('on', { enabledPlugins: { 'demo@m': true } })
  const broken = addProject('broken', {})
  writeFileSync(join(broken, '.claude', 'settings.json'), '{ broken')
  expect((await readHooksForHealth([], owners, userFile)).complete).toBe(true)
  const { complete, unread } = await readHooksForHealth([on, broken], owners, userFile)
  expect(complete).toBe(false)
  expect(unread.map(({ project, source, state }) => [project, source.kind, state])).toEqual([
    [null, 'plugin', 'plugin-off'],
    [on, 'plugin', 'active'],
    [broken, 'settings', 'unknown']
  ])
})

it('reads a web hook that a project turns on, though an allowlist may stop it', async () => {
  const plugin = join(root, 'plugin')
  write(join(plugin, 'hooks', 'hooks.json'), { hooks: { Stop: [{ hooks: [{ type: 'http' }] }] } })
  owners.plugins = [{ plugin: 'demo@m', installPath: plugin, projectPath: null, entry: null }]
  write(userFile, { allowedHttpHookUrls: [], enabledPlugins: { 'demo@m': false } })
  const on = addProject('on', { enabledPlugins: { 'demo@m': true } })
  const plain = addProject('plain', {})
  const { hooks: found } = await readHooksForHealth([on, plain], owners, userFile)
  expect(found.map(({ project, hook }) => [project, hook.state])).toEqual([
    [null, 'plugin-off'],
    [on, 'unknown']
  ])
})
