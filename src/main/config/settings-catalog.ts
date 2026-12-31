import type { SettingNote, SettingsScope } from '../../shared/config-inspector'

// How Claude Code treats each settings key, from its settings reference
// (https://code.claude.com/docs/en/settings-reference.md, checked 2026-12-30). A key missing here
// is shown by name with an unknown result, so an old list is incomplete and never wrong about a
// new key. `permissions.allow`, `ask` and `deny` are in permission-rules.ts.

export type SettingMerge =
  | { kind: 'highest' }
  | { kind: 'combine' }
  // The first of these values set in any file wins, whichever file it is.
  | { kind: 'strictest'; order: readonly unknown[] }
  // The user's `false` stands; otherwise the highest file wins.
  | { kind: 'user-false-wins' }
  | { kind: 'per-model' }
  | { kind: 'undocumented' }

export interface SettingRule {
  merge: SettingMerge
  ignoredIn: readonly SettingsScope[]
  // Values that project and local files can't set.
  ignoredFromRepository: readonly unknown[]
  withheld: boolean
  waitsForTrust: boolean
}

const words = (text: string): string[] => text.trim().split(/\s+/)

const BASE: SettingRule = {
  merge: { kind: 'highest' },
  ignoredIn: [],
  ignoredFromRepository: [],
  withheld: false,
  waitsForTrust: false
}
const REPOSITORY: readonly SettingsScope[] = ['project', 'local']
const EVERYWHERE: readonly SettingsScope[] = ['user', 'project', 'local']

// Settings whose value is an object of further settings.
export const SETTING_GROUPS: ReadonlySet<string> = new Set(
  words(`permissions sandbox sandbox.credentials sandbox.filesystem sandbox.network worktree
    autoMode strictPluginOnlyCustomization policyHelper`)
)

// Settings whose value is an object with one independent entry per name.
export const ENTRY_RULES: ReadonlyMap<string, SettingRule> = new Map([
  ['enabledPlugins', BASE],
  ['skillOverrides', BASE],
  ['env', { ...BASE, withheld: true, waitsForTrust: true }],
  ['extraKnownMarketplaces', { ...BASE, withheld: true, waitsForTrust: true }]
])

const HIGHEST = words(`
  advisorModel agent attribution.commit attribution.pr attribution.sessionUrl attributionProject
  autoMemoryDirectory autoUpdatesChannel defaultShell editorMode fallbackModel forceLoginMethod
  forceLoginOrgUUID keybindingFlavor language minimumVersion model outputStyle plansDirectory
  preferredNotifChannel promptCacheTtl prUrlTemplate remote.defaultEnvironmentId
  subagentPromptCacheTtl teammateMode theme timeFormat timeZone tui viewMode workflowSizeGuideline
  worktree.baseRef worktree.bgIsolation agentPushNotifEnabled alwaysThinkingEnabled
  autoCompactEnabled autoMemoryEnabled autoScrollEnabled awaySummaryEnabled disableAgentView
  disableAllHooks disableAutoMode disableBundledSkills disableDeepLinkRegistration
  disableSkillShellExecution disableWorkflows emojiCompletionEnabled enableWorkflows
  enforceAvailableModels fastMode fastModePerSessionOptIn fileCheckpointingEnabled idleCompaction
  includeCoAuthoredBy includeGitInstructions inputNeededNotifEnabled permissions.disableAutoMode
  permissions.disableBypassPermissionsMode precomputeCompactionEnabled prefersReducedMotion
  promptSuggestionEnabled respectGitignore respondToBashCommands sandbox.autoAllowBashIfSandboxed
  sandbox.enabled sandbox.enableWeakerNestedSandbox sandbox.enableWeakerNetworkIsolation
  sandbox.failIfUnavailable sandbox.network.allowAllUnixSockets sandbox.network.allowLocalBinding
  showClearContextOnPlanAccept showThinkingSummaries showTurnDuration skipWebFetchPreflight
  spinnerTipsEnabled switchModelsOnFlag syntaxHighlightingDisabled terminalProgressBarEnabled
  terminalTitleFromRename ultracode verbose voiceEnabled wheelScrollAccelerationEnabled
  workflowKeywordTriggerEnabled autoCompactWindow bashOutputMaxChars cleanupPeriodDays
  feedbackSurveyRate maxProseWidth sandbox.network.httpProxyPort sandbox.network.socksProxyPort
  skillListingBudgetFraction skillListingMaxDescChars taskOutputMaxChars`)

