import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { e2eTest, readJson, waitUntil } from './harness.mjs'
import { button, openSection, text } from './screen.mjs'

const SECRET = 'SENTINEL-agent-secret'
const INSTRUCTIONS = 'SENTINEL-agent-instructions'

function writeAgent(path, ...settings) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `---\n${settings.join('\n')}\n---\n${INSTRUCTIONS}\n`)
}

e2eTest(
  'finds user, plugin and project agents, and follows what changes on disk',
  {
    plugins: [{ name: 'demo', version: '1.0.0', scope: 'user' }],
    prepare: ({ config, project }) => {
      const agents = join(config, 'agents')
      writeAgent(
        join(agents, 'deep', 'review.md'),
        'name: review',
        'description: Use this: often',
        'tools: Read, Grep',
        `mcpServers: { db: { env: { KEY: ${SECRET} } } }`
      )
      writeAgent(join(agents, 'broken.md'), 'name: broken')
      writeAgent(join(agents, 'README.md'), 'title: Notes')
      const { plugins } = readJson(join(config, 'plugins', 'installed_plugins.json'))
      const [[{ installPath }]] = Object.values(plugins)
      writeAgent(join(installPath, 'agents', 'helper.md'), 'description: Helps')
      writeAgent(join(project, '.claude', 'agents', 'review.md'), 'name: review', 'description: ok')
    }
  },
  async (session) => {
    const { window, fixture } = session
    const list = () => window.evaluate(() => window.api.listAgents())
    const summary = async () =>
      (await list()).map(({ scope, name, status }) => `${scope} ${name} ${status}`).sort()

    await session.scansSettled()
    assert.deepEqual(await summary(), [
      'plugin helper loaded',
      'user broken skipped',
      'user review loaded'
    ])
    const agents = await list()
    const review = agents.find(({ name }) => name === 'review')
    assert.deepEqual(review.tools, ['Read', 'Grep'])
    assert.ok(review.fields.includes('mcpServers'))
    assert.ok(!JSON.stringify(agents).includes('SENTINEL'))

    await session.grantProject()
    await session.scansSettled()
    assert.ok((await summary()).includes('project review loaded'))

    // The folder is watched, so neither change needs a rescan by hand.
    rmSync(join(fixture.config, 'agents', 'broken.md'))
    writeAgent(join(fixture.config, 'agents', 'fresh.md'), 'name: fresh', 'description: ok')
    await waitUntil(async () => {
      const shown = await summary()
      return shown.includes('user fresh loaded') && !shown.includes('user broken skipped')
    }, 'the edited agents folder to be read again')
    assert.deepEqual(fixture.cliCalls(), [])
  }
)

e2eTest(
  'keeps the user’s agents when no plugin is installed',
  {
    prepare: ({ config }) =>
      writeAgent(join(config, 'agents', 'alone.md'), 'name: alone', 'description: ok')
  },
  async (session) => {
    await session.scansSettled()
    const agents = await session.window.evaluate(() => window.api.listAgents())
    assert.deepEqual(
      agents.map(({ name }) => name),
      ['alone']
    )
  }
)

e2eTest(
  'tells the user about an agent that needs fixing, and lists the hooks agents bring',
  {
    prepare: ({ config, project }) => {
      const hooks = JSON.stringify({
        Stop: [{ hooks: [{ type: 'command', command: `notify --key ${SECRET}` }] }]
      })
      writeAgent(join(config, 'agents', 'silent.md'), 'name: silent')
      writeAgent(
        join(config, 'agents', 'loud.md'),
        'name: loud',
        'description: ok',
        `hooks: ${hooks}`
      )
      writeAgent(join(project, '.claude', 'agents', 'loud.md'), 'name: loud', 'description: ok')
    }
  },
  async (session) => {
    const { window, fixture } = session
    await session.scansSettled()
    await openSection(window, 'Overview')
    await text(window, 'Claude Code skips this agent').waitFor()
    await button(window, 'Reveal file silent').click()
    const silent = join(fixture.config, 'agents', 'silent.md')
    let opened = []
    await waitUntil(async () => {
      opened = await session.externalOpens()
      return opened.length > 0
    }, 'the agent’s file to be shown')
    assert.deepEqual(opened, [{ name: 'showItemInFolder', target: silent }])
    // Only an agent's file.
    const other = join(fixture.config, 'settings.json')
    assert.equal(await window.evaluate((path) => window.api.revealAgent(path), other), false)

    const hooksIn = async (project) => {
      const { report } = await window.evaluate((path) => window.api.inspectHooks(path), project)
      assert.ok(!JSON.stringify(report).includes('SENTINEL'))
      return report.hooks.map(({ source, state, target }) => [source.agent, state, target.program])
    }
    assert.deepEqual(await hooksIn(null), [['loud', 'with-agent', 'notify']])
    await session.grantProject()
    await session.scansSettled()
    // The project's own agent of that name is used there instead.
    assert.deepEqual(await hooksIn(fixture.project), [])

    rmSync(silent)
    await text(window, 'Claude Code skips this agent').waitFor({ state: 'detached' })
    assert.deepEqual(fixture.cliCalls(), [])
  }
)
