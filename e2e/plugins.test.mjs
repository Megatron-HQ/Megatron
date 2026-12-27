import assert from 'node:assert/strict'
import { join } from 'node:path'
import { MARKETPLACE, e2eTest, folderContents, readJson, waitUntil } from './harness.mjs'
import { button, openRow, text } from './screen.mjs'

const DEMO = { name: 'demo', version: '1.0.0' }
const DEMO_ID = `demo@${MARKETPLACE}`
const COMMIT = '41f619d61b999adec1a1c8deb97d1a5b6ac35bb6'

async function openPlugin(window, name) {
  await openRow(window, 'Plugins', name)
  await button(window, 'Back to plugins').waitFor()
}

function commands({ cliCalls }) {
  return cliCalls().map(({ args, cwd }) => ({ command: args.join(' '), cwd }))
}

const enabledIn = (folder) => readJson(join(folder, 'settings.json')).enabledPlugins[DEMO_ID]

e2eTest(
  'disables and enables a project plugin, and remembers it after a restart',
  { plugins: [DEMO] },
  async (session) => {
    const { fixture } = session
    const projectSettings = join(fixture.project, '.claude')
    await session.grantProject()
    await openPlugin(session.window, 'demo')

    await button(session.window, 'Disable').click()
    await text(session.window, 'demo disabled').waitFor()
    await button(session.window, 'Enable').waitFor()
    assert.equal(enabledIn(projectSettings), false)

    await session.scansSettled()
    await session.quit()
    await session.start()
    await session.scansSettled()
    await openPlugin(session.window, 'demo')

    await button(session.window, 'Enable').click()
    await text(session.window, 'demo enabled').waitFor()
    await button(session.window, 'Disable').waitFor()
    assert.equal(enabledIn(projectSettings), true)

    assert.deepEqual(commands(fixture), [
      { command: `plugin disable ${DEMO_ID} --scope project`, cwd: fixture.project },
      { command: `plugin enable ${DEMO_ID} --scope project`, cwd: fixture.project }
    ])
    for (const { configFolder } of fixture.cliCalls()) assert.equal(configFolder, fixture.config)
  }
)

e2eTest(
  'changes a user plugin at user scope, outside any project',
  { plugins: [{ ...DEMO, scope: 'user' }] },
  async ({ fixture, window }) => {
    await openPlugin(window, 'demo')
    await button(window, 'Disable').click()
    await text(window, 'demo disabled').waitFor()
    assert.equal(enabledIn(fixture.config), false)
    assert.deepEqual(commands(fixture), [
      { command: `plugin disable ${DEMO_ID} --scope user`, cwd: fixture.workingDirectory }
    ])
  }
)

e2eTest(
  'updates a plugin through each step and shows the new version',
  { plugins: [{ ...DEMO, available: '2.0.0' }] },
  async (session) => {
    const { fixture, window } = session
    await session.grantProject()
    await openPlugin(window, 'demo')
    await window.evaluate(() => {
      window.updatePhases = []
      window.api.onPluginUpdateProgress(({ phase }) => window.updatePhases.push(phase))
    })

    await button(window, 'Update').click()
    await text(window, 'demo updated to 2.0.0').waitFor()
    await text(window, 'Up to date').first().waitFor()

    assert.deepEqual(await window.evaluate(() => window.updatePhases), [
      'marketplace',
      'install',
      'verify'
    ])
    assert.deepEqual(commands(fixture), [
      { command: `plugin marketplace update ${MARKETPLACE}`, cwd: fixture.project },
      { command: `plugin update ${DEMO_ID} --scope project -y`, cwd: fixture.project }
    ])
  }
)

e2eTest(
  'treats a commit and its short form as the same version',
  {
    plugins: [
      {
        name: 'by-commit',
        version: COMMIT.toUpperCase(),
        available: COMMIT.slice(0, 12),
        gitCommitSha: COMMIT,
        scope: 'user'
      }
    ]
  },
  async ({ window }) => {
    await openPlugin(window, 'by-commit')
    await text(window, 'Up to date').first().waitFor()
  }
)

