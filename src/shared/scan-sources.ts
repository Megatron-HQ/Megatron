// A walk that ran into its limit can skip thousands. Past this many, naming them helps nobody.
export const MAX_UNREAD_FOLDERS = 100

export const SCAN_SOURCE_LABELS: Readonly<Record<string, string>> = {
  scanSkills: 'Skills',
  scanAgents: 'Agents',
  scanPluginRegistry: 'Plugins',
  scanMcpDeclarations: 'MCP servers',
  scanClaudeSkillUsage: 'Claude Code skill counter',
  scanTranscripts: 'Transcripts',
  scanPromptHistory: 'Prompt history',
  archiveTokens: 'Token history',
  archivePrompts: 'Contribution history',
  archivePluginSkills: 'Plugin skill history',
  runLinter: 'Skill checks',
  scanWorker: 'Scan worker'
}
