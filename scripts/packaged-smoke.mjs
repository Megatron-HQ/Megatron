// Manual check of the packaged Windows app (`npx electron-builder --dir` first): the fused executable
// starts and its ASAR worker fills the index. e2e/ covers the unpackaged build's behavior.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import Database from 'better-sqlite3'

if (process.platform !== 'win32') throw new Error('This check requires Windows.')
const root = mkdtempSync(join(tmpdir(), 'megatron-packaged-smoke-'))
const packagedProfile = join(root, 'profile')
const claudeFolder = join(root, 'claude-config')
const skill = join(claudeFolder, 'skills', 'packaged-smoke')
for (const directory of [packagedProfile, skill]) mkdirSync(directory, { recursive: true })
writeFileSync(join(skill, 'SKILL.md'), '---\nname: packaged-smoke\ndescription: Fixture.\n---\n')
let output = ''
const processHandle = spawn(
  resolve('dist/win-unpacked/Megatron.exe'),
  [`--user-data-dir=${packagedProfile}`, '--in-process-gpu'],
  {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, CLAUDE_CONFIG_DIR: claudeFolder }
  }
)
processHandle.stdout.on('data', (chunk) => {
  output += chunk.toString()
})
processHandle.stderr.on('data', (chunk) => {
  output += chunk.toString()
})
let database
try {
  const deadline = Date.now() + 60_000
  let indexed = false
  while (Date.now() < deadline) {
    if (processHandle.exitCode !== null)
      throw new Error(`Packaged app exited (${processHandle.exitCode})`)
    try {
      database = new Database(join(packagedProfile, 'megatron.db'), {
        readonly: true,
        fileMustExist: true
      })
      const count = database.prepare('SELECT COUNT(*) AS count FROM skills').get().count
      indexed = count > 0
    } catch (error) {
      if (
        !['SQLITE_CANTOPEN', 'SQLITE_BUSY'].includes(error.code) &&
        !/Cannot open database|no such table/.test(error.message)
      )
        throw error
    } finally {
      database?.close()
      database = undefined
    }
    if (indexed) break
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  assert.ok(indexed, 'Packaged worker did not populate the isolated index')
  assert.doesNotMatch(
    output,
    /Unable to load preload|ERR_FILE_NOT_FOUND|scan failed|Failed to load URL/
  )
  console.log(
    'Packaged Windows smoke passed: fused executable starts and its ASAR worker populates SQLite.'
  )
} finally {
  processHandle.kill()
  if (processHandle.exitCode === null)
    await new Promise((resolve) => processHandle.once('exit', resolve))
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
