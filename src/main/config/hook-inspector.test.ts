import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HookRow, HooksReport } from '../../shared/hook-inspector'
import { grantPath, resetGrantedPaths, revokePath } from '../permissions'
import { inspectHooks, revealableHookSource, type HookOwners } from './hook-inspector'

let root: string
let project: string
let userFile: string
let projectFile: string
let localFile: string
let plugin: string
let owners: HookOwners

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'megatron-hooks-')))
  project = join(root, 'project')
  userFile = join(root, 'home', 'settings.json')
  projectFile = join(project, '.claude', 'settings.json')
  localFile = join(project, '.claude', 'settings.local.json')
  plugin = join(root, 'plugin')
  mkdirSync(project)
  grantPath(root)
  owners = { plugins: [], skills: [], agents: [] }
})

afterEach(() => {
  resetGrantedPaths()
  rmSync(root, { recursive: true, force: true })
})

function write(path: string, content: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content))
}

const run = (command: string, more: object = {}): object => ({ type: 'command', command, ...more })
const on = (event: string, ...handlers: object[]): object => ({ [event]: [{ hooks: handlers }] })

function inspect(path: string | null = project): HooksReport {
  const inspection = inspectHooks(path, owners, userFile)
  if (!inspection.ok) throw new Error(inspection.reason)
  return inspection.report
}
const programs = (hooks: HookRow[]): string[] =>
  hooks.map(({ target }) => (target.type === 'command' ? target.program : target.type))

function installPlugin(projectPath: string | null = null): void {
  owners.plugins.push({ plugin: 'demo@team', installPath: plugin, projectPath, entry: null })
}
function addSkill(
  name: string,
  frontmatter: string,
  more: Partial<HookOwners['skills'][0]> = {}
): void {
  const folder = join(root, 'skills', name)
  write(join(folder, 'SKILL.md'), `---\nname: ${name}\n${frontmatter}\n---\nBody`)
  owners.skills.push({ skill: name, folder, plugin: null, projectPath: null, ...more })
}
function addAgent(
  name: string,
  frontmatter: string,
  more: Partial<HookOwners['agents'][0]> = {}
): string {
  const folder = more.projectPath ? join(more.projectPath, '.claude') : root
  const path = more.path ?? join(folder, 'agents', `${name}-${owners.agents.length}.md`)
  write(path, `---\nname: ${name}\n${frontmatter}\n---\nBody`)
  owners.agents.push({ agent: name, path, projectPath: null, mayHaveHooks: true, ...more })
  return path
}
const SKILL_HOOKS =
  'hooks:\n  Stop:\n    - hooks:\n        - type: command\n          command: from-skill'

