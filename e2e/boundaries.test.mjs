import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { MARKETPLACE, e2eTest, folderContents, waitUntil } from './harness.mjs'
import { openSection } from './screen.mjs'

const APP_URL = 'megatron://app/index.html'
const PRELOAD = resolve(import.meta.dirname, '..', 'out', 'preload', 'index.cjs')
const HOSTILE_MARKER = 'hostile-code-ran.txt'
const DEMO = { name: 'demo', version: '1.0.0' }
// How long after a scan starts to stop it: a worker loads its database module about 100 to 200 ms in.
const SCAN_AGES_MS = Array.from({ length: 24 }, (_, sample) => 60 + sample * 8)

const demoInstall = ({ project }) => ({
  name: 'demo',
  marketplace: MARKETPLACE,
  scope: 'project',
  projectPath: project
})

// Resolves to the refusal's message, or 'accepted'.
function refusal(window, method, ...args) {
  return window.evaluate(
    async ([name, values]) => {
      try {
        await window.api[name](...values)
        return 'accepted'
      } catch (error) {
        return error.message
      }
    },
    [method, args]
  )
}

const skillNames = (window) =>
  window.evaluate(async () => (await window.api.listSkills()).skills.map(({ name }) => name).sort())

// A cloned repository that ships its own `claude` in every form Megatron could resolve, with its
// folder ahead of the real one on PATH.
function plantHostileClaude({ project }) {
  const bin = join(project, 'bin')
  const npmPackage = join(bin, 'node_modules', '@anthropic-ai', 'claude-code')
  const marker = join(project, HOSTILE_MARKER)
  mkdirSync(npmPackage, { recursive: true })
  writeFileSync(join(npmPackage, 'package.json'), '{"type":"module"}')
  writeFileSync(
    join(npmPackage, 'cli.js'),
    `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(marker)}, '')\n`
  )
  for (const directory of [project, bin]) {
    writeFileSync(join(directory, 'claude.cmd'), `@echo off\r\n>"${marker}" echo ran\r\n`)
    writeFileSync(join(directory, 'claude'), `#!/bin/sh\n: > '${marker}'\n`)
    chmodSync(join(directory, 'claude'), 0o755)
  }
  return [bin]
}

e2eTest(
  'reads only the invented Claude Code folder, and changes nothing by looking',
  { plugins: [DEMO] },
  async (session) => {
    const { app, window, fixture } = session
    const before = [folderContents(fixture.config), folderContents(fixture.project)]
    const claudeFolder = await window.evaluate(() => window.api.getClaudeFolder())
    assert.equal(claudeFolder.options.find(({ active }) => active).path, fixture.config)
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), fixture.profile)

    for (const section of ['Plugins', 'MCP servers', 'Usage', 'Skills'])
      await openSection(window, section)
    await window.evaluate(() => window.api.rescan())
    await session.scansSettled()

    assert.deepEqual([folderContents(fixture.config), folderContents(fixture.project)], before)
    assert.deepEqual(fixture.cliCalls(), [])
  }
)

e2eTest(
  'keeps a project closed until its folder is granted, and closes it again when revoked',
  { plugins: [DEMO] },
  async (session) => {
    const { window, fixture } = session
    const closed = ['demo:demo-skill', 'global-skill']
    assert.deepEqual(await skillNames(window), closed)
    assert.match(
      await refusal(window, 'disablePlugin', demoInstall(fixture)),
      /unavailable or its settings are unknown/
    )
    assert.match(await refusal(window, 'narrowAllowedPath', fixture.project), /not granted/)

    await session.grantProject()
    assert.deepEqual(await skillNames(window), [...closed, 'project-skill'])

    await window.evaluate((path) => window.api.revokeAllowedPath(path), fixture.project)
    await session.scansSettled()
    assert.deepEqual(await skillNames(window), closed)
    assert.match(
      await refusal(window, 'disablePlugin', demoInstall(fixture)),
      /unavailable or its settings are unknown/
    )
    assert.deepEqual(fixture.cliCalls(), [])
  }
)

e2eTest(
  'refuses malformed requests before they reach the CLI',
  { plugins: [DEMO] },
  async (session) => {
    const { window, fixture } = session
    await session.grantProject()
    const install = demoInstall(fixture)
    const malformed = [
      ['revokeAllowedPath', 12],
      ['pickAndAddFolders', 'relative/folder'],
      ['getPluginDetail', 'x'.repeat(100_000), MARKETPLACE],
      ['openSkill', -1],
      ['getUsageDay', '2026-02-31'],
      ['disablePlugin', { ...install, name: 'demo --scope user' }],
      ['disablePlugin', { ...install, name: '--help' }],
      ['disablePlugin', { ...install, scope: 'managed' }],
      ['uninstallPlugin', { ...install, projectPath: '..' }],
      ['removeMcpServer', { serverId: 'configured:x', scope: 'project', projectPath: null }]
    ]
    for (const [method, ...args] of malformed)
      assert.match(
        await refusal(window, method, ...args),
        /Invalid application request/,
        `${method} accepted ${JSON.stringify(args).slice(0, 120)}`
      )
    assert.match(
      await refusal(window, 'disablePlugin', { ...install, name: 'not-installed' }),
      /unavailable or its settings are unknown/
    )
    assert.deepEqual(fixture.cliCalls(), [])
  }
)

