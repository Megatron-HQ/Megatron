import { describe, expect, it } from 'vitest'
import * as security from './ipc-security'
import { IPC_CHANNELS, type PluginActionInput, type PluginRow } from '../shared/ipc'

const ABS = process.platform === 'win32' ? 'C:\\repo' : '/repo'

const REPORT = {
  period: { kind: 'month', from: '2026-11-01', to: '2026-11-30' },
  groupBy: 'project',
  project: null
}

describe('renderer trust boundary', () => {
  it('accepts project linking by IDs and rejects renderer-supplied paths or incomplete requests', () => {
    expect(() =>
      security.validateIpcArguments(IPC_CHANNELS.usageLinkProjects, [
        { sourceId: 'old', targetId: 'current' }
      ])
    ).not.toThrow()
    expect(() =>
      security.validateIpcArguments(IPC_CHANNELS.usageUnlinkProject, ['old'])
    ).not.toThrow()
    for (const args of [
      [],
      [{ sourceId: 'old' }],
      [{ sourceId: '', targetId: 'current' }],
      [{ sourceId: 'old', targetId: 'old' }],
      [{ sourceId: 'old', targetId: 'current', path: 'C:\\arbitrary' }]
    ]) {
      expect(() => security.validateIpcArguments(IPC_CHANNELS.usageLinkProjects, args)).toThrow()
    }
    expect(() => security.validateIpcArguments(IPC_CHANNELS.usageUnlinkProject, [])).toThrow()
    expect(() =>
      security.validateIpcArguments(IPC_CHANNELS.usageProjects, ['C:\\arbitrary'])
    ).toThrow()
  })
  it('requires a matching indexed installation with known enablement', () => {
    const input = { name: 'demo', marketplace: 'market', scope: 'user', projectPath: null }
    const plugin = {
      name: 'demo',
      marketplace: 'market',
      installs: [{ scope: 'user', project_path: null, enablement_known: true }]
    } as PluginRow
    expect(security.canManagePluginInstall(input, plugin)).toBe(true)
    expect(security.canManagePluginInstall({ ...input, scope: 'local' }, plugin)).toBe(false)
    expect(security.canManagePluginInstall(input, null)).toBe(false)
    expect(
      security.canManagePluginInstall(input, {
        ...plugin,
        installs: [{ ...plugin.installs[0], enablement_known: false }]
      })
    ).toBe(false)
  })

  it('explains a denied action when the registered project folder is gone', () => {
    const projectPath = 'C:\\repos\\moved'
    const input: PluginActionInput = {
      name: 'demo',
      marketplace: 'market',
      scope: 'project',
      projectPath
    }
    const plugin = {
      name: 'demo',
      marketplace: 'market',
      installs: [
        {
          scope: 'project',
          project_path: projectPath,
          enablement_known: false,
          project_missing: true
        }
      ]
    } as PluginRow

    expect(security.deniedPluginActionMessage(input, plugin)).toBe(
      `This install is registered to ${projectPath}, and that folder is missing. Megatron can't update, enable, disable, or uninstall it. ` +
        'Put the project back at that path to keep this install, or install the plugin again from its new location in Claude Code. ' +
        'The next scan shows the new install. This record stays until Claude Code removes it.'
    )
  })

  it.each([
    [IPC_CHANNELS.usageCalendar, [2026]],
    [IPC_CHANNELS.usageDay, ['2024-02-29']],
    [IPC_CHANNELS.usageReport, [REPORT]],
    [IPC_CHANNELS.usageReport, [{ ...REPORT, groupBy: 'effort', project: 'C:\\work\\app' }]]
  ])('accepts valid calendar requests for %s', (channel, args) => {
    expect(() => security.validateIpcArguments(channel, args)).not.toThrow()
  })
  it.each([
    [IPC_CHANNELS.setAutoUpdateCheck, [true]],
    [IPC_CHANNELS.setAutoUpdateCheck, [false]],
    [IPC_CHANNELS.getUpdateState, []],
    [IPC_CHANNELS.checkForUpdates, []],
    [IPC_CHANNELS.installUpdate, []]
  ])('accepts valid update requests for %s', (channel, args) => {
    expect(() => security.validateIpcArguments(channel, args)).not.toThrow()
  })
  it.each([
    [IPC_CHANNELS.usageHistoryStatus, []],
    [IPC_CHANNELS.backUpUsageHistory, []],
    [IPC_CHANNELS.chooseUsageBackup, []],
    [IPC_CHANNELS.discardUsageBackup, [1]],
    [IPC_CHANNELS.startFreshUsageHistory, []],
    [IPC_CHANNELS.restoreUsageBackup, [1, true]],
    [IPC_CHANNELS.restoreUsageBackup, [2, false]],
    [IPC_CHANNELS.undoUsageRestore, ['2026-12-24T12:00:00.000Z']]
  ])('accepts valid usage history requests for %s', (channel, args) => {
    expect(() => security.validateIpcArguments(channel, args)).not.toThrow()
  })
  it.each([
    [IPC_CHANNELS.backUpUsageHistory, [ABS]],
    [IPC_CHANNELS.chooseUsageBackup, [ABS]],
    [IPC_CHANNELS.discardUsageBackup, []],
    [IPC_CHANNELS.discardUsageBackup, [ABS]],
    [IPC_CHANNELS.restoreUsageBackup, []],
    [IPC_CHANNELS.restoreUsageBackup, [true]],
    [IPC_CHANNELS.restoreUsageBackup, [1, 'true']],
    [IPC_CHANNELS.restoreUsageBackup, [1.5, true]],
    [IPC_CHANNELS.restoreUsageBackup, [1, true, ABS]],
    [IPC_CHANNELS.undoUsageRestore, []],
    [IPC_CHANNELS.undoUsageRestore, [ABS]],
    [IPC_CHANNELS.undoUsageRestore, ['2026-12-24']],
    [IPC_CHANNELS.undoUsageRestore, ['2026-12-24T12:00:00.000Z', ABS]]
  ])('refuses a usage history request that names a file: %s %j', (channel, args) => {
    expect(() => security.validateIpcArguments(channel, args)).toThrow()
  })
  it.each([
    IPC_CHANNELS.createSupportReport,
    IPC_CHANNELS.copySupportReport,
    IPC_CHANNELS.saveSupportReport
  ])('takes no text or path from the window for %s', (channel) => {
    expect(() => security.validateIpcArguments(channel, [])).not.toThrow()
    for (const argument of [ABS, 'report text', undefined])
      expect(() => security.validateIpcArguments(channel, [argument])).toThrow()
  })
  it.each([
    [IPC_CHANNELS.listMcpServers, []],
    [IPC_CHANNELS.getMcpServerDetail, ['configured:github']],
    [IPC_CHANNELS.getMcpServerDetail, ['plugin:p:s'.padEnd(1024, 'x')]],
    [IPC_CHANNELS.revealAgent, ['/home/a/.claude/agents/review.md']],
    [IPC_CHANNELS.agentActivity, []],
    [IPC_CHANNELS.projectActivity, []],
    [IPC_CHANNELS.agentRunDetail, ['user:/home/a/.claude/agents/review.md']],
    [IPC_CHANNELS.agentInstructions, ['/home/a/.claude/agents/review.md']],
    [IPC_CHANNELS.setLastSection, ['agents']],
    [IPC_CHANNELS.revealMcpSource, ['configured:api', '/repo/.mcp.json']],
    [IPC_CHANNELS.setLastSection, ['mcp']],
    [IPC_CHANNELS.checkMcpConnections, []],
    [IPC_CHANNELS.checkMcpConnections, ['/repo']],
    [IPC_CHANNELS.confirmMcpCheck, []],
    [IPC_CHANNELS.getInitialMcpCheckConfirmed, []],
    [IPC_CHANNELS.confirmResidentTax, []],
    [IPC_CHANNELS.getInitialResidentTaxConfirmed, []],
    [IPC_CHANNELS.usageMcp, []],
    [
      IPC_CHANNELS.removeMcpServer,
      [{ serverId: 'configured:a b', scope: 'user', projectPath: null }]
    ],
    [
      IPC_CHANNELS.logoutMcpServer,
      [{ serverId: 'configured:api', scope: 'local', projectPath: ABS }]
    ],
    [IPC_CHANNELS.resetMcpProjectChoices, [ABS]],
    [IPC_CHANNELS.inspectConfig, [null]],
    [IPC_CHANNELS.inspectConfig, [ABS]],
    [IPC_CHANNELS.inspectHooks, [null]],
    [IPC_CHANNELS.inspectHooks, [ABS]],
    [IPC_CHANNELS.inspectInstructions, [null]],
    [IPC_CHANNELS.inspectInstructions, [ABS]],
    [IPC_CHANNELS.readInstruction, [null, ABS]],
    [IPC_CHANNELS.readInstruction, [ABS, ABS]],
    [IPC_CHANNELS.revealConfigSource, [null, ABS]],
    [IPC_CHANNELS.revealConfigSource, [ABS, ABS]],
    [IPC_CHANNELS.copyConfigText, [null, { kind: 'setting', key: 'model', path: ABS }]],
    [
      IPC_CHANNELS.copyConfigText,
      [ABS, { kind: 'rule', list: 'deny', rule: 'Read(./.env)', path: ABS }]
    ],
    [IPC_CHANNELS.setLastSection, ['configuration']],
    [IPC_CHANNELS.addMcpServer, [{ name: 'github', scope: 'user', projectPath: null }]],
    [
      IPC_CHANNELS.loginMcpServer,
      [{ serverId: 'configured:api', scope: 'local', projectPath: ABS }]
    ],
    [
      IPC_CHANNELS.loginMcpServer,
      [{ serverId: 'connector:claude_ai_Linear', scope: null, projectPath: null }]
    ],
    [
      IPC_CHANNELS.checkMcpSignIn,
      [{ serverId: 'configured:api', scope: 'user', projectPath: null }]
    ]
  ])('accepts MCP requests for %s', (channel, args) => {
    expect(() => security.validateIpcArguments(channel, args)).not.toThrow()
  })
  it.each([
    [IPC_CHANNELS.listMcpServers, ['configured:github']],
    [IPC_CHANNELS.getMcpServerDetail, []],
    [IPC_CHANNELS.getMcpServerDetail, ['']],
    [IPC_CHANNELS.getMcpServerDetail, [42]],
    [IPC_CHANNELS.getMcpServerDetail, ['configured:a', 'configured:b']],
    [IPC_CHANNELS.getMcpServerDetail, ['plugin:p:s'.padEnd(1025, 'x')]],
    [IPC_CHANNELS.getMcpServerDetail, ['configured:a\0b']],
    [IPC_CHANNELS.revealAgent, []],
    [IPC_CHANNELS.agentActivity, ['x']],
    [IPC_CHANNELS.projectActivity, [ABS]],
    [IPC_CHANNELS.agentRunDetail, []],
    [IPC_CHANNELS.agentRunDetail, ['']],
    [IPC_CHANNELS.agentRunDetail, [7]],
    [IPC_CHANNELS.agentInstructions, []],
    [IPC_CHANNELS.agentInstructions, ['']],
    [IPC_CHANNELS.agentInstructions, ['/a.md', 'extra']],
    [IPC_CHANNELS.revealAgent, ['']],
    [IPC_CHANNELS.revealAgent, [7]],
    [IPC_CHANNELS.revealAgent, ['/a.md', 'extra']],
    [IPC_CHANNELS.revealMcpSource, ['configured:api']],
    [IPC_CHANNELS.revealMcpSource, ['configured:api', '']],
    [IPC_CHANNELS.revealMcpSource, ['configured:api', 7]],
    [IPC_CHANNELS.revealMcpSource, ['x'.repeat(1025), '/repo/.mcp.json']],
    [IPC_CHANNELS.revealMcpSource, ['configured:api', '/repo/.mcp.json', 'extra']],
    [IPC_CHANNELS.checkMcpConnections, ['']],
    [IPC_CHANNELS.checkMcpConnections, [42]],
    [IPC_CHANNELS.checkMcpConnections, ['/repo', '/other']],
    [IPC_CHANNELS.confirmMcpCheck, [true]],
    [IPC_CHANNELS.confirmResidentTax, [true]],
    [IPC_CHANNELS.usageMcp, ['24h']],
    [IPC_CHANNELS.removeMcpServer, []],
    [IPC_CHANNELS.removeMcpServer, ['configured:a']],
    [IPC_CHANNELS.removeMcpServer, [{ serverId: 'configured:a', scope: 'user', projectPath: ABS }]],
    [
      IPC_CHANNELS.removeMcpServer,
      [{ serverId: 'plugin:p:s', scope: 'plugin', projectPath: null }]
    ],
    [
      IPC_CHANNELS.removeMcpServer,
      [{ serverId: 'configured:a', scope: 'user', projectPath: null }, 'extra']
    ],
    [
      IPC_CHANNELS.logoutMcpServer,
      [{ serverId: 'configured:a', scope: 'local', projectPath: 'rel' }]
    ],
    [IPC_CHANNELS.inspectConfig, []],
    [IPC_CHANNELS.inspectHooks, []],
    [IPC_CHANNELS.inspectInstructions, []],
    [IPC_CHANNELS.readInstruction, [ABS]],
    [IPC_CHANNELS.readInstruction, [ABS, 'rel']],
    [IPC_CHANNELS.readInstruction, ['rel', ABS]],
    [IPC_CHANNELS.inspectInstructions, ['relative/repo']],
    [IPC_CHANNELS.inspectInstructions, [ABS, ABS]],
    [IPC_CHANNELS.inspectHooks, ['relative/repo']],
    [IPC_CHANNELS.inspectHooks, [ABS, ABS]],
    [IPC_CHANNELS.revealConfigSource, [ABS]],
    [IPC_CHANNELS.revealConfigSource, [ABS, 'rel']],
    [IPC_CHANNELS.revealConfigSource, ['rel', ABS]],
    [IPC_CHANNELS.revealConfigSource, [null, null]],
    [IPC_CHANNELS.copyConfigText, [ABS]],
    [IPC_CHANNELS.copyConfigText, [ABS, 'any text']],
    [IPC_CHANNELS.copyConfigText, ['rel', { kind: 'setting', key: 'model', path: ABS }]],
    [IPC_CHANNELS.copyConfigText, [ABS, { kind: 'setting', key: 'model', path: 'rel' }]],
    [IPC_CHANNELS.copyConfigText, [ABS, { kind: 'setting', key: 1, path: ABS }]],
    [IPC_CHANNELS.copyConfigText, [ABS, { kind: 'rule', list: 'other', rule: 'Edit', path: ABS }]],
    [IPC_CHANNELS.copyConfigText, [ABS, { kind: 'text', text: 'any text', path: ABS }]],
    [IPC_CHANNELS.inspectConfig, ['relative/repo']],
    [IPC_CHANNELS.inspectConfig, [`${ABS}\0`]],
    [IPC_CHANNELS.inspectConfig, [42]],
    [IPC_CHANNELS.inspectConfig, [ABS, ABS]],
    [IPC_CHANNELS.resetMcpProjectChoices, []],
    [IPC_CHANNELS.resetMcpProjectChoices, ['relative/repo']],
    [IPC_CHANNELS.resetMcpProjectChoices, [`${ABS}\0`]],
    [IPC_CHANNELS.resetMcpProjectChoices, [ABS, ABS]],
    [IPC_CHANNELS.addMcpServer, []],
    [IPC_CHANNELS.addMcpServer, ['github']],
    [IPC_CHANNELS.addMcpServer, [['github']]],
    [IPC_CHANNELS.addMcpServer, [{ name: 'github' }, 'extra']],
    [IPC_CHANNELS.addMcpServer, [{ name: 'x'.repeat(300_000) }]],
    [IPC_CHANNELS.loginMcpServer, []],
    [IPC_CHANNELS.loginMcpServer, ['connector:claude_ai_Linear']],
    [IPC_CHANNELS.loginMcpServer, [{ serverId: 'connector:x', scope: null, projectPath: ABS }]],
    [IPC_CHANNELS.loginMcpServer, [{ serverId: '', scope: null, projectPath: null }]],
    [
      IPC_CHANNELS.loginMcpServer,
      [{ serverId: 'configured:a', scope: 'local', projectPath: 'rel' }]
    ],
    [
      IPC_CHANNELS.checkMcpSignIn,
      [{ serverId: 'configured:a', scope: 'plugin', projectPath: null }]
    ],
    [
      IPC_CHANNELS.checkMcpSignIn,
      [{ serverId: 'connector:x', scope: null, projectPath: null }, 'x']
    ]
  ])('rejects malformed MCP requests for %s', (channel, args) => {
    expect(() => security.validateIpcArguments(channel, args)).toThrow()
  })
  it.each([
    [IPC_CHANNELS.getInitialOnboarding, []],
    [IPC_CHANNELS.setOnboardingDone, []]
  ])('accepts onboarding requests for %s', (channel, args) => {
    expect(() => security.validateIpcArguments(channel, args)).not.toThrow()
  })
  it.each([
    [IPC_CHANNELS.getInitialSidebarCollapsed, []],
    [IPC_CHANNELS.setSidebarCollapsed, [true]],
    [IPC_CHANNELS.setSidebarCollapsed, [false]],
    [IPC_CHANNELS.setShowsAutoMemory, [true]]
  ])('accepts sidebar requests for %s', (channel, args) => {
    expect(() => security.validateIpcArguments(channel, args)).not.toThrow()
  })
  it.each([
    [IPC_CHANNELS.getInitialSidebarCollapsed, [true]],
    [IPC_CHANNELS.setSidebarCollapsed, []],
    [IPC_CHANNELS.setSidebarCollapsed, ['true']],
    [IPC_CHANNELS.setSidebarCollapsed, [1]],
    [IPC_CHANNELS.setSidebarCollapsed, [true, false]],
    [IPC_CHANNELS.setShowsAutoMemory, []],
    [IPC_CHANNELS.setShowsAutoMemory, ['true']]
  ])('rejects malformed sidebar requests for %s', (channel, args) => {
    expect(() => security.validateIpcArguments(channel, args)).toThrow()
  })
  it.each([
    [IPC_CHANNELS.getInitialWhatsNew, []],
    [IPC_CHANNELS.markWhatsNewSeen, []],
    [IPC_CHANNELS.clearWhatsNewDot, ['usage-skill-cost']]
  ])("accepts What's new requests for %s", (channel, args) => {
    expect(() => security.validateIpcArguments(channel, args)).not.toThrow()
  })
  it.each([
    // Main computes the seen version from its own app version; the renderer never names one.
    [IPC_CHANNELS.markWhatsNewSeen, ['9.9.9']],
    [IPC_CHANNELS.clearWhatsNewDot, []],
    [IPC_CHANNELS.clearWhatsNewDot, ['retired-anchor']],
    [IPC_CHANNELS.clearWhatsNewDot, ['usage-skill-cost', 'usage-skill-cost']],
    [IPC_CHANNELS.clearWhatsNewDot, [42]]
  ])("rejects malformed What's new requests for %s", (channel, args) => {
    expect(() => security.validateIpcArguments(channel, args)).toThrow()
  })
  it.each([
    [IPC_CHANNELS.getHealth, []],
    [IPC_CHANNELS.dismissHealthFinding, ['unused-skills:0123456789abcdef', null]],
    [IPC_CHANNELS.dismissHealthFinding, ['unused-skills:0123456789abcdef', 7]],
    [IPC_CHANNELS.restoreHealthFinding, ['unused-skills:0123456789abcdef']]
  ])('accepts health requests for %s', (channel, args) => {
    expect(() => security.validateIpcArguments(channel, args)).not.toThrow()
  })
  it.each([
    [IPC_CHANNELS.getHealth, [1]],
    [IPC_CHANNELS.dismissHealthFinding, ['unused-skills:0123456789abcdef']],
    [IPC_CHANNELS.dismissHealthFinding, ['unused-skills:0123456789abcdef', 8]],
    [IPC_CHANNELS.dismissHealthFinding, ['unused-skills:0123456789abcdef', '7']],
    [IPC_CHANNELS.dismissHealthFinding, ['C:\\Users\\me', null]],
    [IPC_CHANNELS.dismissHealthFinding, [['unused-skills:0123456789abcdef'], null]],
    [IPC_CHANNELS.restoreHealthFinding, []],
    [IPC_CHANNELS.restoreHealthFinding, [`unused-skills:${'0'.repeat(17)}`]]
  ])('rejects malformed health requests for %s', (channel, args) => {
    expect(() => security.validateIpcArguments(channel, args)).toThrow()
  })
  it.each([
    [IPC_CHANNELS.narrowAllowedPath, ['/Users/me/Desktop']],
    [IPC_CHANNELS.getHomePath, []],
    [IPC_CHANNELS.pickAndAddFolders, []],
    // A folder main listed, to aim the picker at; main matches it against its own records.
    [IPC_CHANNELS.pickAndAddFolders, [ABS]],
    [IPC_CHANNELS.listHiddenProjects, []],
    [IPC_CHANNELS.hideProject, [ABS]],
    [IPC_CHANNELS.showProject, [ABS]]
  ])('accepts valid folder requests for %s', (channel, args) => {
    expect(() => security.validateIpcArguments(channel, args)).not.toThrow()
  })
  it.each([
    [IPC_CHANNELS.narrowAllowedPath, []],
    [IPC_CHANNELS.narrowAllowedPath, ['']],
    [IPC_CHANNELS.narrowAllowedPath, [42]],
    [IPC_CHANNELS.narrowAllowedPath, ['/Users/me/Desktop\0']],
    // Narrowing replaces the grant with dialog picks; the renderer never names folders to add.
    [IPC_CHANNELS.narrowAllowedPath, ['/Users/me/Desktop', ['/Users/me/Desktop/api']]],
    [IPC_CHANNELS.pickAndAddFolders, ['relative/code']],
    [IPC_CHANNELS.pickAndAddFolders, [`${ABS}\0`]],
    [IPC_CHANNELS.pickAndAddFolders, [ABS, ABS]],
    [IPC_CHANNELS.listHiddenProjects, [ABS]],
    [IPC_CHANNELS.hideProject, []],
    [IPC_CHANNELS.hideProject, ['relative/code']],
    [IPC_CHANNELS.hideProject, [42]],
    [IPC_CHANNELS.hideProject, [ABS, ABS]],
    [IPC_CHANNELS.showProject, ['']],
    [IPC_CHANNELS.showProject, [`${ABS}\0`]],
    [IPC_CHANNELS.setOnboardingDone, [true]],
    [IPC_CHANNELS.getHomePath, ['/Users/me']]
  ])('rejects malformed folder requests for %s', (channel, args) => {
    expect(() => security.validateIpcArguments(channel, args)).toThrow()
  })
  it.each([
    [IPC_CHANNELS.getClaudeFolder, []],
    [IPC_CHANNELS.pickClaudeFolder, []],
    [IPC_CHANNELS.chooseClaudeFolder, ['default']],
    [IPC_CHANNELS.chooseClaudeFolder, ['home:.claude-work']],
    [IPC_CHANNELS.chooseClaudeFolder, ['home:' + 'a'.repeat(295)]]
  ])('accepts Claude Code folder requests for %s', (channel, args) => {
    expect(() => security.validateIpcArguments(channel, args)).not.toThrow()
  })
  it.each([
    // The renderer chooses by the id main listed; the picker's folder comes from the native dialog.
    [IPC_CHANNELS.pickClaudeFolder, ['/Users/me/.claude-work']],
    [IPC_CHANNELS.getClaudeFolder, ['saved']],
    [IPC_CHANNELS.chooseClaudeFolder, []],
    [IPC_CHANNELS.chooseClaudeFolder, ['']],
    [IPC_CHANNELS.chooseClaudeFolder, [42]],
    [IPC_CHANNELS.chooseClaudeFolder, ['home:.claude\0']],
    [IPC_CHANNELS.chooseClaudeFolder, ['home:' + 'a'.repeat(296)]],
    [IPC_CHANNELS.chooseClaudeFolder, ['default', 'saved']]
  ])('rejects malformed Claude Code folder requests for %s', (channel, args) => {
    expect(() => security.validateIpcArguments(channel, args)).toThrow()
  })
  it.each([
    [IPC_CHANNELS.usageCalendar, ['2026']],
    [IPC_CHANNELS.usageCalendar, [10000]],
    [IPC_CHANNELS.usageCalendar, [2026, 'extra']],
    [IPC_CHANNELS.usageDay, ['2026-02-30']],
    [IPC_CHANNELS.usageDay, ['2026-2-3']],
    [IPC_CHANNELS.usageDay, ['../../preferences.json']],
    [IPC_CHANNELS.usageReport, []],
    [IPC_CHANNELS.usageReport, [REPORT, 'extra']],
    [IPC_CHANNELS.usageReport, [{ ...REPORT, groupBy: 'session' }]],
    [IPC_CHANNELS.usageReport, [{ ...REPORT, project: 4 }]],
    [IPC_CHANNELS.usageReport, [{ ...REPORT, project: 'a'.repeat(5000) }]],
    [IPC_CHANNELS.usageReport, [{ ...REPORT, sql: '' }]],
    [
      IPC_CHANNELS.usageReport,
      [{ ...REPORT, period: { kind: 'custom', from: '2026-02-30', to: '2026-03-01' } }]
    ],
    [IPC_CHANNELS.openSkill, [-1]],
    [IPC_CHANNELS.openSkill, ['1']],
    [IPC_CHANNELS.setTheme, ['purple']],
    [IPC_CHANNELS.setLastSection, ['other']],
    [
      IPC_CHANNELS.enablePlugin,
      [{ name: 'demo', marketplace: 'market', scope: 'bad', projectPath: null }]
    ],
    [IPC_CHANNELS.usageSkillInvocations, [{ startAt: 'bad', endAt: 'bad' }]],
    [IPC_CHANNELS.listSkills, ['unexpected']],
    // These two spawn the CLI and read transcripts; their cwd and paths are fixed in main.
    [IPC_CHANNELS.usageContextBaseline, ['/tmp']],
    [IPC_CHANNELS.usageRecordedRequest, ['/etc']],
    [IPC_CHANNELS.setAutoUpdateCheck, []],
    [IPC_CHANNELS.setAutoUpdateCheck, ['true']],
    [IPC_CHANNELS.setAutoUpdateCheck, [1]],
    [IPC_CHANNELS.setAutoUpdateCheck, [true, false]],
    // Install paths and the swap target are fixed in main; the renderer never supplies them.
    [IPC_CHANNELS.installUpdate, ['/tmp/Megatron.app']]
  ])('rejects malformed arguments for %s', (channel, args) => {
    expect(() => security.validateIpcArguments(channel, args)).toThrow()
  })
  it.each([
    ['file:///C:/app/index.html#skills', 'file:///C:/app/index.html', true],
    ['file:///C:/other/index.html', 'file:///C:/app/index.html', false],
    ['http://localhost:5173/', 'http://localhost:5173/', true],
    ['http://localhost:5173/evil', 'http://localhost:5173/', false],
    ['http://localhost:5173/?evil', 'http://localhost:5173/', false],
    ['http://127.0.0.1:5173/', 'http://localhost:5173/', false],
    ['https://example.com', 'file:///C:/app/index.html', false]
  ])('checks %s against %s', (url, trusted, expected) => {
    expect(security.isTrustedRendererUrl(url, trusted)).toBe(expected)
  })

  it('rejects subframes and other windows even when their URLs match', () => {
    const mainFrame = { url: 'file:///app/index.html' }
    const contents = { mainFrame }
    expect(
      security.isTrustedIpcSender(
        { sender: contents, senderFrame: mainFrame },
        contents,
        mainFrame.url
      )
    ).toBe(true)
    expect(
      security.isTrustedIpcSender(
        { sender: contents, senderFrame: { ...mainFrame } },
        contents,
        mainFrame.url
      )
    ).toBe(false)
    expect(
      security.isTrustedIpcSender({ sender: {}, senderFrame: mainFrame }, contents, mainFrame.url)
    ).toBe(false)
  })
})
