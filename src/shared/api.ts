import type { ChosenBackup, UsageHistoryOutcome, UsageHistoryStatus } from './usage-archive'
import type { ConfigCopyTarget, ConfigInspection } from './config-inspector'
import type { HooksInspection } from './hook-inspector'
import type { InstructionText, InstructionsInspection } from './instructions'
import type { HealthReport, HealthSnoozeDays } from './health'
import type { SupportReportSave } from './support-report'
import type { UsageProjectCatalog } from './usage-projects'
import type { UsageReport, UsageReportRequest } from './usage-report'
import type { WhatsNewAnchorId, WhatsNewInitialState } from './whats-new'
import type {
  AgentActivityList,
  AgentInstructions,
  AgentRow,
  AgentRunDetail,
  AllowedPathRow,
  AppSection,
  ClaudeFolderChoice,
  ClaudeFolderStatus,
  GrantChangeResult,
  OpenSkillMetaResult,
  OpenSkillResult,
  McpActionResult,
  McpAddInput,
  McpAddResult,
  McpLoginRef,
  McpConnectionCheckResult,
  McpDeclarationRef,
  McpServerDetail,
  McpServerList,
  McpUsageStats,
  ProjectActivityList,
  PluginActionInput,
  PluginUpdateProgress,
  PluginActionResult,
  PluginDetailResult,
  PluginRow,
  ProjectFolder,
  SkillInvocationEntry,
  SkillInvocationRecord,
  SkillInvocationSliceInput,
  SkillsListResult,
  ThemePreference,
  UsageOverview,
  UsageCalendar,
  UsageDayDetails,
  ContextBaselineResult,
  RecordedRequest,
  ScanActivity,
  ScanFinished,
  ScanProgress,
  ScanSummary,
  QuitState,
  UpdateState
} from './ipc'

