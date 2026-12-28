export type ProblemCode =
  | 'leftover_files_not_removed'
  | 'project_identity_failed'
  | 'project_catalog_not_saved'
  | 'scan_failed'
  | 'folders_still_hidden'
  | 'plugin_action_unverified'
  | 'mcp_action_unverified'
  | 'watch_failed'
  | 'quit_question_failed'
  | 'usage_history_failed'
  | 'claude_folder_not_remembered'
  | 'scans_not_suspended'

export interface ProblemCount {
  code: ProblemCode
  count: number
}

export interface ProblemLog {
  report: (code: ProblemCode, message: string, ...details: unknown[]) => void
  counts: () => ProblemCount[]
}

// Logged errors can hold paths, so the support report is given only how often each one happened.
export function createProblemLog(
  log: (message: string, ...details: unknown[]) => void = console.error
): ProblemLog {
  const counts = new Map<ProblemCode, number>()
  return {
    report(code, message, ...details) {
      counts.set(code, (counts.get(code) ?? 0) + 1)
      log(message, ...details)
    },
    counts: () => [...counts].map(([code, count]) => ({ code, count }))
  }
}