const COMMANDS = words(
  'apiKeyHelper awsAuthRefresh awsCredentialExport gcpAuthRefresh otelHeadersHelper'
)

const COMBINED = words(`
  allowedHttpHookUrls allowedMcpServers availableModels claudeMdExcludes companyAnnouncements
  deniedMcpServers disabledMcpjsonServers httpHookAllowedEnvVars sandbox.credentials.envVars
  sandbox.credentials.files sandbox.excludedCommands sandbox.filesystem.allowRead
  sandbox.filesystem.allowWrite sandbox.filesystem.ask sandbox.filesystem.denyRead
  sandbox.filesystem.denyWrite sandbox.network.allowedDomains sandbox.network.allowMachLookup
  sandbox.network.allowUnixSockets sandbox.network.deniedDomains worktree.sparsePaths
  worktree.symlinkDirectories`)

const UNDOCUMENTED = words(`
  attribution fileSuggestion modelOverrides sandbox.ignoreViolations spinnerTipsOverride
  spinnerVerbs statusLine voice`)

const USER_ONLY = words(`
  askUserQuestionTimeout dialogExpiry forceLoginGatewayUrl sandbox.credentials.preset
  autoContinueAtUsageLimit autoMode.classifyAllShell axScreenReader bashEditDiffEnabled
  permissions.denyInsteadOfPrompting sandbox.allowAppleEvents sandbox.allowNestedUserNamespaces
  sandbox.allowNewRepositories sandbox.credentials.allowPlaintextInject sandbox.filesystem.disabled
  sandbox.network.strictAllowlist skipAutoPermissionPrompt desktopSessionCleanupPeriodDays
  appendPlugins prependPlugins modelPicker spellcheck vimInsertModeRemaps worktree.location
  autoMode.environment autoMode.allow autoMode.soft_deny autoMode.hard_deny`)

const USER_ONLY_WITHHELD = words(`
  customHeadersHelper processWrapper footerLinksRegexes sandbox.credentials.awsPairs sshConfigs
  sshHostCommands pluginConfigs sandbox.credentials.sigv4 sandbox.network.tlsTerminate
  sandbox.ripgrep feedbackDrafts`)

// Managed settings, or ~/.claude.json, are the only places these work.
const NOT_IN_SETTINGS_FILES = words(`
  allowAllClaudeAiMcps allowClaudeInChromeWithManagedMcp allowedAdminConsoleOrgUUIDs
  allowedChannelPlugins allowedProviders allowManagedHooksOnly allowManagedMcpServersOnly
  allowManagedPermissionRulesOnly allowMobileSimulatorToolsOutsideSandbox
  allowNestedModelAccessUnderForceLogin attributionProjectPolicy availableModelsMatch
  blockedMarketplaces browserExternalPageTools channelsEnabled claudeMd deniedModels
  desktopMcpServersListScope disableBrowserExternalNavigation disableCommandPluginSources
  disableDesktopLocalSessions disableDirectMcpSkills disableMobileSimulatorTools
  disableRemotePreviewScripts disableSideloadFlags disableWindowsBashCommandSplit
  enforceAnthropicSignIn forceRemoteSettingsRefresh gatewayInternalNetworks inferenceIdpOidc
  managedMcpServers managedSourcesBehavior modelPricing parentSettingsBehavior
  pluginSuggestionMarketplaces pluginTrustMessage policyHelper.path policyHelper.refreshIntervalMs
  policyHelper.timeoutMs requiredMaximumVersion requiredMinimumVersion sandbox.bwrapPath
  sandbox.filesystem.allowManagedReadPathsOnly sandbox.network.allowManagedDomainsOnly
  sandbox.socatPath sshHostAllowlist strictKnownMarketplaces strictPluginOnlyCustomization.agents
  strictPluginOnlyCustomization.hooks strictPluginOnlyCustomization.mcp
  strictPluginOnlyCustomization.skills wslInheritsWindowsSettings
  autoConnectIde autoInstallIdeExtension claudeInChromeDefaultEnabled copyFullResponse copyOnSelect
  defaultToAgentsView diffTool externalEditorContext leftArrowOpensAgents
  permissionExplainerEnabled prStatusFooterEnabled showNotificationPreviews teammateDefaultModel`)

