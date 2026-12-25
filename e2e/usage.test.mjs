import assert from 'node:assert/strict'
import { e2eTest } from './harness.mjs'
import { button, openSection } from './screen.mjs'
import { writePromptHistory, writeTrackedSession, writeUntrackedSession } from './usage-fixture.mjs'

// Opens each Usage panel in turn and waits for everything it must show.
async function assertPanels(window, panels) {
  await openSection(window, 'Usage')
  for (const [panel, ...expected] of panels) {
    await button(window.getByLabel('Usage panels'), panel).click()
    for (const value of expected) await window.getByText(value).first().waitFor()
  }
}

e2eTest('says what is missing when nothing was recorded', {}, async ({ window, fixture }) => {
  await assertPanels(window, [
    ['Activity', 'No recorded activity in the last 30 days'],
    ['History', 'No recorded prompts'],
    ['Tokens', 'Token usage is unavailable, rather than zero.'],
    ['Cost', 'No cost data yet.'],
    ['Models', 'Model and effort usage will appear'],
    ['Skills', 'No skill invocations in the last 30 days'],
    ['MCP servers', 'Calls to MCP servers appear here']
  ])
  await button(window.getByLabel('Usage panels'), 'Resident tax').click()
  await button(window, 'Run /context').waitFor()
  assert.deepEqual(fixture.cliCalls(), [], 'Usage ran the CLI without being asked')
})

e2eTest(
  'shows what one session used, and never a made-up cost for one without any',
  {
    prepare: (fixture) => {
      writePromptHistory(fixture)
      writeTrackedSession(fixture)
      writeUntrackedSession(fixture)
    }
  },
  async ({ window }) => {
    await assertPanels(window, [
      ['Activity', 'fixture project'],
      ['Tokens', 'fixture project', 'Opus 5'],
      ['Cost', '$1.25', 'Covers 1 contributing session', '1 have no usable cost data'],
      ['Models', 'Opus 5'],
      ['Skills', 'global-skill'],
      ['MCP servers', 'tracker']
    ])
  }
)

e2eTest(
  'says so when Claude Code recorded no token or cost totals',
  {
    prepare: (fixture) => {
      writePromptHistory(fixture)
      writeUntrackedSession(fixture)
    }
  },
  async ({ window }) => {
    await assertPanels(window, [
      ['Activity', 'fixture project'],
      ['Tokens', 'have no usable token totals'],
      ['Cost', 'No cost data yet.'],
      ['Models', 'Opus 5'],
      ['Skills', 'No skill invocations in the last 30 days']
    ])
  }
)
