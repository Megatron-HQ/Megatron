import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { e2eTest } from './harness.mjs'
import { button, openSection, text } from './screen.mjs'

const SECRET = 'SENTINEL-instructions-secret'

function write(file, content) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
  return file
}

const inspect = ({ window }, project) =>
  window.evaluate((path) => window.api.inspectInstructions(path), project)
const read = ({ window }, project, path) =>
  window.evaluate(([from, file]) => window.api.readInstruction(from, file), [project, path])
const group = (window, name) => window.getByRole('region', { name, exact: true })

e2eTest(
  'shows which instruction files load in a project, and opens only those',
  {
    prepare: ({ config, project }) => {
      write(join(config, 'CLAUDE.md'), 'Answer in English.')
      write(
        join(project, 'CLAUDE.md'),
        '# House rules\n\nUse tabs. See @docs/commands.md and @docs/gone.md.\n'
      )
      write(join(project, 'docs', 'commands.md'), 'Use @../CLAUDE.md and npm test.')
      write(join(project, '.claude', 'rules', 'api.md'), '---\npaths: src/**\n---\nValidate input.')
      write(join(project, 'web', 'CLAUDE.md'), 'Größe zählt.')
      write(join(project, 'AGENTS.md'), 'For other tools.')
      write(join(project, '.env'), SECRET)
    }
  },
  async (session) => {
    const { window, fixture } = session
    const { project } = fixture
    await session.scansSettled()
    const shared = join(project, 'CLAUDE.md')
    const before = readFileSync(shared, 'utf8')
    assert.deepEqual(await inspect(session, project), { ok: false, reason: 'needs-access' })
    assert.deepEqual(await read(session, project, shared), { status: 'missing' })

    await session.grantProject()
    await openSection(window, 'Configuration')
    await button(window.getByLabel('Configuration panels'), 'Instructions').click()
    await button(
      window.getByRole('group', { name: 'Show settings for' }),
      basename(project)
    ).click()

    const start = group(window, 'At the start')
    const main = start.getByRole('button', { name: /^CLAUDE\.md.*Import not found/ })
    await main.waitFor()
    await start.getByRole('button', { name: /^docs\/commands\.md/ }).waitFor()
    const later = group(window, 'Later')
    await later.getByRole('button', { name: /^\.claude\/rules\/api\.md.*src\/\*\*/ }).waitFor()
    await later.getByRole('button', { name: /^web\/CLAUDE\.md.*In web/ }).waitFor()
    await group(window, 'Not loaded')
      .getByRole('button', { name: /^AGENTS\.md.*CLAUDE\.md is used/ })
      .waitFor()

    await main.focus()
    await window.keyboard.press('Enter')
    await window.getByRole('heading', { name: 'House rules' }).waitFor()
    await text(
      window,
      'It imports @docs/gone.md, but there is no such file. Claude Code skips it without saying so.'
    ).waitFor()

    await later.getByRole('button', { name: /^\.claude.*api\.md/ }).click()
    await window
      .getByRole('region', { name: 'Text of .claude/rules/api.md' })
      .filter({ hasText: /paths: src\/\*\*.*Validate input\./s })
      .waitFor()

    const search = window.getByRole('searchbox', { name: 'Search instruction files' })
    await search.fill('rules')
    await later.getByRole('button', { name: /^\.claude.*api\.md/ }).waitFor()
    assert.equal(await start.count(), 0)
    await search.fill('')

    // The window can't use the preview to read another file of the project.
    assert.deepEqual(await read(session, project, join(project, '.env')), { status: 'missing' })
    assert.ok(!(await window.content()).includes(SECRET))

    writeFileSync(join(project, 'docs', 'gone.md'), 'Found again.')
    await button(window, 'Refresh').click()
    await start.getByRole('button', { name: /^docs\/gone\.md/ }).waitFor()

    await button(window, 'Open project page').click()
    await window.getByRole('heading', { name: basename(project), level: 2 }).waitFor()
    await button(window, `Instructions for ${basename(project)}`).click()
    await start.waitFor()

    assert.equal(readFileSync(shared, 'utf8'), before)
    assert.deepEqual(fixture.cliCalls(), [])
  }
)

e2eTest(
  'keeps Claude’s own notes closed until the user asks, and closes them again',
  {
    prepare: (fixture) => {
      const name = fixture.project.replace(/[^a-zA-Z0-9]/g, '-')
      fixture.memory = join(fixture.config, 'projects', name, 'memory')
      write(join(fixture.memory, 'MEMORY.md'), '- [Tabs](tabs.md)')
      write(join(fixture.memory, 'tabs.md'), SECRET)
    }
  },
  async (session) => {
    const { window, fixture } = session
    const { project, memory } = fixture
    const note = join(memory, 'tabs.md')
    await session.grantProject()
    await openSection(window, 'Configuration')
    await button(window.getByLabel('Configuration panels'), 'Instructions').click()
    await button(
      window.getByRole('group', { name: 'Show settings for' }),
      basename(project)
    ).click()

    const section = group(window, 'Auto-memory')
    await button(section, 'Show auto-memory').waitFor()
    assert.equal((await inspect(session, project)).report.autoMemory.status, 'not-shown')
    assert.deepEqual(await read(session, project, note), { status: 'missing' })

    await button(section, 'Show auto-memory').click()
    await section.getByRole('button', { name: /^MEMORY\.md.*Sent at the start/ }).waitFor()
    await section.getByRole('button', { name: /^tabs\.md.*When Claude needs it/ }).click()
    await text(section, SECRET).waitFor()

    await button(section, 'Hide auto-memory').click()
    await button(section, 'Show auto-memory').waitFor()
    assert.ok(!(await window.content()).includes(SECRET))
    assert.deepEqual(await read(session, project, note), { status: 'missing' })
    assert.deepEqual(fixture.cliCalls(), [])
  }
)
