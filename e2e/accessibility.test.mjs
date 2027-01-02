// What a keyboard or screen reader depends on: names, roles, states, focus and announcements.
// These read what Chromium exposes; no real screen reader runs here (DESIGN.md, Accessibility).
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { MARKETPLACE, e2eTest, readJson, waitUntil, writeJson, writeSkill } from './harness.mjs'
import { button, openFolderSettings, openRow, openSection, row, text } from './screen.mjs'
import { writeTrackedSession, writePromptsInProjects } from './usage-fixture.mjs'

const SMALLEST_WINDOW = { width: 860, height: 500 }
const PREVIEW_TIMEOUT_MS = 2000
const PROJECTS = Array.from({ length: 8 }, (_, index) => `invented-${index + 1}`)

const useSmallestWindow = ({ app }) =>
  app.evaluate(({ BrowserWindow }, { width, height }) => {
    BrowserWindow.getAllWindows()[0].setSize(width, height)
  }, SMALLEST_WINDOW)

const isWhole = (locator) =>
  locator.evaluate(({ scrollWidth, clientWidth }) => scrollWidth <= clientWidth)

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

const ignoreTimeout = (error) => {
  if (error.name !== 'TimeoutError') throw error
  return false
}

const DEMO = { name: 'demo', version: '1.0.0', scope: 'user' }
const SECTIONS = [
  'Overview',
  'Projects',
  'Skills',
  'Agents',
  'Plugins',
  'MCP servers',
  'Configuration',
  'Usage'
]
const USAGE_PANELS = [
  'Activity',
  'History',
  'Reports',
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

const noTooltipIsOpen = (window) =>
  waitUntil(
    async () => (await window.locator('[role="tooltip"]').count()) === 0,
    'every tooltip to close'
  )

// Escape can still go to the opener's tooltip for the moment it takes to fade out.
async function closeWithEscape(window, dialog) {
  await noTooltipIsOpen(window)
  await window.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
}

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

  await window.getByRole('tree', { name: 'Skill files' }).waitFor()
  // A screen reader can miss a message whose region arrives with it.
  await window.evaluate(() => {
    for (const region of document.querySelectorAll('[role="status"]')) region.dataset.existing = ''
  })
  const filter = window.getByLabel('Filter skill files')
  await filter.fill('no such file')
  const noMatch = window.getByRole('status').filter({ hasText: 'No files match "no such file"' })
  await noMatch.waitFor()
  assert.equal(
    await noMatch.getAttribute('data-existing'),
    '',
    'the message arrived in a new region'
  )
  await filter.fill('')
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
  const palette = window.getByRole('dialog', {
    name: 'Jump to skill, agent, plugin, or MCP server'
  })
  await palette.waitFor()
  await closeWithEscape(window, palette)
  await hasFocus(opener)

  await window.keyboard.press('ControlOrMeta+k')
  await palette.getByRole('combobox').fill('global-skill')
  await palette.getByRole('option', { name: /global-skill/ }).waitFor()
  await window.keyboard.press('Enter')
  await hasFocus(screenTitle(window, 'global-skill'))

  const usage = button(window, 'Usage')
  await usage.press('Enter')
  await screenTitle(window, 'Activity').waitFor()
  await hasFocus(usage)
  await window.keyboard.press('ControlOrMeta+k')
  await palette.waitFor()
  await closeWithEscape(window, palette)
  await hasFocus(usage)
})

// The list behind Settings changes its own filter when the chosen project goes away.
e2eTest('returns focus to Settings after revoking the chosen project', {}, async (session) => {
  const { window } = session
  await session.grantProject()
  await openSection(window, 'Skills')
  await window.getByRole('button', { name: /^fixture project/ }).click()
  await row(window, 'global-skill').waitFor({ state: 'detached' })
  await openFolderSettings(window)
  const settings = window.getByRole('dialog', { name: 'Settings' })
  await button(settings, 'Revoke access to fixture project').click()
  await button(window, 'Revoke').click()
  await text(settings, 'No project folders granted').waitFor()
  await row(window, 'project-skill').waitFor({ state: 'detached' })
  await closeWithEscape(window, settings)
  await hasFocus(button(window, 'Settings'))
})

e2eTest(
  'opens what the context budget dialog links to',
  {
    prepare: ({ config }) => {
      writeSkill(join(config, 'skills', 'disabled-skill'), 'disabled-skill', 'An invented skill.')
      const settings = join(config, 'settings.json')
      writeJson(settings, { ...readJson(settings), skillOverrides: { 'disabled-skill': 'off' } })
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

    await readout.press('Enter')
    await dialog.waitFor()
    await closeWithEscape(window, dialog)
    await hasFocus(readout)

    await readout.press('Enter')
    await dialog.getByRole('button', { name: 'View disabled skills' }).click()
    await dialog.waitFor({ state: 'detached' })
    await hasFocus(row(window, 'disabled-skill'))
    await noTooltipIsOpen(window)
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
  'cuts off no column or date at the window sizes it supports',
  // A project plugin whose folder has no access yet shows Unknown, the widest status.
  { prepare: writeTrackedSession, plugins: [{ ...DEMO, scope: 'project' }] },
  async (session) => {
    const { window } = session
    await openSection(window, 'Plugins')
    const pluginStatus = row(window, 'demo').getByRole('cell').filter({ hasText: 'Unknown' })
    await pluginStatus.waitFor()
    assert.ok(await isWhole(pluginStatus), 'a plugin status is cut off in the default window')

    await useSmallestWindow(session)
    await openRow(window, 'Skills', 'global-skill')
    const modified = window.locator('p', { hasText: /^Modified$/ }).locator('xpath=following::p[1]')
    await modified.waitFor()
    assert.ok(await isWhole(modified), 'a date is cut off')

    await openSection(window, 'Usage')
    for (const [panel, name] of [
      ['Models', 'Turns by model and effort'],
      ['Skills', 'Estimated cost by work bucket']
    ]) {
      await button(window.getByLabel('Usage panels'), panel).click()
      const table = window.getByRole('table', { name })
      await table.waitFor()
      assert.ok(await isWhole(table.locator('xpath=..')), `${name} is cut off`)
    }
  }
)

e2eTest('leaves focus alone while the pointer previews a sidebar', {}, async (session) => {
  const { window } = session
  await session.grantProject()
  await openSection(window, 'Skills')
  await window.keyboard.press('ControlOrMeta+b')
  await window.evaluate(() => document.activeElement.blur())
  // The computer's real pointer can report its own position at any moment, which ends the hover
  // before the preview's delay is over, so an interrupted hover starts again.
  await waitUntil(async () => {
    // Collapsing under the pointer blocks a preview until the pointer has left the rail.
    await window.getByRole('heading', { name: /^All Skills/ }).hover()
    await button(window.getByLabel('Main navigation'), 'Plugins').hover()
    return window
      .getByRole('navigation', { name: 'Plugin filters' })
      .waitFor({ timeout: PREVIEW_TIMEOUT_MS })
      .then(() => true, ignoreTimeout)
  }, 'the Plugins sidebar preview')
  assert.equal(await window.evaluate(() => document.activeElement === document.body), true)
})
