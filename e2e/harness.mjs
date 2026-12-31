// Runs the built app (out/) against invented data: its own home, Claude Code folder, profile,
// project and `claude`. Nothing here reads or changes the real ~/.claude or runs the real CLI.
import assert from 'node:assert/strict'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, relative, resolve } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron as electron } from 'playwright-core'
import { visualVerifierLaunchArgs } from '../scripts/electron/electron-launch.mjs'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const APP_ENTRY = join(REPO_ROOT, 'out', 'main', 'index.js')
const ARTIFACTS = join(REPO_ROOT, '.e2e-artifacts')
const IS_WINDOWS = process.platform === 'win32'
const LAUNCH_TIMEOUT_MS = 60_000
const WAIT_TIMEOUT_MS = 30_000
const POLL_MS = 50
const TEST_TIMEOUT_MS = 180_000
export const MARKETPLACE = 'fixture'

// Listed rather than inherited: the developer's own CLAUDE_CONFIG_DIR, tokens and PATH must never
// reach the app under test.
const INHERITED_VARIABLES = IS_WINDOWS
  ? ['SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP']
  : ['TMPDIR', 'LANG', 'USER', 'LOGNAME', 'SHELL']

export const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2))
export const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))

export async function waitUntil(read, description) {
  const deadline = Date.now() + WAIT_TIMEOUT_MS
  for (;;) {
    const value = await read()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}`)
    await delay(POLL_MS)
  }
}

export function folder(...parts) {
  const path = join(...parts)
  mkdirSync(path, { recursive: true })
  return path
}

export function writeSkill(directory, name, description) {
  writeFileSync(
    join(folder(directory), 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description}\n---\nFixture instructions for ${name}.\n`
  )
}

function installFixtureCli(root) {
  const bin = folder(root, 'bin')
  const cli = folder(bin, 'node_modules', '@anthropic-ai', 'claude-code')
  const paths = {
    logFile: join(root, 'cli-log.jsonl'),
    behaviorFile: join(root, 'cli-behavior.json'),
    releaseFile: join(root, 'cli-release'),
    signedInFile: join(root, 'cli-signed-in.json')
  }
  // Windows needs Developer Mode for a symlink. macOS needs one: a copied Homebrew Node can't find
  // the libraries it loads from beside itself.
  if (IS_WINDOWS) copyFileSync(process.execPath, join(bin, 'node.exe'))
  else symlinkSync(process.execPath, join(bin, 'node'))
  copyFileSync(join(import.meta.dirname, 'fixture-cli.mjs'), join(cli, 'cli.js'))
  writeJson(join(cli, 'package.json'), { type: 'module' })
  writeJson(join(cli, 'fixture-cli.json'), paths)
  writeJson(paths.signedInFile, {})
  return { bin, node: realpathSync(join(bin, IS_WINDOWS ? 'node.exe' : 'node')), ...paths }
}

// One plugin install per entry: { name, version, available, enabled, scope, gitCommitSha }.
function installPlugins(config, project, plugins, marketplaceSource) {
  const marketplace = folder(config, 'plugins', 'marketplaces', MARKETPLACE)
  const enabled = (matches) =>
    Object.fromEntries(
      plugins.filter(matches).map(({ name, enabled = true }) => [`${name}@${MARKETPLACE}`, enabled])
    )
  writeJson(join(config, 'settings.json'), {
    enabledPlugins: enabled(({ scope }) => scope === 'user')
  })
  writeJson(join(folder(project, '.claude'), 'settings.json'), {
    enabledPlugins: enabled(({ scope }) => scope !== 'user')
  })
  writeJson(join(folder(marketplace, '.claude-plugin'), 'marketplace.json'), {
    name: MARKETPLACE,
    plugins: plugins.map(({ name, version, available = version }) => ({ name, version: available }))
  })
  writeJson(join(config, 'plugins', 'known_marketplaces.json'), {
    [MARKETPLACE]: { source: marketplaceSource, installLocation: marketplace }
  })
  const registry = {}
  for (const { name, version, scope = 'project', gitCommitSha } of plugins) {
    const installPath = folder(config, 'plugins', 'cache', MARKETPLACE, name, version)
    writeSkill(join(installPath, 'skills', `${name}-skill`), `${name}-skill`, `From ${name}.`)
    registry[`${name}@${MARKETPLACE}`] = [
      {
        scope,
        installPath,
        version,
        ...(scope === 'user' ? {} : { projectPath: project }),
        ...(gitCommitSha ? { gitCommitSha } : {})
      }
    ]
  }
  writeJson(join(config, 'plugins', 'installed_plugins.json'), { version: 2, plugins: registry })
}

