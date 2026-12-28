// What a keyboard or screen reader depends on: names, roles, states, focus and announcements.
// These read what Chromium exposes; no real screen reader runs here (DESIGN.md, Accessibility).
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { MARKETPLACE, e2eTest, readJson, waitUntil, writeJson } from './harness.mjs'
import { button, openRow, openSection, row } from './screen.mjs'
import { writeTrackedSession, writePromptsInProjects } from './usage-fixture.mjs'

const SMALLEST_WINDOW = { width: 860, height: 500 }
const PROJECTS = Array.from({ length: 8 }, (_, index) => `invented-${index + 1}`)

const useSmallestWindow = ({ app }) =>
  app.evaluate(({ BrowserWindow }, { width, height }) => {
    BrowserWindow.getAllWindows()[0].setSize(width, height)
  }, SMALLEST_WINDOW)

// A scroll made by moving focus is reported before the next frame, so two frames cover its effects.
const afterScrollEvents = (window) =>
  window.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
  )

// What describes the focused mark: its own tooltip, whatever the computer's real pointer rests on.
const focusedDescription = (window) =>
  window.evaluate(
    () =>
      document.getElementById(document.activeElement.getAttribute('aria-describedby'))?.textContent
  )

const DEMO = { name: 'demo', version: '1.0.0', scope: 'user' }
const SECTIONS = ['Skills', 'Plugins', 'MCP servers', 'Usage']
const USAGE_PANELS = [
  'Activity',
  'History',
  'Tokens',
  'Cost',
  'Models',
  'Skills',
  'MCP servers',
  'Resident tax'
]
const SETTINGS_PANES = ['General', 'Claude Code', 'Updates', 'About']

const screenTitle = (window, name) => window.getByRole('heading', { name, exact: true, level: 2 })

const hasFocus = (locator) =>
  waitUntil(
    () => locator.evaluate((element) => element === document.activeElement),
    `${locator} to have focus`
  )

const announced = (window, message) =>
  window.locator('[aria-live="polite"]').getByText(message, { exact: true }).waitFor({
    state: 'attached'
  })

// Everything Tab or a script can focus, as Chromium reports it to assistive technology.
async function unnamedControls(window) {
  const session = await window.context().newCDPSession(window)
  const { nodes } = await session.send('Accessibility.getFullAXTree')
  await session.detach()
  return nodes
    .filter(
      ({ ignored, role, name, properties = [] }) =>
        !ignored &&
        role.value !== 'RootWebArea' &&
        !name?.value &&
        properties.some((property) => property.name === 'focusable' && property.value.value)
    )
    .map(({ role }) => role.value)
}

e2eTest(
  'keeps the project timeline tooltip open while arrow keys scroll it',
  { prepare: (fixture) => writePromptsInProjects(fixture, PROJECTS) },
  async (session) => {
    const { window } = session
    await useSmallestWindow(session)
    await openSection(window, 'Usage')
    await button(window.getByLabel('Usage panels'), 'History').click()
    const timeline = window.getByRole('region', { name: 'Project timeline' })
    const cells = timeline.getByRole('img', { name: /of this month/ })
    await cells.nth(PROJECTS.length - 1).waitFor()
    await cells.first().focus()
    for (const project of PROJECTS) {
      await afterScrollEvents(window)
      const focused = await window.evaluate(() => document.activeElement.ariaLabel)
      assert.ok(focused.includes(project), `${focused} has focus instead of ${project}`)
      assert.match(String(await focusedDescription(window)), new RegExp(project))
      await window.keyboard.press('ArrowDown')
    }

    // A dispatched move covers no distance, like the one a scroll under a resting pointer causes.
    const scrolledUnderPointer = cells.nth(1)
    await scrolledUnderPointer.dispatchEvent('pointermove')
    await afterScrollEvents(window)
    assert.equal(await scrolledUnderPointer.getAttribute('data-state'), 'closed')
    await scrolledUnderPointer.hover()
    await waitUntil(
      async () => (await scrolledUnderPointer.getAttribute('data-state')) !== 'closed',
      'a pointer that moved to open the tooltip'
    )
  }
)

