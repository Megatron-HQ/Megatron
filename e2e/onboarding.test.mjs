import assert from 'node:assert/strict'
import { join } from 'node:path'
import { e2eTest, writeSkill } from './harness.mjs'
import { button, openSection, row, text } from './screen.mjs'
import { writePromptHistory } from './usage-fixture.mjs'

const welcome = (window) => window.getByRole('dialog', { name: 'Welcome to Megatron' })
const FIRST_LAUNCH = { onboarded: false, prepare: writePromptHistory }

async function reachFolderStep(window) {
  const dialog = welcome(window)
  await button(dialog, 'Next').click()
  await text(dialog, 'Here’s what Megatron found').waitFor()
  await button(dialog, 'Next').click()
  await dialog.getByText('Needs access').waitFor()
  return dialog
}

async function restartWithoutWelcome(session) {
  await session.quit()
  await session.start({ onboarded: false })
  await session.scansSettled()
  await openSection(session.window, 'Skills')
  await row(session.window, 'global-skill').waitFor()
  assert.equal(await welcome(session.window).count(), 0)
}

e2eTest(
  'walks a first launch through granting a folder, once',
  {
    onboarded: false,
    prepare: (fixture) => {
      writePromptHistory(fixture)
      writeSkill(join(fixture.project, '.claude', 'skills', 'second'), 'second', 'Another.')
    }
  },
  async (session) => {
    const { window, fixture } = session
    const dialog = await reachFolderStep(window)
    assert.deepEqual(await window.evaluate(() => window.api.listAllowedPaths()), [])

    await session.chooseInFolderPicker(fixture.project)
    await button(dialog, 'Choose folders…').click()
    await dialog.getByText('2 skills').waitFor()
    await button(dialog, 'Open Megatron').click()
    await welcome(window).waitFor({ state: 'hidden' })
    await row(window, 'project-skill').waitFor()

    await session.scansSettled()
    await restartWithoutWelcome(session)
    await row(session.window, 'project-skill').waitFor()
  }
)

e2eTest('skips the welcome without granting anything', FIRST_LAUNCH, async (session) => {
  const { window } = session
  const dialog = await reachFolderStep(window)
  await session.chooseInFolderPicker()
  await button(dialog, 'Choose folders…').click()
  await button(dialog, 'Skip for now').click()
  await welcome(window).waitFor({ state: 'hidden' })

  await restartWithoutWelcome(session)
  assert.deepEqual(await session.window.evaluate(() => window.api.listAllowedPaths()), [])
  assert.equal(await row(session.window, 'project-skill').count(), 0)
})
