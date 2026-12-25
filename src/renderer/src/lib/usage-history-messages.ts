import type { ArchiveErrorCode, ArchiveSummary } from '../../../shared/usage-archive'

const FAILURES: Record<ArchiveErrorCode, string> = {
  not_an_archive: "That file isn't a Megatron usage history backup. Your history is unchanged.",
  damaged:
    "That backup is damaged or incomplete, so it can't be restored. Your history is unchanged.",
  newer_version:
    'A newer version of Megatron made that backup. Update Megatron, then try again. Your history is unchanged.',
  archive_damaged:
    'Your usage history file is damaged. Restore a backup, or use Start fresh, which keeps the damaged file.',
  inside_data_folder: "Choose a place outside Megatron's own data folder. Nothing was saved.",
  disk_full: "There isn't enough free disk space. Your history is unchanged.",
  in_use: 'Another program is using the file. Close it and try again. Your history is unchanged.',
  file_access:
    "Megatron couldn't read or write that file. Check that it's still there and that you may use it. Your history is unchanged.",
  busy: 'Another backup or restore is still running. Try again when it finishes.',
  other_folder: 'Confirm the Claude Code folder first. Your history is unchanged.',
  choice_replaced:
    'Another backup was chosen since, so this one was not restored. Choose it again. Your history is unchanged.',
  unexpected: 'Something went wrong. Your history is unchanged.'
}

const UNCHANGED = ' Your history is unchanged.'
const STARTED_FRESH =
  ' Megatron had already set the damaged history aside and started a new one. You can try the restore again.'

export function usageHistoryFailure(code: ArchiveErrorCode, startedFresh = false): string {
  return startedFresh ? FAILURES[code].replace(UNCHANGED, '') + STARTED_FRESH : FAILURES[code]
}

// The second confirmation, for a backup that may hold someone else's or another profile's history.
export function folderQuestion(summary: ArchiveSummary, currentFolder: string): string | null {
  if (summary.sameClaudeFolder === true) return null
  return summary.claudeFolder === null
    ? `This file doesn't say which Claude Code folder it came from. Megatron is showing ${currentFolder}.`
    : `This backup is from ${summary.claudeFolder}, but Megatron is showing ${currentFolder}.`
}

export function formatMoment(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}
