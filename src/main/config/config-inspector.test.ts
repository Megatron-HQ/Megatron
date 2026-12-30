import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ConfigReport, ConfigSetting } from '../../shared/config-inspector'
import { grantPath, resetGrantedPaths, revokePath } from '../permissions'
import { copyableConfigText, inspectConfig, revealableConfigSource } from './config-inspector'

let root: string
let project: string
let userFile: string
let projectFile: string
let localFile: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'megatron-config-')))
  project = join(root, 'project')
  userFile = join(root, 'home', 'settings.json')
  projectFile = join(project, '.claude', 'settings.json')
  localFile = join(project, '.claude', 'settings.local.json')
  mkdirSync(project)
  grantPath(root)
})

afterEach(() => {
  resetGrantedPaths()
  rmSync(root, { recursive: true, force: true })
})

function write(path: string, content: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content))
}

function inspect(path: string | null = project): ConfigReport {
  const inspection = inspectConfig(path, userFile)
  if (!inspection.ok) throw new Error(inspection.reason)
  return inspection.report
}

function setting(key: string, report = inspect()): ConfigSetting {
  const found = report.settings.find((row) => row.key === key)
  if (!found) throw new Error(`${key} is not in ${report.settings.map((row) => row.key)}`)
  return found
}

describe('which value is in effect', () => {
  it('takes a single value from local over project over user, and lists all three', () => {
    write(userFile, { model: 'haiku' })
    write(projectFile, { model: 'sonnet' })
    write(localFile, { model: 'opus' })
    expect(setting('model')).toEqual({
      key: 'model',
      result: { state: 'in-effect', from: [localFile] },
      definitions: [
        { path: localFile, scope: 'local', display: shown('opus'), notes: [] },
        { path: projectFile, scope: 'project', display: shown('sonnet'), notes: [] },
        { path: userFile, scope: 'user', display: shown('haiku'), notes: [] }
      ]
    })
  })

  it('combines a list across files', () => {
    write(userFile, { claudeMdExcludes: ['a'] })
    write(localFile, { claudeMdExcludes: ['b'] })
    expect(setting('claudeMdExcludes').result).toEqual({
      state: 'in-effect',
      from: [localFile, userFile]
    })
  })

  it('takes fallbackModel whole from the highest file, unlike other lists', () => {
    write(userFile, { fallbackModel: ['opus'] })
    write(projectFile, { fallbackModel: ['haiku'] })
    expect(setting('fallbackModel').result).toEqual({ state: 'in-effect', from: [projectFile] })
  })

  it('decides each plugin, skill and variable on its own', () => {
    write(userFile, { enabledPlugins: { 'a@m': true, 'b@m': true }, env: { ONE: '1', TWO: '2' } })
    write(projectFile, { enabledPlugins: { 'a@m': false }, env: { TWO: '3' } })
    const report = inspect()
    expect(setting('enabledPlugins.a@m', report).result).toMatchObject({ from: [projectFile] })
    expect(setting('enabledPlugins.b@m', report).result).toMatchObject({ from: [userFile] })
    expect(setting('env.ONE', report).result).toMatchObject({ from: [userFile] })
    expect(setting('env.TWO', report).result).toMatchObject({ from: [projectFile] })
  })

  it('resolves a nested setting key by key', () => {
    write(userFile, { sandbox: { enabled: true, network: { httpProxyPort: 1 } } })
    write(projectFile, { sandbox: { enabled: false } })
    const report = inspect()
    expect(setting('sandbox.enabled', report).result).toMatchObject({ from: [projectFile] })
    expect(setting('sandbox.network.httpProxyPort', report).result).toMatchObject({
      from: [userFile]
    })
  })

  it.each([
    ['disableClaudeAiConnectors', true, false],
    ['disableRemoteControl', true, false],
    ['enableArtifact', false, true],
    ['maxEffortLevel', 'low', 'max'],
    ['remoteControlAtStartup', false, true]
  ])('lets the stricter %s win from a lower file', (key, strict, loose) => {
    write(userFile, { [key]: strict })
    write(localFile, { [key]: loose })
    expect(setting(key).result).toEqual({ state: 'in-effect', from: [userFile] })
  })

  it('lets the user refuse unsandboxed commands whatever a project says', () => {
    write(userFile, { sandbox: { allowUnsandboxedCommands: false } })
    write(projectFile, { sandbox: { allowUnsandboxedCommands: true } })
    expect(setting('sandbox.allowUnsandboxedCommands').result).toMatchObject({ from: [userFile] })
    write(userFile, { sandbox: { allowUnsandboxedCommands: true } })
    write(projectFile, { sandbox: { allowUnsandboxedCommands: false } })
    expect(setting('sandbox.allowUnsandboxedCommands').result).toMatchObject({
      from: [projectFile]
    })
  })
})

