import assert from 'node:assert/strict'
import { symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { e2eTest, readJson, writeJson } from './harness.mjs'
import { button, openSection, text } from './screen.mjs'

const SECRET = 'SENTINEL-configuration-secret'

function settingsFiles({ config, project }) {
  const user = join(config, 'settings.json')
  const shared = join(project, '.claude', 'settings.json')
  const local = join(project, '.claude', 'settings.local.json')
  return { user, shared, local }
}

function writeConflicts(fixture) {
  const { user, shared, local } = settingsFiles(fixture)
  writeJson(user, {
    ...readJson(user),
    model: 'haiku',
    permissions: { deny: ['Bash(git push *)'] }
  })
  writeJson(shared, { ...readJson(shared), model: 'sonnet', env: { API_TOKEN: SECRET } })
  writeJson(local, { model: 'opus', permissions: { allow: ['Bash(git push origin main)'] } })
}

const setting = (window, key) => window.getByRole('button', { name: new RegExp(`^${key} *:`) })
const project = (window, fixture) =>
  button(window.getByRole('group', { name: 'Show settings for' }), basename(fixture.project))
const permissions = (window) => button(window.getByLabel('Configuration panels'), 'Permissions')

e2eTest(
  'explains which setting applies in a project, and changes nothing',
  { prepare: ({ config }) => writeJson(join(config, 'settings.json'), {}) },
  async (session) => {
    const { window, fixture } = session
    const { user, shared, local } = settingsFiles(fixture)
    writeConflicts(fixture)
    const before = [user, shared, local].map(readJson)
    await session.grantProject()
    await openSection(window, 'Configuration')
    await setting(window, 'model').filter({ hasText: 'haiku' }).waitFor()

    await project(window, fixture).click()
    const model = setting(window, 'model').filter({ hasText: 'opus' })
    await model.focus()
    await window.keyboard.press('Enter')
    const files = window.getByRole('listitem').filter({ has: model }).getByRole('listitem')
    assert.match(await files.nth(0).textContent(), /^Local.*opus.*In effect/)
    assert.match(await files.nth(1).textContent(), /^Project.*sonnet.*Overridden/)
    assert.match(await files.nth(2).textContent(), /^User.*haiku.*Overridden/)

    await session.captureClipboard()
    await files.nth(1).getByRole('button', { name: /^Copy/ }).click()
    await text(window, 'Copied.').waitFor()
    assert.equal(await session.copiedText(), 'sonnet')

    await button(window, 'Compare').click()
    await setting(window, 'model').filter({ hasText: 'every project: haiku' }).waitFor()
    await setting(window, 'env.API_TOKEN').filter({ hasText: 'Set, value hidden' }).waitFor()
    assert.ok(!(await window.content()).includes(SECRET))
    await setting(window, 'env.API_TOKEN').click()
    const token = window
      .getByRole('listitem')
      .filter({ has: setting(window, 'env.API_TOKEN') })
      .getByRole('listitem')
    await token.getByRole('button', { name: /^Reveal file/ }).waitFor()
    assert.equal(await token.getByRole('button', { name: /^Copy/ }).count(), 0)

    await text(window, 'When files disagree, the higher one usually wins.').waitFor()
    await permissions(window).click()
    await window.getByRole('button', { name: /^Bash\(git push origin main\)/ }).click()
    await text(
      window,
      'The deny rule Bash(git push *) is checked first and covers this one.'
    ).waitFor()

    // Untrue of rules, where a deny wins from any file.
    assert.equal(await text(window, 'When files disagree, the higher one usually wins.').count(), 0)

    assert.deepEqual([user, shared, local].map(readJson), before)
    assert.deepEqual(fixture.cliCalls(), [])
  }
)

e2eTest(
  'shows a broken file, reads it again once fixed, and lets go of a revoked project',
  { prepare: ({ config }) => writeJson(join(config, 'settings.json'), {}) },
  async (session) => {
    const { window, fixture } = session
    const { shared } = settingsFiles(fixture)
    writeConflicts(fixture)
    const valid = readJson(shared)
    writeFileSync(shared, '{ "model": ')
    await session.grantProject()
    await openSection(window, 'Configuration')
    await project(window, fixture).click()
    await text(window, 'Not valid JSON').waitFor()
    // The local file outranks the broken one, so its value is still certain.
    await setting(window, 'model').filter({ hasText: 'opus' }).waitFor()

    writeJson(shared, valid)
    await button(window, 'Refresh').click()
    await setting(window, 'env.API_TOKEN').waitFor()
    assert.equal(await text(window, 'Not valid JSON').count(), 0)

    await window.evaluate((path) => window.api.revokeAllowedPath(path), fixture.project)
    await session.scansSettled()
    await setting(window, 'model').filter({ hasText: 'haiku' }).waitFor()
    assert.equal(await project(window, fixture).count(), 0)
  }
)

e2eTest(
  'doesn’t report the user’s settings as unset while the Claude Code folder is gone',
  {
    prepare: (fixture) => {
      writeJson(join(fixture.config, 'settings.json'), { model: 'haiku' })
      // Windows won't move a folder the app watches, but a link to it can go.
      fixture.configLink = join(fixture.root, 'linked-config')
      symlinkSync(fixture.config, fixture.configLink, 'junction')
      fixture.environment.CLAUDE_CONFIG_DIR = fixture.configLink
    }
  },
  async (session) => {
    const { window, fixture } = session
    await session.scansSettled()
    await openSection(window, 'Configuration')
    await setting(window, 'model').waitFor()

    unlinkSync(fixture.configLink)
    await button(window, 'Refresh').click()
    await text(
      window,
      'Megatron can’t find your Claude Code folder right now, so it can’t read your settings.'
    ).waitFor()
    const refused = { ok: false, reason: 'unavailable' }
    assert.deepEqual(await window.evaluate(() => window.api.inspectConfig(null)), refused)
    assert.deepEqual(await window.evaluate(() => window.api.inspectHooks(null)), refused)

    symlinkSync(fixture.config, fixture.configLink, 'junction')
    await button(window, 'Refresh').click()
    await setting(window, 'model').filter({ hasText: 'haiku' }).waitFor()
  }
)
