import { setImmediate as nextTurn } from 'timers/promises'
import type { HookRow, HookSourceRead } from '../../shared/hook-inspector'
import { normalizeProjectPath } from '../../shared/project-path'
import { inspectHooks, type HookOwners } from '../config/hook-inspector'

export interface HooksForHealth {
  readAt: string
  // Null project: what every project shares, listed once.
  hooks: { project: string | null; hook: HookRow }[]
  unread: ({ project: string | null } & HookSourceRead)[]
  complete: boolean
}

// Reads the shared hooks once, then only what each project adds to them.
export async function readHooksForHealth(
  projects: readonly string[],
  owners: HookOwners,
  userSettingsPath?: string
): Promise<HooksForHealth> {
  const result: HooksForHealth = {
    readAt: new Date().toISOString(),
    hooks: [],
    unread: [],
    complete: true
  }
  for (const project of [null, ...projects]) {
    const isOwned = ({ projectPath }: { projectPath: string | null }): boolean =>
      projectPath === null || project === null
        ? projectPath === project
        : normalizeProjectPath(projectPath) === normalizeProjectPath(project)
    const inspection = inspectHooks(
      project,
      { plugins: owners.plugins.filter(isOwned), skills: owners.skills.filter(isOwned) },
      userSettingsPath
    )
    if (inspection.ok) {
      const { hooks, unread, complete } = inspection.report
      const isAdded = ({ source }: Pick<HookSourceRead, 'source'>): boolean =>
        project === null || source.kind !== 'settings' || source.scope !== 'user'
      result.hooks.push(...hooks.filter(isAdded).map((hook) => ({ project, hook })))
      result.unread.push(...unread.filter(isAdded).map((read) => ({ project, ...read })))
      result.complete &&= complete
    } else if (inspection.reason === 'needs-access') result.complete = false
    // Hundreds of projects must not hold up the rest of the app.
    await nextTurn()
  }
  return result
}
