import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import packageJson from '../package.json' with { type: 'json' }
import { e2eTest, folder, writeJson, writeSkill } from './harness.mjs'
import { button, text } from './screen.mjs'
import { writePromptHistory, writeTrackedSession } from './usage-fixture.mjs'

const PLANTED = 'sk-ant-PLANTED'
const reportPath = ({ root }) => join(root, 'saved report.txt')

// A name, a secret or a link in every kind of file Megatron reads.
const prepare = (fixture) => {
  const { config, project } = fixture
  writePromptHistory(fixture)
  writeTrackedSession(fixture)
  writeSkill(join(config, 'skills', 'planted-skill'), 'planted-skill', `Uses ${PLANTED}.`)
  writeJson(join(project, '.mcp.json'), {
    mcpServers: {
      'planted-server': {
        type: 'http',
        url: `https://planted.example.test/?token=${PLANTED}`,
        headers: { Authorization: PLANTED }
      }
    }
  })
  // Broken on purpose: its scan issue carries the project's path.
  writeFileSync(join(folder(project, '.claude'), 'settings.json'), `{ "${PLANTED}": `)
}
const plugins = [{ name: 'planted-plugin', version: '1.0.0' }]

async function createReport({ window }) {
  await button(window, 'Settings').click()
  await window.getByRole('tab', { name: 'About' }).click()
  await button(window, 'Create…').click()
  const dialog = window.getByRole('dialog', { name: 'Support report' })
  const preview = dialog.getByRole('region', { name: 'Report preview' })
  await preview.waitFor()
  return { dialog, report: await preview.textContent() }
}

function assertPrivate(report, { root, home, config, project }) {
  const names = [root, home, config, project].flatMap((path) => [path, basename(path)])
  for (const name of [...names.filter((name) => name !== 'home'), 'planted', 'skill-', '://'])
    assert.equal(report.toLowerCase().includes(name.toLowerCase()), false, `It names ${name}`)
  assert.doesNotMatch(report, /[A-Za-z]:\\|\/(Users|home|private|var)\//)
}

e2eTest(
  'previews, copies and saves one report, and cancelling saves nothing',
  { prepare, plugins },
  async (session) => {
    const { fixture, window } = session
    await session.captureClipboard()
    await session.grantProject()
    const { dialog, report } = await createReport(session)

    assert.match(report, new RegExp(`Version: ${packageJson.version} \\(development build\\)`))
    assert.match(report, /Claude CLI\n {2}Status: found \(npm\)\n {2}Version: 2\.1\.326\n/)
    assert.match(report, /Claude Code folder\n {2}Chosen by: environment\n {2}State: ok\n/)
    assert.match(report, /\n {2}scanTranscripts: complete, \d+ ms, /)
    assert.match(report, /\n {4}settings_invalid: \d+ \(project-1\)/)
    assert.match(report, /\n {2}Granted: 1\n/)
    // Every scan source and problem has a name of its own in the report.
    assert.doesNotMatch(report, /\bother\b|unavailable|unrecognized/)
    assertPrivate(report, fixture)

    await button(dialog, 'Copy').click()
    await text(dialog, 'Copied.').waitFor()
    assert.equal(await session.copiedText(), report)

    await session.chooseInSaveDialog()
    const before = readdirSync(fixture.root)
    await button(dialog, 'Save…').click()
    await text(dialog, 'Copied.').waitFor({ state: 'detached' })
    assert.deepEqual(await window.evaluate(() => window.api.saveSupportReport()), {
      outcome: 'canceled'
    })
    assert.deepEqual(readdirSync(fixture.root), before)

    await session.chooseInSaveDialog(reportPath(fixture))
    await button(dialog, 'Save…').click()
    await text(dialog, 'Saved.').waitFor()
    assert.equal(readFileSync(reportPath(fixture), 'utf8'), report)
  }
)

// The shortcut closes Settings with the report still open over it.
e2eTest('does not come back when Settings is opened again', {}, async (session) => {
  const { window } = session
  const { dialog } = await createReport(session)
  const toggleSettings = () => window.keyboard.press('ControlOrMeta+,')
  await toggleSettings()
  await dialog.waitFor({ state: 'detached' })
  await toggleSettings()
  await window.getByRole('tab', { name: 'About' }).waitFor()
  assert.equal(await dialog.count(), 0)
})

e2eTest("refuses to save over Megatron's own files", { prepare }, async (session) => {
  const { fixture } = session
  const { dialog } = await createReport(session)
  const target = join(fixture.profile, 'preferences.json')
  const before = readFileSync(target, 'utf8')
  await session.chooseInSaveDialog(target)
  await button(dialog, 'Save…').click()
  await dialog.getByText("Choose a place outside Megatron's own data folder.").waitFor()
  assert.equal(readFileSync(target, 'utf8'), before)
})

e2eTest('still reports when the CLI and the archive are broken', { prepare }, async (session) => {
  const { fixture } = session
  await session.quit()
  for (const name of readdirSync(fixture.profile).filter((name) => /^usage-history/.test(name)))
    if (name.endsWith('.db')) writeFileSync(join(fixture.profile, name), 'damaged '.repeat(4096))
    else rmSync(join(fixture.profile, name))
  rmSync(join(fixture.cli.bin, 'node_modules'), { recursive: true })
  assert.equal(existsSync(fixture.cli.bin), true)
  await session.start()
  await session.scansSettled()

  const { report } = await createReport(session)
  assert.match(report, /Claude CLI\n {2}Status: not_found\n/)
  assert.match(report, /Usage history\n {2}File check: damaged\n {2}unavailable\n/)
  assert.match(report, /archivePrompts: failed \(scan_error\)/)
  assert.match(report, /Reads usage history: no/)
  assertPrivate(report, fixture)
})
