import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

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
  // cross-spawn (critical): command injection when spawning a Windows batch file, fixed only in
  // cross-spawn 8, while ESLint 9 and electron-builder 26.18 (builder-util, @electron/rebuild) pin
  // ^7. Both spawn fixed tool commands with arguments from the repo and electron-builder.yml, never
  // from users, and it is absent from the packaged app (`npm ls cross-spawn --omit=dev` is empty).
  'GHSA-ghv9-86vm-4v8m': 'cross-spawn Windows batch injection; fix only in 8.x, dev tooling only',
  // tar: every 7.x release is affected and the fixes ship only in tar 8, which no consumer accepts
  // yet: electron-builder 26.18 (app-builder-lib) and node-gyp 13 (via @electron/rebuild) pin
  // ^7.5.7. These are real extraction flaws, including symlink and PAX tricks that write outside
  // the extraction folder, but tar is build tooling only: never in the packaged app (`npm ls tar
  // --omit=dev` is empty), and it only unpacks archives the build fetches from official sources
  // over HTTPS (Electron, Node headers). npm's own installs use npm's bundled tar, not this one.
  // Revisit if the build ever unpacks a user- or third-party-supplied archive.
  'GHSA-25mm-r35j-6hgm': 'tar sync extraction hang; fix only in tar 8, build tooling only',
  'GHSA-mhqm-9wj8-w7r4': 'tar nested symlink containment bypass; fix only in tar 8, build only',
  'GHSA-jmj2-9c5q-vw73': 'tar linkpath "/." containment bypass; fix only in tar 8, build only',
  'GHSA-hqgx-p3r3-2cfg':
    'tar backslash symlink escape (non-Windows); fix only in tar 8, build only',
  'GHSA-gvrf-jx37-rjv5': 'tar lexical ".." symlink escape; fix only in tar 8, build only',
  'GHSA-6wwr-g865-f46r': 'tar nested symlink target escape; fix only in tar 8, build only',
  'GHSA-4pf9-5fpx-xmr6': 'tar symlink chain escape; fix only in tar 8, build only',
  'GHSA-3wwj-8j6r-q339': 'tar chained symlink containment bypass; fix only in tar 8, build only',
  'GHSA-98v3-7xjr-fg83': 'tar async extraction deadlock; fix only in tar 8, build only',
  'GHSA-wpwg-r92p-fjjh': 'tar NUL-byte name differential; fix only in tar 8, build only',
  'GHSA-rgjp-p5j7-w36x': 'tar PAX newline record injection; fix only in tar 8, build only',
  'GHSA-qv2w-fc3h-pm27': 'tar PAX size framing differential; fix only in tar 8, build only',
  'GHSA-p96f-8xj2-g85p': 'tar PAX size file smuggling; fix only in tar 8, build only',
  'GHSA-mpg7-vg3p-wc3m': 'tar PAX newline attribute forgery; fix only in tar 8, build only',
  'GHSA-ffhw-4r4q-5cwv': 'tar global PAX linkpath injection; fix only in tar 8, build only',
  'GHSA-7c32-79xj-j3jp': 'tar path-reservation CPU/memory blowup; fix only in tar 8, build only',
  'GHSA-72fp-85cc-g945': 'tar zstd magic header crash; fix only in tar 8, build only',
  'GHSA-ph3c-p786-j4rp': 'tar non-finite PAX size crash; fix only in tar 8, build only',
  'GHSA-xm6h-2993-3ch9': 'tar symlink linkpath memory amplification; fix only in tar 8, build only',
  'GHSA-9hmx-4f52-v64x': 'tar unbounded decompression buffering; fix only in tar 8, build only'
}

const SEVERITIES = ['info', 'low', 'moderate', 'high', 'critical']
const advisoryId = (url) => url.slice(url.lastIndexOf('/') + 1)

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
    if (id in accepted) continue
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
  for (const id of Object.keys(ACCEPTED))
    console.log(
      reported.has(id)
        ? `Accepted: ${id} (${ACCEPTED[id]})`
        : `Warning: ${id} is no longer reported; remove it from ACCEPTED in scripts/audit.mjs`
    )

  for (const line of blocking) console.error(`Blocking: ${line}`)
  console.log(`${blocking.length} blocking advisories at moderate or above`)
  process.exitCode = blocking.length > 0 ? 1 : 0
}