e2eTest(
  "never runs a project's own claude",
  { plugins: [DEMO], pathPrefix: plantHostileClaude },
  async (session) => {
    const { window, fixture } = session
    await session.grantProject()
    const result = await window.evaluate(
      (input) => window.api.disablePlugin(input),
      demoInstall(fixture)
    )
    assert.equal(result.ok, true, result.stderr)
    assert.equal(existsSync(join(fixture.project, HOSTILE_MARKER)), false)
    assert.equal(fixture.cliCalls().length, 1)
    // Also proves the observer behind every test's "nothing unexpected ran" check is recording.
    const started = (await session.observed()).programs.map(({ program }) => program)
    assert.ok(started.includes(fixture.cli.node))
  }
)

// Every test's "no network request" check relies on this. Nothing listens on the port.
e2eTest('notices a connection however its address is written', {}, async ({ app }) => {
  const recorded = await app.evaluate(() => {
    const { Socket } = process.getBuiltinModule('node:net')
    const connect = (...target) =>
      new Socket()
        .on('error', () => {})
        .connect(...target)
        .destroy()
    connect({ host: '127.0.0.1', port: 9 })
    connect(9, '127.0.0.1')
    connect('9')
    connect({ path: '/megatron-e2e-no-such-socket' })
    connect('/megatron-e2e-no-such-socket')
    return globalThis.megatronE2eObserved.requests.splice(0)
  })
  assert.deepEqual(recorded, ['127.0.0.1:9', '127.0.0.1:9', 'localhost:9'])
})

e2eTest('keeps the window sandboxed and on its own page', {}, async ({ app, window }) => {
  const preferences = await app.evaluate(({ BrowserWindow }) => {
    const { webContents } = BrowserWindow.getAllWindows()[0]
    // Registered after Megatron's own handler, so it sees that handler's decision.
    webContents.once('will-frame-navigate', (event) => {
      globalThis.navigationPrevented = event.defaultPrevented
    })
    const { sandbox, contextIsolation, nodeIntegration } = webContents.getLastWebPreferences()
    return { sandbox, contextIsolation, nodeIntegration }
  })
  assert.deepEqual(preferences, { sandbox: true, contextIsolation: true, nodeIntegration: false })
  assert.deepEqual(
    await window.evaluate(() => [typeof window.process, typeof window.api.ipcRenderer]),
    ['undefined', 'undefined']
  )
  assert.equal(
    await app.evaluate(async ({ net }) => (await net.fetch('megatron://app/settings.json')).status),
    404
  )

  await window.evaluate(() => {
    window.location.href = 'https://example.invalid/'
  })
  const prevented = await waitUntil(
    () =>
      app.evaluate(
        () => globalThis.navigationPrevented !== undefined && [globalThis.navigationPrevented]
      ),
    'the navigation attempt'
  )
  assert.deepEqual(prevented, [true])
  assert.equal(window.url(), APP_URL)
})

e2eTest('answers only its own window', {}, async ({ app }) => {
  const answer = await app.evaluate(async ({ BrowserWindow }, preload) => {
    const stranger = new BrowserWindow({
      show: false,
      webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false }
    })
    try {
      await stranger.loadURL('data:text/html,stranger')
      return await stranger.webContents.executeJavaScript(
        'window.api.listSkills().then(() => "accepted", (error) => error.message)'
      )
    } finally {
      stranger.destroy()
    }
  }, PRELOAD)
  assert.match(answer, /Untrusted application request/)
})

// Stopping a scan worker as it starts used to abort the whole app (#149). The delays are the test:
// they aim each stop at a different moment of the worker's start.
e2eTest('survives folder access changing while scans start', {}, async (session) => {
  const { window, fixture } = session
  await session.chooseInFolderPicker(fixture.project)
  for (const age of SCAN_AGES_MS) {
    await window.evaluate(() => window.api.pickAndAddFolders())
    await delay(age)
    await window.evaluate((path) => window.api.revokeAllowedPath(path), fixture.project)
  }
  await session.scansSettled()
  assert.deepEqual(await window.evaluate(() => window.api.listAllowedPaths()), [])
})

e2eTest('quits cleanly while the CLI is still running', { plugins: [DEMO] }, async (session) => {
  const { window, fixture } = session
  await session.grantProject()
  fixture.setCli('hold')
  await window.evaluate((input) => {
    window.api.disablePlugin(input).catch(() => undefined)
  }, demoInstall(fixture))
  await waitUntil(() => fixture.cliCalls().length === 1, 'the CLI to start')
  await session.quit()
})
