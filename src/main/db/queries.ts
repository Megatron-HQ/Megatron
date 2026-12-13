import type Database from 'better-sqlite3'
import { INVOCATION_PAGE_SIZE, MAX_INVOCATION_OFFSET } from '../../shared/ipc'
import { dirname, join, resolve, sep } from 'path'
import { CHARS_PER_TOKEN } from '../ingest/skill-parser'
import { readPluginEnablement } from '../ingest/claude-settings'
import { knownSkillInvocationsSql } from './known-calls'
import { isWithinProjectPath, normalizeProjectPath } from '../../shared/project-path'
import type { ProjectIdentity } from '../../shared/project-identity'
import type {
  ActivityBucketDetails,
  ActivityStats,
  ActivityWindow,
  ContextBudget,
  LintFindingRow,
  LintSeverity,
  ModelStats,
  ModelStatsWindow,
  PluginComponent,
  PluginDetailResult,
  PluginInstall,
  PluginRow,
  ProjectCount,
  SkillInvocationEntry,
  SkillInvocationRecord,
  SkillInvocationSliceInput,
  SkillRow,
  SkillStats,
  SkillCostAttribution,
  SkillStatsWindow,
  SkillUsageDetail,
  SourceType,
  TriggerTypeCount
} from '../../shared/ipc'

// Every query that scopes by project path names the identity it reads. SQLite calls
// canonical_project_path once per row during the synchronous query, so the function reads the
// identity set here for that call, with a per-call memo.
let activeIdentity: ProjectIdentity | null = null
let canonicalPaths = new Map<string, string>()
const projectPathFunctions = new WeakSet<Database.Database>()

function canonicalPath(path: string): string {
  let canonical = canonicalPaths.get(path)
  if (canonical === undefined) {
    canonical = activeIdentity?.checkoutOf(path)?.path ?? path
    canonicalPaths.set(path, canonical)
  }
  return canonical
}

function withProjectIdentity(db: Database.Database, identity: ProjectIdentity): void {
  activeIdentity = identity
  canonicalPaths = new Map()
  if (projectPathFunctions.has(db)) return
  db.function('canonical_project_path', (path: unknown) =>
    typeof path === 'string' ? canonicalPath(path) : path
  )
  projectPathFunctions.add(db)
}

function normalizedProjectPathSql(expression: string): string {
  const slashes = `replace(${expression}, '\\', '/')`
  const trimmed = `COALESCE(NULLIF(rtrim(${slashes}, '/'), ''), '/')`
  return `(CASE WHEN substr(${slashes}, 2, 1) = ':' OR substr(${slashes}, 1, 2) = '//'
    THEN lower(${trimmed}) ELSE ${trimmed} END)`
}

// Both sides go through canonical_project_path, so a session in any worktree and a skill read
// from a stand-in worktree meet at the same Canonical Checkout path.
function canonicalPathSql(expression: string): string {
  return normalizedProjectPathSql(`canonical_project_path(${expression})`)
}

function projectPathScopeSql(cwdExpression: string, rootExpression: string): string {
  const cwd = canonicalPathSql(cwdExpression)
  const root = canonicalPathSql(rootExpression)
  const prefix = `(${root} || CASE WHEN ${root} = '/' THEN '' ELSE '/' END)`
  return `(${rootExpression} IS NOT NULL AND (${cwd} = ${root} OR substr(${cwd}, 1, length(${prefix})) = ${prefix}))`
}

// cwd is the known-invocations source's session cwd (known-calls.ts).
function projectSkillScopeSql(root: string, name: string, synced: string): string {
  return `(${projectPathScopeSql('si.cwd', root)} AND NOT EXISTS (
    SELECT 1 FROM skills nearer
    WHERE nearer.source_type = 'project' AND nearer.name = ${name}
      AND (nearer.is_synced = 0 OR ${synced} = 1)
      AND length(${canonicalPathSql('nearer.project_root')}) > length(${canonicalPathSql(root)})
      AND ${projectPathScopeSql('si.cwd', 'nearer.project_root')}
  ))`
}

const SKILL_PROJECT_PATH_SCOPE = projectSkillScopeSql('s.project_root', 's.name', 's.is_synced')
const PARAMETERIZED_PROJECT_PATH_SCOPE = projectSkillScopeSql('@root', '@skillName', '@synced')

// The skill row whose folder a use recorded (#82), else NULL. A recorded folder is what Claude
// Code actually ran, so it outranks every name rule below, shadowing included.
function skillPathOwnerSql(pathExpression: string): string {
  return `(SELECT owner.id FROM skills owner
    WHERE ${normalizedProjectPathSql('owner.source_path')} = ${normalizedProjectPathSql(pathExpression)}
    LIMIT 1)`
}

// Every known use with owner_id, the skill row its recorded folder names (NULL when none does).
function ownedSkillInvocationsSql(db: Database.Database): string {
  return `(SELECT k.*, ${skillPathOwnerSql('k.skill_path')} AS owner_id
    FROM ${knownSkillInvocationsSql(db)} k)`
}

// A use belongs to a skill row when its recorded folder is that row's, or, with no folder that
// matches any row, by the name rules: never for a shadowed row, and for a project row only from
// sessions under its own root.
const OWNED_BY_LISTED_SKILL = `(si.owner_id = s.id OR (si.owner_id IS NULL
  AND s.shadowed_by_skill_id IS NULL AND si.skill_name = s.name
  AND (s.source_type != 'project' OR ${SKILL_PROJECT_PATH_SCOPE})))`

function ownedBySkillClause(scoped: boolean): string {
  return `(si.owner_id = @skillId OR (si.owner_id IS NULL AND @shadowed = 0
    AND si.skill_name = @skillName ${scoped ? `AND ${PARAMETERIZED_PROJECT_PATH_SCOPE}` : ''}))`
}

function skillOwnershipParams(skill: SkillRow): Record<string, string | number> {
  const params: Record<string, string | number> = {
    skillId: skill.id,
    shadowed: skill.shadowed_by_skill_id === null ? 0 : 1,
    skillName: skill.name
  }
  if (skill.source_type === 'project' && skill.project_root !== null) {
    params.root = skill.project_root
    params.synced = skill.is_synced
  }
  return params
}

