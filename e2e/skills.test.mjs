import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { e2eTest, folder, folderContents } from './harness.mjs'
import { button, openSection, row, text } from './screen.mjs'

e2eTest(
  'lists skills, finds one by search and shows its files, changing none',
  {
    plugins: [{ name: 'demo', version: '1.0.0' }],
    prepare: ({ project }) =>
      writeFileSync(
        join(folder(project, '.claude', 'skills', 'project-skill', 'references'), 'notes.md'),
        'Fixture reference notes.\n'
      )
  },
  async (session) => {
    const { window, fixture } = session
    await session.grantProject()
    const before = folderContents(fixture.project)
    await openSection(window, 'Skills')
    for (const name of ['global-skill', 'project-skill', 'demo-skill'])
      await row(window, name).waitFor()

    await window.getByRole('button', { name: /^Search skills/ }).click()
    const search = window.getByRole('dialog')
    await search.getByRole('combobox').fill('no such thing')
    await text(search, 'Nothing found.').waitFor()
    await search.getByRole('combobox').fill('fixture project')
    await search.getByRole('option', { name: /project-skill/ }).click()

    await button(window, 'Back to skills').waitFor()
    await text(window, 'A fixture project skill.').waitFor()
    await button(window, 'View files').click()
    await window.getByText('Fixture instructions for project-skill.').waitFor()
    const files = window.getByRole('tree', { name: 'Skill files' })
    await window.getByLabel('Filter skill files').fill('notes')
    await files.getByRole('treeitem', { name: 'notes.md' }).click()
    await window.getByText('Fixture reference notes.').waitFor()
    assert.equal(await files.getByRole('treeitem', { name: 'SKILL.md' }).count(), 0)

    await button(window, 'Back to skill details').click()
    await button(window, 'Back to skills').click()
    await row(window, 'global-skill').waitFor()
    assert.deepEqual(folderContents(fixture.project), before)
    assert.deepEqual(fixture.cliCalls(), [])
  }
)
