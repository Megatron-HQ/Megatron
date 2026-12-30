import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SQUIRREL_GLOB = {
  reason: 'legacy glob used only by the unused Squirrel.Windows target',
  dependency: 'glob',
  paths: ['node_modules/glob', 'node_modules/rimraf/node_modules/glob'],
  consumers: {
    glob: 'rimraf',
    rimraf: 'temp',
    temp: 'electron-winstaller',
    'electron-winstaller': 'electron-builder-squirrel-windows'
  }
}

// Accepts every advisory for one installed copy, whatever its severity, while no other copy or
// consumer is affected. node-gyp streams official Node headers into tar.extract() during npm ci. tar 8
// requires an input or file argument and breaks that install on both platforms, and the
// advisories of December 2026 are fixed only in tar 8. Listed one by one, each new one blocked every PR
// and the release build until someone added it.
const ACCEPTED_COPIES = [
  {
    reason: 'tar 7 required by node-gyp for streamed Node header extraction',
    dependency: 'tar',
    paths: ['node_modules/node-gyp/node_modules/tar'],
    consumers: { tar: 'node-gyp' }
  }
]

// `npm audit` has no way to accept a single advisory, so a fix-less advisory in dev tooling would
// otherwise force the whole gate down to `high` and hide future moderate issues in runtime deps.
// Every entry here is an advisory with no fixed version reachable from our dependency tree.
export const ACCEPTED = {
  // ponytail: fixed only in minimatch 11.x, which no consumer accepts yet (ESLint 9 and 10,
  // typescript-eslint, eslint-plugin-react, and electron-builder via glob/dir-compare/filelist).
  // Only lint/build tooling matches trusted repo globs, and the bug needs optimizationLevel >= 2.
  // Delete this entry once the script warns that the advisory is no longer reported.
  'GHSA-g3hv-75wg-m249': 'minimatch globparts amplification; no fix reachable from dev tooling',
  // Same as above for minimatch.escape(): fixed only past 11.0.7, while typescript-eslint pins 10.x
  // and electron-builder's dir-compare/filelist/glob pin 3.x, 5.x and 9.x. npm's only "fix" is a
  // downgrade to electron-builder 25. Lint and build globs are the repo's own, never user input.
  'GHSA-c859-jr93-m5j4': 'minimatch.escape() mismatch; no fix reachable from dev tooling',
  // Electron Builder loads Squirrel only for a target Megatron does not ship. The scoped check
  // below requires npm to report just its legacy glob, so other consumers still fail the audit.
  'GHSA-c6wh-w8c3-cv3g': SQUIRREL_GLOB
}

const SEVERITIES = ['info', 'low', 'moderate', 'high', 'critical']
const advisoryId = (url) => url.slice(url.lastIndexOf('/') + 1)

function affectsOnly({ dependency, paths, consumers }, { vulnerabilities }) {
  const nodes = vulnerabilities[dependency]?.nodes
  return (
    nodes?.length === 1 &&
    paths.includes(nodes[0]) &&
    Object.entries(consumers).every(([name, consumer]) => {
      const effects = vulnerabilities[name]?.effects
      return effects?.length === 1 && effects[0] === consumer
    })
  )
}

// Why an advisory is accepted, or undefined when it isn't.
function acceptedReason(source, report, accepted) {
  const id = advisoryId(source.url)
  const copy = ACCEPTED_COPIES.find(({ dependency }) => dependency === source.name)
  if (copy && affectsOnly(copy, report)) return copy.reason
  if (!Object.hasOwn(accepted, id)) return undefined
  const exception = accepted[id]
  if (typeof exception === 'string') return exception
  return affectsOnly(exception, report) ? exception.reason : undefined
}

// String `via` entries name another vulnerable package whose own advisory is already listed.
const advisoriesIn = (report) =>
  Object.values(report.vulnerabilities).flatMap(({ via }) =>
    via.filter((source) => typeof source !== 'string')
  )

export function blockingAdvisories(report, accepted = ACCEPTED) {
  if (!report?.vulnerabilities)
    throw new Error(
      `npm did not return an audit report: ${JSON.stringify(report?.error ?? report)}`
    )
  const blocking = new Map()
  for (const source of advisoriesIn(report)) {
    const id = advisoryId(source.url)
    if (acceptedReason(source, report, accepted) !== undefined) continue
    if (SEVERITIES.indexOf(source.severity) < SEVERITIES.indexOf('moderate')) continue
    blocking.set(id, `${source.name} (${source.severity}) ${id}: ${source.title}`)
  }
  return [...blocking.values()]
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // npm's own CLI script, run under this Node, avoids needing a shell for npm.cmd on Windows.
  if (!process.env.npm_execpath) throw new Error('Run this through npm: npm run audit:deps')
  const { stdout } = spawnSync(process.execPath, [process.env.npm_execpath, 'audit', '--json'], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024
  })
  const report = JSON.parse(stdout)
  const blocking = blockingAdvisories(report)

  const reported = new Map(advisoriesIn(report).map((source) => [advisoryId(source.url), source]))
  for (const [id, source] of reported) {
    const reason = acceptedReason(source, report, ACCEPTED)
    if (reason !== undefined) console.log(`Accepted: ${id} (${source.severity}; ${reason})`)
  }
  for (const id of Object.keys(ACCEPTED))
    if (!reported.has(id))
      console.log(
        `Warning: ${id} is no longer reported; remove it from ACCEPTED in scripts/audit.mjs`
      )

  for (const line of blocking) console.error(`Blocking: ${line}`)
  console.log(`${blocking.length} blocking advisories at moderate or above`)
  process.exitCode = blocking.length > 0 ? 1 : 0
}
