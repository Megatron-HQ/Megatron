import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { e2eTest, readJson, writeJson } from './harness.mjs'
import { button, openSection, text } from './screen.mjs'

const SECRET = 'SENTINEL-hook-secret'
const stop = (command) => ({ Stop: [{ hooks: [{ type: 'command', command }] }] })
const inspectHooks = ({ window }, project) =>
  window.evaluate((path) => window.api.inspectHooks(path), project)

e2eTest(
  'lists hooks from settings, plugins and skills without running or exposing one',
  {
    plugins: [
      { name: 'demo', version: '1.0.0', scope: 'user' },
      { name: 'quiet', version: '1.0.0', scope: 'user', enabled: false }
    ],
    prepare: ({ config }) => {
      const user = join(config, 'settings.json')
      writeJson(user, { ...readJson(user), hooks: stop(`claude --token ${SECRET}`) })
      const { plugins } = readJson(join(config, 'plugins', 'installed_plugins.json'))
      for (const [id, [{ installPath }]] of Object.entries(plugins)) {
        mkdirSync(join(installPath, 'hooks'))
        writeJson(join(installPath, 'hooks', 'hooks.json'), { hooks: stop(id.split('@')[0]) })
      }
      const guard = join(config, 'skills', 'guard')
      mkdirSync(guard)
      writeFileSync(
        join(guard, 'SKILL.md'),
        `---\nname: guard\ndescription: Checks.\nhooks: ${JSON.stringify(stop('guard'))}\n---\n`
      )
    }
  },
  async (session) => {
    const { window, fixture } = session
    await session.scansSettled()
    assert.deepEqual(await inspectHooks(session, fixture.project), {
      ok: false,
      reason: 'needs-access'
    })

    const { report } = await inspectHooks(session, null)
    assert.deepEqual(
      report.hooks.map(({ source, state, target }) => [source.kind, state, target.program]),
      [
        ['settings', 'active', 'claude'],
        ['plugin', 'active', 'demo'],
        ['plugin', 'plugin-off', 'quiet'],
        ['skill', 'after-skill', 'guard']
      ]
    )
    assert.equal(report.hooks[0].target.hidesMore, true)
    assert.ok(!JSON.stringify(report).includes(SECRET))

    await session.grantProject()
    const shared = join(fixture.project, '.claude', 'settings.json')
    writeJson(shared, { ...readJson(shared), disableAllHooks: true })
    const inProject = (await inspectHooks(session, fixture.project)).report
    assert.equal(inProject.turnedOffBy, shared)
    assert.ok(inProject.hooks.every(({ state }) => state === 'hooks-off'))

    writeFileSync(shared, '{ broken')
    const broken = (await inspectHooks(session, fixture.project)).report
    assert.equal(broken.complete, false)
    assert.deepEqual(
      broken.unread.map(({ source, status }) => [source.path, status]),
      [[shared, 'invalid']]
    )

    await assert.rejects(window.evaluate(() => window.api.inspectHooks('relative')))
    assert.deepEqual(fixture.cliCalls(), [])
  }
)

e2eTest(
  'leads from a mistake in Overview to the hook in its project, and follows a fix',
  {
    plugins: [{ name: 'demo', version: '1.0.0', scope: 'user' }],
    prepare: ({ config }) => {
      const user = join(config, 'settings.json')
      writeJson(user, { ...readJson(user), hooks: stop(`notify --key ${SECRET}`) })
    }
  },
  async (session) => {
    const { window, fixture } = session
    const shared = join(fixture.project, '.claude', 'settings.json')
    const original = readJson(shared)
    writeJson(shared, { ...original, hooks: { PreToolUse: [{ hooks: [{ type: 'command' }] }] } })
    await session.grantProject()
    await session.scansSettled()

    await openSection(window, 'Overview')
    const finding = button(window, 'Open: A hook is written incorrectly, Project settings')
    await finding.click()

    await window.getByRole('heading', { name: /^Hooks in/, level: 2 }).waitFor()
    const chosen = window
      .getByRole('group', { name: 'Show settings for' })
      .getByRole('button', { pressed: true })
    assert.match(await chosen.textContent(), new RegExp(basename(fixture.project)))
    const mistake = window.getByRole('button', { name: /Incorrect *, from Project$/ })
    await mistake.focus()
    await window.keyboard.press('Enter')
    await text(window, 'The “command” field is missing.').waitFor()
    await window.getByRole('button', { name: /runs notify … *, from User$/ }).waitFor()
    assert.ok(!(await window.content()).includes(SECRET))

    await window.getByRole('radio', { name: 'User' }).click()
    assert.equal(await mistake.count(), 0)
    // The source that was chosen has no hooks left there, so all of them show again.
    await button(window, 'Every project').click()
    await window.getByRole('button', { name: /runs notify … *, from User$/ }).waitFor()

    writeJson(shared, { ...original, hooks: stop('fixed') })
    await openSection(window, 'Overview')
    await finding.waitFor({ state: 'detached' })
    assert.deepEqual(fixture.cliCalls(), [])
  }
)