// Live aggregate, not a stored count — skill_invocations is append-only and joined by
// skill_name (no FK, per the locked no-FK decision), so this can never fall out of sync. Reads
// every known invocation, the archived ones whose transcripts are pruned included (#51).
//
// Precedence rule (verified against code.claude.com/docs/en/skills): non-synced personal/global
// overrides a same-named project skill, everywhere, unconditionally — so a shadowed project
// skill can never actually have fired. Its count is forced to 0 rather than left to a bare
// name join, which would otherwise credit it with invocations that really ran the global one.
// A non-shadowed project skill is scoped to sessions whose cwd is under its own project_root
// (`substr`, not `LIKE` — `_`/`%` in a real path are literal characters, not wildcards) so two
// different repos with a same-named skill don't inflate each other's counts. The deepest
// applicable project root wins when repositories are nested. Global/plugin
// skills stay unscoped by name: global wins everywhere, and plugin skills are namespaced
// (`plugin-name:skill-name`) so they structurally cannot collide with anything.
function skillsWithUsageSelect(db: Database.Database): string {
  return `
  WITH s AS (
    SELECT
      skills.*,
      COALESCE(
        (
          SELECT g.id FROM skills g
          WHERE g.source_type = 'global' AND g.name = skills.name AND skills.source_type = 'project'
            AND (g.is_synced = 0 OR skills.is_synced = 1)
          LIMIT 1
        ),
        (
          -- Synced skills are the lowest-priority source (docs/skill-scanner.md): any
          -- non-synced skill of the same name — global or project — outranks them.
          SELECT ns.id FROM skills ns
          WHERE ns.name = skills.name AND ns.is_synced = 0 AND skills.is_synced = 1
          LIMIT 1
        )
      ) AS shadowed_by_skill_id
    FROM skills
  ),
  si_all AS MATERIALIZED ${ownedSkillInvocationsSql(db)}
  SELECT
    s.id, s.name, s.source_type, s.source_path, s.plugin_name, s.description,
    s.last_scanned_at, s.est_listing_tokens, s.est_body_tokens, s.project_root,
    s.metadata_json, s.modified_at,
    s.is_synced, s.hook_events, s.disabled_reason, s.model_invocable, s.shadowed_by_skill_id,
    cu.usage_count AS claude_usage_count, cu.last_used_at AS claude_last_used_at,
    COALESCE(SUM(CASE WHEN lf.severity = 'error' THEN 1 ELSE 0 END), 0) AS error_count,
    COALESCE(SUM(CASE WHEN lf.severity = 'warning' THEN 1 ELSE 0 END), 0) AS warning_count,
    CASE
      WHEN COUNT(CASE WHEN lf.severity = 'error' THEN 1 END) > 0 THEN 'error'
      WHEN COUNT(CASE WHEN lf.severity = 'warning' THEN 1 END) > 0 THEN 'warning'
      ELSE 'clean'
    END AS lint_status,
    (SELECT COUNT(*) FROM si_all si WHERE ${OWNED_BY_LISTED_SKILL}) AS total_invocations,
    (SELECT MAX(si.invoked_at) FROM si_all si WHERE ${OWNED_BY_LISTED_SKILL}) AS last_invoked_at
  FROM s
  LEFT JOIN lint_findings lf ON s.id = lf.skill_id
  -- Claude Code's counter is keyed by name alone, so it speaks only for a row whose name no other
  -- row carries (#85).
  LEFT JOIN claude_skill_usage cu ON cu.skill_name = s.name
    AND NOT EXISTS (SELECT 1 FROM skills other WHERE other.name = s.name AND other.id != s.id)
  GROUP BY s.id
`
}

export function listSkills(db: Database.Database, identity: ProjectIdentity): SkillRow[] {
  withProjectIdentity(db, identity)
  return db.prepare(skillsWithUsageSelect(db)).all() as SkillRow[]
}

export function getSkillById(
  db: Database.Database,
  identity: ProjectIdentity,
  id: number
): SkillRow | null {
  withProjectIdentity(db, identity)
  const row = db.prepare(`SELECT * FROM (${skillsWithUsageSelect(db)}) WHERE id = ?`).get(id) as
    SkillRow | undefined
  return row ?? null
}

export interface InsertLintFindingInput {
  skill_id?: number
  rule_id: string
  severity: LintSeverity
  message: string
  detail?: string | null
  file_path?: string | null
  line_number?: number | null
}

export function insertLintFindings(
  db: Database.Database,
  skillId: number,
  findings: InsertLintFindingInput[]
): void {
  const insert = db.prepare(`
    INSERT INTO lint_findings (skill_id, rule_id, severity, message, detail, file_path, line_number, detected_at)
    VALUES (@skill_id, @rule_id, @severity, @message, @detail, @file_path, @line_number, @detected_at)
  `)
  const now = new Date().toISOString()
  const insertMany = db.transaction(() => {
    for (const f of findings) {
      insert.run({
        skill_id: skillId,
        rule_id: f.rule_id,
        severity: f.severity,
        message: f.message,
        detail: f.detail ?? null,
        file_path: f.file_path ?? null,
        line_number: f.line_number ?? null,
        detected_at: now
      })
    }
  })
  insertMany()
}

export function getLintFindingsForSkill(db: Database.Database, skillId: number): LintFindingRow[] {
  return db
    .prepare(
      `SELECT id, skill_id, rule_id, severity, message, detail, file_path, line_number, detected_at
       FROM lint_findings
       WHERE skill_id = ?
       ORDER BY id ASC`
    )
    .all(skillId) as LintFindingRow[]
}

export function replaceAllLintFindings(
  db: Database.Database,
  findings: (InsertLintFindingInput & { skill_id: number })[],
  preservedSkillIds: number[] = []
): void {
  const insert = db.prepare(`
    INSERT INTO lint_findings (skill_id, rule_id, severity, message, detail, file_path, line_number, detected_at)
    VALUES (@skill_id, @rule_id, @severity, @message, @detail, @file_path, @line_number, @detected_at)
  `)
  const now = new Date().toISOString()
  const transaction = db.transaction(() => {
    if (preservedSkillIds.length === 0) db.prepare('DELETE FROM lint_findings').run()
    else
      db.prepare(
        `DELETE FROM lint_findings WHERE skill_id NOT IN (${preservedSkillIds.map(() => '?').join(', ')})`
      ).run(...preservedSkillIds)
    for (const f of findings) {
      insert.run({
        skill_id: f.skill_id,
        rule_id: f.rule_id,
        severity: f.severity,
        message: f.message,
        detail: f.detail ?? null,
        file_path: f.file_path ?? null,
        line_number: f.line_number ?? null,
        detected_at: now
      })
    }
  })
  transaction()
}

export interface SkillScanRow {
  name: string
  source_path: string
  plugin_name: string | null
  description: string | null
  est_listing_tokens: number
  est_body_tokens: number
  project_root?: string | null
  license?: string | null
  metadata_json?: string | null
  created_at?: string | null
  modified_at?: string | null
  is_synced?: number
  hook_events?: string | null
  disabled_reason?: string | null
  model_invocable?: number
}

// Upserts `rows` as `sourceType`, then deletes existing `sourceType` rows that
// `computeStalePaths` marks stale. The two exported writers below differ only in
// what "stale" means for their caller — the SQL lives here exactly once.
function writeSkillRows(
  db: Database.Database,
  sourceType: SourceType,
  rows: SkillScanRow[],
  computeStalePaths: (existingPaths: string[]) => string[]
): void {
  const runScan = db.transaction(() => {
    const upsert = db.prepare(`
      INSERT INTO skills
        (name, source_type, source_path, plugin_name, description, last_scanned_at,
         est_listing_tokens, est_body_tokens, project_root, license, metadata_json,
         created_at, modified_at, is_synced, hook_events, disabled_reason, model_invocable)
      VALUES
        (@name, @source_type, @source_path, @plugin_name, @description, @last_scanned_at,
         @est_listing_tokens, @est_body_tokens, @project_root, @license, @metadata_json,
         @created_at, @modified_at, @is_synced, @hook_events, @disabled_reason, @model_invocable)
      ON CONFLICT(source_path) DO UPDATE SET
        name = excluded.name,
        source_type = excluded.source_type,
        plugin_name = excluded.plugin_name,
        description = excluded.description,
        last_scanned_at = excluded.last_scanned_at,
        est_listing_tokens = excluded.est_listing_tokens,
        est_body_tokens = excluded.est_body_tokens,
        project_root = excluded.project_root,
        license = excluded.license,
        metadata_json = excluded.metadata_json,
        created_at = excluded.created_at,
        modified_at = excluded.modified_at,
        is_synced = excluded.is_synced,
        hook_events = excluded.hook_events,
        disabled_reason = excluded.disabled_reason,
        model_invocable = excluded.model_invocable
    `)
    const now = new Date().toISOString()
    for (const row of rows) {
      upsert.run({
        name: row.name,
        source_type: sourceType,
        source_path: row.source_path,
        plugin_name: row.plugin_name,
        description: row.description,
        last_scanned_at: now,
        est_listing_tokens: row.est_listing_tokens,
        est_body_tokens: row.est_body_tokens,
        project_root: row.project_root ?? null,
        license: row.license ?? null,
        metadata_json: row.metadata_json ?? null,
        created_at: row.created_at ?? null,
        modified_at: row.modified_at ?? null,
        is_synced: row.is_synced ?? 0,
        hook_events: row.hook_events ?? null,
        disabled_reason: row.disabled_reason ?? null,
        model_invocable: row.model_invocable ?? 1
      })
    }

    const existingPaths = (
      db.prepare('SELECT source_path FROM skills WHERE source_type = ?').all(sourceType) as {
        source_path: string
      }[]
    ).map((row) => row.source_path)
    const stalePaths = computeStalePaths(existingPaths)

    if (stalePaths.length > 0) {
      const placeholders = stalePaths.map(() => '?').join(', ')
      db.prepare(`DELETE FROM skills WHERE source_path IN (${placeholders})`).run(...stalePaths)
    }
  })

  runScan()
}