describe('what Claude Code ignores', () => {
  it('skips a user-only key set by a project', () => {
    write(userFile, { autoContinueAtUsageLimit: false })
    write(projectFile, { autoContinueAtUsageLimit: true })
    const row = setting('autoContinueAtUsageLimit')
    expect(row.result).toEqual({ state: 'in-effect', from: [userFile] })
    expect(row.definitions[0].notes).toEqual(['ignored-in-scope'])
  })

  it('accepts syncClaudeAiSkills from local and not from the shared file', () => {
    write(projectFile, { syncClaudeAiSkills: false })
    expect(setting('syncClaudeAiSkills').result).toEqual({ state: 'ignored' })
    write(localFile, { syncClaudeAiSkills: false })
    expect(setting('syncClaudeAiSkills').result).toMatchObject({ from: [localFile] })
  })

  it('says a managed-only key has no effect in the user’s own file', () => {
    write(userFile, { allowManagedHooksOnly: true })
    expect(setting('allowManagedHooksOnly', inspect(null)).result).toEqual({ state: 'ignored' })
  })

  it.each(['auto', 'bypassPermissions'])('skips defaultMode %s from a project', (mode) => {
    write(userFile, { permissions: { defaultMode: 'plan' } })
    write(projectFile, { permissions: { defaultMode: mode } })
    const row = setting('permissions.defaultMode')
    expect(row.result).toEqual({ state: 'in-effect', from: [userFile] })
    expect(row.definitions[0].notes).toEqual(['ignored-value'])
  })

  it('skips variables a repository may not set, except values that turn telemetry off', () => {
    const env = {
      home: '/x',
      XDG_CACHE_HOME: '/x',
      OTEL_EXPORTER_OTLP_METRICS_HEADERS: 'x',
      OTEL_LOGS_EXPORTER: 'none',
      OTEL_TRACES_EXPORTER: 'otlp',
      OTEL_LOG_USER_PROMPTS: '0',
      EDITOR: 'vi'
    }
    write(projectFile, { env })
    const report = inspect()
    const applied = Object.keys(env).filter(
      (name) => setting(`env.${name}`, report).result.state === 'in-effect'
    )
    expect(applied).toEqual(['OTEL_LOGS_EXPORTER', 'OTEL_LOG_USER_PROMPTS', 'EDITOR'])
    write(userFile, { env: { HOME: '/x', CLAUDE_CODE_RESTRICTED: '1' } })
    const own = inspect(null)
    expect(setting('env.HOME', own).result.state).toBe('in-effect')
    expect(setting('env.CLAUDE_CODE_RESTRICTED', own).result.state).toBe('ignored')
  })
})

describe('what it does not know', () => {
  it('names an unlisted key and claims nothing about it', () => {
    write(userFile, { brandNewSetting: 'SENTINEL', sandbox: { newer: 1 } })
    const report = inspect()
    expect(setting('brandNewSetting', report)).toMatchObject({
      result: { state: 'unknown', reason: 'unlisted-key' },
      definitions: [{ display: { kind: 'withheld' } }]
    })
    expect(setting('sandbox.newer', report).result).toMatchObject({ reason: 'unlisted-key' })
  })

  it.each([
    ['broken JSON', '{ "model": ', 'invalid'],
    ['JSON that is not an object', '[]', 'invalid'],
    ['a file too large to be settings', ' '.repeat(1024 * 1024 + 1) + '{}', 'over-limit']
  ])('leaves %s undecided where it could change the answer', (_case, content, status) => {
    write(userFile, { model: 'haiku', claudeMdExcludes: ['a'] })
    write(projectFile, content)
    write(localFile, { theme: 'dark' })
    const report = inspect()
    expect(report.complete).toBe(false)
    expect(report.sources.find((source) => source.path === projectFile)?.status).toBe(status)
    const unread = { state: 'unknown', reason: 'unread-source' }
    expect(setting('model', report).result).toEqual(unread)
    expect(setting('claudeMdExcludes', report).result).toEqual(unread)
    expect(setting('theme', report).result).toEqual({ state: 'in-effect', from: [localFile] })
  })

  it('stays sure where the unread file could not set the key, or could not beat the value', () => {
    write(userFile, { spellcheck: { enabled: true }, disableRemoteControl: true })
    write(projectFile, '{')
    const report = inspect()
    expect(setting('spellcheck', report).result.state).toBe('in-effect')
    expect(setting('disableRemoteControl', report).result.state).toBe('in-effect')
  })

  it('treats a missing file as an answer', () => {
    write(userFile, { model: 'haiku' })
    const report = inspect()
    expect(report.complete).toBe(true)
    expect(report.sources.map((source) => source.status)).toEqual(['missing', 'missing', 'read'])
  })

  it('does not guess how two files combine when that is not documented', () => {
    write(userFile, { statusLine: { type: 'command', command: 'a' } })
    expect(setting('statusLine').result).toMatchObject({ from: [userFile] })
    write(projectFile, { statusLine: { type: 'command', command: 'b' } })
    expect(setting('statusLine').result).toMatchObject({ reason: 'undocumented-merge' })
  })

  it('leaves effort to the model when several places set it', () => {
    write(userFile, { effortLevel: 'high' })
    expect(setting('effortLevel').result.state).toBe('in-effect')
    write(localFile, { modelSettings: { opus: { effortLevel: 'low' } } })
    expect(setting('effortLevel').result).toMatchObject({ reason: 'depends-on-model' })
    expect(setting('modelSettings').result).toMatchObject({ reason: 'depends-on-model' })
  })

  it('reports a value of the wrong shape', () => {
    write(userFile, { claudeMdExcludes: 'a', sandbox: true, enabledPlugins: ['x'] })
    const report = inspect()
    for (const key of ['claudeMdExcludes', 'sandbox', 'enabledPlugins'])
      expect(setting(key, report).result).toMatchObject({ reason: 'unexpected-value' })
  })
})

