import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { e2eTest, folder, writeSkill } from './harness.mjs'
import { button, openFolderSettings, row, text } from './screen.mjs'

const workspaceOf = ({ root }) => join(root, 'workspace')

function writeWorkspace(fixture) {
  for (const name of ['alpha', 'beta']) {
    const repository = folder(workspaceOf(fixture), name)
    writeFileSync(join(folder(repository, '.git'), 'HEAD'), 'ref: refs/heads/main\n')
    writeSkill(join(repository, '.claude', 'skills', `${name}-skill`), `${name}-skill`, 'A skill.')
  }
}

const grants = (window) =>
  window.evaluate(async () => (await window.api.listAllowedPaths()).map(({ path }) => path))

async function assertSkillsListed(session, listed, unlisted) {
  await session.scansSettled()
  for (const name of listed) await row(session.window, name).waitFor()
  for (const name of unlisted) await row(session.window, name).waitFor({ state: 'detached' })
}

e2eTest(
  'adds, narrows and revokes a folder in Settings, and its skills follow',
  { prepare: writeWorkspace },
  async (session) => {
    const { window, fixture } = session
    const workspace = workspaceOf(fixture)
    const alpha = join(workspace, 'alpha')
    await assertSkillsListed(session, ['global-skill'], ['alpha-skill', 'beta-skill'])

    await openFolderSettings(window)
    await session.chooseInFolderPicker()
    await button(window, 'Add folder…').click()
    await text(window, 'No project folders granted').waitFor()
    assert.deepEqual(await grants(window), [])

    await session.chooseInFolderPicker(workspace)
    await button(window, 'Add folder…').click()
    await text(window, workspace).waitFor()
    await assertSkillsListed(session, ['alpha-skill', 'beta-skill'], [])

    await button(window, 'Revoke access to workspace').click()
    await window.getByText('2 projects inside it lose access.').waitFor()
    await button(window, 'Cancel').click()
    assert.deepEqual(await grants(window), [workspace])

    await session.chooseInFolderPicker(alpha)
    await button(window, 'Revoke access to workspace').click()
    await button(window, 'Keep some folders…').click()
    await text(window, alpha).waitFor()
    await assertSkillsListed(session, ['alpha-skill'], ['beta-skill'])
    assert.deepEqual(await grants(window), [alpha])

    await button(window, 'Revoke access to alpha').click()
    await button(window, 'Revoke').click()
    await text(window, 'No project folders granted').waitFor()
    await assertSkillsListed(session, ['global-skill'], ['alpha-skill', 'beta-skill'])

    await session.quit()
    await session.start()
    await assertSkillsListed(session, ['global-skill'], ['alpha-skill', 'beta-skill'])
    assert.deepEqual(await grants(session.window), [])
  }
)
