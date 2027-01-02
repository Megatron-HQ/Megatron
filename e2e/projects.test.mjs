import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MARKETPLACE, e2eTest, folder, waitUntil, writeJson, writeSkill } from './harness.mjs'
import { button, openRow, openSection, row, text } from './screen.mjs'
import { writeTrackedSession } from './usage-fixture.mjs'

const SMALLEST_WINDOW = { width: 860, height: 500 }
const HOUR_MS = 3_600_000

// One session per entry, each with that many prompts.
function writeHistory({ config }, sessions) {
  const lines = sessions.flatMap(({ project, prompts, hoursAgo = 1 }, index) =>
    Array.from({ length: prompts }, () =>
      JSON.stringify({
        display: 'An invented prompt',
        project,
        sessionId: `session-${index}`,
        timestamp: Date.now() - hoursAgo * HOUR_MS
      })
    )
  )
  writeFileSync(join(config, 'history.jsonl'), `${lines.join('\n')}\n`)
}

const inFixture = ({ root }, ...parts) => join(root, ...parts)
const part = (window, name) => window.getByRole('region', { name, exact: true })
const stat = async (window, label) =>
  (await part(window, 'Usage').getByText(label, { exact: true }).locator('..').innerText())
    .split('\n')
    .at(-1)
const isFocused = (locator) =>
  waitUntil(
    () => locator.evaluate((element) => element === document.activeElement),
    `${locator} to have focus`
  )

e2eTest(
  'keeps two projects of the same name apart, and returns to what was opened',
  {
    prepare: (fixture) => {
      const [work, old] = ['work', 'old'].map((parent) => inFixture(fixture, parent, 'app'))
      mkdirSync(join(work, '.git'), { recursive: true })
      mkdirSync(join(old, '.git'), { recursive: true })
      writeSkill(join(work, '.claude', 'skills', 'work-skill'), 'work-skill', 'At work.')
      writeSkill(join(old, '.claude', 'skills', 'old-skill'), 'old-skill', 'From before.')
      writeFileSync(
        join(folder(fixture.config, 'agents'), 'helper.md'),
        '---\nname: helper\ndescription: An invented agent.\n---\nHelp.\n'
      )
      writeHistory(fixture, [
        { project: work, prompts: 3 },
        { project: work, prompts: 2 },
        { project: old, prompts: 1, hoursAgo: 72 }
      ])
    }
  },
  async (session) => {
    const { window, app, fixture } = session
    await session.scansSettled()
    await openSection(window, 'Projects')
    await row(window, 'work/app').getByText('Needs access', { exact: true }).waitFor()

    // Without access it says so, and never that there is nothing.
    await row(window, 'old/app').click()
    await text(
      window,
      'Megatron can’t read this folder, so it can’t say what the project has.'
    ).waitFor()
    assert.equal(await stat(window, 'Prompts'), '1')
    await session.chooseInFolderPicker(
      inFixture(fixture, 'work', 'app'),
      inFixture(fixture, 'old', 'app')
    )
    await button(window, 'Add folder…').click()
    await part(window, 'In this project').getByText('old-skill', { exact: true }).waitFor()
    assert.equal(await text(window, 'work-skill').count(), 0)
    await part(window, 'From your setup').getByText('global-skill', { exact: true }).waitFor()
    await button(window, 'Back').click()
    await isFocused(row(window, 'old/app'))

    // The latest active comes first. From here on by keyboard, in the smallest window.
    await app.evaluate(({ BrowserWindow }, { width, height }) => {
      BrowserWindow.getAllWindows()[0].setSize(width, height)
    }, SMALLEST_WINDOW)
    await window.keyboard.press('Home')
    await isFocused(row(window, 'work/app'))
    await window.keyboard.press('Enter')
    await part(window, 'In this project').getByText('work-skill', { exact: true }).waitFor()
    assert.deepEqual(await Promise.all(['Prompts', 'Sessions'].map((name) => stat(window, name))), [
      '5',
      '2'
    ])
    const skill = part(window, 'In this project').getByRole('button', { name: /^work-skill/ })
    await skill.focus()
    await window.keyboard.press('Enter')
    await window.getByRole('heading', { name: 'work-skill', exact: true }).waitFor()
    await button(window, 'Back to project').click()
    await isFocused(skill)

    // Another project, and what was opened from it, doesn't change where Back leads.
    await skill.click()
    await openSection(window, 'Projects')
    await button(window, 'Back').click()
    await row(window, 'old/app').click()
    const helper = part(window, 'From your setup').getByRole('button', { name: /^helper/ })
    await helper.click()
    await openSection(window, 'Skills')
    await button(window, 'Back to project').click()
    await window.getByRole('heading', { name: 'work/app', exact: true }).waitFor()
    await isFocused(skill)
    await openSection(window, 'Agents')
    await button(window, 'Back').click()
    await window.getByRole('heading', { name: 'old/app', exact: true }).waitFor()
    await isFocused(helper)
    await button(window, 'Back').click()
    await row(window, 'work/app').click()

    // Its settings open on this project, not on everyone's.
    await button(window, 'Permissions for work/app').click()
    const shown = window.getByRole('button', { name: 'work/app', exact: true })
    assert.equal(await shown.getAttribute('aria-pressed'), 'true')

    await window.keyboard.press('ControlOrMeta+k')
    await window.getByRole('dialog').getByRole('combobox').fill('old/app')
    await window
      .getByRole('option', { name: /old\/app/ })
      .first()
      .click()
    await window.getByRole('heading', { name: 'old/app', exact: true }).waitFor()
    assert.deepEqual(fixture.cliCalls(), [])
  }
)

