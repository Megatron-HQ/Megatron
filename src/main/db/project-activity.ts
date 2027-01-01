import type Database from 'better-sqlite3'
import type { ProjectActivity, ProjectActivityList } from '../../shared/ipc'
import type { ProjectIdentity } from '../../shared/project-identity'

const DAY_MS = 24 * 60 * 60 * 1000

interface SessionPrompts {
  project: string
  session_id: string
  // Null when the session holds slash commands alone, which Usage doesn't count as a session.
  latest_prompt: string | null
  latest: string
}
interface LatestUse {
  project: string
  latest: string
}

// Reading every archived response takes ten times as long as the rest of this lookup together
// (docs/performance.md). The transcript's own time finds a session in use however long ago it
// started; the archive doesn't keep that time, so there its newest sessions stand in.
const NEWEST_SESSIONS = 20
function latestResponses(from: {
  sessions: 'history_sessions' | 'sessions_meta'
  folder: 'project' | 'cwd'
  turns: 'history_turns' | 'turn_usage'
  newest: 'started_at' | 'source_mtime_ms'
}): string {
  return `WITH ranked AS (
      SELECT session_id, ${from.folder} AS project,
        ROW_NUMBER() OVER (PARTITION BY ${from.folder} ORDER BY ${from.newest} DESC) AS position
      FROM ${from.sessions}
    )
    SELECT ranked.project, MAX(turn.invoked_at) AS latest
    FROM ranked CROSS JOIN ${from.turns} AS turn ON turn.session_id = ranked.session_id
    WHERE ranked.position <= ${NEWEST_SESSIONS} AND turn.invoked_at <= ?
    GROUP BY ranked.project`
}

// Sessions as the Usage page counts them, and the last sign of life, for every project that has
// any. Usage gives its session counts for all projects together, and those can't be split: one
// session can be in several folders.
export function listProjectActivity(
  index: Database.Database,
  archive: Database.Database,
  identity: ProjectIdentity,
  now: Date = new Date()
): ProjectActivityList {
  const until = now.toISOString()
  const latestPrompts = new Map<string, Map<string, string>>()
  const lastActive = new Map<string, string>()
  const sawActivity = (path: string, at: string): string | undefined => {
    const id = identity.usageProjectOf(path)?.id
    if (id !== undefined && at > (lastActive.get(id) ?? '')) lastActive.set(id, at)
    return id
  }

  const sessions = archive
    .prepare(
      `SELECT project, session_id, MAX(typed_at) AS latest,
         MAX(CASE WHEN is_slash_command = 0 THEN typed_at END) AS latest_prompt
       FROM history_prompts WHERE typed_at <= ? GROUP BY session_id, project`
    )
    .all(until) as SessionPrompts[]
  for (const { project, session_id: session, latest, latest_prompt: prompt } of sessions) {
    const id = sawActivity(project, latest)
    if (id === undefined || prompt === null) continue
    const known = latestPrompts.get(id) ?? new Map<string, string>()
    if (prompt > (known.get(session) ?? '')) known.set(session, prompt)
    latestPrompts.set(id, known)
  }
  // A session that a program runs has no typed prompt, and can go on long after it started.
  const uses = [
    ...(archive
      .prepare(
        `SELECT project, MAX(started_at) AS latest FROM history_sessions
         WHERE started_at <= ? GROUP BY project`
      )
      .all(until) as LatestUse[]),
    ...(archive
      .prepare(
        latestResponses({
          sessions: 'history_sessions',
          folder: 'project',
          turns: 'history_turns',
          newest: 'started_at'
        })
      )
      .all(until) as LatestUse[]),
    ...(index
      .prepare(
        `SELECT cwd AS project, MAX(started_at) AS latest FROM sessions_meta
         WHERE started_at <= ? GROUP BY cwd`
      )
      .all(until) as LatestUse[]),
    ...(index
      .prepare(
        latestResponses({
          sessions: 'sessions_meta',
          folder: 'cwd',
          turns: 'turn_usage',
          newest: 'source_mtime_ms'
        })
      )
      .all(until) as LatestUse[])
  ]
  for (const { project, latest } of uses) sawActivity(project, latest)

  const daysAgo = (days: number): string => new Date(now.getTime() - days * DAY_MS).toISOString()
  const [dayAgo, weekAgo, monthAgo] = [1, 7, 30].map(daysAgo)
  return {
    since: archive.prepare('SELECT MIN(start_at) FROM history_coverage').pluck().get() as
      string | null,
    projects: [...lastActive].map(([id, lastActiveAt]): ProjectActivity => {
      const prompts = [...(latestPrompts.get(id)?.values() ?? [])]
      const since = (start: string): number => prompts.filter((at) => at >= start).length
      return {
        id,
        sessions: {
          last24h: since(dayAgo),
          last7d: since(weekAgo),
          last30d: since(monthAgo),
          all: prompts.length
        },
        lastActiveAt
      }
    })
  }
}
