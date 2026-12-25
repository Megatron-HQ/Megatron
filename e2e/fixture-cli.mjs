// Stands in for the real `claude` CLI: harness.mjs copies it to the npm layout Megatron resolves
// (node_modules/@anthropic-ai/claude-code/cli.js). It logs how it was called, then makes the same
// change to the synthetic config that Claude Code would.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const RELEASE_POLL_MS = 25
const LONGEST_HOLD_MS = 60_000

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2))

const { logFile, behaviorFile, releaseFile } = readJson(
  join(import.meta.dirname, 'fixture-cli.json')
)
const args = process.argv.slice(2)
const configFolder = process.env.CLAUDE_CONFIG_DIR
const registryPath = join(configFolder, 'plugins', 'installed_plugins.json')

function optionValue(name) {
  const index = args.indexOf(name)
  return index === -1 ? undefined : args[index + 1]
}

function settingsPath(scope) {
  if (scope === 'user') return join(configFolder, 'settings.json')
  const name = scope === 'local' ? 'settings.local.json' : 'settings.json'
  return join(process.cwd(), '.claude', name)
}

function setEnabled(id, scope, enabled) {
  const path = settingsPath(scope)
  const settings = existsSync(path) ? readJson(path) : {}
  writeJson(path, { ...settings, enabledPlugins: { ...settings.enabledPlugins, [id]: enabled } })
}

function isTarget(install, scope) {
  return (
    install.scope === scope &&
    (scope === 'user' || resolve(install.projectPath) === resolve(process.cwd()))
  )
}

function changeInstalls(id, change) {
  const registry = readJson(registryPath)
  writeJson(registryPath, {
    ...registry,
    plugins: { ...registry.plugins, [id]: change(registry.plugins[id] ?? []) }
  })
}

function availableVersion(id) {
  const [name, marketplace] = id.split('@')
  const { installLocation } = readJson(join(configFolder, 'plugins', 'known_marketplaces.json'))[
    marketplace
  ]
  const catalog = readJson(join(installLocation, '.claude-plugin', 'marketplace.json'))
  return catalog.plugins.find((plugin) => plugin.name === name).version
}

function applyCommand() {
  const [group, verb, id] = args
  const scope = optionValue('--scope')
  if (group !== 'plugin') throw new Error(`The fixture CLI does not implement: ${args.join(' ')}`)
  switch (verb) {
    case 'enable':
    case 'disable':
      return setEnabled(id, scope, verb === 'enable')
    case 'update':
      return changeInstalls(id, (installs) =>
        installs.map((install) =>
          isTarget(install, scope) ? { ...install, version: availableVersion(id) } : install
        )
      )
    case 'uninstall':
      return changeInstalls(id, (installs) =>
        installs.filter((install) => !isTarget(install, scope))
      )
    case 'marketplace':
      return undefined
    default:
      throw new Error(`The fixture CLI does not implement: ${args.join(' ')}`)
  }
}

async function holdUntilReleased() {
  const deadline = Date.now() + LONGEST_HOLD_MS
  while (!existsSync(releaseFile) && Date.now() < deadline) await delay(RELEASE_POLL_MS)
}

appendFileSync(
  logFile,
  `${JSON.stringify({ args, cwd: process.cwd(), configFolder, pid: process.pid })}\n`
)
const { mode, message } = readJson(behaviorFile)
if (mode === 'hold') await holdUntilReleased()
if (mode === 'fail') {
  console.error(message)
  process.exitCode = 1
} else if (mode !== 'ignore') applyCommand()
