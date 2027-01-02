// npm run bench                        the small and medium sizes
// npm run bench '--' --size large      PowerShell drops a bare --, so quote it
// npm run bench '--' --profile <folder> also writes a processor profile of every scan and query
// Everything measured is invented and lives in a temporary folder that is removed at the end. The
// real ~/.claude is never read: the measuring process gets an invented home.
import { spawn, spawnSync } from 'node:child_process'
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { arch, cpus, platform, release, tmpdir, totalmem } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { build } from 'vite'
import budgets from './budgets.json' with { type: 'json' }
import { overBudget, toMarkdown, formatMs } from './report.mjs'

const REPO_ROOT = resolve(import.meta.dirname, '..', '..')
// At least this many scans of each kind; an unsteady one is repeated (statistics.mjs).
const RUNS = { small: 3, medium: 2, large: 2, limits: 1 }
const DEFAULT_SIZES = ['small', 'medium']
const DEFAULT_OUTPUT = join(REPO_ROOT, '.bench', 'results.json')
const BYTES_PER_GB = 1024 ** 3
const REMOVE_OPTIONS = { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }

// The app's own modules. The scan worker and the queries must share one build, as in the app.
const MODULES = [
  'config-root',
  'db/agent-activity',
  'db/project-activity',
  'db/known-calls',
  'db/mcp-queries',
  'db/mcp-usage',
  'db/queries',
  'db/schema',
  'db/stale-skills',
  'db/usage-archive',
  'db/usage-report',
  'ingest/git-repos',
  'ingest/project-discovery',
  'ingest/scan-all',
  'ingest/scan-worker',
  'ingest/transcript-scanner',
  'ingest/usage-shares',
  'permissions',
  'project-identity',
  'skill-listing-budget',
  'usage-projects'
]

// Listed rather than inherited, so no Claude Code setting, token or path reaches the measured code.
const INHERITED_VARIABLES =
  process.platform === 'win32'
    ? ['SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP']
    : ['TMPDIR', 'LANG']

function readOptions() {
  const { values } = parseArgs({
    options: {
      size: { type: 'string', multiple: true, default: DEFAULT_SIZES },
      output: { type: 'string', default: DEFAULT_OUTPUT },
      profile: { type: 'string' }
    }
  })
  const sizes = values.size.flatMap((value) => value.split(','))
  const unknown = sizes.filter((size) => !Object.hasOwn(RUNS, size))
  if (unknown.length > 0)
    throw new Error(`Unknown size: ${unknown.join()}. Use ${Object.keys(RUNS).join(', ')}.`)
  return {
    sizes,
    output: resolve(values.output),
    profile: values.profile && resolve(values.profile)
  }
}

// Inside node_modules, so the built modules find better-sqlite3 and nothing lints or packages them.
async function buildModules(directory) {
  await build({
    configFile: false,
    root: REPO_ROOT,
    logLevel: 'error',
    build: {
      ssr: true,
      target: 'node22',
      outDir: directory,
      emptyOutDir: true,
      rollupOptions: {
        input: Object.fromEntries(
          MODULES.map((name) => [name.split('/').at(-1), join(REPO_ROOT, 'src/main', `${name}.ts`)])
        ),
        output: { entryFileNames: '[name].mjs', chunkFileNames: '[name]-[hash].mjs' }
      }
    }
  })
}

function measuringEnvironment(home) {
  const inherited = Object.entries(process.env).filter(([name]) =>
    INHERITED_VARIABLES.some((wanted) => wanted.toLowerCase() === name.toLowerCase())
  )
  return {
    ...Object.fromEntries(inherited),
    HOME: home,
    USERPROFILE: home,
    ELECTRON_RUN_AS_NODE: '1'
  }
}

function measure(size, { modules, workspace, profile }, onStart) {
  const root = join(workspace, size)
  const home = join(workspace, 'home')
  mkdirSync(root, { recursive: true })
  mkdirSync(home, { recursive: true })
  const resultFile = join(workspace, `${size}.json`)
  const electron = createRequire(import.meta.url)('electron')
  const child = spawn(
    electron,
    [
      ...(profile ? ['--cpu-prof', `--cpu-prof-dir=${profile}`] : []),
      join(import.meta.dirname, 'measure.mjs'),
      JSON.stringify({ modules, root, size, runs: RUNS[size], resultFile })
    ],
    { stdio: ['ignore', 'ignore', 'inherit'], env: measuringEnvironment(home), cwd: workspace }
  )
  onStart(child)
  // The scan worker logs every source to standard output, so only errors and progress are shown.
  return new Promise((done, fail) => {
    child.once('error', fail)
    child.once('exit', (code) => {
      if (code !== 0) return fail(new Error(`Measuring the ${size} size failed (${code})`))
      const result = JSON.parse(readFileSync(resultFile, 'utf8'))
      rmSync(root, REMOVE_OPTIONS)
      done(result)
    })
  })
}

// No host name, user name or path, so a result can be shared.
function describeMachine() {
  const git = spawnSync('git', ['rev-parse', '--short', 'HEAD'], {
    cwd: REPO_ROOT,
    encoding: 'utf8'
  })
  return {
    label: process.env.GITHUB_ACTIONS ? 'GitHub Actions runner' : 'Local computer',
    cpu: cpus()[0]?.model.trim() ?? 'unknown',
    cores: cpus().length,
    memoryGb: Math.round(totalmem() / BYTES_PER_GB),
    platform: platform(),
    osRelease: release(),
    arch: arch(),
    commit: git.status === 0 ? git.stdout.trim() : 'unknown',
    measuredAt: new Date().toISOString()
  }
}

async function main() {
  const { sizes, output, profile } = readOptions()
  // The long, link-free spelling: a CI temp folder can be a short name or a link.
  const workspace = realpathSync.native(mkdtempSync(join(tmpdir(), 'megatron-bench-')))
  const modules = join(REPO_ROOT, 'node_modules', '.cache', `megatron-bench-${process.pid}`)
  let child
  const cleanUp = () => {
    child?.kill()
    rmSync(modules, REMOVE_OPTIONS)
    rmSync(workspace, REMOVE_OPTIONS)
  }
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, () => {
      cleanUp()
      process.exit(1)
    })
  try {
    await buildModules(modules)
    const results = []
    for (const size of sizes)
      results.push(
        await measure(size, { modules, workspace, profile }, (started) => {
          child = started
        })
      )
    const report = { machine: describeMachine(), results }
    mkdirSync(dirname(output), { recursive: true })
    writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`)
    const markdown = toMarkdown(report, budgets)
    console.log(markdown)
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`)
    for (const result of results)
      for (const { label, medianMs, budgetMs } of overBudget(result, budgets))
        console.log(
          `Over budget, ${result.size}: ${label} took ${formatMs(medianMs)} of ${formatMs(budgetMs)}. See docs/performance.md.`
        )
  } finally {
    cleanUp()
  }
}

await main()