const strictest = (...order: unknown[]): SettingRule => ({
  ...BASE,
  merge: { kind: 'strictest', order }
})
const all = (keys: string[], rule: SettingRule): [string, SettingRule][] =>
  keys.map((key) => [key, rule])

const RULES: ReadonlyMap<string, SettingRule> = new Map([
  ...all(HIGHEST, BASE),
  ...all(COMMANDS, { ...BASE, withheld: true }),
  ...all(COMBINED, { ...BASE, merge: { kind: 'combine' } }),
  ...all(UNDOCUMENTED, { ...BASE, merge: { kind: 'undocumented' } }),
  ...all(USER_ONLY, { ...BASE, ignoredIn: REPOSITORY }),
  ...all(USER_ONLY_WITHHELD, { ...BASE, ignoredIn: REPOSITORY, withheld: true }),
  ...all(NOT_IN_SETTINGS_FILES, { ...BASE, ignoredIn: EVERYWHERE, withheld: true }),
  ...all(words('effortLevel modelSettings'), { ...BASE, merge: { kind: 'per-model' } }),
  ...all(
    words(`disableArtifact disableClaudeAiConnectors disableRemoteControl isolatePeerMachines
      permissions.blockReadsOutsideWorkingDirectories
      permissions.blockWritesOutsideWorkingDirectories`),
    strictest(true, false)
  ),
  ...all(['enableArtifact'], strictest(false, true)),
  ...all(['maxEffortLevel'], strictest('low', 'medium', 'high', 'xhigh', 'max')),
  ...all(['crossSessionInbound'], strictest('refuse', 'hold', 'accept')),
  ...all(['remoteControlAtStartup'], {
    ...strictest(false, true),
    ignoredFromRepository: [true]
  }),
  ...all(words('syncClaudeAiPlugins syncClaudeAiSkills useAutoModeDuringPlan'), {
    ...strictest(false, true),
    ignoredIn: ['project']
  }),
  ...all(['skipDangerousModePermissionPrompt'], { ...BASE, ignoredIn: ['project'] }),
  ...all(['permissions.defaultMode'], {
    ...BASE,
    ignoredFromRepository: ['auto', 'bypassPermissions']
  }),
  ...all(['sandbox.allowUnsandboxedCommands'], { ...BASE, merge: { kind: 'user-false-wins' } }),
  ...all(['hooks'], { ...BASE, merge: { kind: 'combine' } }),
  ...all(['enableAllProjectMcpServers'], { ...BASE, waitsForTrust: true }),
  ...all(words('enabledMcpjsonServers permissions.additionalDirectories'), {
    ...BASE,
    merge: { kind: 'combine' },
    waitsForTrust: true
  })
])

// Settings that hold one object, where every other combined setting holds a list.
export const COMBINED_OBJECTS: ReadonlySet<string> = new Set(['hooks'])

export function settingRule(key: string): SettingRule | null {
  return RULES.get(key) ?? null
}

const anyOf = (patterns: string[]): RegExp => new RegExp(`^(?:${patterns.join('|')})$`, 'i')