describe('which files it reads', () => {
  it('reads a nested project’s own files, not the ones of the folder above', () => {
    const nested = join(project, 'packages', 'app')
    write(projectFile, { model: 'sonnet' })
    write(join(nested, '.claude', 'settings.json'), { theme: 'dark' })
    expect(inspect(nested).settings.map((row) => row.key)).toEqual(['theme'])
  })

  it('reads only the user’s file when no project is chosen', () => {
    write(userFile, { model: 'haiku' })
    write(projectFile, { model: 'sonnet' })
    const report = inspect(null)
    expect(report.sources.map((source) => source.path)).toEqual([userFile])
    expect(report.projectPath).toBeNull()
  })

  it('refuses a folder that is not granted, or no longer is, and one that is gone', () => {
    write(projectFile, { model: 'sonnet' })
    revokePath(root)
    expect(inspectConfig(project, userFile)).toEqual({ ok: false, reason: 'needs-access' })
    grantPath(root)
    expect(inspectConfig(join(root, 'gone'), userFile)).toEqual({ ok: false, reason: 'missing' })
    expect(inspectConfig(join(project, '..', '..'), userFile)).toMatchObject({ ok: false })
  })

  it('counts the user’s folder once when it is also the project', () => {
    const home = join(root, 'person')
    userFile = join(home, '.claude', 'settings.json')
    write(userFile, { model: 'haiku' })
    expect(inspect(home).sources.map((source) => source.scope)).toEqual(['local', 'user'])
  })

  it('changes nothing on disk', () => {
    write(userFile, { model: 'haiku' })
    write(projectFile, { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'x' }] }] } })
    const listing = (): string[] => readdirSync(root, { recursive: true }).map(String).sort()
    const before = [listing(), readFileSync(userFile, 'utf8'), readFileSync(projectFile, 'utf8')]
    inspect()
    expect([listing(), readFileSync(userFile, 'utf8'), readFileSync(projectFile, 'utf8')]).toEqual(
      before
    )
  })
})

describe('revealableConfigSource', () => {
  it('allows only a file this project’s settings come from, while it exists', () => {
    write(userFile, {})
    write(projectFile, '{ broken')
    expect(revealableConfigSource(project, projectFile, userFile)).toBe(projectFile)
    expect(revealableConfigSource(project, userFile, userFile)).toBe(userFile)
    expect(revealableConfigSource(null, userFile, userFile)).toBe(userFile)

    expect(revealableConfigSource(project, localFile, userFile)).toBeNull()
    expect(revealableConfigSource(null, projectFile, userFile)).toBeNull()
    write(join(project, 'package.json'), {})
    expect(revealableConfigSource(project, join(project, 'package.json'), userFile)).toBeNull()
    revokePath(root)
    expect(revealableConfigSource(project, projectFile, userFile)).toBeNull()
    expect(revealableConfigSource(null, userFile, userFile)).toBeNull()
  })
})

