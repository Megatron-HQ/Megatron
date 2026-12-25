// What went wrong with a backup, restore or undo, so the window can say it in plain words.
export type ArchiveErrorCode =
  | 'not_an_archive' // the chosen file isn't Megatron usage history
  | 'damaged' // the chosen file is cut off, altered or corrupt
  | 'newer_version' // a newer Megatron wrote the chosen file
  | 'archive_damaged' // Megatron's own archive is corrupt
  | 'inside_data_folder' // a backup may not be saved over Megatron's own files
  | 'disk_full'
  | 'in_use' // another program holds the file
  | 'file_access' // missing, or no permission to read or write it
  | 'unexpected'

export interface ArchiveSummary {
  // Null for a copy made by hand, which carries no manifest: its origin is unknown.
  createdAt: string | null
  appVersion: string | null
  claudeFolder: string | null
  sameClaudeFolder: boolean | null
  // Data the file holds that this version of Megatron can't restore.
  hasUnknownData: boolean
  firstActivityAt: string | null
  lastActivityAt: string | null
  prompts: number
  sessions: number
  responses: number
  skillUses: number
  mcpCalls: number
}
