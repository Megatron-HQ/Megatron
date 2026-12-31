import Database from 'better-sqlite3'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join, relative, sep } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ScanTaskResult } from '../../shared/ipc'
import { applySchema } from '../db/schema'
import { openUsageArchive } from '../db/usage-archive'
import { grantPath, resetGrantedPaths } from '../permissions'
import { PAYLOAD_TEXT, PROMPT_TEXT, type Tokens } from './fixtures/transcripts/build'
import { agentCases } from './fixtures/transcripts/agent-cases'
import { callCases } from './fixtures/transcripts/call-cases'
import {
  modifiedAt,
  scannedAt,
  UNREADABLE,
  type CorpusCase,
  type CorpusStep,
  type ExpectedState
} from './fixtures/transcripts/case'
import { costCases } from './fixtures/transcripts/cost-cases'
import { resilienceCases } from './fixtures/transcripts/resilience-cases'
import { scanTranscripts } from './transcript-scanner'
import { archiveUsageHistory } from './usage-history'

let root: string
let projects: string
let index: Database.Database
let archive: Database.Database

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'megatron-corpus-'))
  projects = join(root, 'projects')
  mkdirSync(projects)
  grantPath(root)
  index = new Database(':memory:')
  applySchema(index)
  archive = openUsageArchive(join(root, 'usage-history.db'))
})

afterEach(() => {
  resetGrantedPaths()
  index.close()
  archive.close()
  rmSync(root, { recursive: true, force: true })
})

function writeFiles(files: CorpusStep['files'], step: number): void {
  for (const [name, content] of Object.entries(files)) {
    const path = join(projects, name)
    rmSync(path, { recursive: true, force: true })
    if (content === null) continue
    mkdirSync(content === UNREADABLE ? path : dirname(path), { recursive: true })
    if (content !== UNREADABLE)
      writeFileSync(
        path,
        content.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n')
      )
    utimesSync(path, modifiedAt(step), modifiedAt(step))
  }
}

function scan(corpusCase: CorpusCase, step: number): ScanTaskResult {
  const result = scanTranscripts(index, projects, corpusCase.limits)
  archiveUsageHistory(
    index,
    archive,
    { prompts: false, transcripts: true, transcriptsComplete: result.status === 'complete' },
    scannedAt(step)
  )
  return result
}

function readScan(result: ScanTaskResult): ExpectedState['scan'] {
  if (result.status === 'complete') return 'complete'
  return (result.issues ?? [])
    .map(
      ({ code, path }) =>
        `${code} ${relative(projects, path ?? '')
          .split(sep)
          .join('/')}`
    )
    .sort()
}

type TokenRow = { model: string; input: number; output: number; read: number; creation: number }

function byModel(rows: TokenRow[]): Record<string, Tokens> {
  return Object.fromEntries(
    rows.map((row) => [row.model, [row.input, row.output, row.read, row.creation] as const])
  )
}

function strings(database: Database.Database, sql: string): string[] {
  return (database.prepare(sql).pluck().all() as string[]).sort()
}

function count(database: Database.Database, table: string): number {
  return database.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get() as number
}

