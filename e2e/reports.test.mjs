import assert from 'node:assert/strict'
import { e2eTest, waitUntil } from './harness.mjs'
import { button, openSection, text } from './screen.mjs'
import { writePromptHistory, writeTrackedSession, writeUntrackedSession } from './usage-fixture.mjs'

const radio = (window, group, name) =>
  window.getByRole('radiogroup', { name: group, exact: true }).getByRole('radio', { name })
const table = (window, name) => window.getByRole('table', { name, exact: true })

const USED_MINUTES_AGO = 120
const MINUTE_MS = 60_000

function localDate(daysAgo, now = new Date()) {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo)
  const pad = (value) => String(value).padStart(2, '0')
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`
}

async function openReports(window) {
  await openSection(window, 'Usage')
  await button(window.getByLabel('Usage panels'), 'Reports').click()
}

// The fixture's sessions are from the last two hours, which near midnight is another day or month.
async function chooseLastDays(window) {
  await radio(window, 'Report period', 'Custom').click()
  await window.getByLabel('From', { exact: true }).fill(localDate(2))
  await window.getByLabel('To', { exact: true }).fill(localDate(0))
}

const firstRow = async (window, name) =>
  (await table(window, name).locator('tbody tr').first().innerText()).split(/\s*\t\s*/)

e2eTest(
  'reports a range by project, model and effort, and never zero for what was not recorded',
  {
    prepare: (fixture) => {
      writePromptHistory(fixture)
      writeTrackedSession(fixture)
      writeUntrackedSession(fixture)
    }
  },
  async (session) => {
    const { window } = session
    await session.scansSettled()
    await openReports(window)
    await chooseLastDays(window)
    await text(window, 'Nothing recorded in this period.').waitFor({ state: 'detached' })
    await table(window, 'Usage by project').waitFor()
    const [, prompts, tokens, cost] = await firstRow(window, 'Usage by project')
    assert.equal(prompts, '3')
    assert.match(tokens, /^300/)
    assert.match(cost, /1\.25/)
    await window.getByText('1 session has no recorded tokens or cost.').waitFor()
    await window
      .getByText(/^Not comparable with /)
      .first()
      .waitFor()

    // The days are one stop, which the arrow keys walk.
    const usedOn = localDate(0, new Date(Date.now() - USED_MINUTES_AGO * MINUTE_MS))
    const usedIndex = usedOn === localDate(0) ? 2 : 1
    const day = (index) => window.locator(`[data-roving-index="${index}"]`)
    await day(usedIndex).focus()
    assert.match(await day(usedIndex).getAttribute('aria-label'), /: \d prompts?/)
    await window.keyboard.press('ArrowLeft')
    assert.equal(
      await day(usedIndex - 1).evaluate((element) => element === document.activeElement),
      true,
      'The left arrow did not move to the day before'
    )
    assert.match(await day(usedIndex - 1).getAttribute('aria-label'), /: not recorded$/)

    await radio(window, 'Group by', 'Model').click()
    await table(window, 'Usage by model').getByText('Opus 5').waitFor()
    await radio(window, 'Group by', 'Effort').click()
    await table(window, 'Usage by effort').getByText('High', { exact: true }).waitFor()
    assert.equal((await firstRow(window, 'Usage by effort'))[1], '3')

    await radio(window, 'Show as', 'Table').click()
    await table(window, 'Usage by day').waitFor()
    assert.equal(await table(window, 'Usage by day').locator('tbody tr').count(), 3)
  }
)

e2eTest(
  'narrows a report to one project, and explains a range it cannot use',
  { prepare: (fixture) => writePromptHistory(fixture) },
  async (session) => {
    const { window } = session
    await session.scansSettled()
    await openReports(window)
    await chooseLastDays(window)
    await button(window, 'Show only fixture project').click()
    await button(window, 'Show every project').click()
    await button(window, 'Show only fixture project').waitFor()

    await radio(window, 'Show as', 'Table').click()
    await window.getByLabel('From', { exact: true }).fill(localDate(-1))
    await text(window, 'The first date is after the last.').waitFor()
    await waitUntil(
      async () => (await table(window, 'Usage by project').count()) === 0,
      'the old report to go'
    )
    await window.getByLabel('From', { exact: true }).fill(localDate(1))
    await table(window, 'Usage by project').waitFor()
    await table(window, 'Usage by day').waitFor()
  }
)