e2eTest(
  'names every control on each screen and in Settings',
  {
    plugins: [DEMO],
    prepare: (fixture) => {
      writeTrackedSession(fixture)
      writePromptsInProjects(fixture, PROJECTS)
    }
  },
  async (session) => {
    const { window } = session
    await session.grantProject()
    const unnamed = {}
    const check = async (screen) => {
      const roles = await unnamedControls(window)
      if (roles.length > 0) unnamed[screen] = roles
    }
    for (const section of SECTIONS) {
      await openSection(window, section)
      await check(section)
    }
    for (const panel of USAGE_PANELS) {
      await button(window.getByLabel('Usage panels'), panel).click()
      await screenTitle(window, panel).waitFor()
      await check(`Usage, ${panel}`)
    }
    await button(window, 'Settings').click()
    for (const pane of SETTINGS_PANES) {
      await window.getByRole('tab', { name: pane }).click()
      await check(`Settings, ${pane}`)
    }
    assert.deepEqual(unnamed, {}, 'Some screens have unnamed controls')
  }
)

e2eTest('moves focus with each screen, using only the keyboard', {}, async (session) => {
  const { window } = session
  await session.grantProject()
  await openSection(window, 'Skills')
  await row(window, 'project-skill').focus()
  await window.keyboard.press('Enter')
  await hasFocus(screenTitle(window, 'project-skill'))

  await button(window, 'View files').focus()
  await window.keyboard.press('Enter')
  await button(window, 'Back to skill details').waitFor()
  await hasFocus(screenTitle(window, 'project-skill'))
  await window.getByRole('region', { name: 'SKILL.md' }).focus()

  await window.keyboard.press('Escape')
  await button(window, 'Back to skills').waitFor()
  await hasFocus(screenTitle(window, 'project-skill'))
  await window.keyboard.press('Escape')
  await hasFocus(row(window, 'project-skill'))
})

e2eTest('returns focus when a dialog closes, or follows where it led', {}, async (session) => {
  const { window } = session
  await session.grantProject()
  await openSection(window, 'Skills')
  const opener = row(window, 'project-skill')
  await opener.focus()
  await window.keyboard.press('ControlOrMeta+k')
  const palette = window.getByRole('dialog', { name: 'Jump to skill, plugin, or MCP server' })
  await palette.waitFor()
  await window.keyboard.press('Escape')
  await palette.waitFor({ state: 'detached' })
  await hasFocus(opener)

  await window.keyboard.press('ControlOrMeta+k')
  await palette.getByRole('combobox').fill('global-skill')
  await palette.getByRole('option', { name: /global-skill/ }).waitFor()
  await window.keyboard.press('Enter')
  await hasFocus(screenTitle(window, 'global-skill'))
})

e2eTest(
  'opens what the context budget dialog links to',
  {
    prepare: ({ config }) => {
      const settings = join(config, 'settings.json')
      writeJson(settings, { ...readJson(settings), skillOverrides: { 'project-skill': 'off' } })
    }
  },
  async (session) => {
    const { window } = session
    await session.grantProject()
    await openSection(window, 'Skills')
    const readout = window.getByRole('button', { name: /^Skill listing: / })
    const dialog = window.getByRole('dialog')
    await readout.click()
    await dialog.getByRole('button', { name: /^global-skill/ }).click()
    await dialog.waitFor({ state: 'detached' })
    await hasFocus(screenTitle(window, 'global-skill'))

    await readout.click()
    await window.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    await hasFocus(readout)
  }
)

e2eTest(
  "opens a server's plugin from its page",
  {
    plugins: [DEMO],
    prepare: ({ config }) =>
      writeJson(join(config, 'plugins', 'cache', MARKETPLACE, 'demo', '1.0.0', '.mcp.json'), {
        mcpServers: { bundled: { command: 'node', args: ['server.js'] } }
      })
  },
  async ({ window }) => {
    await openSection(window, 'MCP servers')
    await window.locator('tbody tr').filter({ hasText: 'bundled' }).click()
    await button(window, 'demo').click()
    await button(window, 'Back to plugins').waitFor()
    await hasFocus(screenTitle(window, 'demo'))
  }
)

e2eTest(
  'says which install its buttons change, announces the result and returns focus',
  { plugins: [DEMO] },
  async ({ window }) => {
    await announced(window, 'Scan finished.')
    await openRow(window, 'Plugins', 'demo')
    const install = window.getByRole('group', { name: 'user install' })

    await button(install, 'Uninstall').click()
    await button(window.getByRole('dialog', { name: 'Uninstall demo?' }), 'Cancel').click()
    await hasFocus(button(install, 'Uninstall'))

    await button(install, 'Disable').click()
    await announced(window, 'demo disabled')
  }
)