// Authoritative over every row of `sourceType` — for scans that read their whole
// source universe in one pass (the plugin registry).
export function writeSkillScanAuthoritative(
  db: Database.Database,
  sourceType: SourceType,
  rows: SkillScanRow[]
): void {
  const seenPaths = new Set(rows.map((row) => row.source_path))
  writeSkillRows(db, sourceType, rows, (existingPaths) =>
    existingPaths.filter((path) => !seenPaths.has(path))
  )
}

// Authoritative only over rows living directly under `rootDirs` — for scans handed
// an explicit, possibly partial, set of roots.
export function writeSkillScan(
  db: Database.Database,
  sourceType: SourceType,
  rows: SkillScanRow[],
  rootDirs: string[]
): void {
  const seenPaths = new Set(rows.map((row) => row.source_path))
  const rootDirSet = new Set(rootDirs)
  writeSkillRows(db, sourceType, rows, (existingPaths) =>
    existingPaths.filter((path) => rootDirSet.has(dirname(path)) && !seenPaths.has(path))
  )
}

// Every project folder Claude Code recorded a plugin install or MCP state for, so main can match a
// folder the renderer echoes back against its own records.
export function recordedProjectPaths(db: Database.Database): string[] {
  return (
    db
      .prepare(
        `SELECT project_path AS path FROM plugin_registry WHERE project_path != ''
         UNION SELECT project_path FROM mcp_project_state WHERE project_path != ''`
      )
      .all() as { path: string }[]
  ).map((row) => row.path)
}

export function deleteSkillsForProjectRoot(
  db: Database.Database,
  projectRoot: string,
  remainsAllowed: (path: string) => boolean = () => false
): void {
  const resolvedRoot = resolve(projectRoot)
  const skillsDir = join(resolvedRoot, '.claude', 'skills')
  const rows = db
    .prepare("SELECT id, source_path FROM skills WHERE source_type = 'project'")
    .all() as { id: number; source_path: string }[]

  const idsToDelete = rows
    .filter((row) => {
      if (remainsAllowed(row.source_path)) return false
      const resolvedPath = resolve(row.source_path)
      return (
        resolvedPath === skillsDir ||
        resolvedPath.startsWith(skillsDir + sep) ||
        resolvedPath.startsWith(resolvedRoot + sep)
      )
    })
    .map((row) => row.id)

  if (idsToDelete.length > 0) {
    const placeholders = idsToDelete.map(() => '?').join(', ')
    db.prepare(`DELETE FROM skills WHERE id IN (${placeholders})`).run(...idsToDelete)
  }
}

// A recency list, not a "most common" aggregation — free-form prose won't cluster on exact
// match, so a small LIMIT is more useful here than a GROUP BY that mostly surfaces count-of-1 rows.
const RECENT_TRIGGERS_LIMIT = 5

export function getSkillUsageDetail(
  db: Database.Database,
  identity: ProjectIdentity,
  skill: SkillRow
): SkillUsageDetail {
  // Agrees with the listed count (skillsWithUsageSelect): a shadowed project skill shows only the
  // uses its own folder recorded.
  withProjectIdentity(db, identity)
  const scoped = skill.source_type === 'project' && skill.project_root !== null
  const owned = ownedBySkillClause(scoped)
  const params = skillOwnershipParams(skill)

  const byTriggerType = db
    .prepare(
      `SELECT si.trigger_type, COUNT(*) AS count
       FROM ${ownedSkillInvocationsSql(db)} si
       WHERE ${owned}
       GROUP BY si.trigger_type`
    )
    .all(params) as TriggerTypeCount[]

  const byProject = db
    .prepare(
      `SELECT si.cwd AS cwd, COUNT(*) AS count
       FROM ${ownedSkillInvocationsSql(db)} si
       WHERE ${owned}
       GROUP BY si.cwd`
    )
    .all(params) as ProjectCount[]

  return {
    byTriggerType,
    byProject,
    recentTriggers: getSkillInvocationLog(db, identity, skill, RECENT_TRIGGERS_LIMIT)
  }
}

// Backs both the recent-five list on the Detail page (pass RECENT_TRIGGERS_LIMIT) and the full
// lifetime log behind SkillActivityDialog (omit `limit`). One function, not two, so the three
// correctness behaviours below can't drift apart between the two surfaces:
//   1. a shadowed project skill has no history of its own — the global one ran (see the
//      precedence note on skillsWithUsageSelect), so return [] to match its forced-0 count;
//   2. a non-shadowed project skill is scoped to sessions under its own project_root, so two
//      repos with a same-named skill don't cross-contaminate;
//   3. a null preceding_user_text falls back to the reconstructed slash command, except for a
//      use whose transcript is pruned (transcript_pruned): its prompt and args went with it, so
//      it reads '' and the row says so rather than inventing a command nobody typed.
//
// preceding_user_text is returned verbatim — image-caption placeholders included. That string
// ("[Image: original 2438x1460, ...]") is a coordinate-mapping note Claude Code writes into its
// own transcript, not a file reference, so nothing breaks when the image is gone. It renders as
// a labelled row client-side (invocation-prompt.ts). Filtering it here dropped 44% of all rows
// and 83% of visual-verify's — storage and this payload both stay raw.
export function getSkillInvocationLog(
  db: Database.Database,
  identity: ProjectIdentity,
  skill: SkillRow,
  limit = INVOCATION_PAGE_SIZE,
  offset = 0
): SkillInvocationEntry[] {
  withProjectIdentity(db, identity)
  const scoped = skill.source_type === 'project' && skill.project_root !== null
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > MAX_INVOCATION_OFFSET)
    throw new RangeError('Invalid history offset')
  const limitClause = 'LIMIT @limit OFFSET @offset'

  const params = skillOwnershipParams(skill)
  params.limit = Math.min(limit, INVOCATION_PAGE_SIZE)
  params.offset = offset

  return db
    .prepare(
      `SELECT CASE WHEN si.transcript_pruned = 1 THEN '' ELSE COALESCE(
                si.preceding_user_text,
                CASE
                  WHEN si.args_text IS NOT NULL AND si.args_text != '' THEN '/' || si.skill_name || ' ' || si.args_text
                  ELSE '/' || si.skill_name
                END
              ) END AS preceding_user_text,
              si.invoked_at,
              si.trigger_type,
              si.cwd,
              si.git_branch,
              si.agent_id,
              si.transcript_pruned
       FROM ${ownedSkillInvocationsSql(db)} si
       WHERE ${ownedBySkillClause(scoped)}
       ORDER BY si.invoked_at DESC, si.index_id DESC
       ${limitClause}`
    )
    .all(params) as SkillInvocationEntry[]
}

interface SkillTargetRow {
  id: number
  name: string
  source_type: SourceType
  source_path: string
  project_root: string | null
  is_synced: number
}

