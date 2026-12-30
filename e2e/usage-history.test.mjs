import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import packageJson from '../package.json' with { type: 'json' }
import { e2eTest, waitUntil } from './harness.mjs'
import { button, openSection, text } from './screen.mjs'
import { writePromptHistory, writeTrackedSession } from './usage-fixture.mjs'

const PROMPTS = 3
const RESPONSES = 2
const DAMAGED = 'damaged '.repeat(4096)

const prepare = (fixture) => {
  writePromptHistory(fixture)
  writeTrackedSession(fixture)
}
const backupPath = ({ root }) => join(root, 'usage backup.db')
const archiveFiles = ({ profile }) =>
  readdirSync(profile).filter((name) => name.startsWith('usage-history'))
const archivePath = (fixture) =>
  join(
    fixture.profile,
    archiveFiles(fixture).find((name) => name.endsWith('.db'))
  )

function inDatabase(path, run) {
  const database = new Database(path)
  try {
    return run(database)
  } finally {
    database.close()
  }
}
const recorded = (path) =>
  inDatabase(path, (database) => ({
    prompts: database.prepare('SELECT SUM(copies) FROM history_prompts').pluck().get() ?? 0,
    responses: database.prepare('SELECT COUNT(*) FROM history_turns').pluck().get()
  }))

// What Claude Code does to old sessions, so only the archive or a backup still holds them.
function deleteClaudeHistory({ config }) {
  rmSync(join(config, 'history.jsonl'))
  rmSync(join(config, 'projects'), { recursive: true })
}

const openUsageHistorySettings = (window) => button(window, 'Settings').click()
const confirmation = (window, title) => window.getByRole('dialog', { name: title })

async function backUp(session) {
  await session.chooseInSaveDialog(backupPath(session.fixture))
  await openUsageHistorySettings(session.window)
  await text(session.window, 'No backup yet.').waitFor()
  await button(session.window, 'Back up…').click()
  await text(session.window, 'Backup saved.').waitFor()
  await session.window.getByText('Last backup just now.').waitFor()
}

async function restart(session, whileClosed) {
  await session.quit()
  whileClosed(session.fixture)
  await session.start()
  await session.scansSettled()
}

e2eTest('backs up, restores after a loss and undoes it', { prepare }, async (session) => {
  const { fixture } = session
  await backUp(session)
  assert.deepEqual(recorded(backupPath(fixture)), { prompts: PROMPTS, responses: RESPONSES })
  assert.equal(readFileSync(backupPath(fixture)).includes('An invented prompt'), false)

  await restart(session, () => {
    deleteClaudeHistory(fixture)
    for (const name of archiveFiles(fixture)) rmSync(join(fixture.profile, name))
  })
  const { window } = session
  await session.chooseInFolderPicker(backupPath(fixture))
  await openUsageHistorySettings(window)
  await button(window, 'Restore…').click()
  const restore = confirmation(window, 'Restore this backup?')
  await restore.getByText(`Megatron ${packageJson.version}`).waitFor()
  assert.deepEqual(recorded(archivePath(fixture)), { prompts: 0, responses: 0 })
  await button(restore, 'Restore').click()
  await text(window, 'Backup restored.').waitFor()
  assert.deepEqual(recorded(archivePath(fixture)), { prompts: PROMPTS, responses: RESPONSES })

  await window.getByRole('button', { name: /^Undo, back to/ }).click()
  await button(confirmation(window, 'Undo the restore?'), 'Undo restore').click()
  await text(window, 'Usage history is back to the earlier copy.').waitFor()
  assert.deepEqual(recorded(archivePath(fixture)), { prompts: 0, responses: 0 })
  assert.deepEqual(
    archiveFiles(fixture).filter((name) => /restore-source|partial/.test(name)),
    []
  )
})

e2eTest('shows restored history without a restart', { prepare }, async (session) => {
  const { fixture } = session
  await backUp(session)
  await restart(session, () => {
    deleteClaudeHistory(fixture)
    for (const name of archiveFiles(fixture)) rmSync(join(fixture.profile, name))
  })
  const { window } = session
  const panels = window.getByLabel('Usage panels')
  await openSection(window, 'Usage')
  await button(panels, 'Activity').click()
  // A new computer: Claude Code has written no prompt history there yet.
  await window.getByText('Prompt history unavailable for this period').waitFor()
  await session.chooseInFolderPicker(backupPath(fixture))
  await openUsageHistorySettings(window)
  await button(window, 'Restore…').click()
  await button(confirmation(window, 'Restore this backup?'), 'Restore').click()
  await text(window, 'Backup restored.').waitFor()
  await window.keyboard.press('Escape')
  await window.getByText('fixture project').first().waitFor()
})