describe('where hooks come from', () => {
  it('adds up every settings file, instead of letting one replace another', () => {
    write(userFile, { hooks: on('Stop', run('from-user')) })
    write(projectFile, { hooks: on('Stop', run('from-project')) })
    write(localFile, { hooks: on('SessionStart', run('from-local')) })
    const { hooks, complete, unread } = inspect()
    expect(programs(hooks)).toEqual(['from-local', 'from-project', 'from-user'])
    expect(hooks.map(({ source }) => source)).toEqual([
      { kind: 'settings', scope: 'local', path: localFile },
      { kind: 'settings', scope: 'project', path: projectFile },
      { kind: 'settings', scope: 'user', path: userFile }
    ])
    expect(hooks.every(({ state }) => state === 'active')).toBe(true)
    expect([complete, unread]).toEqual([true, []])
    expect(programs(inspect(null).hooks)).toEqual(['from-user'])
  })

  it('reads a plugin’s hooks file, its manifest and its marketplace entry', () => {
    write(join(plugin, 'hooks', 'hooks.json'), { hooks: on('Stop', run('from-file')) })
    write(join(plugin, '.claude-plugin', 'plugin.json'), {
      name: 'demo',
      hooks: ['./more.json', on('Stop', run('inline'))]
    })
    write(join(plugin, 'more.json'), { hooks: on('Stop', run('from-more')) })
    const entry = {
      value: { hooks: on('Stop', run('from-entry')) },
      path: join(root, 'market.json')
    }
    owners.plugins.push({ plugin: 'demo@team', installPath: plugin, projectPath: null, entry })
    const { hooks } = inspect()
    expect(programs(hooks).sort()).toEqual(['from-entry', 'from-file', 'from-more', 'inline'])
    expect(hooks[0].source).toEqual({
      kind: 'plugin',
      plugin: 'demo@team',
      path: join(plugin, 'hooks', 'hooks.json')
    })
  })

  it('reads skill frontmatter, which runs only once the skill is used', () => {
    addSkill('guard', SKILL_HOOKS)
    addSkill('plain', 'description: none')
    const [hook, ...rest] = inspect().hooks
    expect(rest).toEqual([])
    expect(hook).toMatchObject({
      state: 'after-skill',
      source: { kind: 'skill', skill: 'guard', plugin: null }
    })
  })

  it('reads agent frontmatter as Claude Code repairs it, which runs only with its agent', () => {
    const path = addAgent('review', `description: Use this: often\n${SKILL_HOOKS}`)
    addAgent('plain', 'description: none', { mayHaveHooks: false })
    const [hook, ...rest] = inspect().hooks
    expect(rest).toEqual([])
    expect(hook).toMatchObject({
      state: 'with-agent',
      source: { kind: 'agent', agent: 'review', path }
    })
    expect(revealableHookSource(project, path, owners, userFile)).toBe(path)
  })

  it('leaves out an agent of the user that the project replaces with its own', () => {
    const own = addAgent('review', SKILL_HOOKS)
    addAgent('review', 'description: ok', { projectPath: project, mayHaveHooks: false })
    expect(inspect().hooks).toEqual([])
    expect(inspect(null).hooks.map(({ source }) => source.path)).toEqual([own])
  })

  it('keeps the user’s agent when only a package inside the project replaces it', () => {
    const own = addAgent('review', SKILL_HOOKS)
    addAgent('review', 'description: ok', {
      path: join(project, 'packages', 'web', '.claude', 'agents', 'review.md'),
      projectPath: project,
      mayHaveHooks: false
    })
    expect(inspect().hooks.map(({ source }) => source.path)).toEqual([own])
  })

  it('leaves out plugins and skills that belong to another project', () => {
    write(join(plugin, 'hooks', 'hooks.json'), { hooks: on('Stop', run('from-plugin')) })
    installPlugin(join(root, 'elsewhere'))
    addSkill('guard', SKILL_HOOKS, { projectPath: join(root, 'elsewhere') })
    expect(inspect().hooks).toEqual([])
    owners.plugins[0].projectPath = project
    owners.skills[0].projectPath = project
    expect(inspect().hooks).toHaveLength(2)
    expect(inspect(null).hooks).toEqual([])
  })
})