function createFixture({
  plugins = [],
  marketplaceSource,
  pathPrefix = () => [],
  prepare = () => {}
}) {
  // The long, link-free spelling: CI's temp folder is a short name on Windows and a link on macOS,
  // while child processes report the real path.
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'megatron-e2e-')))
  const home = folder(root, 'home')
  const config = folder(root, 'claude-config')
  const project = folder(root, 'fixture project')
  const cli = installFixtureCli(root)
  writeSkill(join(config, 'skills', 'global-skill'), 'global-skill', 'A fixture global skill.')
  writeSkill(
    join(project, '.claude', 'skills', 'project-skill'),
    'project-skill',
    'A fixture project skill.'
  )
  installPlugins(config, project, plugins, marketplaceSource)
  const fixture = {
    root,
    home,
    config,
    project,
    cli,
    profile: folder(root, 'profile'),
    workingDirectory: folder(root, 'working-directory'),
    // mode: 'succeed', 'fail' with a message, 'hold' until releaseCli(), or 'ignore', which exits 0
    // and changes nothing.
    setCli: (mode, message = '') => writeJson(cli.behaviorFile, { mode, message }),
    releaseCli: () => writeFileSync(cli.releaseFile, ''),
    // What finishing a sign-in in the terminal and browser leaves behind.
    signIn: (server) => writeJson(cli.signedInFile, { [server]: true }),
    // Only finished lines: a poll can land after the CLI creates the file and before it has written
    // the call.
    cliCalls: () =>
      existsSync(cli.logFile)
        ? readFileSync(cli.logFile, 'utf8')
            .split('\n')
            .slice(0, -1)
            .map((line) => JSON.parse(line))
        : []
  }
  fixture.setCli('succeed')
  const inherited = Object.entries(process.env).filter(([name]) =>
    INHERITED_VARIABLES.some((wanted) => wanted.toLowerCase() === name.toLowerCase())
  )
  fixture.environment = {
    ...Object.fromEntries(inherited),
    HOME: home,
    USERPROFILE: home,
    APPDATA: folder(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: folder(home, 'AppData', 'Local'),
    CLAUDE_CONFIG_DIR: config,
    PATH: [...pathPrefix(fixture), cli.bin].join(delimiter)
  }
  prepare(fixture)
  return fixture
}

