import assert from 'node:assert/strict'
import { join } from 'node:path'
import { e2eTest, folderContents, readJson, writeJson } from './harness.mjs'
import { button, openRow, openSection, row, text } from './screen.mjs'

const SECRET = 'fixture-secret-0123456789abcdef'
const REMOTE = { type: 'http', url: 'https://mcp.example.invalid/mcp' }
const LOCAL_PROGRAM = { type: 'stdio', command: 'node', args: ['server.js'] }

const claudeJson = ({ config }) => join(config, '.claude.json')
const mcpJson = ({ project }) => join(project, '.mcp.json')
const cliArguments = ({ cliCalls }) => cliCalls().map(({ args }) => args.join(' '))

const withRemoteServer = {
  prepare: (fixture) => writeJson(claudeJson(fixture), { mcpServers: { remote: REMOTE } })
}
const withProjectServers = {
  prepare: (fixture) => {
    writeJson(mcpJson(fixture), { mcpServers: { shared: LOCAL_PROGRAM, kept: LOCAL_PROGRAM } })
    writeJson(claudeJson(fixture), {
      projects: { [fixture.project]: { enabledMcpjsonServers: ['shared', 'kept'] } }
    })
  }
}

e2eTest('adds a server, keeping its secret out of the command line', {}, async (session) => {
  const { window, fixture } = session
  await openSection(window, 'MCP servers')
  await button(window, 'Add server').click()
  const dialog = window.getByRole('dialog')
  await dialog.getByLabel('Server name').fill('notes')
  await dialog.getByLabel('Command').fill('node')
  await dialog.getByLabel('Arguments').fill('server.js')
  await button(dialog, 'Add environment variable').click()
  await dialog.getByLabel('Name', { exact: true }).fill('API_KEY')
  await dialog.getByLabel('Use a literal value').check()
  await dialog.getByLabel('Literal value', { exact: true }).fill(SECRET)
  await button(dialog, 'Add server').click()
  await button(dialog, 'Confirm and add').waitFor()
  assert.deepEqual(fixture.cliCalls(), [])

  await button(dialog, 'Confirm and add').click()
  await text(window, 'Added notes to user scope.').waitFor()
  assert.deepEqual(readJson(claudeJson(fixture)).mcpServers.notes, {
    ...LOCAL_PROGRAM,
    env: { API_KEY: SECRET }
  })
  assert.deepEqual(cliArguments(fixture), ['mcp add-json --scope user -- notes -'])

  await session.scansSettled()
  await session.quit()
  const leaks = Object.entries(folderContents(fixture.profile))
    .filter(([, content]) => content.includes(SECRET))
    .map(([path]) => path)
  assert.deepEqual(leaks, [], 'Megatron stored the secret')
})

e2eTest(
  'removes a project server only after it is confirmed',
  withProjectServers,
  async (session) => {
    const { window, fixture } = session
    await session.grantProject()
    await openRow(window, 'MCP servers', 'shared')
    await button(window, 'Remove').click()
    await button(window.getByRole('dialog'), 'Cancel').click()
    assert.deepEqual(fixture.cliCalls(), [])

    await button(window, 'Remove').click()
    await button(window.getByRole('dialog'), 'Remove').click()
    await text(window, "Removed shared from the project's .mcp.json.").waitFor()
    await row(window, 'kept').waitFor()
    await row(window, 'shared').waitFor({ state: 'detached' })
    assert.deepEqual(readJson(mcpJson(fixture)), { mcpServers: { kept: LOCAL_PROGRAM } })
    const [{ args, cwd }] = fixture.cliCalls()
    assert.equal(args.join(' '), 'mcp remove --scope project -- shared')
    assert.equal(cwd, fixture.project)
  }
)

e2eTest(
  'reports a removal the CLI refused, or claimed without doing',
  withRemoteServer,
  async ({ window, fixture }) => {
    const remove = async () => {
      await button(window, 'Remove').click()
      await button(window.getByRole('dialog'), 'Remove').click()
    }
    await openRow(window, 'MCP servers', 'remote')
    fixture.setCli('fail', 'The fixture CLI refused')
    await remove()
    await window.getByText('The fixture CLI refused').waitFor()

    fixture.setCli('ignore')
    await remove()
    await window
      .getByText('Claude Code reported success, but remote is still declared in user scope.')
      .waitFor()
    assert.deepEqual(readJson(claudeJson(fixture)).mcpServers, { remote: REMOTE })
  }
)

e2eTest(
  "puts a project's servers back to waiting for approval",
  withProjectServers,
  async (session) => {
    const { window, fixture } = session
    await session.grantProject()
    await openRow(window, 'MCP servers', 'shared')
    await text(window, 'Approved').waitFor()
    await button(window, "Reset this project's choices").click()
    await button(window.getByRole('dialog'), 'Reset').click()
    await text(window, 'Reset the .mcp.json choices: 2 servers wait for approval.').waitFor()
    await text(window, 'Waiting for approval').waitFor()
    const [{ args, cwd }] = fixture.cliCalls()
    assert.equal(args.join(' '), 'mcp reset-project-choices')
    assert.equal(cwd, fixture.project)
  }
)

e2eTest(
  'signs in through a terminal and out again, judged by the state each leaves',
  withRemoteServer,
  async (session) => {
    const { window, fixture } = session
    await openRow(window, 'MCP servers', 'remote')
    await button(window, 'Log in').click()
    await button(window, 'Check sign-in').click()
    await window.getByText('remote still needs authentication.').waitFor()
    const [script, ...others] = await session.takeTerminals()
    assert.ok(script.includes("'mcp' 'login' '--' 'remote'"), script)
    assert.deepEqual(others, [])

    fixture.signIn('remote')
    await button(window, 'Check sign-in').click()
    await text(window, 'Signed in to remote.').waitFor()

    await button(window, 'Log out').click()
    await button(window.getByRole('dialog'), 'Log out').click()
    await window.getByText('Logged out of remote.').waitFor()
    assert.deepEqual(cliArguments(fixture), [
      'mcp get -- remote',
      'mcp get -- remote',
      'mcp logout -- remote',
      'mcp get -- remote'
    ])
  }
)