describe('whether a hook runs', () => {
  it('says which file turns every hook off, by settings precedence', () => {
    write(join(plugin, 'hooks', 'hooks.json'), { hooks: on('Stop', run('from-plugin')) })
    installPlugin()
    write(userFile, { disableAllHooks: true, hooks: on('Stop', run('from-user')) })
    expect(inspect().turnedOffBy).toBe(userFile)
    expect(inspect().hooks.map(({ state }) => state)).toEqual(['hooks-off', 'hooks-off'])
    write(projectFile, { disableAllHooks: false })
    expect(inspect().turnedOffBy).toBeNull()
    expect(inspect().hooks.map(({ state }) => state)).toEqual(['active', 'active'])
  })

  it('follows the project’s own answer for a plugin or a skill that is switched off', () => {
    write(join(plugin, 'hooks', 'hooks.json'), { hooks: on('Stop', run('from-plugin')) })
    installPlugin()
    addSkill('guard', SKILL_HOOKS)
    addSkill('bundled', SKILL_HOOKS, { plugin: 'demo@team' })
    write(projectFile, {
      enabledPlugins: { 'demo@team': false },
      skillOverrides: { guard: 'off' }
    })
    const states = (path: string | null): string[] => inspect(path).hooks.map(({ state }) => state)
    expect(states(project)).toEqual(['plugin-off', 'skill-off', 'plugin-off'])
    expect(states(null)).toEqual(['active', 'after-skill', 'after-skill'])
  })

  it('knows a nested skill by the name its settings use, not the longer one it is listed by', () => {
    const folder = join(project, 'apps', 'web', '.claude', 'skills', 'deploy')
    addSkill('deploy', SKILL_HOOKS, { projectPath: project })
    write(join(folder, 'SKILL.md'), `---\nname: deploy\n${SKILL_HOOKS}\n---\nBody`)
    owners.skills.push({
      skill: 'apps/web:deploy',
      folder,
      plugin: null,
      projectPath: project
    })
    write(projectFile, { skillOverrides: { deploy: 'off' } })
    expect(inspect().hooks.map(({ state }) => state)).toEqual(['skill-off', 'skill-off'])
  })

  it('does not claim to know when a file that decides it cannot be read', () => {
    write(userFile, { hooks: on('Stop', run('from-user')) })
    write(projectFile, '{ broken')
    const { hooks, complete, unread } = inspect()
    expect(hooks.map(({ state }) => state)).toEqual(['unknown'])
    expect(complete).toBe(false)
    expect(unread).toEqual([
      {
        source: { kind: 'settings', scope: 'project', path: projectFile },
        status: 'invalid',
        state: 'unknown'
      }
    ])
  })

  it('does not guess whether an address is on the HTTP allowlist', () => {
    write(userFile, {
      allowedHttpHookUrls: ['https://a.example/*'],
      hooks: on('Stop', { type: 'http', url: 'https://b.example/x' }, run('check'))
    })
    expect(inspect().hooks.map(({ state }) => state)).toEqual(['unknown', 'active'])
  })
})

describe('sources that cannot be read', () => {
  it('lists a broken plugin or skill file instead of reporting no hooks', () => {
    write(join(plugin, 'hooks', 'hooks.json'), '{ broken')
    installPlugin()
    addSkill('guard', 'hooks: [unclosed')
    addSkill('no-hooks', 'description: [unclosed')
    const { hooks, unread, complete } = inspect()
    expect([hooks, complete]).toEqual([[], false])
    expect(unread.map(({ source, status }) => [source.kind, status])).toEqual([
      ['plugin', 'invalid'],
      ['skill', 'invalid']
    ])
  })

  it('misses nothing by a file whose plugin or skill is off, and still lists it', () => {
    write(join(plugin, 'hooks', 'hooks.json'), '{ broken')
    installPlugin()
    addSkill('guard', 'hooks: [unclosed')
    write(projectFile, {
      enabledPlugins: { 'demo@team': false },
      skillOverrides: { guard: 'off' }
    })
    expect(inspect()).toMatchObject({
      complete: true,
      unread: [{ state: 'plugin-off' }, { state: 'skill-off' }]
    })
    expect(inspect(null)).toMatchObject({
      complete: false,
      unread: [{ state: 'active' }, { state: 'after-skill' }]
    })
  })

  it('names a marketplace whose hooks for a plugin could not be read', () => {
    const unreadPath = join(root, 'marketplace.json')
    owners.plugins.push({
      plugin: 'demo@team',
      installPath: plugin,
      projectPath: null,
      entry: { unreadPath, status: 'over-limit' }
    })
    expect(inspect()).toMatchObject({
      complete: false,
      unread: [{ source: { plugin: 'demo@team', path: unreadPath }, status: 'over-limit' }]
    })
  })

  it('needs access to the project, and notices when it is gone', () => {
    expect(inspectHooks(join(root, 'gone'), owners, userFile)).toEqual({
      ok: false,
      reason: 'missing'
    })
    revokePath(root)
    expect(inspectHooks(project, owners, userFile)).toEqual({ ok: false, reason: 'needs-access' })
  })
})