// byPath resolves a use by the folder it recorded (#82) before any name rule applies.
// ownersByCalledName: for a name no skill row carries (a sibling repo's `<dir>:<name>`), the rows
// whose folders that name's uses recorded, so its cost can resolve too.
interface SkillTargets {
  byName: Map<string, SkillTargetRow[]>
  byPath: Map<string, SkillTargetRow>
  ownersByCalledName: Map<string, Map<number, SkillTargetRow>>
}

function loadSkillTargets(db: Database.Database): SkillTargets {
  const byName = new Map<string, SkillTargetRow[]>()
  const byPath = new Map<string, SkillTargetRow>()
  const rows = db
    .prepare('SELECT id, name, source_type, source_path, project_root, is_synced FROM skills')
    .all() as SkillTargetRow[]
  for (const row of rows) {
    byName.set(row.name, [...(byName.get(row.name) ?? []), row])
    byPath.set(normalizeProjectPath(row.source_path), row)
  }
  return { byName, byPath, ownersByCalledName: new Map() }
}

function withCalledNameOwners(
  targets: SkillTargets,
  uses: { skill_name: string; skill_path: string | null }[]
): SkillTargets {
  const ownersByCalledName = new Map<string, Map<number, SkillTargetRow>>()
  for (const use of uses) {
    if (use.skill_path === null) continue
    const owner = targets.byPath.get(normalizeProjectPath(use.skill_path))
    if (owner === undefined) continue
    const owners = ownersByCalledName.get(use.skill_name) ?? new Map<number, SkillTargetRow>()
    owners.set(owner.id, owner)
    ownersByCalledName.set(use.skill_name, owners)
  }
  return { ...targets, ownersByCalledName }
}

function preferredSkillTargets(named: SkillTargetRow[]): SkillTargetRow[] {
  const nonSynced = named.filter((row) => row.is_synced === 0)
  const active = nonSynced.length > 0 ? nonSynced : named
  const globals = active.filter((row) => row.source_type === 'global')
  return globals.length > 0 ? globals : active
}

function isWithinProject(cwd: string, projectRoot: string): boolean {
  return isWithinProjectPath(canonicalPath(cwd), canonicalPath(projectRoot))
}

function projectRootDepth(row: SkillTargetRow): number {
  return row.project_root === null
    ? 0
    : normalizeProjectPath(canonicalPath(row.project_root)).length
}

function costTargetMatchesLineage(
  target: SkillTargetRow,
  sessionIds: Set<string>,
  lineageCwdsByTerminal: Map<string, Set<string>>,
  targets: SkillTargets
): boolean {
  if (target.source_type !== 'project') return true
  const projectRoot = target.project_root
  if (projectRoot === null) return false
  for (const sessionId of sessionIds) {
    const lineageCwds = lineageCwdsByTerminal.get(sessionId)
    if (lineageCwds === undefined || lineageCwds.size === 0) return false
    if (
      [...lineageCwds].some(
        (cwd) => resolveSkillTarget(target.name, cwd, targets)?.id !== target.id
      )
    ) {
      return false
    }
  }
  return true
}

function resolveSkillTarget(
  skillName: string,
  cwd: string,
  targets: SkillTargets,
  skillPath: string | null = null
): SkillTargetRow | null {
  if (skillPath !== null) {
    const owner = targets.byPath.get(normalizeProjectPath(skillPath))
    if (owner !== undefined) return owner
  }
  const matching = preferredSkillTargets(targets.byName.get(skillName) ?? []).filter((row) => {
    if (row.source_type !== 'project') return true
    if (row.project_root === null) return false
    return isWithinProject(cwd, row.project_root)
  })
  const deepestRoot = Math.max(...matching.map(projectRootDepth))
  const nearest = matching.filter((row) => projectRootDepth(row) === deepestRoot)
  return nearest.length === 1 ? nearest[0] : null
}

export function getSkillInvocationSlice(
  db: Database.Database,
  identity: ProjectIdentity,
  input: SkillInvocationSliceInput
): SkillInvocationRecord[] {
  const start = new Date(input.startAt)
  const end = new Date(input.endAt)
  if (
    Number.isNaN(start.getTime()) ||
    Number.isNaN(end.getTime()) ||
    start.toISOString() !== input.startAt ||
    end.toISOString() !== input.endAt ||
    end <= start ||
    end.getTime() - start.getTime() > 31 * DAY_MS + 1 ||
    (input.skillName !== undefined && input.skillName.trim() === '') ||
    !Number.isSafeInteger(input.offset ?? 0) ||
    (input.offset ?? 0) < 0 ||
    (input.offset ?? 0) > MAX_INVOCATION_OFFSET
  ) {
    throw new RangeError('Invalid skill invocation time range')
  }
  withProjectIdentity(db, identity)

  const skillClause = input.skillName === undefined ? '' : 'AND si.skill_name = @skillName'
  const rows = db
    .prepare(
      `SELECT si.skill_name, si.invoked_at, si.trigger_type, si.agent_id,
              CASE WHEN si.transcript_pruned = 1 THEN '' ELSE COALESCE(si.preceding_user_text,
                CASE WHEN si.args_text IS NOT NULL AND si.args_text != ''
                     THEN '/' || si.skill_name || ' ' || si.args_text
                     ELSE '/' || si.skill_name END) END AS preceding_user_text,
              si.cwd, si.git_branch, si.transcript_pruned, si.skill_path
       FROM ${knownSkillInvocationsSql(db)} si
       WHERE si.invoked_at >= @startAt AND si.invoked_at < @endAt ${skillClause}
       ORDER BY si.invoked_at DESC, si.index_id DESC LIMIT @limit OFFSET @offset`
    )
    .all({
      startAt: input.startAt,
      endAt: input.endAt,
      skillName: input.skillName,
      limit: INVOCATION_PAGE_SIZE,
      offset: input.offset ?? 0
    }) as Array<SkillInvocationEntry & { skill_name: string; skill_path: string | null }>
  const targets = loadSkillTargets(db)
  return rows.map((row) => {
    const target = resolveSkillTarget(row.skill_name, row.cwd, targets, row.skill_path)
    return {
      preceding_user_text: row.preceding_user_text,
      invoked_at: row.invoked_at,
      trigger_type: row.trigger_type,
      cwd: row.cwd,
      git_branch: row.git_branch,
      agent_id: row.agent_id,
      transcript_pruned: row.transcript_pruned,
      skillName: row.skill_name,
      skillId: target?.id ?? null,
      sourceType: target?.source_type ?? null
    }
  })
}

// Claude Code's real truncation threshold is 8,000 characters — from its compiled binary:
// budget_chars = floor(contextWindow(200000) × 4 × 0.01). That inner ×4 is Claude Code's own
// verified internal chars-per-token constant for this comparison; it's unrelated to, and
// unchanged by, our own CHARS_PER_TOKEN calibration (skill-parser.ts) below. Dividing by
// CHARS_PER_TOKEN instead of a hardcoded 4 keeps `used` (SUM of est_listing_tokens, which is
// also in CHARS_PER_TOKEN units) and `limit` in the same units, so the over/warning/ok comparison
// in context-budget.ts's budgetStatus() stays exactly as correct as it was under chars/4 — only
// the displayed numbers changed when CHARS_PER_TOKEN was recalibrated from 4 to 3.
export const CONTEXT_BUDGET_LIMIT = Math.floor(Math.floor(200000 * 4 * 0.01) / CHARS_PER_TOKEN)