e2eTest(
  'combines a backup from another folder only after a second confirmation',
  { prepare },
  async (session) => {
    const { fixture, window } = session
    await backUp(session)
    inDatabase(backupPath(fixture), (database) =>
      database.exec(
        `UPDATE backup_manifest SET manifest = json_set(manifest, '$.claudeFolder', '/other/.claude')`
      )
    )
    await session.chooseInFolderPicker(backupPath(fixture))
    await button(window, 'Restore…').click()
    const restore = confirmation(window, 'Restore this backup?')
    await restore.getByText('This backup is from /other/.claude, but Megatron is showing').waitFor()
    assert.equal(await button(restore, 'Restore').isDisabled(), true)
    // Main decides, whatever the window sends.
    assert.deepEqual(await window.evaluate(() => window.api.restoreUsageBackup(1, false)), {
      outcome: 'failed',
      code: 'other_folder'
    })
    await restore.getByLabel('Combine them anyway').check()
    await button(restore, 'Restore').click()
    await text(window, 'Backup restored.').waitFor()
  }
)

// The Usage view and Settings can each ask about a backup, but only one file is chosen at a time.
e2eTest('restores only the backup its question described', { prepare }, async (session) => {
  const { fixture } = session
  await backUp(session)
  await restart(session, () => {
    damageArchive(fixture)
    deleteClaudeHistory(fixture)
  })
  session.historyIsDamaged = true
  const { window } = session
  await session.chooseInFolderPicker(backupPath(fixture))
  await openSection(window, 'Usage')
  await button(window, 'Restore…').click()
  const restore = confirmation(window, 'Restore this backup?')
  await restore.getByText('Your current usage history is damaged').waitFor()
  assert.equal((await window.evaluate(() => window.api.chooseUsageBackup())).outcome, 'chosen')
  await button(restore, 'Restore').click()
  await restore.getByText('Another backup was chosen since').waitFor()
  assert.equal(readFileSync(archivePath(fixture), 'utf8'), DAMAGED)
  assert.equal(keptDamagedFile(fixture), undefined)
})

e2eTest('refuses a file that is not a backup', { prepare }, async (session) => {
  const { fixture, window } = session
  writeFileSync(backupPath(fixture), 'holiday photos')
  await session.chooseInFolderPicker(backupPath(fixture))
  await openUsageHistorySettings(window)
  await button(window, 'Restore…').click()
  await window.getByText("That file isn't a Megatron usage history backup.").waitFor()
  assert.deepEqual(recorded(archivePath(fixture)), { prompts: PROMPTS, responses: RESPONSES })
})

e2eTest('refuses to save a backup over its own history', { prepare }, async (session) => {
  const { fixture, window } = session
  await session.chooseInSaveDialog(archivePath(fixture))
  await openUsageHistorySettings(window)
  await button(window, 'Back up…').click()
  await window.getByText("Choose a place outside Megatron's own data folder.").waitFor()
  assert.deepEqual(recorded(archivePath(fixture)), { prompts: PROMPTS, responses: RESPONSES })
})

const damageArchive = (fixture) => {
  const path = archivePath(fixture)
  for (const suffix of ['-wal', '-shm']) rmSync(path + suffix, { force: true })
  writeFileSync(path, DAMAGED)
}
const keptDamagedFile = (fixture) => {
  const name = archiveFiles(fixture).find((file) => /\.damaged-\d{8}T\d{9}Z$/.test(file))
  return name && readFileSync(join(fixture.profile, name), 'utf8')
}

e2eTest('says the history is damaged, and starts fresh', { prepare }, async (session) => {
  const { fixture } = session
  await restart(session, damageArchive)
  session.historyIsDamaged = true
  const { window } = session
  await openSection(window, 'Usage')
  await text(window, 'Your usage history file is damaged').waitFor()
  assert.equal(await window.getByText('Could not load usage data.').count(), 0)
  await button(window, 'Start fresh…').click()
  await button(confirmation(window, 'Start a new usage history?'), 'Start fresh').click()
  await text(window, 'Your usage history file is damaged').waitFor({ state: 'detached' })
  await button(window.getByLabel('Usage panels'), 'Activity').click()
  await window.getByText('fixture project').first().waitFor()
  assert.equal(keptDamagedFile(fixture), DAMAGED)
  await waitUntil(
    () => recorded(archivePath(fixture)).prompts === PROMPTS,
    'what Claude Code still has to be archived again'
  )
})

e2eTest('restores a backup over a damaged history', { prepare }, async (session) => {
  const { fixture } = session
  await backUp(session)
  await restart(session, () => {
    damageArchive(fixture)
    deleteClaudeHistory(fixture)
  })
  session.historyIsDamaged = true
  const { window } = session
  await session.chooseInFolderPicker(backupPath(fixture))
  await openSection(window, 'Usage')
  await button(window, 'Restore…').click()
  const restore = confirmation(window, 'Restore this backup?')
  await restore.getByText('Your current usage history is damaged').waitFor()
  await button(restore, 'Restore').click()
  await text(window, 'Your usage history file is damaged').waitFor({ state: 'detached' })
  assert.deepEqual(recorded(archivePath(fixture)), { prompts: PROMPTS, responses: RESPONSES })
  assert.equal(keptDamagedFile(fixture), DAMAGED)
  assert.equal(existsSync(`${archivePath(fixture)}.restore-source`), false)
})
