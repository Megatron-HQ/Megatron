import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { e2eTest, waitUntil, writeSkill } from './harness.mjs'
import { button, openSection, text } from './screen.mjs'
import { writeTrackedSession } from './usage-fixture.mjs'

const UPDATE = { name: 'demo', version: '1.0.0', available: '2.0.0', scope: 'user' }
const withFindings = {
  plugins: [UPDATE],
  prepare: ({ config }) => writeSkill(join(config, 'skills', 'broken'), 'broken', '')
}
const finding = (window, name) => window.getByRole('listitem').filter({ hasText: name }).first()
const focusedText = (window) => window.evaluate(() => document.activeElement?.textContent ?? '')

e2eTest('opens a finding, and Back returns to it', withFindings, async (session) => {
  const { window, fixture } = session
  await session.scansSettled()
  // Someone who never opened Overview still starts where they always did.
  assert.equal(await window.evaluate(() => window.api.getInitialSection()), 'skills')

  await openSection(window, 'Overview')
  await finding(window, 'Update available').waitFor()
  await button(window, 'Open demo').click()
  await window.getByRole('heading', { name: 'demo', level: 2 }).waitFor()
  await button(window, 'Back to plugins').click()
  await finding(window, 'Update available').waitFor()
  assert.match(await focusedText(window), /Update available/)
  await text(window, 'Open the plugin to update it.').waitFor()
  assert.deepEqual(fixture.cliCalls(), [])
})

e2eTest(
  'acknowledges with the keyboard, undoes it, and shows it again',
  withFindings,
  async (session) => {
    const { window } = session
    await session.scansSettled()
    await openSection(window, 'Overview')
    const update = finding(window, 'Update available')
    await update.getByRole('button', { expanded: false }).focus()
    await window.keyboard.press('Enter')
    await button(update, 'Acknowledge').focus()
    await window.keyboard.press('Enter')
    await text(window, 'Acknowledged “Update available”.').waitFor()
    assert.equal(
      await window.getByRole('listitem').filter({ hasText: 'Update available' }).count(),
      0
    )
    await waitUntil(
      () => window.evaluate(() => document.activeElement !== document.body),
      'focus to move on from the hidden finding'
    )
    await button(window, 'Undo').click()
    await finding(window, 'Update available').waitFor()

    await button(finding(window, 'Update available'), 'Snooze 7 days').click()
    await button(window.getByLabel('Overview filters'), 'Hidden 1').click()
    await button(finding(window, 'Update available'), 'Show again').click()
    // The last hidden finding is back, so the list it was in goes too.
    await window.getByRole('heading', { name: 'Overview', level: 2 }).waitFor()
    await finding(window, 'Update available').waitFor()
  }
)

e2eTest('never claims more than was checked', {}, async (session) => {
  const { window } = session
  await session.scansSettled()
  await openSection(window, 'Overview')
  await text(window, 'Nothing found in what was checked').waitFor()
  await text(window, 'There isn’t enough usage history to judge unused skills.').waitFor()
})

e2eTest('drops a finding once its skill is deleted', withFindings, async (session) => {
  const { window, fixture } = session
  await session.scansSettled()
  await openSection(window, 'Overview')
  await finding(window, 'broken').waitFor()
  rmSync(join(fixture.config, 'skills', 'broken'), { recursive: true })
  await window.evaluate(() => window.api.rescan())
  await session.scansSettled()
  await waitUntil(
    async () => (await window.getByRole('listitem').filter({ hasText: 'broken' }).count()) === 0,
    'the finding to go with its skill'
  )
})

e2eTest(
  'stays on the current page when a plugin opened from Overview goes away',
  {
    plugins: [{ ...UPDATE, scope: 'project' }],
    // Settings offers to hide the folders Claude Code has run in.
    prepare: writeTrackedSession
  },
  async (session) => {
    const { window } = session
    await session.scansSettled()
    await openSection(window, 'Overview')
    await button(window, 'Open demo').click()
    await window.getByRole('heading', { name: 'demo', level: 2 }).waitFor()
    await openSection(window, 'Usage')
    await button(window, 'Settings').click()
    await window.getByRole('tab', { name: /Claude Code/ }).click()
    await button(window, 'Hide fixture project').click()
    await window.getByText(/^Hid fixture project\./).waitFor()
    assert.equal(await window.evaluate(() => window.api.getInitialSection()), 'usage')
  }
)