e2eTest(
  'opens just this project for the chosen period, restores focus and clears the filter',
  {
    prepare: (fixture) => {
      const work = inFixture(fixture, 'work', 'app')
      writeTrackedSession({ ...fixture, project: work })
      writeHistory(fixture, [
        { project: work, prompts: 3 },
        { project: work, prompts: 2, hoursAgo: 72 },
        { project: inFixture(fixture, 'old', 'app'), prompts: 12 }
      ])
    }
  },
  async (session) => {
    const { window, app } = session
    await session.scansSettled()
    await app.evaluate(({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0].setSize(size.width, size.height)
    }, SMALLEST_WINDOW)
    await openRow(window, 'Projects', 'work/app')
    await part(window, 'Usage').getByRole('radio', { name: '7d' }).click()
    assert.equal(await stat(window, 'Prompts'), '5')
    const link = button(window, 'See usage for this project')
    await link.focus()
    await window.keyboard.press('Enter')
    const table = window.getByRole('table', { name: 'Usage for work/app' })
    const total = table.getByRole('row', { name: /^Total/ })
    await total.getByRole('cell', { name: '5', exact: true }).waitFor()
    assert.deepEqual(await total.getByRole('cell').allTextContents(), ['5', '300', '$1.25'])
    const week = window.getByRole('radio', { name: '7 days' })
    assert.equal(await week.getAttribute('aria-checked'), 'true')
    await week.focus()
    await window.keyboard.press('ArrowLeft')
    await total.getByRole('cell', { name: '3', exact: true }).waitFor()
    assert.deepEqual(await total.getByRole('cell').allTextContents(), ['3', '300', '$1.25'])
    assert.equal(await table.getByRole('cell', { name: '$1.25', exact: true }).count(), 2)
    await button(window, 'Back to project').click()
    await isFocused(link)
    assert.equal(await stat(window, 'Prompts'), '3')
    await link.click()
    await button(window, 'All projects').click()
    await table.waitFor({ state: 'detached' })
    const allPrompts = text(window, 'Prompts').filter({ visible: true }).locator('..')
    await text(allPrompts, '15').waitFor()
    await openSection(window, 'Projects')
    await link.click()
    const panels = window.getByRole('navigation', { name: 'Usage panels' })
    await panels.getByRole('button', { name: 'History' }).click()
    await panels.getByRole('button', { name: 'Activity' }).click()
    await text(allPrompts, '15').waitFor()
    assert.equal(await table.count(), 0)
  }
)

e2eTest(
  'keeps the usage of a deleted project, and of one the user hides',
  {
    prepare: (fixture) => writeHistory(fixture, [{ project: fixture.project, prompts: 4 }])
  },
  async (session) => {
    const { window, fixture } = session
    await session.scansSettled()
    await session.grantProject()
    await openRow(window, 'Projects', 'fixture project')
    await part(window, 'In this project').getByText('project-skill', { exact: true }).waitFor()

    rmSync(fixture.project, { recursive: true })
    await window.evaluate(() => window.api.rescan())
    await session.scansSettled()
    await window.getByText(/^This folder wasn’t found\./).waitFor()
    await text(window, 'Not found').first().waitFor()
    assert.equal(await stat(window, 'Prompts'), '4')
    assert.equal(await window.getByText(/has no skills, agents/).count(), 0)

    await button(window, 'Hide').click()
    await window.getByText(/^You hid this project/).waitFor()
    assert.equal(await stat(window, 'Prompts'), '4')
    assert.equal(await part(window, 'In this project').count(), 0)
    await session.scansSettled()

    const link = button(window, 'See usage for this project')
    await link.click()
    const table = window.getByRole('table', { name: 'Usage for fixture project' })
    await table
      .getByRole('row', { name: /^Total/ })
      .getByText('4', { exact: true })
      .waitFor()
    await button(window, 'Back to project').click()
    await isFocused(link)
    assert.equal(await part(window, 'In this project').count(), 0)

    const filters = window.getByLabel('Project filters')
    await filters.getByRole('button', { name: /^All projects/ }).click()
    await text(window, 'All projects are hidden').waitFor()
    await filters.getByRole('button', { name: /^Hidden/ }).click()
    await row(window, 'fixture project').waitFor()
    assert.deepEqual(fixture.cliCalls(), [])
  }
)

e2eTest(
  'says when a plugin the user has on is turned off in one project',
  {
    plugins: [{ name: 'demo', version: '1.0.0', scope: 'user' }],
    prepare: (fixture) => {
      writeJson(join(folder(fixture.project, '.claude'), 'settings.json'), {
        enabledPlugins: { [`demo@${MARKETPLACE}`]: false }
      })
      const other = folder(fixture.root, 'other')
      writeHistory(fixture, [
        { project: fixture.project, prompts: 1 },
        { project: other, prompts: 1 }
      ])
    }
  },
  async (session) => {
    const { window, fixture } = session
    await session.scansSettled()
    await session.chooseInFolderPicker(fixture.project, join(fixture.root, 'other'))
    await window.evaluate(() => window.api.pickAndAddFolders())
    await session.scansSettled()
    const plugin = part(window, 'From your setup')
      .getByRole('list', { name: 'Plugins' })
      .getByRole('button', { name: /^demo/ })

    await openRow(window, 'Projects', 'fixture project')
    await plugin.getByText('Off in this project', { exact: true }).waitFor()
    await plugin.click()
    await button(window, 'Back to project').click()
    await isFocused(plugin)
    await button(window, 'Back').click()

    await row(window, 'other').click()
    await plugin.waitFor()
    await text(
      window,
      'This project has no skills, agents, plugins or MCP servers of its own.'
    ).waitFor()
    assert.equal(await text(window, 'Off in this project').count(), 0)
    assert.deepEqual(fixture.cliCalls(), [])
  }
)
