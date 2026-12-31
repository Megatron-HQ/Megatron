import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { MARKETPLACE, e2eTest, folderContents, readJson, waitUntil } from './harness.mjs'
import { button, openSection, text } from './screen.mjs'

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

    for (const section of [
      'Overview',
      'Plugins',
      'MCP servers',
      'Configuration',
      'Usage',
      'Skills'
    ])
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

// Leaves a `claude` command running until fixture.releaseCli().
async function startHeldChange(session) {
  const { window, fixture } = session
  await session.grantProject()
  fixture.setCli('hold')
  await window.evaluate((input) => {
    window.api.disablePlugin(input).catch(() => undefined)
  }, demoInstall(fixture))
  await waitUntil(() => fixture.cliCalls().length === 1, 'the CLI to start')
}

const demoEnabled = ({ project }) =>
  readJson(join(project, '.claude', 'settings.json')).enabledPlugins[`demo@${MARKETPLACE}`]

e2eTest(
  'finishes a running change before it quits, however often it is asked',
  { plugins: [DEMO] },
  async (session) => {
    const { window, fixture } = session
    await startHeldChange(session)
    const exited = await session.startQuitting()
    await text(window, 'Finishing plugin change…').waitFor()
    await session.startQuitting()
    assert.equal(await window.getByRole('dialog').count(), 1)

    fixture.releaseCli()
    await exited()
    assert.equal(demoEnabled(fixture), false)
  }
)

e2eTest(
  'asks when a running change takes long, and can keep waiting for it',
  { plugins: [DEMO] },
  async (session) => {
    const { window, fixture } = session
    await startHeldChange(session)
    // Closing the window doesn't quit on macOS.
    const exited = await session.startQuitting({ closeWindow: process.platform === 'win32' })
    await text(window, 'A change is still running').waitFor()
    await button(window, 'Keep waiting').click()
    await text(window, 'Finishing plugin change…').waitFor()

    fixture.releaseCli()
    await exited()
    assert.equal(demoEnabled(fixture), false)
  }
)

e2eTest(
  'quits while a change still runs when the user chooses to',
  { plugins: [DEMO] },
  async (session) => {
    const { window, fixture } = session
    await startHeldChange(session)
    const exited = await session.startQuitting()
    // Megatron can be gone before Playwright sees its own click finish. exited() tells whether it
    // quit cleanly, and it would still be waiting for the change had the click not arrived.
    await button(window, 'Quit anyway')
      .click()
      .catch((error) => {
        if (!error.message.includes('has been closed')) throw error
      })
    await exited()
    assert.equal(demoEnabled(fixture), true)
  }
)

// An unpackaged build installs nothing, so what is left to see is the wait before the install.
e2eTest(
  'finishes a running change before it restarts into an update',
  { plugins: [DEMO] },
  async (session) => {
    const { window, fixture } = session
    await startHeldChange(session)
    await window.evaluate(() => window.api.installUpdate())
    await text(window, 'Finishing plugin change…').waitFor()

    fixture.releaseCli()
    await window.getByRole('dialog').waitFor({ state: 'detached' })
    assert.equal(demoEnabled(fixture), false)
  }
)

e2eTest(
  'asks in a dialog of its own when the window crashes',
  { plugins: [DEMO] },
  async (session) => {
    const { window } = session
    await startHeldChange(session)
    const exited = await session.startQuitting()
    await text(window, 'A change is still running').waitFor()
    await session.app.evaluate(({ BrowserWindow, dialog }) => {
      dialog.showMessageBox = async ({ buttons }) => ({ response: buttons.indexOf('Quit anyway') })
      BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer()
    })
    await exited()
  }
)

// Only macOS keeps running with its window closed.
if (process.platform === 'darwin')
  e2eTest(
    'asks in a dialog of its own when no window is open',
    { plugins: [DEMO] },
    async (session) => {
      await startHeldChange(session)
      await session.app.evaluate(async ({ app, BrowserWindow, dialog }) => {
        globalThis.quitQuestions = []
        dialog.showMessageBox = async ({ message, buttons }) => {
          globalThis.quitQuestions.push(message)
          return { response: buttons.indexOf('Quit anyway') }
        }
        const window = BrowserWindow.getAllWindows()[0]
        const closed = new Promise((resolve) => window.once('closed', resolve))
        window.close()
        await closed
        app.once('will-quit', () => {
          if (globalThis.quitQuestions.length !== 1) app.exit(1)
        })
      })
      const exited = await session.startQuitting()
      await exited()
    }
  )

e2eTest(
  'inspects settings without passing on a secret, storing one, or leaving the granted folders',
  {},
  async (session) => {
    const { window, fixture } = session
    const secret = 'SENTINEL-settings-secret'
    const settings = join(fixture.project, '.claude', 'settings.json')
    writeFileSync(
      settings,
      JSON.stringify({
        ...readJson(settings),
        model: 'opus',
        apiKeyHelper: `echo ${secret}`,
        env: { API_TOKEN: secret },
        permissions: { allow: [`Bash(deploy --token ${secret})`] }
      })
    )
    const before = [folderContents(fixture.config), folderContents(fixture.project)]
    const inspect = (path) => window.evaluate((folder) => window.api.inspectConfig(folder), path)

    const refused = { ok: false, reason: 'needs-access' }
    assert.deepEqual(await inspect(fixture.project), refused)

    await session.grantProject()
    const inspection = await inspect(fixture.project)
    assert.equal(inspection.ok, true)
    const model = inspection.report.settings.find(({ key }) => key === 'model')
    assert.deepEqual(model.result, { state: 'in-effect', from: [settings] })
    assert.equal(inspection.report.permissions[0].rule, 'Bash(deploy --token …)')
    assert.ok(!JSON.stringify(inspection).includes(secret))

    assert.deepEqual(await inspect(resolve(fixture.project, '..')), refused)
    assert.equal((await inspect(null)).ok, true)

    await window.evaluate((path) => window.api.revokeAllowedPath(path), fixture.project)
    await session.scansSettled()
    assert.deepEqual(await inspect(fixture.project), refused)

    await session.quit()
    assert.deepEqual([folderContents(fixture.config), folderContents(fixture.project)], before)
    for (const [path, contents] of Object.entries(folderContents(fixture.profile)))
      assert.ok(!contents.includes(secret), `${path} holds the secret`)
  }
)