function readState(result: ScanTaskResult): ExpectedState {
  const heads = index
    .prepare('SELECT head_session_id, total_cost_usd, is_estimate FROM lineage_cost ORDER BY 1')
    .all() as Array<{ head_session_id: string; total_cost_usd: number; is_estimate: number }>
  const headTokens = index.prepare(
    `SELECT model, input_tokens AS input, output_tokens AS output, cache_read_tokens AS read,
       cache_creation_tokens AS creation FROM lineage_model_cost WHERE head_session_id = ?`
  )
  return {
    scan: readScan(result),
    sessions: strings(index, 'SELECT session_id FROM sessions_meta'),
    skills: strings(
      index,
      `SELECT skill_name || ' ' || trigger_type || ' ' || COALESCE(agent_id, 'main')
       FROM skill_invocations`
    ),
    mcp: strings(
      index,
      `SELECT qualified_name || ' ' || CASE WHEN is_error IS NULL THEN 'no result'
         WHEN is_denied = 1 THEN 'denied' WHEN is_error = 1 THEN 'error' ELSE 'ok' END
         || ' ' || COALESCE(agent_id, 'main') FROM mcp_tool_calls`
    ),
    agents: strings(
      index,
      `SELECT agent_name || ' ' || CASE is_built_in WHEN 1 THEN 'built-in' WHEN 0 THEN 'custom'
         ELSE 'unknown' END || ' ' || agent_id FROM subagent_runs`
    ),
    turnsByEffort: Object.fromEntries(
      (
        index
          .prepare(
            `SELECT COALESCE(effort, 'not recorded'), COUNT(*), SUM(output_tokens) FROM turn_usage GROUP BY 1`
          )
          .raw()
          .all() as Array<[string, number, number]>
      ).map(([effort, turns, output]) => [effort, [turns, output]])
    ),
    costs: heads.map((head) => ({
      head: head.head_session_id,
      usd: head.total_cost_usd,
      tokens: byModel(headTokens.all(head.head_session_id) as TokenRow[]),
      ...(head.is_estimate === 1 ? { estimate: true as const } : {})
    })),
    archive: {
      skills: count(archive, 'history_skill_invocations'),
      mcp: count(archive, 'history_mcp_calls'),
      agents: count(archive, 'history_subagent_runs'),
      tokens: byModel(
        archive
          .prepare(
            `SELECT model, SUM(input_tokens) AS input, SUM(output_tokens) AS output,
               SUM(cache_read_tokens) AS read, SUM(cache_creation_tokens) AS creation
             FROM (SELECT model, input_tokens, output_tokens, cache_read_tokens,
                     cache_creation_tokens FROM history_token_shares
                   UNION ALL
                   SELECT model, input_tokens, output_tokens, cache_read_tokens,
                     cache_creation_tokens FROM history_undated_tokens)
             GROUP BY model`
          )
          .all() as TokenRow[]
      ),
      usd: archive
        .prepare('SELECT COALESCE(SUM(total_cost_usd), 0) FROM history_lineage_costs')
        .pluck()
        .get() as number,
      coverage: archive
        .prepare('SELECT start_at, end_at FROM history_transcript_coverage ORDER BY start_at')
        .raw()
        .all() as Array<[string, string]>
    }
  }
}

function contents(database: Database.Database): string {
  const tables = database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .pluck()
    .all() as string[]
  return JSON.stringify(tables.map((name) => database.prepare(`SELECT * FROM "${name}"`).all()))
}

// Splitting a session's cost between skills must hand out exactly what was recorded.
// A lineage whose replies are all filed under a fork has nothing to place its cost by, so the
// archive holds no shares for it (docs/usage-analytics.md, Time placement).
function expectSkillCostsToAddUp(): void {
  type Split = { recorded: number; allocated: number }
  const splits = [
    ...index
      .prepare(
        `SELECT lc.total_cost_usd AS recorded, COALESCE(SUM(ssc.est_cost_usd), 0) AS allocated
         FROM lineage_cost lc
         LEFT JOIN session_skill_cost ssc ON ssc.session_id = lc.head_session_id
         GROUP BY lc.head_session_id`
      )
      .all(),
    ...archive
      .prepare(
        `SELECT lc.total_cost_usd AS recorded, COALESCE(SUM(cs.cost_usd), 0) AS allocated
         FROM history_lineage_costs lc
         LEFT JOIN history_cost_shares cs ON cs.session_id = lc.session_id
         WHERE EXISTS (
           SELECT 1 FROM history_turns t JOIN history_sessions s ON s.session_id = t.session_id
           WHERE COALESCE(s.continued_in_session_id, s.session_id) = lc.session_id)
         GROUP BY lc.session_id`
      )
      .all()
  ] as Split[]
  for (const { recorded, allocated } of splits) expect(allocated).toBeCloseTo(recorded, 9)
}

describe('transcript compatibility corpus', () => {
  it.each([...agentCases, ...callCases, ...costCases, ...resilienceCases])(
    '$name',
    (corpusCase) => {
      corpusCase.steps.forEach((step, number) => {
        const { expected } = step
        writeFiles(step.files, number)
        expect(readState(scan(corpusCase, number))).toEqual(expected)
        expectSkillCostsToAddUp()
        expect(contents(archive)).not.toContain(PROMPT_TEXT)
        expect(contents(archive)).not.toContain(PAYLOAD_TEXT)
        expect(contents(index)).not.toContain(PAYLOAD_TEXT)

        // The same files again, first from the cache and then as after a parser update.
        expect(readState(scan(corpusCase, number))).toEqual(expected)
        index.prepare('UPDATE sessions_meta SET transcript_parser_version = 0').run()
        expect(readState(scan(corpusCase, number))).toEqual(expected)
      })
    }
  )
})
