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

// node-gyp streams official Node headers into tar.extract() during npm ci. tar 8 requires an
// input or file argument and breaks that install on both platforms. Only node-gyp keeps tar 7.
const NODE_GYP_TAR = {
  reason: 'tar 7 required by node-gyp for streamed Node header extraction',
  dependency: 'tar',
  paths: ['node_modules/node-gyp/node_modules/tar'],
  consumers: { tar: 'node-gyp' }
}
const NODE_GYP_TAR_ADVISORIES = [
  'GHSA-25mm-r35j-6hgm',
  'GHSA-mhqm-9wj8-w7r4',
  'GHSA-jmj2-9c5q-vw73',
  'GHSA-hqgx-p3r3-2cfg',
  'GHSA-gvrf-jx37-rjv5',
  'GHSA-6wwr-g865-f46r',
  'GHSA-4pf9-5fpx-xmr6',
  'GHSA-3wwj-8j6r-q339',
  'GHSA-98v3-7xjr-fg83',
  'GHSA-wpwg-r92p-fjjh',
  'GHSA-rgjp-p5j7-w36x',
  'GHSA-qv2w-fc3h-pm27',
  'GHSA-p96f-8xj2-g85p',
  'GHSA-mpg7-vg3p-wc3m',
  'GHSA-ffhw-4r4q-5cwv',
  'GHSA-7c32-79xj-j3jp',
  'GHSA-72fp-85cc-g945',
  'GHSA-xm6h-2993-3ch9',
  'GHSA-9hmx-4f52-v64x',
  'GHSA-9239-v992-p74f',
  'GHSA-5qxq-cgm8-6j7r',
  'GHSA-343g-5v7x-x325',
  'GHSA-5vw7-xqq4-x9hg',
  'GHSA-5mp5-f8vr-fwgg',
  'GHSA-qm2x-gh7j-rqqf',
  'GHSA-8282-h5g3-523j',
  'GHSA-844h-fxvq-x544',
  'GHSA-p4w4-63wp-74wq',
  'GHSA-fv35-hr65-fh5c'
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
  'GHSA-c6wh-w8c3-cv3g': SQUIRREL_GLOB,
  ...Object.fromEntries(NODE_GYP_TAR_ADVISORIES.map((id) => [id, NODE_GYP_TAR]))
}

const SEVERITIES = ['info', 'low', 'moderate', 'high', 'critical']
const advisoryId = (url) => url.slice(url.lastIndexOf('/') + 1)

function isAccepted(id, report, accepted) {
  if (!Object.hasOwn(accepted, id)) return false
  const exception = accepted[id]
  if (typeof exception === 'string') return true

  const { vulnerabilities } = report
  const nodes = vulnerabilities[exception.dependency]?.nodes
  return (
    nodes?.length === 1 &&
    exception.paths.includes(nodes[0]) &&
    Object.entries(exception.consumers).every(([dependency, consumer]) => {
      const effects = vulnerabilities[dependency]?.effects
      return effects?.length === 1 && effects[0] === consumer
    })
  )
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
    if (isAccepted(id, report, accepted)) continue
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

  const reported = new Set(advisoriesIn(report).map((source) => advisoryId(source.url)))
  for (const [id, exception] of Object.entries(ACCEPTED)) {
    if (!reported.has(id)) {
      console.log(
        `Warning: ${id} is no longer reported; remove it from ACCEPTED in scripts/audit.mjs`
      )
    } else if (isAccepted(id, report, ACCEPTED)) {
      const reason = typeof exception === 'string' ? exception : exception.reason
      console.log(`Accepted: ${id} (${reason})`)
    }
  }

  for (const line of blocking) console.error(`Blocking: ${line}`)
  console.log(`${blocking.length} blocking advisories at moderate or above`)
  process.exitCode = blocking.length > 0 ? 1 : 0
}