export function getContextBudget(db: Database.Database): ContextBudget {
  // The two audit buckets are mutually exclusive: a disabled skill that is also
  // model_invocable = 0 counts only under excluded* — disabled is the stronger statement.
  const row = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN disabled_reason IS NULL AND model_invocable = 1
                           THEN est_listing_tokens END), 0) AS used,
         COALESCE(SUM(CASE WHEN disabled_reason IS NOT NULL THEN est_listing_tokens END), 0)
           AS excludedTokens,
         COALESCE(SUM(CASE WHEN disabled_reason IS NOT NULL THEN 1 END), 0) AS excludedCount,
         COALESCE(SUM(CASE WHEN disabled_reason IS NULL AND model_invocable = 0
                           THEN est_listing_tokens END), 0) AS userInvocableOnlyTokens,
         COALESCE(SUM(CASE WHEN disabled_reason IS NULL AND model_invocable = 0 THEN 1 END), 0)
           AS userInvocableOnlyCount
       FROM skills WHERE source_type IN ('global', 'plugin')`
    )
    .get() as {
    used: number
    excludedTokens: number
    excludedCount: number
    userInvocableOnlyTokens: number
    userInvocableOnlyCount: number
  }
  return { ...row, limit: CONTEXT_BUDGET_LIMIT }
}

// One row per plugin identity (name+marketplace) — plugin_registry is one-to-many on install, so
// every per-install field (scope, version, project, enablement, timestamps) collapses into
// `installs[]`. Only `marketplace_repo` is still read via MAX() as a genuine no-op tie-break;
// installs of one identity can differ in every other respect once project scope exists.
//
// `installed_version` keeps a MAX() at identity level for the inventory's single Version column,
// which reads installs[].installed_version to decide whether that number is the whole story.
// `disabled_reason` is deliberately not a MAX(): a plugin disabled at user scope but enabled for
// a project is not a disabled plugin, so the identity reports it only when every install agrees.
export function listPlugins(db: Database.Database): PluginRow[] {
  const identities = db
    .prepare(
      `SELECT
         name, marketplace,
         MAX(marketplace_repo) AS marketplace_repo,
         MAX(installed_version) AS installed_version,
         MAX(available_version) AS available_version,
         CASE WHEN COUNT(*) = COUNT(disabled_reason) THEN MAX(disabled_reason) END
           AS disabled_reason,
         (SELECT COUNT(*) FROM skills
          WHERE skills.plugin_name = plugin_registry.name || '@' || plugin_registry.marketplace
         ) AS skill_count
       FROM plugin_registry
       GROUP BY name, marketplace`
    )
    .all() as Omit<PluginRow, 'installs'>[]

  // Resolve confidence against the current permission and settings state, including parent grants.
  const installs = db
    .prepare(
      `SELECT
         pr.name, pr.marketplace, pr.scope, pr.install_path, pr.installed_at, pr.last_updated,
         pr.git_commit_sha, pr.installed_version, pr.available_version, pr.disabled_reason,
         NULLIF(pr.project_path, '') AS project_path
       FROM plugin_registry pr`
    )
    .all() as (Omit<PluginInstall, 'enablement_known'> & {
    name: string
    marketplace: string
  })[]
  const knownByProject = new Map<string, { known: boolean; missing: boolean }>()
  for (const row of installs) {
    const key = row.scope === 'user' ? '' : row.project_path
    if (key !== null && !knownByProject.has(key)) {
      const enablement = readPluginEnablement(key || undefined)
      knownByProject.set(key, {
        known: enablement.known,
        missing: enablement.issues.some((issue) => issue.code === 'project_missing')
      })
    }
  }

  return identities.map((identity) => ({
    ...identity,
    installs: installs
      .filter((row) => row.name === identity.name && row.marketplace === identity.marketplace)
      .map((row) => ({
        scope: row.scope,
        install_path: row.install_path,
        installed_at: row.installed_at,
        last_updated: row.last_updated,
        git_commit_sha: row.git_commit_sha,
        project_path: row.project_path,
        installed_version: row.installed_version,
        available_version: row.available_version,
        disabled_reason: row.disabled_reason,
        enablement_known:
          knownByProject.get(row.scope === 'user' ? '' : (row.project_path ?? '\0'))?.known ===
          true,
        project_missing:
          knownByProject.get(row.scope === 'user' ? '' : (row.project_path ?? '\0'))?.missing ===
          true
      }))
  }))
}

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

interface PromptHistoryQueryRow {
  session_id: string
  project: string
  typed_at: string
  is_slash_command: number
  copies: number
}

function localDateKey(d: Date): string {
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${month}-${day}`
}

type ActivityRowSummary = Omit<ActivityBucketDetails, 'startAt' | 'endAt'>

// The prompt/session/slash/project split shared by a whole window and each of its bars, so a
// bar's details always reconcile with the totals around it.
function summarizeActivityRows(rows: PromptHistoryQueryRow[]): ActivityRowSummary {
  const sessions = new Set<string>()
  const projectCounts = new Map<string, number>()
  let slashCommands = 0

  for (const row of rows) {
    if (row.is_slash_command === 1) {
      slashCommands += row.copies
      continue
    }
    sessions.add(row.session_id)
    projectCounts.set(row.project, (projectCounts.get(row.project) ?? 0) + row.copies)
  }

  const byProject = [...projectCounts.entries()]
    .map(([project, count]) => ({ project, count }))
    .sort((a, b) => b.count - a.count || a.project.localeCompare(b.project))

  return {
    count: rows.reduce((sum, row) => sum + row.copies, 0) - slashCommands,
    sessions: sessions.size,
    slashCommands,
    byProject
  }
}

function groupRowsByLocalDate(rows: PromptHistoryQueryRow[]): Map<string, PromptHistoryQueryRow[]> {
  const rowsByDate = new Map<string, PromptHistoryQueryRow[]>()
  for (const row of rows) {
    const date = localDateKey(new Date(row.typed_at))
    const dateRows = rowsByDate.get(date)
    if (dateRows) dateRows.push(row)
    else rowsByDate.set(date, [row])
  }
  return rowsByDate
}

// Every local date intersecting [cutoff, now], each clipped to the window — the first and
// current dates are partial (same rule as cost-queries' buildDailyCost).
function buildActivityDays(
  inWindow: PromptHistoryQueryRow[],
  cutoff: Date,
  now: Date
): ActivityWindow['byDay'] {
  const rowsByDate = groupRowsByLocalDate(inWindow)
  const cursor = new Date(cutoff)
  cursor.setHours(0, 0, 0, 0)
  const byDay: ActivityWindow['byDay'] = []
  while (cursor <= now) {
    const nextDay = new Date(cursor)
    nextDay.setDate(nextDay.getDate() + 1)
    const date = localDateKey(cursor)
    byDay.push({
      date,
      weekday: cursor.getDay(),
      startAt: new Date(Math.max(cursor.getTime(), cutoff.getTime())).toISOString(),
      endAt: new Date(Math.min(nextDay.getTime(), now.getTime())).toISOString(),
      partial: cursor < cutoff || nextDay > now,
      ...summarizeActivityRows(rowsByDate.get(date) ?? [])
    })
    cursor.setTime(nextDay.getTime())
  }
  return byDay
}

function reduceActivityWindow(
  rows: PromptHistoryQueryRow[],
  now: Date,
  days: 1 | 7 | 30
): ActivityWindow {
  const cutoff = new Date(now.getTime() - days * DAY_MS)
  const inWindow = rows.filter(
    (row) => new Date(row.typed_at) >= cutoff && new Date(row.typed_at) <= now
  )
  const real = inWindow.filter((row) => row.is_slash_command === 0)

  const byHourWeekday = Array.from({ length: 7 }, () => Array<number>(24).fill(0))
  const activeDays = new Set<string>()

  for (const row of real) {
    const at = new Date(row.typed_at)
    byHourWeekday[at.getDay()][at.getHours()] += row.copies
    activeDays.add(localDateKey(at))
  }

  const byHour = Array.from({ length: 24 }, (_, hour) =>
    byHourWeekday.reduce((sum, weekdayRow) => sum + weekdayRow[hour], 0)
  )
  const byWeekday = byHourWeekday.map((weekdayRow) => weekdayRow.reduce((sum, n) => sum + n, 0))
  const summary = summarizeActivityRows(inWindow)

  return {
    days,
    activeDays: activeDays.size,
    sessions: summary.sessions,
    prompts: summary.count,
    slashCommands: summary.slashCommands,
    byHour,
    byWeekday,
    byHourWeekday,
    byProject: summary.byProject,
    byDay: buildActivityDays(inWindow, cutoff, now)
  }
}

