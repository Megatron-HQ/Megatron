import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { e2eTest, waitUntil } from './harness.mjs'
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
      ['Cost', '$1.25', 'Covers 1 contributing session', '1 has no usable cost data'],
      ['Models', 'Opus 5'],
      ['Skills', 'global-skill'],
      ['MCP servers', 'tracker']
    ])
  }
)

e2eTest(
  'keeps showing cost and effort after Claude Code deletes the transcript',
  { prepare: (fixture) => writeTrackedSession(fixture) },
  async (session) => {
    const panels = [
      ['Cost', '$1.25', 'Covers 1 contributing session', /^Cost history starts /],
      ['Models', 'Opus 5', 'High'],
      ['Skills', 'global-skill', '$1.25']
    ]
    await assertPanels(session.window, panels)
    await session.quit()
    rmSync(join(session.fixture.config, 'projects'), { recursive: true })
    await session.start()
    await session.scansSettled()
    await assertPanels(session.window, panels)
    assert.equal(await session.window.getByText('At least').count(), 0)
  }
)

e2eTest(
  'gives a project the same numbers as Usage, before and after its transcripts are deleted',
  {
    prepare: (fixture) => {
      writePromptHistory(fixture)
      writeTrackedSession(fixture)
    }
  },
  async (session) => {
    const assertProject = () =>
      waitUntil(async () => {
        const { overview, catalog, activity } = await session.window.evaluate(async () => ({
          overview: await window.api.getUsageOverview(),
          catalog: await window.api.getUsageProjects(),
          activity: await window.api.getProjectActivity()
        }))
        const [project] = catalog.projects
        const [found] = activity.projects
        if (!found || overview.activity.last30d.sessions === 0) return false
        assert.equal(activity.projects.length, 1)
        assert.equal(found.id, project.id)
        assert.equal(found.sessions.last30d, overview.activity.last30d.sessions)
        assert.equal(found.sessions.all, 2)
        assert.ok(!JSON.stringify(activity).includes('fixture project'), 'A path was sent')
        return true
      }, 'the project’s activity')
    await assertProject()
    await session.quit()
    rmSync(join(session.fixture.config, 'projects'), { recursive: true })
    await session.start()
    await session.scansSettled()
    await assertProject()
  }
)

e2eTest(
  'calls cost a minimum when Claude Code recorded only part of it',
  { prepare: (fixture) => writeTrackedSession(fixture, { counterStartedLate: true }) },
  async ({ window }) => {
    await assertPanels(window, [
      ['Cost', /^At least \$1$/, 'so these figures are a minimum.'],
      ['Skills', 'at least $1.25', 'so these estimates are a minimum.']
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
      ['Tokens', 'has no usable token totals'],
      ['Cost', 'No cost data yet.'],
      ['Models', 'Opus 5'],
      ['Skills', 'No skill invocations in the last 30 days']
    ])
  }
)
