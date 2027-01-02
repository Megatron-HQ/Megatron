export function isTrustedRendererUrl(raw: string, trusted: string): boolean {
  try {
    const candidate = new URL(raw)
    const expected = new URL(trusted)
    candidate.hash = ''
    expected.hash = ''
    return candidate.href === expected.href
  } catch {
    return false
  }
}

export function resolveBundledAsset(raw: string, directory: string): string | null {
  const match =
    /^megatron:\/\/app\/(index\.html|assets\/[a-zA-Z0-9_.-]+\.(?:js|css|woff2?|ttf|otf|svg|png|jpe?g|webp|ico))$/.exec(
      raw
    )
  return match === null ? null : resolve(directory, match[1])
}

export function isTrustedIpcSender(
  event: { sender: unknown; senderFrame: unknown },
  contents: { mainFrame: { url: string } },
  trusted: string
): boolean {
  return (
    event.sender === contents &&
    event.senderFrame === contents.mainFrame &&
    isTrustedRendererUrl(contents.mainFrame.url, trusted)
  )
}

export function canManagePluginInstall(input: unknown, plugin: PluginRow | null): boolean {
  if (
    !isPluginActionInput(input) ||
    plugin === null ||
    input.name !== plugin.name ||
    input.marketplace !== plugin.marketplace
  )
    return false
  const key = (path: string | null): string | null =>
    path === null
      ? null
      : process.platform === 'win32'
        ? resolve(path).toLowerCase()
        : resolve(path)
  return plugin.installs.some(
    (install) =>
      install.scope === input.scope &&
      key(install.project_path) === key(input.projectPath) &&
      install.enablement_known
  )
}

const isHealthFindingId = (value: unknown): boolean =>
  typeof value === 'string' && HEALTH_FINDING_ID.test(value)