function buildActivityHourlyTrend(
  rows: PromptHistoryQueryRow[],
  now: Date
): ActivityStats['last24h']['hourlyTrend'] {
  const cutoffMs = now.getTime() - DAY_MS
  const rowsByHour = Array.from({ length: 24 }, (): PromptHistoryQueryRow[] => [])

  for (const row of rows) {
    const offsetMs = new Date(row.typed_at).getTime() - cutoffMs
    if (!Number.isFinite(offsetMs) || offsetMs < 0 || offsetMs > DAY_MS) continue
    const index = Math.min(23, Math.floor(offsetMs / HOUR_MS))
    rowsByHour[index].push(row)
  }

  return rowsByHour.map((hourRows, index) => {
    const startAt = new Date(cutoffMs + index * HOUR_MS).toISOString()
    return {
      key: startAt,
      startAt,
      endAt: new Date(cutoffMs + (index + 1) * HOUR_MS).toISOString(),
      ...summarizeActivityRows(hourRows)
    }
  })
}

// One SQL pull of the last 30 days; both windows, both histograms, the project split and every
// count are reduced from it in JS (plan decision 5). Electron main runs on the user's machine,
// so JS .getHours()/.getDay() are the user's local time — identical to a
// datetime(col, 'localtime') bucket in production and deterministic under a pinned TZ in tests.
export function getActivityStats(
  db: Database.Database,
  now: Date = new Date(),
  source: 'index' | 'archive' = 'index'
): ActivityStats {
  const rows = db
    .prepare(
      source === 'archive'
        ? `SELECT session_id, project, typed_at, is_slash_command, copies FROM history_prompts WHERE typed_at >= ?`
        : `SELECT session_id, project, typed_at, is_slash_command, 1 AS copies FROM prompt_history WHERE typed_at >= ?`
    )
    .all(new Date(now.getTime() - 30 * DAY_MS).toISOString()) as PromptHistoryQueryRow[]

  return {
    last24h: {
      ...reduceActivityWindow(rows, now, 1),
      days: 1,
      hourlyTrend: buildActivityHourlyTrend(rows, now)
    },
    last7d: reduceActivityWindow(rows, now, 7),
    last30d: reduceActivityWindow(rows, now, 30),
    generatedAt: now.toISOString()
  }
}

export { getCostStats } from './cost-queries'

interface ModelTurnRow {
  model: string
  effort: 'xhigh' | 'high' | 'medium' | 'low' | null
  output_tokens: number
  invoked_at: string
}

const EFFORT_ORDER = ['xhigh', 'high', 'medium', 'low', 'not_recorded'] as const

function reduceModelStatsWindow(
  rows: ModelTurnRow[],
  now: Date,
  window: '24h' | '7d' | '30d',
  days: number
): ModelStatsWindow {
  const cutoff = now.getTime() - days * DAY_MS
  const inWindow = rows.filter(
    (row) => new Date(row.invoked_at).getTime() >= cutoff && new Date(row.invoked_at) <= now
  )
  const byModelMap = new Map<string, { turnCount: number; outputTokens: number }>()
  const byEffortMap = new Map<string, { turnCount: number; outputTokens: number }>()
  const matrixMap = new Map<string, Record<(typeof EFFORT_ORDER)[number], number>>()

  for (const row of inWindow) {
    const model = byModelMap.get(row.model) ?? { turnCount: 0, outputTokens: 0 }
    model.turnCount += 1
    model.outputTokens += row.output_tokens
    byModelMap.set(row.model, model)

    const effort = row.effort ?? 'not_recorded'
    const effortSummary = byEffortMap.get(effort) ?? { turnCount: 0, outputTokens: 0 }
    effortSummary.turnCount += 1
    effortSummary.outputTokens += row.output_tokens
    byEffortMap.set(effort, effortSummary)

    const modelEfforts = matrixMap.get(row.model) ?? {
      xhigh: 0,
      high: 0,
      medium: 0,
      low: 0,
      not_recorded: 0
    }
    modelEfforts[effort] += 1
    matrixMap.set(row.model, modelEfforts)
  }

  const byModel = [...byModelMap.entries()]
    .map(([model, values]) => ({ model, ...values }))
    .sort((a, b) => b.turnCount - a.turnCount || a.model.localeCompare(b.model))
  const byEffort = EFFORT_ORDER.flatMap((effort) => {
    const values = byEffortMap.get(effort)
    return values === undefined ? [] : [{ effort, ...values }]
  })
  const matrix = byModel.map((row) => {
    const byEffort = matrixMap.get(row.model)!
    return {
      model: row.model,
      byEffort,
      total: EFFORT_ORDER.reduce((sum, effort) => sum + byEffort[effort], 0)
    }
  })

  return {
    window,
    turnCount: inWindow.length,
    modelCount: byModel.length,
    outputTokens: inWindow.reduce((sum, row) => sum + row.output_tokens, 0),
    byModel,
    byEffort,
    matrix
  }
}

export function getModelStats(db: Database.Database, now: Date = new Date()): ModelStats {
  const rows = db
    .prepare(
      `SELECT model, effort, output_tokens, invoked_at
       FROM turn_usage WHERE invoked_at >= ?`
    )
    .all(new Date(now.getTime() - 30 * DAY_MS).toISOString()) as ModelTurnRow[]
  return {
    last24h: reduceModelStatsWindow(rows, now, '24h', 1),
    last7d: reduceModelStatsWindow(rows, now, '7d', 7),
    last30d: reduceModelStatsWindow(rows, now, '30d', 30)
  }
}

interface SkillStatsInvocationRow {
  session_id: string
  skill_name: string
  invoked_at: string
  trigger_type: TriggerTypeCount['trigger_type']
  cwd: string
  skill_path: string | null
}

// A priced lineage head (cost_lineage / lineage_cost), at the lineage's exact spend.
interface SkillStatsCostRow {
  session_id: string
  cwd: string
  total_cost_usd: number
  output_tokens: number
}

// costsBySession maps every lineage member to its head's row.
function resolvePricedTerminal(
  sessionId: string,
  costsBySession: Map<string, SkillStatsCostRow>
): SkillStatsCostRow | null {
  return costsBySession.get(sessionId) ?? null
}