describe('an agent whose hooks cannot be read', () => {
  it('is listed, unless it has none', () => {
    const path = addAgent('torn', 'description: "open\nhooks:\n  Stop: x')
    addAgent('note', 'description: "open')
    addAgent('empty', 'description: ok\nhooks:')
    const { hooks, unread, complete } = inspect()
    expect(hooks).toEqual([])
    expect(unread.map(({ source, status }) => [source.path, status])).toEqual([[path, 'invalid']])
    expect(complete).toBe(false)
  })
})

describe('the script a hook runs', () => {
  const scriptOf = (command: string, path: string | null = project): unknown => {
    write(userFile, { hooks: on('Stop', run(command)) })
    const [{ script, problems }] = inspect(path).hooks
    return [script, problems.map(({ code }) => code)]
  }

  it('is checked only where Megatron may read', () => {
    write(join(project, 'hooks', 'here.sh'), '')
    expect(scriptOf('"$CLAUDE_PROJECT_DIR"/hooks/here.sh')).toEqual(['found', []])
    expect(scriptOf('bash "${CLAUDE_PROJECT_DIR}/hooks/gone.sh"')).toEqual([
      'missing',
      ['script-missing']
    ])
    expect(scriptOf(`bash "${join(project, 'nowhere', 'gone.sh')}"`)).toEqual([
      'missing',
      ['script-missing']
    ])
    // Outside every grant, relative to an unknown folder, built from a variable, or no project.
    expect(scriptOf('bash /somewhere/else.sh')).toEqual(['not-checked', []])
    expect(scriptOf('bash hooks/here.sh')).toEqual(['not-checked', []])
    expect(scriptOf('bash "$OTHER/hooks/here.sh"')).toEqual(['not-checked', []])
    expect(scriptOf('bash "$CLAUDE_PROJECT_DIR/hooks/here.sh"', null)).toEqual(['not-checked', []])
    expect(scriptOf('prettier --write .')).toEqual([null, []])
  })

  it('is found in the plugin it ships with', () => {
    write(join(plugin, 'scripts', 'format.sh'), '')
    write(join(plugin, 'hooks', 'hooks.json'), {
      hooks: on(
        'Stop',
        run('${CLAUDE_PLUGIN_ROOT}/scripts/format.sh', { args: [] }),
        run('${CLAUDE_PLUGIN_ROOT}/scripts/gone.sh', { args: [] })
      )
    })
    installPlugin()
    expect(inspect().hooks.map(({ script }) => script)).toEqual(['found', 'missing'])
  })
})

it('notes a hook copied between settings files, but not between a file and a plugin', () => {
  write(userFile, { hooks: on('Stop', run('same'), run('different')) })
  write(projectFile, { hooks: on('Stop', run('same')) })
  write(join(plugin, 'hooks', 'hooks.json'), { hooks: on('Stop', run('different')) })
  installPlugin()
  expect(inspect().hooks.map(({ problems }) => problems.map(({ code }) => code))).toEqual([
    ['runs-once-with-copy'],
    ['runs-once-with-copy'],
    [],
    []
  ])
})

it('reveals only a file the project’s hooks really come from', () => {
  const file = join(plugin, 'hooks', 'hooks.json')
  write(file, { hooks: on('Stop', run('from-plugin')) })
  installPlugin()
  expect(revealableHookSource(project, file, owners, userFile)).toBe(file)
  expect(revealableHookSource(project, join(plugin, 'other.json'), owners, userFile)).toBeNull()
  write(file, '{ broken')
  expect(revealableHookSource(project, file, owners, userFile)).toBe(file)
  rmSync(file)
  expect(revealableHookSource(project, file, owners, userFile)).toBeNull()
})

it('sends no command, argument, address or prompt text', () => {
  const secret = 'SENTINEL-hook-secret'
  write(userFile, {
    hooks: on(
      'PreToolUse',
      run(`curl -H "X-Key: ${secret}" https://x.example/${secret}`),
      { type: 'http', url: `https://x.example/${secret}`, headers: { 'X-Key': secret } },
      { type: 'prompt', prompt: secret },
      { type: 'mcp_tool', server: 's', tool: 't', input: { key: secret } }
    )
  })
  expect(inspect().hooks).toHaveLength(4)
  expect(JSON.stringify(inspect())).not.toContain('SENTINEL')
})