e2eTest('says what is selected, sorted and expanded', {}, async (session) => {
  const { window } = session
  await session.grantProject()
  await openSection(window, 'Skills')
  const filters = window.getByRole('navigation', { name: 'Skill filters' })
  const current = filters.locator('[aria-current="true"]')
  assert.deepEqual(await current.allInnerTexts(), ['All Skills'])
  await button(filters, 'Global').click()
  await waitUntil(async () => (await current.innerText()) === 'Global', 'Global to be current')
  await button(filters, 'All Skills').click()

  const nameColumn = window.getByRole('columnheader', { name: /^Name/ })
  assert.equal(await nameColumn.getAttribute('aria-sort'), 'none')
  await nameColumn.getByRole('button').click()
  await waitUntil(
    async () => (await nameColumn.getAttribute('aria-sort')) !== 'none',
    'the name column to be sorted'
  )

  await openRow(window, 'Skills', 'global-skill')
  const checks = window.getByRole('button', { name: /^Lint Status:/ })
  assert.equal(await checks.getAttribute('aria-expanded'), 'false')
  await checks.click()
  await window.getByRole('button', { name: /^Lint Status:/, expanded: true }).waitFor()
})

e2eTest('ties what is wrong with a new server to its field', {}, async ({ window }) => {
  await openSection(window, 'MCP servers')
  await button(window, 'Add server').click()
  const dialog = window.getByRole('dialog', { name: 'Add MCP server' })
  await button(dialog, 'Add server').click()
  for (const label of ['Server name', 'Command']) {
    const field = dialog.getByLabel(label)
    const error = await field.evaluate(
      (element) => document.getElementById(element.getAttribute('aria-describedby'))?.textContent
    )
    assert.ok(error, `${label} doesn't say what is wrong`)
  }
  await hasFocus(dialog.getByLabel('Server name'))
})

e2eTest(
  'reads out a chart and walks it with the arrow keys as one tab stop',
  { prepare: writeTrackedSession },
  async (session) => {
    const { window } = session
    await openSection(window, 'Usage')
    await button(window.getByLabel('Usage panels'), 'Tokens').click()
    const chart = window.getByRole('group', { name: 'Token usage by day' })
    await chart.getByText(/^Highest: /).waitFor({ state: 'attached' })
    const stops = chart.locator('button[tabindex="0"]')
    assert.equal(await stops.count(), 1)

    await stops.focus()
    const before = await window.evaluate(() => document.activeElement.ariaLabel)
    await window.keyboard.press('ArrowLeft')
    await waitUntil(
      () => window.evaluate((label) => document.activeElement.ariaLabel !== label, before),
      'the previous bar to have focus'
    )
    assert.equal(await stops.count(), 1)

    const period = window.getByRole('radiogroup', { name: 'Token usage window' })
    await period.getByRole('radio', { checked: true }).focus()
    await window.keyboard.press('Home')
    await hasFocus(period.getByRole('radio', { checked: true }))
    assert.equal(await period.locator('[tabindex="0"]').count(), 1)
  }
)

e2eTest(
  'shows the whole Models table in the smallest window',
  { prepare: writeTrackedSession },
  async (session) => {
    const { window } = session
    await useSmallestWindow(session)
    await openSection(window, 'Usage')
    await button(window.getByLabel('Usage panels'), 'Models').click()
    const table = window.getByRole('table', { name: 'Turns by model and effort' })
    await table.waitFor()
    const hidden = await table.evaluate(({ parentElement: { scrollWidth, clientWidth } }) => ({
      scrollWidth,
      clientWidth
    }))
    assert.equal(hidden.scrollWidth, hidden.clientWidth, 'the table is cut off')
  }
)

e2eTest('leaves focus alone while the pointer previews a sidebar', {}, async (session) => {
  const { window } = session
  await session.grantProject()
  await openSection(window, 'Skills')
  await window.keyboard.press('ControlOrMeta+b')
  // Collapsing under the pointer blocks a preview until the pointer has left the rail.
  await window.getByRole('heading', { name: /^All Skills/ }).hover()
  await window.evaluate(() => document.activeElement.blur())
  await button(window.getByLabel('Main navigation'), 'Plugins').hover()
  await window.getByRole('navigation', { name: 'Plugin filters' }).waitFor()
  assert.equal(await window.evaluate(() => document.activeElement === document.body), true)
})