// Rows already narrowed to the window; MCP calls (mcp-usage.ts) share these buckets.
export function buildSkillTrend(
  rows: ReadonlyArray<{ invoked_at: string }>,
  now: Date,
  window: '24h' | '7d' | '30d',
  days: number
): SkillStatsWindow['trend'] {
  const cutoff = new Date(now.getTime() - days * DAY_MS)
  const endExclusive = new Date(now.getTime() + 1)
  if (window === '24h') {
    const counts = new Map<string, number>()
    for (const row of rows) {
      const hour = new Date(row.invoked_at)
      hour.setMinutes(0, 0, 0)
      const key = hour.toISOString()
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }

    const buckets: SkillStatsWindow['trend'] = []
    const hour = new Date(cutoff)
    hour.setMinutes(0, 0, 0)
    while (hour <= now) {
      const nextHour = new Date(hour.getTime() + 60 * 60 * 1000)
      const key = hour.toISOString()
      buckets.push({
        key,
        count: counts.get(key) ?? 0,
        startAt: new Date(Math.max(hour.getTime(), cutoff.getTime())).toISOString(),
        endAt: new Date(Math.min(nextHour.getTime(), endExclusive.getTime())).toISOString()
      })
      hour.setTime(nextHour.getTime())
    }
    return buckets
  }

  const counts = new Map<string, number>()
  for (const row of rows) {
    const key = localDateKey(new Date(row.invoked_at))
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }

  const buckets: SkillStatsWindow['trend'] = []
  const day = new Date(cutoff)
  day.setHours(0, 0, 0, 0)
  while (day <= now) {
    const nextDay = new Date(day)
    nextDay.setDate(nextDay.getDate() + 1)
    const key = localDateKey(day)
    buckets.push({
      key,
      count: counts.get(key) ?? 0,
      startAt: new Date(Math.max(day.getTime(), cutoff.getTime())).toISOString(),
      endAt: new Date(Math.min(nextDay.getTime(), endExclusive.getTime())).toISOString()
    })
    day.setTime(nextDay.getTime())
  }
  return buckets
}

function reduceSkillStatsWindow(
  rows: SkillStatsInvocationRow[],
  costsBySession: Map<string, SkillStatsCostRow>,
  skillTargets: SkillTargets,
  now: Date,
  window: '24h' | '7d' | '30d',
  days: number,
  attribution: SkillCostAttribution
): SkillStatsWindow {
  const cutoff = new Date(now.getTime() - days * DAY_MS)
  const inWindow = rows.filter((row) => {
    const invokedAt = new Date(row.invoked_at)
    return invokedAt >= cutoff && invokedAt <= now
  })
  const unpricedInvocationCount = inWindow.filter(
    (row) => resolvePricedTerminal(row.session_id, costsBySession) === null
  ).length
  const skillCounts = new Map<string, number>()
  const triggerCounts = new Map<TriggerTypeCount['trigger_type'], number>()
  const skillSessions = new Map<string, Set<string>>()

  for (const row of inWindow) {
    skillCounts.set(row.skill_name, (skillCounts.get(row.skill_name) ?? 0) + 1)
    triggerCounts.set(row.trigger_type, (triggerCounts.get(row.trigger_type) ?? 0) + 1)
    const sessions = skillSessions.get(row.skill_name) ?? new Set<string>()
    sessions.add(row.session_id)
    skillSessions.set(row.skill_name, sessions)
  }

  const bySkill = [...skillCounts.entries()]
    .map(([skillName, count]) => {
      const targets = new Map<number, SkillTargetRow>()
      let hasUnresolvedInvocation = false
      for (const row of inWindow) {
        if (row.skill_name !== skillName) continue
        const target = resolveSkillTarget(skillName, row.cwd, skillTargets, row.skill_path)
        if (target === null) hasUnresolvedInvocation = true
        else targets.set(target.id, target)
      }
      const uniqueTarget =
        !hasUnresolvedInvocation && targets.size === 1 ? [...targets.values()][0] : null
      return {
        skillName,
        count,
        sourceType: uniqueTarget?.source_type ?? null,
        skillId: uniqueTarget?.id ?? null,
        resolution:
          uniqueTarget !== null
            ? ('installed' as const)
            : skillTargets.byName.has(skillName)
              ? ('ambiguous' as const)
              : ('missing' as const)
      }
    })
    .sort((a, b) => b.count - a.count || a.skillName.localeCompare(b.skillName))
  const triggerOrder: TriggerTypeCount['trigger_type'][] = [
    'user_invoked',
    'autonomous',
    'subagent'
  ]
  const byTriggerType = triggerOrder.flatMap((trigger_type) => {
    const count = triggerCounts.get(trigger_type)
    return count === undefined ? [] : [{ trigger_type, count }]
  })
  const associations = [...skillSessions.entries()]
    .map(([skillName, sessions]) => {
      const pricedTerminals = new Map<string, SkillStatsCostRow>()
      let associatedCostUsd = 0
      let associatedOutputTokens = 0
      for (const sessionId of sessions) {
        const cost = resolvePricedTerminal(sessionId, costsBySession)
        if (cost === null) continue
        pricedTerminals.set(cost.session_id, cost)
      }
      for (const cost of pricedTerminals.values()) {
        associatedCostUsd += cost.total_cost_usd
        associatedOutputTokens += cost.output_tokens
      }
      const skill = bySkill.find((entry) => entry.skillName === skillName)
      return {
        skillName,
        skillId: skill?.skillId ?? null,
        sourceType: skill?.sourceType ?? null,
        sessionCount: sessions.size,
        trackedSessionCount: pricedTerminals.size,
        associatedCostUsd,
        associatedOutputTokens
      }
    })
    .sort(
      (a, b) =>
        b.associatedCostUsd - a.associatedCostUsd ||
        b.sessionCount - a.sessionCount ||
        a.skillName.localeCompare(b.skillName)
    )

  return {
    window,
    startAt: cutoff.toISOString(),
    endAt: new Date(now.getTime() + 1).toISOString(),
    invocationCount: inWindow.length,
    unpricedInvocationCount,
    skillCount: new Set(inWindow.map((row) => row.skill_name)).size,
    sessionCount: new Set(inWindow.map((row) => row.session_id)).size,
    bySkill,
    byTriggerType,
    trend: buildSkillTrend(inWindow, now, window, days),
    associations,
    attribution
  }
}

function getSkillCostAttribution(
  db: Database.Database,
  skillTargets: SkillTargets,
  lineageCwdsByTerminal: Map<string, Set<string>>,
  cutoff: string,
  asOf: string,
  hasUndatedCost: boolean
): SkillCostAttribution {
  const sessionRows = db
    .prepare(
      `SELECT skill_name, session_id, SUM(est_cost_usd) AS estimated_cost_usd
       FROM timed_skill_cost
       WHERE allocated_at >= ? AND allocated_at <= ?
       GROUP BY skill_name, session_id`
    )
    .all(cutoff, asOf) as Array<{
    skill_name: string | null
    session_id: string
    estimated_cost_usd: number
  }>
  const bySkill = new Map<
    string | null,
    { skill_name: string | null; sessionIds: Set<string>; estimated_cost_usd: number }
  >()
  for (const row of sessionRows) {
    const grouped = bySkill.get(row.skill_name) ?? {
      skill_name: row.skill_name,
      sessionIds: new Set<string>(),
      estimated_cost_usd: 0
    }
    grouped.sessionIds.add(row.session_id)
    grouped.estimated_cost_usd += row.estimated_cost_usd
    bySkill.set(row.skill_name, grouped)
  }
  const rawRows = [...bySkill.values()]
  const totalCostUsd = rawRows.reduce((sum, row) => sum + row.estimated_cost_usd, 0)
  const targetCents = Math.round(totalCostUsd * 100)
  const rounded = rawRows.map((row) => {
    const exactCents = row.estimated_cost_usd * 100
    return { row, cents: Math.floor(exactCents), remainder: exactCents - Math.floor(exactCents) }
  })
  let centsToAssign = targetCents - rounded.reduce((sum, item) => sum + item.cents, 0)
  rounded.sort(
    (a, b) =>
      b.remainder - a.remainder ||
      (a.row.skill_name ?? '\uffff').localeCompare(b.row.skill_name ?? '\uffff')
  )
  for (let index = 0; centsToAssign > 0 && rounded.length > 0; index += 1) {
    rounded[index % rounded.length].cents += 1
    centsToAssign -= 1
  }

  const rows = rounded
    .map(({ row, cents }) => {
      const named = row.skill_name === null ? [] : (skillTargets.byName.get(row.skill_name) ?? [])
      const matching = preferredSkillTargets(named).filter((candidate) =>
        costTargetMatchesLineage(candidate, row.sessionIds, lineageCwdsByTerminal, skillTargets)
      )
      const recordedOwners =
        row.skill_name === null ? undefined : skillTargets.ownersByCalledName.get(row.skill_name)
      const skill =
        matching.length === 1
          ? matching[0]
          : named.length === 0 && recordedOwners?.size === 1
            ? [...recordedOwners.values()][0]
            : null
      return {
        skillName: row.skill_name,
        skillId: skill?.id ?? null,
        sourceType: skill?.source_type ?? null,
        resolution:
          row.skill_name === null
            ? ('general' as const)
            : skill !== null
              ? ('installed' as const)
              : named.length > 0
                ? ('ambiguous' as const)
                : ('missing' as const),
        trackedSessionCount: row.sessionIds.size,
        estimatedCostCents: cents,
        share: targetCents > 0 ? cents / targetCents : 0
      }
    })
    .sort((a, b) => {
      if (a.skillName === null) return 1
      if (b.skillName === null) return -1
      return b.estimatedCostCents - a.estimatedCostCents || a.skillName.localeCompare(b.skillName)
    })

  const summary = db
    .prepare(
      `SELECT COUNT(DISTINCT ssc.session_id) AS tracked_session_count,
              COALESCE(MAX(lc.has_unknown_model_cost), 0) AS has_unknown_model_cost
       FROM timed_skill_cost ssc
       JOIN lineage_cost lc ON lc.head_session_id = ssc.session_id
       WHERE ssc.allocated_at >= ? AND ssc.allocated_at <= ?`
    )
    .get(cutoff, asOf) as { tracked_session_count: number; has_unknown_model_cost: number }

  return {
    totalEstimatedCostCents: targetCents,
    trackedSessionCount: summary.tracked_session_count,
    hasUnknownModelCost: summary.has_unknown_model_cost === 1,
    hasUndatedCost,
    rows
  }
}