describe('copyableConfigText', () => {
  const copySetting = (key: string, path = projectFile): string | null =>
    copyableConfigText(project, { kind: 'setting', key, path }, userFile)
  const copyRule = (rule: string): string | null =>
    copyableConfigText(project, { kind: 'rule', list: 'allow', rule, path: projectFile }, userFile)

  it('gives a value as its file sets it, one list entry to a line', () => {
    write(userFile, { model: 'haiku' })
    write(projectFile, { model: 'opus', claudeMdExcludes: ['drafts/**', 'vendor/**'] })
    expect(copySetting('model')).toBe('opus')
    expect(copySetting('model', userFile)).toBe('haiku')
    expect(copySetting('claudeMdExcludes')).toBe('drafts/**\nvendor/**')
  })

  it('never gives a credential, in a value or in a rule', () => {
    const secret = 'sk-ant-SENTINELSENTINELSENTINEL'
    write(projectFile, {
      env: { API_TOKEN: secret },
      permissions: { allow: [`Bash(deploy --token ${secret})`, 'Bash(npm *)'] }
    })
    expect(copySetting('env.API_TOKEN')).toBeNull()
    expect(copyRule('Bash(npm *)')).toBe('Bash(npm *)')
    expect(copyRule(`Bash(deploy --token ${secret})`)).toBeNull()
    const shown = inspect(project).permissions.find((row) => row.redacted)!.rule
    expect(shown).not.toContain(secret)
    expect(copyRule(shown)).toBe(shown)
  })

  it('gives nothing the project no longer has', () => {
    write(projectFile, { model: 'opus' })
    expect(copySetting('theme')).toBeNull()
    expect(copySetting('model', localFile)).toBeNull()
    revokePath(root)
    expect(copySetting('model')).toBeNull()
  })
})

describe('a main checkout that is not granted', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  beforeEach(() => Object.defineProperty(process, 'platform', { value: 'darwin' }))
  afterEach(() => Object.defineProperty(process, 'platform', platform))

  it('is named, and leaves what it could change undecided', () => {
    const main = join(root, 'main')
    const worktree = join(root, 'granted', 'feature')
    const admin = join(main, '.git', 'worktrees', 'feature')
    mkdirSync(admin, { recursive: true })
    write(join(worktree, '.git'), `gitdir: ${admin}\n`)
    write(join(worktree, '.claude', 'settings.json'), { model: 'opus' })
    revokePath(root)
    grantPath(join(root, 'granted'))
    grantPath(join(root, 'home'))
    const report = inspect(worktree)
    expect(report.ungrantedRoot).toBe(main)
    expect(report.sources[0]).toMatchObject({ scope: 'local', status: 'needs-access' })
    expect(setting('model', report).result).toMatchObject({ reason: 'unread-source' })
  })
})

describe('permission rules', () => {
  it('come from every file with where they were found, and not again as settings', () => {
    write(userFile, { permissions: { allow: ['Bash(git *)'], deny: ['Read(./.env)'] } })
    write(projectFile, { permissions: { ask: ['Bash(git push *)'], allow: ['Edit'] } })
    const report = inspect()
    expect(report.permissions.map((row) => [row.list, row.rule, row.path])).toEqual([
      ['deny', 'Read(./.env)', userFile],
      ['ask', 'Bash(git push *)', projectFile],
      ['allow', 'Edit', projectFile],
      ['allow', 'Bash(git *)', userFile]
    ])
    expect(report.settings).toEqual([])
  })

  it('stops at a limit and says the report is incomplete', () => {
    write(userFile, {
      permissions: { allow: Array.from({ length: 2001 }, (_, i) => `Bash(${i})`) }
    })
    const report = inspect()
    expect(report.permissions).toHaveLength(2000)
    expect(report.complete).toBe(false)
  })
})

describe('secrets', () => {
  it('never reach the report, wherever they sit', () => {
    const secret = 'SENTINEL-value'
    write(projectFile, {
      env: { API_KEY: secret, PLAIN: secret },
      apiKeyHelper: `echo ${secret}`,
      statusLine: { type: 'command', command: `curl -H "X-Api-Key: ${secret}"` },
      hooks: { Stop: [{ hooks: [{ type: 'command', command: `x --token ${secret}` }] }] },
      extraKnownMarketplaces: {
        m: { source: { url: `https://u:${secret}@h/x`, headers: secret } }
      },
      allowedHttpHookUrls: [`https://host.example/${secret}?k=${secret}`],
      pluginConfigs: { p: { options: { key: secret } } },
      permissions: { allow: [`Bash(deploy --token ${secret})`], deny: [{ rule: secret }] },
      model: `sk-ant-${secret}0123456789`,
      [`sk-ant-${secret}0123456789`]: true,
      companyAnnouncements: [`password: ${secret}`],
      unlisted: { nested: [secret] }
    })
    const text = JSON.stringify(inspect())
    expect(text).not.toContain('SENTINEL')
    expect(text).toContain('env.API_KEY')
    expect(text).toContain('https://host.example/…')
  })
})

function shown(text: string): { kind: 'value'; text: string; redacted: boolean } {
  return { kind: 'value', text, redacted: false }
}