// Every file under a folder with its content, to prove nothing changed.
export function folderContents(directory) {
  return Object.fromEntries(
    readdirSync(directory, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort()
      .map((path) => [relative(directory, path), readFileSync(path, 'utf8')])
  )
}

export function isRunning(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function assertOnlyExpectedActivity(observed, fixture) {
  const unexpected = observed.programs.filter(
    ({ program, restrictsPrivateData }) => program !== fixture.cli.node && !restrictsPrivateData
  )
  assert.deepEqual(unexpected, [], 'Megatron started an unexpected program')
  assert.deepEqual(observed.requests, [], 'Megatron made a network request')
  assert.deepEqual(observed.externalOpens, [], 'Megatron opened something outside the app')
  assert.deepEqual(observed.terminals, [], 'Megatron opened a terminal')
}

class Session {
  app
  window
  #output = []
  #pageErrors = []

  constructor(fixture) {
    this.fixture = fixture
  }

  async start({ onboarded = true } = {}) {
    const { profile, environment, workingDirectory } = this.fixture
    this.app = await electron.launch({
      args: [
        '-r',
        join(import.meta.dirname, 'observe-main.mjs'),
        ...visualVerifierLaunchArgs(APP_ENTRY, profile)
      ],
      env: environment,
      cwd: workingDirectory,
      timeout: LAUNCH_TIMEOUT_MS
    })
    const child = this.app.process()
    this.exited = new Promise((done) => child.once('exit', done))
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (chunk) => this.#output.push(chunk.toString()))
    this.window = await this.app.firstWindow()
    this.window.setDefaultTimeout(WAIT_TIMEOUT_MS)
    this.window.on('pageerror', (error) => this.#pageErrors.push(error.message))
    await this.window.waitForFunction(() => window.api !== undefined)
    if (onboarded && (await this.window.evaluate(() => window.api.getInitialOnboarding()))) {
      await this.window.evaluate(() => window.api.setOnboardingDone())
      await this.window.reload()
      await this.window.waitForFunction(() => window.api !== undefined)
    }
    return this
  }

  scansSettled() {
    return waitUntil(
      () =>
        this.window.evaluate(async () => {
          const { scanComplete, scanActivity } = await window.api.listSkills()
          return scanComplete && scanActivity === null
        }),
      'scans to finish'
    )
  }

  // Answers every native folder picker from now on; no folder means the user cancelled it.
  chooseInFolderPicker(...filePaths) {
    return this.app.evaluate(({ dialog }, paths) => {
      dialog.showOpenDialog = async () => ({ canceled: paths.length === 0, filePaths: paths })
    }, filePaths)
  }

  // Answers every native save dialog from now on; no path means the user cancelled it.
  chooseInSaveDialog(filePath = null) {
    return this.app.evaluate(({ dialog }, path) => {
      dialog.showSaveDialog = async () => ({ canceled: path === null, filePath: path ?? '' })
    }, filePath)
  }

  // Keeps copied text here instead of replacing the developer's own clipboard.
  captureClipboard() {
    return this.app.evaluate(({ clipboard }) => {
      globalThis.megatronE2eCopied = null
      clipboard.writeText = (text) => {
        globalThis.megatronE2eCopied = text
      }
    })
  }

  copiedText() {
    return this.app.evaluate(() => globalThis.megatronE2eCopied)
  }

  async grantProject() {
    await this.chooseInFolderPicker(this.fixture.project)
    await this.window.evaluate(() => window.api.pickAndAddFolders())
    await this.scansSettled()
  }

  // What was opened outside the app since the last call; quit() fails on any left unread.
  externalOpens() {
    return this.app.evaluate(() => globalThis.megatronE2eObserved.externalOpens.splice(0))
  }

  // The scripts of the terminals opened since the last call; quit() fails on any left unread.
  takeTerminals() {
    return this.app.evaluate(() => globalThis.megatronE2eObserved.terminals.splice(0))
  }

  // What Megatron opened outside itself since the last call; quit() fails on any left unread.
  takeExternalOpens() {
    return this.app.evaluate(() => globalThis.megatronE2eObserved.externalOpens.splice(0))
  }

  observed() {
    return this.app.evaluate(() => globalThis.megatronE2eObserved)
  }

  async quit() {
    const observed = await this.observed()
    await this.app.close()
    await this.#assertCleanExit(observed)
  }

  // Asks Megatron to quit, or closes its window as the title bar does, without waiting for either.
  // Resolves to a function that waits for the exit and makes the same checks as quit().
  async startQuitting({ closeWindow = false } = {}) {
    // Written at the very end, so what Megatron does while it waits is checked too.
    const observedFile = join(this.fixture.root, 'observed.json')
    await this.app.evaluate(
      ({ app, BrowserWindow }, { close, path }) => {
        app.once('quit', () =>
          process
            .getBuiltinModule('fs')
            .writeFileSync(path, JSON.stringify(globalThis.megatronE2eObserved))
        )
        setImmediate(() => (close ? BrowserWindow.getAllWindows()[0].close() : app.quit()))
      },
      { close: closeWindow, path: observedFile }
    )
    return async () => {
      await this.exited
      await this.#assertCleanExit(readJson(observedFile))
    }
  }

  async #assertCleanExit(observed) {
    assert.equal(await this.exited, 0, 'Megatron did not exit cleanly')
    this.app = undefined
    assertOnlyExpectedActivity(observed, this.fixture)
    assert.deepEqual(this.#pageErrors, [], 'The window threw an error')
    // Such a read still gets its answer, but blocks the window meanwhile.
    if (!this.historyIsDamaged)
      assert.doesNotMatch(
        this.#output.join(''),
        /\[usage-reads\] answered on the main process/,
        'A usage read failed in its worker'
      )
  }

  // Everything saved is synthetic, so CI can upload it.
  async saveArtifacts(name) {
    const target = folder(ARTIFACTS, name.replace(/[^a-z0-9]+/gi, '-').toLowerCase())
    writeFileSync(join(target, 'app-output.txt'), this.#output.join(''))
    writeJson(join(target, 'cli-calls.json'), this.fixture.cliCalls())
    await this.window
      ?.screenshot({ path: join(target, 'window.png'), timeout: 5_000 })
      .catch((error) => writeFileSync(join(target, 'screenshot-error.txt'), error.message))
    console.error(`Saved the failure's screenshot and logs to ${target}`)
  }

  async dispose() {
    this.fixture.releaseCli()
    await this.app?.close()
    await waitUntil(
      () => !this.fixture.cliCalls().some(({ pid }) => isRunning(pid)),
      'the fixture CLI to exit'
    )
    rmSync(this.fixture.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}

// `onboarded: false` leaves the welcome open, as on a first launch.
export function e2eTest(name, { onboarded, ...fixtureOptions }, body) {
  test(name, { timeout: TEST_TIMEOUT_MS }, async () => {
    assert.ok(existsSync(APP_ENTRY), 'Build the app first: npm run build')
    const session = new Session(createFixture(fixtureOptions))
    try {
      await session.start({ onboarded })
      await session.scansSettled()
      await body(session)
      if (session.app) await session.quit()
    } catch (error) {
      await session
        .saveArtifacts(name)
        .catch((saveError) => console.error(`Could not save the logs: ${saveError.message}`))
      // A crashed app can hold its folders open for a while; that must not hide why the test failed.
      await session
        .dispose()
        .catch((cleanupError) => console.error(`Cleanup also failed: ${cleanupError.message}`))
      throw error
    }
    await session.dispose()
  })
}