e2eTest('uninstalls a plugin only after it is confirmed', { plugins: [DEMO] }, async (session) => {
  const { fixture, window } = session
  const confirmation = window.getByRole('dialog', { name: 'Uninstall demo?' })
  await session.grantProject()
  await openPlugin(window, 'demo')

  await button(window, 'Uninstall').click()
  await confirmation.getByRole('button', { name: 'Cancel' }).click()
  await confirmation.waitFor({ state: 'hidden' })
  assert.deepEqual(fixture.cliCalls(), [])

  await button(window, 'Uninstall').click()
  await confirmation.getByRole('button', { name: 'Uninstall' }).click()
  await text(window, 'demo uninstalled').waitFor()
  assert.deepEqual(commands(fixture), [
    { command: `plugin uninstall ${DEMO_ID} --scope project -y`, cwd: fixture.project }
  ])
  assert.deepEqual(await window.evaluate(() => window.api.listPlugins()), [])
})

e2eTest(
  "shows the CLI's error and keeps the plugin as it was",
  { plugins: [DEMO] },
  async (session) => {
    const { fixture, window } = session
    await session.grantProject()
    await openPlugin(window, 'demo')
    fixture.setCli('fail', 'The fixture refused this change')
    const before = folderContents(fixture.project)

    await button(window, 'Disable').click()
    await window.getByRole('alert').getByText('The fixture refused this change').waitFor()
    await button(window, 'Disable').waitFor()
    assert.deepEqual(folderContents(fixture.project), before)
  }
)

e2eTest(
  'does not claim success when the CLI reports it but changes nothing',
  { plugins: [DEMO] },
  async (session) => {
    const { fixture, window } = session
    await session.grantProject()
    await openPlugin(window, 'demo')
    fixture.setCli('ignore')

    await button(window, 'Disable').click()
    await window
      .getByRole('alert')
      .getByText(/still enabled/)
      .waitFor()
    assert.equal(await text(window, 'demo disabled').count(), 0)
  }
)

// The second is what `claude plugin marketplace add https://github.com/…` records.
for (const [description, marketplaceSource] of [
  ['by name', { source: 'github', repo: 'fixture-org/plugins' }],
  ['by address', { source: 'git', url: 'https://github.com/fixture-org/plugins.git' }]
]) {
  e2eTest(
    `reports a problem to the repository of a GitHub marketplace added ${description}`,
    { plugins: [DEMO], marketplaceSource },
    async (session) => {
      const { window } = session
      await openPlugin(window, 'demo')
      await text(window, 'fixture-org/plugins').waitFor()
      await button(window, 'Report on GitHub').click()
      const opened = await waitUntil(async () => {
        const opens = await session.takeExternalOpens()
        return opens.length > 0 && opens
      }, 'the issue page to open')
      assert.deepEqual(opened, [
        { name: 'openExternal', target: 'https://github.com/fixture-org/plugins/issues/new' }
      ])
    }
  )
}

for (const [description, marketplaceSource] of [
  ['is not on GitHub', { source: 'git', url: 'https://git.example.com/fixture-org/plugins.git' }],
  ['names an invalid repository', { source: 'github', repo: 'fixture-org/plugins/../../other' }]
]) {
  e2eTest(
    `offers no report when the marketplace ${description}`,
    { plugins: [DEMO], marketplaceSource },
    async ({ window }) => {
      await openPlugin(window, 'demo')
      await button(window, 'Uninstall').waitFor()
      assert.equal(await window.getByRole('button', { name: /report/i }).count(), 0)
    }
  )
}

e2eTest('runs one action at a time for an install', { plugins: [DEMO] }, async (session) => {
  const { fixture, window } = session
  await session.grantProject()
  await openPlugin(window, 'demo')
  fixture.setCli('hold')

  await button(window, 'Disable').click()
  await waitUntil(() => fixture.cliCalls().length === 1, 'the CLI to start')
  assert.equal(await button(window, 'Disabling…').isDisabled(), true)
  assert.equal(await button(window, 'Update').isDisabled(), true)
  assert.equal(await button(window, 'Uninstall').isDisabled(), true)
  const second = await window.evaluate((input) => window.api.uninstallPlugin(input), {
    name: 'demo',
    marketplace: MARKETPLACE,
    scope: 'project',
    projectPath: fixture.project
  })
  assert.equal(second.ok, false)
  assert.match(second.stderr, /already running/)

  fixture.releaseCli()
  await text(window, 'demo disabled').waitFor()
  assert.equal(fixture.cliCalls().length, 1)
})
