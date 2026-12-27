import { e2eTest } from './harness.mjs'
import { button, openSection, row, text } from './screen.mjs'
import { writePromptHistory, writeTrackedSession } from './usage-fixture.mjs'

const SETUP = {
  plugins: [{ name: 'demo', version: '1.0.0' }],
  prepare: (fixture) => {
    writePromptHistory(fixture)
    writeTrackedSession(fixture)
  }
}

async function openFromPalette(window, search, option) {
  await window.keyboard.press('ControlOrMeta+k')
  const palette = window.getByRole('dialog')
  await palette.getByRole('combobox').fill(search)
  await palette.getByRole('option', { name: option }).click()
  await palette.waitFor({ state: 'hidden' })
}

e2eTest(
  'opens anything from the palette, and Back shows its whole list',
  SETUP,
  async (session) => {
    const { window } = session
    await session.grantProject()
    await openSection(window, 'Skills')
    await window.getByRole('button', { name: /^Global/ }).click()
    await row(window, 'project-skill').waitFor({ state: 'detached' })

    await openSection(window, 'Usage')
    await openFromPalette(window, 'project-skill', /project-skill/)
    await text(window, 'A fixture project skill.').waitFor()
    await button(window, 'Back to skills').click()
    for (const name of ['global-skill', 'project-skill']) await row(window, name).waitFor()

    await openFromPalette(window, 'demo fixture', /^demo · fixture/)
    await button(window, 'Back to plugins').click()
    await row(window, 'demo').waitFor()

    await openFromPalette(window, 'tracker', /tracker/)
    await button(window, 'Back to MCP servers').click()
    await row(window, 'tracker').waitFor()
  }
)

e2eTest('returns to the Usage panel a detail page was opened from', SETUP, async ({ window }) => {
  const panels = window.getByLabel('Usage panels')
  await openSection(window, 'Usage')

  await button(panels, 'Skills').click()
  await button(window, 'Open global-skill detail').first().click()
  await button(window, 'Back to skills').click()
  await button(window, 'Open global-skill detail').first().waitFor()

  await button(panels, 'MCP servers').click()
  await button(window, 'Open tracker detail').first().click()
  await button(window, 'Back to MCP servers').click()
  await button(window, 'Open tracker detail').first().waitFor()
})