// The bridge the preload exposes as `window.api`, typed once so the preload's implementation and
// the renderer's view of it can't drift apart.
export interface Api {
  platform: NodeJS.Platform
  listSkills: () => Promise<SkillsListResult>
  openSkill: (id: number) => Promise<OpenSkillResult | null>
  openSkillMeta: (id: number) => Promise<OpenSkillMetaResult | null>
  openSkillHistory: (id: number, offset?: number) => Promise<SkillInvocationEntry[]>
  getInitialTheme: () => ThemePreference
  setTheme: (theme: ThemePreference) => Promise<void>
  listAllowedPaths: () => Promise<AllowedPathRow[]>
  listProjects: () => Promise<ProjectFolder[]>
  // With a target: a folder main listed, which main aims the picker at when it can.
  pickAndAddFolders: (target?: string) => Promise<GrantChangeResult>
  listHiddenProjects: () => Promise<string[]>
  // Display only; see hidden-projects.ts. Both resolve with the hidden list.
  hideProject: (path: string) => Promise<string[]>
  showProject: (path: string) => Promise<string[]>
  narrowAllowedPath: (path: string) => Promise<GrantChangeResult>
  revokeAllowedPath: (path: string) => Promise<AllowedPathRow[]>
  openExternal: (url: string) => Promise<void>
  listAgents: () => Promise<AgentRow[]>
  // False when the file is gone, or isn't an agent's.
  revealAgent: (path: string) => Promise<boolean>
  getAgentActivity: () => Promise<AgentActivityList>
  getAgentRunDetail: (key: string) => Promise<AgentRunDetail>
  getAgentInstructions: (path: string) => Promise<AgentInstructions>
  listPlugins: () => Promise<PluginRow[]>
  getPluginDetail: (name: string, marketplace: string) => Promise<PluginDetailResult | null>
  listMcpServers: () => Promise<McpServerList>
  getMcpServerDetail: (id: string) => Promise<McpServerDetail | null>
  revealMcpSource: (id: string, path: string) => Promise<boolean>
  checkMcpConnections: (projectPath?: string) => Promise<McpConnectionCheckResult>
  getInitialMcpCheckConfirmed: () => boolean
  confirmMcpCheck: () => Promise<void>
  removeMcpServer: (ref: McpDeclarationRef) => Promise<McpActionResult>
  addMcpServer: (input: McpAddInput) => Promise<McpAddResult>
  loginMcpServer: (ref: McpLoginRef) => Promise<McpActionResult>
  checkMcpSignIn: (ref: McpLoginRef) => Promise<McpActionResult>
  logoutMcpServer: (ref: McpDeclarationRef) => Promise<McpActionResult>
  resetMcpProjectChoices: (projectPath: string) => Promise<McpActionResult>
  enablePlugin: (input: PluginActionInput) => Promise<PluginActionResult>
  disablePlugin: (input: PluginActionInput) => Promise<PluginActionResult>
  updatePlugin: (input: PluginActionInput) => Promise<PluginActionResult>
  uninstallPlugin: (input: PluginActionInput) => Promise<PluginActionResult>
  getUsageOverview: () => Promise<UsageOverview>
  getUsageProjects: () => Promise<UsageProjectCatalog>
  linkUsageProjects: (input: { sourceId: string; targetId: string }) => Promise<UsageProjectCatalog>
  unlinkUsageProject: (locationId: string) => Promise<UsageProjectCatalog>
  getUsageCalendar: (year: number) => Promise<UsageCalendar>
  getUsageDay: (date: string) => Promise<UsageDayDetails>
  getUsageReport: (request: UsageReportRequest) => Promise<UsageReport>
  getUsageSkillInvocations: (input: SkillInvocationSliceInput) => Promise<SkillInvocationRecord[]>
  getUsageMcp: () => Promise<McpUsageStats>
  getProjectActivity: () => Promise<ProjectActivityList>
  // Null for the user's own settings; otherwise a folder Megatron has access to.
  inspectConfig: (projectPath: string | null) => Promise<ConfigInspection>
  // Every hook that can run there, from settings, plugins and skills.
  inspectHooks: (projectPath: string | null) => Promise<HooksInspection>
  // Every instruction file Claude Code would load there, and when. Never their text.
  inspectInstructions: (projectPath: string | null) => Promise<InstructionsInspection>
  // Whether that report may look at Claude's own notes. Off until the user turns it on.
  setShowsAutoMemory: (shows: boolean) => Promise<void>
  // The text of one file that report lists.
  readInstruction: (projectPath: string | null, path: string) => Promise<InstructionText>
  // False when the file is no longer one of that project's settings, hooks or instruction files.
  revealConfigSource: (projectPath: string | null, path: string) => Promise<boolean>
  // False when the setting or rule is no longer there, or its value is hidden.
  copyConfigText: (projectPath: string | null, target: ConfigCopyTarget) => Promise<boolean>
  getHealth: () => Promise<HealthReport>
  // Hides what the last report showed, for good (null) or for some days.
  dismissHealthFinding: (id: string, snoozeDays: HealthSnoozeDays | null) => Promise<void>
  restoreHealthFinding: (id: string) => Promise<void>
  getContextBaseline: () => Promise<ContextBaselineResult>
  getInitialResidentTaxConfirmed: () => boolean
  confirmResidentTax: () => Promise<void>
  getRecordedRequest: () => Promise<RecordedRequest | null>
  getInitialSection: () => AppSection
  setLastSection: (section: AppSection) => Promise<void>
  getInitialSidebarCollapsed: () => boolean
  setSidebarCollapsed: (collapsed: boolean) => Promise<void>
  getInitialOnboarding: () => boolean
  setOnboardingDone: () => Promise<void>
  getInitialWhatsNew: () => WhatsNewInitialState
  // Resolves with the dots main now holds: a first showing leaves some, a replay keeps them.
  markWhatsNewSeen: () => Promise<WhatsNewAnchorId[]>
  clearWhatsNewDot: (anchor: WhatsNewAnchorId) => Promise<void>
  rescan: () => Promise<ScanSummary>
  revealDataFolder: () => Promise<void>
  getVersion: () => string
  getHomePath: () => string
  getUsageHistoryStatus: () => Promise<UsageHistoryStatus>
  // Main opens every dialog and never tells the window a path.
  backUpUsageHistory: () => Promise<UsageHistoryOutcome>
  chooseUsageBackup: () => Promise<ChosenBackup>
  discardUsageBackup: (selection: number) => Promise<void>
  // Restores that choice, or fails if another file was chosen since. True only when the user
  // confirmed another or unknown folder.
  restoreUsageBackup: (
    selection: number,
    otherFolderConfirmed: boolean
  ) => Promise<UsageHistoryOutcome>
  undoUsageRestore: (createdAt: string) => Promise<UsageHistoryOutcome>
  startFreshUsageHistory: () => Promise<UsageHistoryOutcome>
  getUpdateState: () => Promise<UpdateState>
  checkForUpdates: () => Promise<void>
  installUpdate: () => Promise<void>
  setAutoUpdateCheck: (enabled: boolean) => Promise<void>
  getClaudeFolder: () => Promise<ClaudeFolderStatus>
  // "Use default" is choose('default'); ids come from the options main listed.
  chooseClaudeFolder: (id: string) => Promise<ClaudeFolderChoice>
  pickClaudeFolder: () => Promise<ClaudeFolderChoice>
  onClaudeFolderState: (callback: (status: ClaudeFolderStatus) => void) => () => void
  onPluginUpdateProgress: (callback: (progress: PluginUpdateProgress) => void) => () => void
  onScanStarted: (callback: (activity: ScanActivity) => void) => () => void
  onScanComplete: (callback: (finished: ScanFinished) => void) => () => void
  onScanProgress: (callback: (progress: ScanProgress) => void) => () => void
  onUpdateState: (callback: (state: UpdateState) => void) => () => void
  // null: no quit is waiting for a running change.
  onQuitState: (callback: (state: QuitState | null) => void) => () => void
  keepWaitingToQuit: () => Promise<void>
  quitAnyway: () => Promise<void>
  // Main keeps the report it returned and copies or saves that one, so neither call carries text or
  // a path.
  createSupportReport: () => Promise<string>
  copySupportReport: () => Promise<void>
  saveSupportReport: () => Promise<SupportReportSave>
}