export function validateIpcArguments(channel: string, args: unknown[]): void {
  const value = args[0]
  const text = (input: unknown): input is string =>
    typeof input === 'string' &&
    input.length > 0 &&
    input.length <= MAX_IPC_STRING_LENGTH &&
    !input.includes('\0')
  // Null is the user's own settings.
  const isProjectChoice = (input: unknown): boolean =>
    input === null || (text(input) && isAbsolute(input))
  const isConfigCopyTarget = (input: unknown): boolean => {
    const target = input as Record<string, unknown> | null
    if (typeof target !== 'object' || target === null) return false
    if (!text(target.path) || !isAbsolute(target.path)) return false
    if (target.kind === 'setting') return text(target.key)
    return (
      target.kind === 'rule' &&
      ['deny', 'ask', 'allow'].includes(target.list as string) &&
      text(target.rule)
    )
  }
  let valid: boolean
  switch (channel) {
    case IPC_CHANNELS.usageLinkProjects: {
      const input = value as Record<string, unknown> | null
      valid =
        args.length === 1 &&
        input !== null &&
        typeof input === 'object' &&
        !Array.isArray(input) &&
        Object.keys(input).length === 2 &&
        text(input.sourceId) &&
        text(input.targetId) &&
        input.sourceId.length <= 128 &&
        input.targetId.length <= 128 &&
        input.sourceId !== input.targetId
      break
    }
    case IPC_CHANNELS.usageUnlinkProject:
      valid = args.length === 1 && text(value) && value.length <= 128
      break
    case IPC_CHANNELS.usageCalendar:
      valid =
        args.length === 1 &&
        Number.isInteger(value) &&
        (value as number) >= 1970 &&
        (value as number) <= 9999
      break
    case IPC_CHANNELS.usageReport:
      valid = args.length === 1 && isUsageReportRequest(value)
      break
    case IPC_CHANNELS.usageDay: {
      const date =
        typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
          ? new Date(`${value}T00:00:00Z`)
          : null
      valid =
        args.length === 1 &&
        date !== null &&
        Number.isFinite(date.getTime()) &&
        date.toISOString().slice(0, 10) === value &&
        date.getUTCFullYear() >= 1970
      break
    }
    case IPC_CHANNELS.openSkill:
    case IPC_CHANNELS.openSkillMeta:
    case IPC_CHANNELS.discardUsageBackup:
      valid = args.length === 1 && Number.isSafeInteger(value) && (value as number) > 0
      break
    case IPC_CHANNELS.openSkillHistory:
      valid =
        (args.length === 1 || args.length === 2) &&
        Number.isSafeInteger(value) &&
        (value as number) > 0 &&
        (args[1] === undefined ||
          (Number.isSafeInteger(args[1]) &&
            (args[1] as number) >= 0 &&
            (args[1] as number) <= MAX_INVOCATION_OFFSET))
      break
    case IPC_CHANNELS.setTheme:
      valid = args.length === 1 && ['light', 'dark', 'system'].includes(value as string)
      break
    case IPC_CHANNELS.setLastSection:
      valid = args.length === 1 && (APP_SECTIONS as readonly unknown[]).includes(value)
      break
    case IPC_CHANNELS.clearWhatsNewDot:
      valid = args.length === 1 && (WHATS_NEW_ANCHOR_IDS as readonly unknown[]).includes(value)
      break
    case IPC_CHANNELS.setAutoUpdateCheck:
    case IPC_CHANNELS.setSidebarCollapsed:
    case IPC_CHANNELS.setShowsAutoMemory:
      valid = args.length === 1 && typeof value === 'boolean'
      break
    case IPC_CHANNELS.revokeAllowedPath:
    case IPC_CHANNELS.narrowAllowedPath:
    case IPC_CHANNELS.openExternal:
      valid = args.length === 1 && text(value)
      break
    case IPC_CHANNELS.chooseClaudeFolder:
      valid = args.length === 1 && text(value) && value.length <= MAX_CLAUDE_FOLDER_ID_LENGTH
      break
    case IPC_CHANNELS.dismissHealthFinding:
      valid =
        args.length === 2 &&
        isHealthFindingId(value) &&
        (args[1] === null || (HEALTH_SNOOZE_DAYS as readonly unknown[]).includes(args[1]))
      break
    case IPC_CHANNELS.restoreHealthFinding:
      valid = args.length === 1 && isHealthFindingId(value)
      break
    case IPC_CHANNELS.getPluginDetail:
      valid = args.length === 2 && args.every(text)
      break
    case IPC_CHANNELS.getMcpServerDetail:
      valid = args.length === 1 && text(value) && value.length <= MAX_MCP_SERVER_ID_LENGTH
      break
    // No path: the general check. A path: one granted project, refused in main if it isn't.
    case IPC_CHANNELS.checkMcpConnections:
      valid = args.length === 0 || (args.length === 1 && text(value))
      break
    // Shape only: the action itself is checked against the index (mcp-action-service.ts).
    case IPC_CHANNELS.removeMcpServer:
    case IPC_CHANNELS.logoutMcpServer:
      valid = args.length === 1 && isMcpDeclarationRef(value)
      break
    // Shape and size only: main's handler parses every field (parseMcpAddInput) and answers a bad
    // one with a message the form can show, rather than this generic refusal.
    case IPC_CHANNELS.addMcpServer:
      valid =
        args.length === 1 &&
        typeof value === 'object' &&
        value !== null &&
        !Array.isArray(value) &&
        JSON.stringify(value).length <= MAX_MCP_ADD_PAYLOAD_LENGTH
      break
    case IPC_CHANNELS.loginMcpServer:
    case IPC_CHANNELS.checkMcpSignIn:
      valid = args.length === 1 && isMcpLoginRef(value)
      break
    // Null: the user's own settings. A path: one granted folder, refused in main if it isn't.
    case IPC_CHANNELS.inspectConfig:
    case IPC_CHANNELS.inspectHooks:
    case IPC_CHANNELS.inspectInstructions:
      valid = args.length === 1 && isProjectChoice(value)
      break
    case IPC_CHANNELS.revealConfigSource:
    case IPC_CHANNELS.readInstruction:
      valid = args.length === 2 && isProjectChoice(value) && text(args[1]) && isAbsolute(args[1])
      break
    case IPC_CHANNELS.copyConfigText:
      valid = args.length === 2 && isProjectChoice(value) && isConfigCopyTarget(args[1])
      break
    case IPC_CHANNELS.resetMcpProjectChoices:
    case IPC_CHANNELS.hideProject:
    case IPC_CHANNELS.showProject:
      valid = args.length === 1 && text(value) && isAbsolute(value)
      break
    // No path: main suggests where to start. A path: a folder main listed, matched in main
    // against its own records before the picker opens there.
    case IPC_CHANNELS.pickAndAddFolders:
      valid = args.length === 0 || (args.length === 1 && text(value) && isAbsolute(value))
      break
    case IPC_CHANNELS.revealAgent:
    case IPC_CHANNELS.agentRunDetail:
    case IPC_CHANNELS.agentInstructions:
      valid = args.length === 1 && text(value)
      break
    case IPC_CHANNELS.revealMcpSource:
      valid =
        args.length === 2 &&
        args.every(text) &&
        (value as string).length <= MAX_MCP_SERVER_ID_LENGTH
      break
    case IPC_CHANNELS.enablePlugin:
    case IPC_CHANNELS.disablePlugin:
    case IPC_CHANNELS.updatePlugin:
    case IPC_CHANNELS.uninstallPlugin:
      valid = args.length === 1 && isPluginActionInput(value)
      break
    case IPC_CHANNELS.restoreUsageBackup:
      valid =
        args.length === 2 &&
        Number.isSafeInteger(value) &&
        (value as number) > 0 &&
        typeof args[1] === 'boolean'
      break
    // The time a safety copy was made, as main listed it; main matches it against its own list.
    case IPC_CHANNELS.undoUsageRestore:
      valid =
        args.length === 1 &&
        text(value) &&
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
      break
    case IPC_CHANNELS.usageSkillInvocations: {
      const slice = value as Record<string, unknown> | null
      valid =
        args.length === 1 &&
        typeof slice === 'object' &&
        slice !== null &&
        text(slice.startAt) &&
        text(slice.endAt) &&
        Number.isFinite(Date.parse(slice.startAt)) &&
        Number.isFinite(Date.parse(slice.endAt)) &&
        Date.parse(slice.startAt) < Date.parse(slice.endAt) &&
        (slice.skillName === undefined || text(slice.skillName)) &&
        (slice.offset === undefined ||
          (Number.isSafeInteger(slice.offset) &&
            (slice.offset as number) >= 0 &&
            (slice.offset as number) <= MAX_INVOCATION_OFFSET))
      break
    }
    default:
      valid = Object.values(IPC_CHANNELS).includes(channel as never) && args.length === 0
  }
  if (!valid) throw new Error('Invalid application request')
}
import { isUsageReportRequest } from '../shared/usage-report'
import { isAbsolute, resolve } from 'path'
import { HEALTH_FINDING_ID, HEALTH_SNOOZE_DAYS } from '../shared/health'
import {
  IPC_CHANNELS,
  APP_SECTIONS,
  MAX_CLAUDE_FOLDER_ID_LENGTH,
  MAX_INVOCATION_OFFSET,
  MAX_MCP_SERVER_ID_LENGTH,
  type PluginActionInput,
  type PluginRow
} from '../shared/ipc'
import { missingProjectInstallMessage } from '../shared/missing-project'
import { WHATS_NEW_ANCHOR_IDS } from '../shared/whats-new'
import { isPluginActionInput } from './plugin-actions'
import { isMcpDeclarationRef, isMcpLoginRef } from './mcp-actions'

const PLUGIN_ACTION_UNAVAILABLE =
  'Plugin installation is unavailable or its settings are unknown. Refresh the plugin list.'

function projectKey(path: string | null): string | null {
  if (path === null) return null
  const resolved = resolve(path)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function deniedPluginActionMessage(
  input: PluginActionInput,
  plugin: PluginRow | null
): string {
  const install = plugin?.installs.find(
    (row) =>
      row.scope === input.scope &&
      projectKey(row.project_path) === projectKey(input.projectPath) &&
      row.project_missing &&
      row.project_path !== null
  )
  return install?.project_path
    ? missingProjectInstallMessage(install.project_path)
    : PLUGIN_ACTION_UNAVAILABLE
}

const MAX_IPC_STRING_LENGTH = 8192
// Caps an add request as a whole (256 KiB, far above any real server's config); parseMcpAddInput
// caps each field.
const MAX_MCP_ADD_PAYLOAD_LENGTH = 262_144
