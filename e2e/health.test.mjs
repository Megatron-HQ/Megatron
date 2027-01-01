import assert from 'node:assert/strict'
import { join } from 'node:path'
import { e2eTest, writeJson, writeSkill } from './harness.mjs'

const REMOTE = { type: 'http', url: 'https://mcp.example.invalid/mcp' }
const getHealth = ({ window }) => window.evaluate(() => window.api.getHealth())
const byRule = ({ findings }, ruleId) => findings.filter((finding) => finding.ruleId === ruleId)

e2eTest(
  'gathers what needs attention, and hides a finding until it is shown again',
  {
    plugins: [{ name: 'demo', version: '1.0.0', available: '2.0.0', scope: 'user' }],
    prepare: (fixture) => {
      writeJson(join(fixture.config, '.claude.json'), {
        mcpServers: { fine: REMOTE, incomplete: { type: 'http' } }
      })
      writeSkill(join(fixture.config, 'skills', 'broken'), 'broken', '')
    }
  },
  async (session) => {
    const { window, fixture } = session
    await session.scansSettled()
    const report = await getHealth(session)

    const [update] = byRule(report, 'plugin-update')
    assert.equal(update?.resourceName, 'demo')
    assert.equal(update.dismissal, null)
    assert.equal(byRule(report, 'mcp-server-skipped').length, 1)
    assert.equal(byRule(report, 'missing-description')[0]?.resourceName, 'broken')
    // The fixture has no prompt history, so unused skills can't be judged: said, not hidden.
    assert.equal(report.sources.find(({ name }) => name === 'unused-skills').state, 'not-checked')
    assert.equal(report.contextMeasuredAt, null)
    // Every folder here was read, so no project may be told that its lists are incomplete.
    assert.deepEqual(report.gaps, { everywhere: false, files: [], folders: [] })

    await window.evaluate((id) => window.api.dismissHealthFinding(id, null), update.id)
    assert.deepEqual(byRule(await getHealth(session), 'plugin-update')[0].dismissal, {
      until: null
    })
    await window.evaluate((id) => window.api.restoreHealthFinding(id), update.id)
    assert.equal(byRule(await getHealth(session), 'plugin-update')[0].dismissal, null)

    await assert.rejects(
      window.evaluate(() => window.api.dismissHealthFinding('unused-skills:0000000000000000', null))
    )
    await assert.rejects(window.evaluate(() => window.api.dismissHealthFinding('C:\\', null)))
    // Asking for health runs nothing.
    assert.deepEqual(fixture.cliCalls(), [])

    await window.evaluate((id) => window.api.dismissHealthFinding(id, 7), update.id)
    await session.quit()
    await session.start()
    await session.scansSettled()
    const [snoozed] = byRule(await getHealth(session), 'plugin-update')
    assert.ok(Date.parse(snoozed.dismissal?.until) > Date.now(), 'The snooze was lost')
  }
)