export function getSkillStats(
  db: Database.Database,
  identity: ProjectIdentity,
  now: Date = new Date()
): SkillStats {
  withProjectIdentity(db, identity)
  const rows = db
    .prepare(
      `SELECT si.session_id, si.skill_name, si.invoked_at, si.trigger_type, si.cwd, si.skill_path
       FROM ${knownSkillInvocationsSql(db)} si
       WHERE si.invoked_at >= ?`
    )
    .all(new Date(now.getTime() - 30 * DAY_MS).toISOString()) as SkillStatsInvocationRow[]
  const heads = new Map(
    (
      db
        .prepare(
          `SELECT lc.head_session_id AS session_id, sm.cwd, lc.total_cost_usd,
             COALESCE((SELECT SUM(output_tokens) FROM lineage_model_cost lmc
                       WHERE lmc.head_session_id = lc.head_session_id), 0) AS output_tokens
           FROM lineage_cost lc JOIN sessions_meta sm ON sm.session_id = lc.head_session_id`
        )
        .all() as SkillStatsCostRow[]
    ).map((row) => [row.session_id, row])
  )
  const costsBySession = new Map<string, SkillStatsCostRow>()
  const lineageCwdsByTerminal = new Map<string, Set<string>>()
  for (const member of db
    .prepare(
      `SELECT cl.session_id, cl.head_session_id, sm.cwd
       FROM cost_lineage cl JOIN sessions_meta sm ON sm.session_id = cl.session_id`
    )
    .all() as Array<{ session_id: string; head_session_id: string; cwd: string }>) {
    const head = heads.get(member.head_session_id)
    if (head === undefined) continue
    costsBySession.set(member.session_id, head)
    const cwds = lineageCwdsByTerminal.get(head.session_id) ?? new Set<string>()
    cwds.add(member.cwd)
    lineageCwdsByTerminal.set(head.session_id, cwds)
  }
  const skillTargets = withCalledNameOwners(loadSkillTargets(db), rows)
  const costCoverage = db
    .prepare(
      `SELECT
       (SELECT COALESCE(SUM(est_cost_usd), 0) FROM session_skill_cost) AS session_total,
       (SELECT COALESCE(SUM(est_cost_usd), 0) FROM timed_skill_cost) AS timed_total`
    )
    .get() as { session_total: number; timed_total: number }
  const hasUndatedCost = costCoverage.session_total - costCoverage.timed_total > 0.000001

  return {
    last24h: reduceSkillStatsWindow(
      rows,
      costsBySession,
      skillTargets,
      now,
      '24h',
      1,
      getSkillCostAttribution(
        db,
        skillTargets,
        lineageCwdsByTerminal,
        new Date(now.getTime() - DAY_MS).toISOString(),
        now.toISOString(),
        hasUndatedCost
      )
    ),
    last7d: reduceSkillStatsWindow(
      rows,
      costsBySession,
      skillTargets,
      now,
      '7d',
      7,
      getSkillCostAttribution(
        db,
        skillTargets,
        lineageCwdsByTerminal,
        new Date(now.getTime() - 7 * DAY_MS).toISOString(),
        now.toISOString(),
        hasUndatedCost
      )
    ),
    last30d: reduceSkillStatsWindow(
      rows,
      costsBySession,
      skillTargets,
      now,
      '30d',
      30,
      getSkillCostAttribution(
        db,
        skillTargets,
        lineageCwdsByTerminal,
        new Date(now.getTime() - 30 * DAY_MS).toISOString(),
        now.toISOString(),
        hasUndatedCost
      )
    ),
    pricedSessionsWithoutSkill: countPricedSessionsWithoutSkill(db, heads.size, costsBySession)
  }
}

// Priced lineage heads that no skill invocation — over ALL history, not the 30-day slice —
// resolves to. Reuses resolvePricedTerminal so it stays consistent with the association math: an
// invocation in any lineage member credits its head, so that head is not skill-less.
function countPricedSessionsWithoutSkill(
  db: Database.Database,
  pricedTerminalCount: number,
  costsBySession: Map<string, SkillStatsCostRow>
): number {
  const reachedTerminals = new Set<string>()
  const sessionIds = db.prepare(`SELECT DISTINCT session_id FROM skill_invocations`).all() as {
    session_id: string
  }[]
  for (const { session_id } of sessionIds) {
    const cost = resolvePricedTerminal(session_id, costsBySession)
    if (cost !== null) reachedTerminals.add(cost.session_id)
  }
  return pricedTerminalCount - reachedTerminals.size
}

export function getPluginDetail(
  db: Database.Database,
  identity: ProjectIdentity,
  name: string,
  marketplace: string
): PluginDetailResult | null {
  const plugin = listPlugins(db).find((p) => p.name === name && p.marketplace === marketplace)
  if (!plugin) return null
  withProjectIdentity(db, identity)

  const skills = db
    .prepare(`SELECT * FROM (${skillsWithUsageSelect(db)}) WHERE plugin_name = ?`)
    .all(`${name}@${marketplace}`) as SkillRow[]

  const components = db
    .prepare(
      `SELECT install_path, kind, name, detail, source_path FROM plugin_components
       WHERE install_path IN (SELECT value FROM json_each(?))
       ORDER BY kind, name, install_path`
    )
    .all(
      JSON.stringify(plugin.installs.map((install) => install.install_path))
    ) as PluginComponent[]

  return {
    plugin,
    skills,
    components,
    totalInvocations: skills.reduce((sum, s) => sum + s.total_invocations, 0),
    errorCount: skills.reduce((sum, s) => sum + s.error_count, 0),
    warningCount: skills.reduce((sum, s) => sum + s.warning_count, 0)
  }
}