// Variables a settings file can't set at all: Claude Code reads them only when it starts.
const ENV_IGNORED = anyOf(
  words(`CLAUDE_CODE_REMOTE CLAUDE_CODE_ACCOUNT_UUID CLAUDE_CODE_MESSAGING_(SOCKET|TOKEN)
    CLAUDE_CODE_PROJECT_DIR_NAME CLAUDE_CODE_RESTRICTED CLAUDE_CODE_ATTRIBUTION_PROJECT
    CLAUDE_CODE_DISABLE_POWERSHELL_CMD_RM_DENY CLAUDE_CODE_DISABLE_DANGEROUS_RM_TIMEOUT
    CLAUDE_CODE_DISABLE_(SUBSTITUTION|INLINE_SHELL|MOUNTED_DRIVE)_RM_PROMPT
    CLAUDE_CODE_STRICT_INLINE_SHELL_RM_PROMPT CLAUDE_CODE_DISABLE_ULTRAREVIEW_TRUST_CHECK
    CLAUDE_CODE_DISABLE_UNCHECKED_ACTIONS_ERROR CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS
    CLAUDE_CODE_WARN_(DISK|MEMORY)_FREE_GIB`)
)
const ENV_IGNORED_FROM_REPOSITORY = anyOf(
  words(`CLAUDE_CONFIG_DIR CLAUDE_CODE_TMPDIR HOME TMPDIR TMP TEMP XDG_.* SystemRoot ComSpec
    ProgramData LOCALAPPDATA PATHEXT PSModulePath ProgramFiles.* OTEL_LOG_RAW_API_BODIES
    ENABLE_BETA_TRACING_DETAILED BETA_TRACING_ENDPOINT CLAUDE_CODE_ENABLE_TELEMETRY
    CLAUDE_CODE_ENHANCED_TELEMETRY_BETA ENABLE_ENHANCED_TELEMETRY_BETA
    OTEL_(LOGS|METRICS|TRACES)_EXPORTER
    OTEL_LOG_(USER_PROMPTS|ASSISTANT_RESPONSES|TOOL_CONTENT|TOOL_DETAILS)
    OTEL_EXPORTER_OTLP_(.*_)?(ENDPOINT|HEADERS|PROTOCOL|CERTIFICATE|CLIENT_KEY|INSECURE)
    OTEL_EXPORTER_PROMETHEUS_(HOST|PORT) OTEL_RESOURCE_INCLUDE_HOST CLAUDE_CODE_PROCESS_WRAPPER
    CLAUDE_CODE_SYNC_(SKILLS|PLUGINS) CLAUDE_CODE_PLUGIN_(CACHE|SEED)_DIR
    CLAUDE_CODE_OAUTH_(TOKEN|REFRESH_TOKEN|SCOPES) CLAUDE_AX_.* CLAUDE_CODE_USER_DIALOG_TIMEOUT_MS
    CLAUDE_CODE_DISABLE_(ATTACHMENTS|FILE_MENTIONS) CLAUDE_CODE_EXPERIMENTAL_CODE_MODE`)
)
const EXPORTER = anyOf(['OTEL_(LOGS|METRICS|TRACES)_EXPORTER'])
const TELEMETRY_CONTENT = anyOf(['OTEL_LOG_(USER_PROMPTS|TOOL_CONTENT|TOOL_DETAILS)'])
const OFF = anyOf(['0', 'false', 'no', 'off'])

export function envNote(name: string, value: unknown, scope: SettingsScope): SettingNote | null {
  if (ENV_IGNORED.test(name)) return 'ignored-in-scope'
  if (scope === 'user' || !ENV_IGNORED_FROM_REPOSITORY.test(name)) return null
  // A repository may turn telemetry off, and nothing else about it.
  if (EXPORTER.test(name)) return value === 'none' ? null : 'ignored-value'
  if (TELEMETRY_CONTENT.test(name)) return OFF.test(String(value)) ? null : 'ignored-value'
  return 'ignored-in-scope'
}
