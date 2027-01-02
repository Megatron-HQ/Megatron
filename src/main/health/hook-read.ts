import { join } from 'path'
import { setImmediate as nextTurn } from 'timers/promises'
import {
  SWITCHED_OFF,
  type HookRow,
  type HookSource,
  type HooksReport,
  type HookState,
  type HookSourceRead
} from '../../shared/hook-inspector'
import { normalizeProjectPath } from '../../shared/project-path'
import { inspectHooks, type HookOwners } from '../config/hook-inspector'

export interface HooksForHealth {
  readAt: string
  // Null project: what every project shares, listed once. A project lists what it adds, and what it
  // turns on that is off everywhere else.
  hooks: { project: string | null; hook: HookRow }[]
  unread: ({ project: string | null } & HookSourceRead)[]
  complete: boolean
  // Where not. Null: in what every project shares.
  incompleteIn: (string | null)[]
}

const isUserFile = (source: HookSource): boolean =>
  source.kind === 'settings' && source.scope === 'user'

// Shared sources that are off unless a project turns them on. A plugin is known by its name, since
// one switch covers all its files.
function sharedOff({ hooks, unread }: HooksReport): Set<string> {
  const off = [...hooks, ...unread].filter(({ state }) => SWITCHED_OFF.includes(state))
  return new Set(off.map(({ source }) => switchKey(source)))
}
const switchKey = (source: HookSource): string =>
  source.kind === 'plugin' ? source.plugin : source.path

// Reads the shared hooks once, then only what each project adds to them or turns on.
export async function readHooksForHealth(
  projects: readonly string[],
  owners: HookOwners,
  userSettingsPath?: string
): Promise<HooksForHealth> {
  const result: HooksForHealth = {
    readAt: new Date().toISOString(),
    hooks: [],
    unread: [],
    complete: true,
    incompleteIn: []
  }
  let offByDefault: ReadonlySet<string> = new Set()
  for (const project of [null, ...projects]) {
    const isRead = (projectPath: string | null, key: string): boolean =>
      projectPath === null || project === null
        ? projectPath === project || (projectPath === null && offByDefault.has(key))
        : normalizeProjectPath(projectPath) === normalizeProjectPath(project)
    const inspection = inspectHooks(
      project,
      {
        plugins: owners.plugins.filter(({ projectPath, plugin }) => isRead(projectPath, plugin)),
        skills: owners.skills.filter(({ projectPath, folder }) =>
          isRead(projectPath, join(folder, 'SKILL.md'))
        ),
        agents: owners.agents.filter(({ projectPath, path }) => isRead(projectPath, path))
      },
      userSettingsPath
    )
    if (inspection.ok) {
      const { hooks, unread, complete } = inspection.report
      // Without every settings file, `unknown` doesn't say the project turned it on. With them, only
      // the HTTP allowlist is left to decide.
      const isSwitchKnown = !unread.some(({ source }) => source.kind === 'settings')
      const isOn = (state: HookState): boolean =>
        state === 'unknown' ? isSwitchKnown : !SWITCHED_OFF.includes(state)
      const isAdded = ({ source, state }: { source: HookSource; state: HookState }): boolean =>
        project === null ||
        (offByDefault.has(switchKey(source)) ? isOn(state) : !isUserFile(source))
      result.hooks.push(...hooks.filter(isAdded).map((hook) => ({ project, hook })))
      result.unread.push(...unread.filter(isAdded).map((read) => ({ project, ...read })))
      if (!complete) result.incompleteIn.push(project)
      if (project === null) offByDefault = sharedOff(inspection.report)
    } else if (inspection.reason === 'needs-access') result.incompleteIn.push(project)
    // Hundreds of projects must not hold up the rest of the app.
    await nextTurn()
  }
  return { ...result, complete: result.incompleteIn.length === 0 }
}
