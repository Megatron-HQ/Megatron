import type Database from 'better-sqlite3'
import { assertConfigRootAvailable } from '../config-root'
import { basename, dirname, join } from 'path'
import {
  claudeConfig,
  allowedStatSync,
  isPathAllowed,
  readAllowedDirectory,
  visitAllowedUtf8LinesSync
} from '../permissions'
import type { ScanIssue, ScanTaskResult, TriggerType } from '../../shared/ipc'
import {
  extractCostState,
  InvalidCostStateError,
  normalizeTranscriptTimestamp,
  extractTurnUsage,
  toModelCostRows,
  type SessionCost,
  type TurnUsageRow
} from './cost-parser'
import { rebuildCostLineages } from './cost-lineage'
import { rebuildSessionSkillCosts } from './skill-cost-allocation'
import { bareSkillName, calledSkillNames } from './skill-names'

export interface TranscriptSession {
  session_id: string
  cwd: string
  git_branch: string | null
  started_at: string
  message_count: number
  continued_in_session_id: string | null
  title: string | null
}

export interface TranscriptInvocation {
  source_uuid: string
  session_id: string
  skill_name: string
  args_text: string | null
  invoked_at: string
  trigger_type: TriggerType
  agent_id: string | null
  preceding_user_text: string | null
  // The folder Claude Code ran the skill from, from its "Base directory for this skill" record;
  // null when the transcript names none (an attribution, or an older Claude Code).
  skill_path: string | null
}

export interface McpToolCall {
  tool_use_id: string
  session_id: string
  cwd: string | null
  qualified_name: string
  invoked_at: string
  agent_id: string | null
  is_error: 0 | 1 | null
  // The user's permission rules or auto mode refused the call: an error that isn't the server's.
  is_denied: 0 | 1 | null
  result_chars: number | null
  result_images: number | null
}

interface InvocationCandidate {
  invocation: TranscriptInvocation
  source: 'structured' | 'attribution'
  turn: number
  order: number
}

const PRECEDING_TEXT_MAX_CHARS = 2000
const TITLE_MAX_CHARS = 200
// Bumps on any parser-semantic change across the whole walk, cost-state included (no separate
// cost_parser_version — see docs/transcript-ingest.md). A bump forces one safe reindex of all
// already-indexed sessions. 3→4: cost-state; 4→5: turn usage; 5→6: replay dedup;
// 6→7: independent lineage plus numeric resident-context samples;
// 7→8: reject incomplete reads and reconcile replayed turns after owner changes;
// 8→9: normalize timestamps, reject invalid counters, keep sidechain users out of main-chain
// attribution; 9→10: filename session identity, cost-state startTime, per-session turn
// membership (fork lineage), session titles; 10→11: MCP tool calls;
// 11→12: the folder each skill use ran from (#82); 12→13: attribution repeats a real call (#83);
// 13→14: the `max` effort level.
const TRANSCRIPT_PARSER_VERSION = 14

function truncatePrecedingText(text: string | null): string | null {
  return text === null ? null : text.slice(0, PRECEDING_TEXT_MAX_CHARS)
}

// Why a transcript could not be read. A file read in full that simply holds nothing to index (a
// title-only stub, a session with no cwd) is not a failure: rescanning can never change it.
export type TranscriptReadFailure = Extract<
  ScanIssue['code'],
  'source_unavailable' | 'scan_limit' | 'source_invalid'
>

export interface TranscriptParse {
  session: TranscriptSession | null
  // Set only when the file could not be read or trusted; then `session` is null too.
  failure: TranscriptReadFailure | null
  invocations: TranscriptInvocation[]
  turns: TurnUsageRow[]
  mcpCalls: McpToolCall[]
  // The last cost-state line's parsed shape, or null when the transcript has none (pre-v2.1.241
  // history). Main transcripts only — subagent cost is already inside the parent's total.
  cost: SessionCost | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const MCP_TOOL_PREFIX = 'mcp__'
const MCP_NAME_SEPARATOR = '__'

// `mcp__<server prefix>__<tool>` with both parts present. Where the prefix ends is left to the MCP
// queries: a sanitized prefix can itself hold `__` (docs/mcp-servers.md, Tool-call attribution).
function isMcpToolName(name: unknown): name is string {
  if (typeof name !== 'string' || !name.startsWith(MCP_TOOL_PREFIX)) return false
  const qualified = name.slice(MCP_TOOL_PREFIX.length)
  const separator = qualified.indexOf(MCP_NAME_SEPARATOR)
  return separator > 0 && qualified.length > separator + MCP_NAME_SEPARATOR.length
}

// A result is reduced to its size the moment its line is read, so no output is ever retained.
function compactToolResult(block: Record<string, unknown>): Record<string, unknown> {
  const parts = typeof block.content === 'string' ? [block.content] : block.content
  let resultChars = 0
  let resultImages = 0
  if (Array.isArray(parts))
    for (const part of parts) {
      if (typeof part === 'string') resultChars += part.length
      else if (isRecord(part) && part.type === 'text' && typeof part.text === 'string')
        resultChars += part.text.length
      else if (isRecord(part) && part.type === 'image') resultImages += 1
    }
  return {
    type: 'tool_result',
    tool_use_id: block.tool_use_id,
    is_error: block.is_error === true,
    result_chars: resultChars,
    result_images: resultImages
  }
}

function compactRecord(record: Record<string, unknown>): Record<string, unknown> {
  if (record.type !== 'user' && record.type !== 'assistant') return record
  const message = record.message
  if (!isRecord(message) || !Array.isArray(message.content)) return record

  const content = message.content.flatMap((block): Record<string, unknown>[] => {
    if (!isRecord(block)) return []
    if (block.type === 'tool_result') return [compactToolResult(block)]
    if (block.type === 'tool_use' && block.name === 'Skill') return [block]
    // An MCP call's input can hold SQL, mail, or file contents: only its id and name are kept.
    if (block.type === 'tool_use' && isMcpToolName(block.name))
      return [{ type: 'tool_use', id: block.id, name: block.name }]
    if (block.type === 'text' && typeof block.text === 'string') {
      // A skill's whole body follows its base-directory line: only that line is kept.
      const skillPath = skillPathIn(block.text)
      if (skillPath !== null)
        return [{ type: 'text', text: `${BASE_DIRECTORY_MARKER} ${skillPath}` }]
      return [
        block.text.includes(BASE_DIRECTORY_MARKER)
          ? { type: 'text', text: BASE_DIRECTORY_MARKER }
          : block
      ]
    }
    return []
  })

  return { ...record, message: { ...message, content } }
}

export interface TranscriptLimits {
  maxRecords: number
  maxRetainedBytes: number
}

export const DEFAULT_TRANSCRIPT_LIMITS: TranscriptLimits = {
  maxRecords: 200_000,
  maxRetainedBytes: 128 * 1024 * 1024
}

class TranscriptLimitError extends Error {}

function parseLines(
  filePath: string,
  limits = DEFAULT_TRANSCRIPT_LIMITS
): Record<string, unknown>[] | TranscriptReadFailure {
  const records: Record<string, unknown>[] = []
  let retainedBytes = 0
  try {
    const status = visitAllowedUtf8LinesSync(filePath, (line) => {
      if (line.trim() === '') return
      try {
        const parsed: unknown = JSON.parse(line)
        if (isRecord(parsed)) {
          const compact = compactRecord(parsed)
          retainedBytes += Buffer.byteLength(JSON.stringify(compact))
          if (records.length >= limits.maxRecords || retainedBytes > limits.maxRetainedBytes)
            throw new TranscriptLimitError('Transcript work limit reached')
          records.push(compact)
        }
      } catch (error) {
        if (error instanceof TranscriptLimitError) throw error
        if (!(error instanceof SyntaxError)) throw error
        return
      }
    })
    return status === 'ok' ? records : 'source_unavailable'
  } catch (error) {
    if (error instanceof TranscriptLimitError) return 'scan_limit'
    throw error
  }
}

function extractSession(
  records: Record<string, unknown>[],
  fileSessionId: string
): TranscriptSession | null {
  const metaRecord = records.find((record) => typeof record.cwd === 'string')
  if (metaRecord === undefined) return null
  if (typeof metaRecord.sessionId !== 'string') return null

  const startedAt = normalizeTranscriptTimestamp(metaRecord.timestamp)
  if (startedAt === null) return null

  const gitBranch =
    typeof metaRecord.gitBranch === 'string' && metaRecord.gitBranch !== ''
      ? metaRecord.gitBranch
      : null

  const messageCount = records.filter(
    (record) => record.type === 'user' || record.type === 'assistant'
  ).length
  const continuedInSessionId = records.reduce<string | null>((latest, record) => {
    if (
      record.type !== 'continued-in' ||
      typeof record.continuedInSessionId !== 'string' ||
      record.continuedInSessionId === ''
    ) {
      return latest
    }
    return record.continuedInSessionId
  }, null)

  return {
    session_id: fileSessionId || metaRecord.sessionId,
    title:
      lastTitle(records, 'custom-title', 'customTitle') ??
      lastTitle(records, 'ai-title', 'aiTitle'),
    cwd: metaRecord.cwd as string,
    git_branch: gitBranch,
    started_at: startedAt,
    message_count: messageCount,
    continued_in_session_id: continuedInSessionId
  }
}

// A rename the user typed outranks Claude's own generated title, whichever came later.
function lastTitle(records: Record<string, unknown>[], type: string, field: string): string | null {
  let title: string | null = null
  for (const record of records) {
    const value = record.type === type ? record[field] : undefined
    if (typeof value === 'string' && value.trim() !== '') {
      title = value.trim().slice(0, TITLE_MAX_CHARS)
    }
  }
  return title
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function classifyTrigger(precedingMessage: string | null, skillName: string): TriggerType {
  if (precedingMessage === null) return 'autonomous'

  const mentionPattern = new RegExp(`/${escapeRegExp(skillName)}\\b`)
  return mentionPattern.test(precedingMessage) ? 'user_invoked' : 'autonomous'
}

const COMMAND_NAME_PATTERN = /<command-name>\/([^<\s]+)<\/command-name>/
const COMMAND_ARGS_PATTERN = /<command-args>([^<]*)<\/command-args>/
const BASE_DIRECTORY_MARKER = 'Base directory for this skill:'
const BASE_DIRECTORY_PATTERN = /Base directory for this skill:[ \t]*([^\r\n]+)/

function skillPathIn(text: string): string | null {
  const path = BASE_DIRECTORY_PATTERN.exec(text)?.[1].trim()
  return path ? path : null
}

// The folder a base-directory record names, from a string body or its text blocks.
function recordedSkillPath(record: Record<string, unknown> | undefined): string | null {
  const message = record?.message
  if (!isRecord(message)) return null
  const content = message.content
  if (typeof content === 'string') return skillPathIn(content)
  if (!Array.isArray(content)) return null
  for (const block of content) {
    if (!isRecord(block) || typeof block.text !== 'string') continue
    const path = skillPathIn(block.text)
    if (path !== null) return path
  }
  return null
}

// A Skill call's base-directory record names the call it answers in `sourceToolUseID`.
function skillPathsByToolUseId(records: Record<string, unknown>[]): Map<string, string> {
  const paths = new Map<string, string>()
  for (const record of records) {
    if (typeof record.sourceToolUseID !== 'string') continue
    const path = recordedSkillPath(record)
    if (path !== null) paths.set(record.sourceToolUseID, path)
  }
  return paths
}

// A real chat turn's content is either a plain string, or an array of blocks the human actually
// authored (text, image). Two other record shapes are also role:user and array-shaped, but
// aren't a chat turn to attribute to the human, so both mean "skip", matching the pre-existing
// behavior: a tool_result turn (the harness feeding a tool's output back to the assistant), and
// a slash command's own base-directory marker child (see hasBaseDirectoryMarker below — same
// constant, so a turn is never treated as "trigger text" by one check and "marker" by the
// other). An image-only array (no text block) has nothing to extract either.
function extractUserTurnText(content: unknown): string | null {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return null
  if (content.some((block) => isRecord(block) && block.type === 'tool_result')) return null
  const text = content
    .filter((block) => isRecord(block) && block.type === 'text' && typeof block.text === 'string')
    .map((block) => (block as Record<string, unknown>).text as string)
    .join('')
  return text === '' || text.includes(BASE_DIRECTORY_MARKER) ? null : text
}

// A slash-command line only proves a real skill ran (vs. a built-in like /clear or /model) if its
// own DIRECT child record carries this marker — confirmed against real transcript data: every
// genuine skill invocation has one, no built-in ever does, and a 3-record lookahead instead of the
// parentUuid link misclassifies /clear when an unrelated record sits between it and the next
// command.
function hasBaseDirectoryMarker(record: Record<string, unknown> | undefined): boolean {
  if (record === undefined) return false
  const message = record.message
  if (!isRecord(message)) return false
  const content = message.content
  if (typeof content === 'string') return content.includes(BASE_DIRECTORY_MARKER)
  if (!Array.isArray(content)) return false
  return content.some(
    (block) =>
      isRecord(block) &&
      typeof block.text === 'string' &&
      block.text.includes(BASE_DIRECTORY_MARKER)
  )
}

function buildChildrenByParentUuid(
  records: Record<string, unknown>[]
): Map<string, Record<string, unknown>[]> {
  const childrenByParentUuid = new Map<string, Record<string, unknown>[]>()
  for (const record of records) {
    const parentUuid = record.parentUuid
    if (typeof parentUuid !== 'string') continue
    const children = childrenByParentUuid.get(parentUuid) ?? []
    children.push(record)
    childrenByParentUuid.set(parentUuid, children)
  }
  return childrenByParentUuid
}

// `inheritedSkills`: bare names of the skills a subagent's parent session ran, whose attribution
// the subagent inherits rather than invokes.
function extractInvocations(
  records: Record<string, unknown>[],
  agentId: string | null = null,
  inheritedSkills: ReadonlySet<string> = new Set()
): TranscriptInvocation[] {
  const candidates: InvocationCandidate[] = []
  const attributedSkillKeys = new Set<string>()
  let precedingMessage: string | null = null
  let userTurn = 0
  let order = 0
  const childrenByParentUuid = buildChildrenByParentUuid(
    records.filter((record) => agentId !== null || record.isSidechain !== true)
  )
  const skillPaths = skillPathsByToolUseId(records)

  const addCandidate = (
    invocation: TranscriptInvocation,
    source: InvocationCandidate['source']
  ): void => {
    if (source === 'attribution')
      attributedSkillKeys.add(`${userTurn}\u0000${invocation.skill_name}`)
    candidates.push({ invocation, source, turn: userTurn, order: order++ })
  }

  for (const record of records) {
    // Records from a dedicated subagent file (agentId !== null) are all real conversation turns
    // in their own right — there's no inline main-chain content in that file to avoid double
    // counting, unlike a main transcript's interleaved sidechain records.
    if (agentId === null && record.isSidechain !== false) continue

    if (record.type === 'user') {
      const message = record.message
      const userText = isRecord(message) ? extractUserTurnText(message.content) : null
      if (userText !== null) {
        const content = userText
        precedingMessage = content
        userTurn += 1

        const commandMatch = COMMAND_NAME_PATTERN.exec(content)
        const sourceUuid = record.uuid
        const sessionId = record.sessionId
        const invokedAt = normalizeTranscriptTimestamp(record.timestamp)

        const markerChild =
          typeof sourceUuid === 'string'
            ? (childrenByParentUuid.get(sourceUuid) ?? []).find(hasBaseDirectoryMarker)
            : undefined
        if (
          commandMatch !== null &&
          typeof sourceUuid === 'string' &&
          typeof sessionId === 'string' &&
          typeof invokedAt === 'string' &&
          markerChild !== undefined
        ) {
          const argsMatch = COMMAND_ARGS_PATTERN.exec(content)
          const argsText = argsMatch !== null && argsMatch[1] !== '' ? argsMatch[1] : null
          const slashCommandText =
            argsText !== null ? `/${commandMatch[1]} ${argsText}` : `/${commandMatch[1]}`

          addCandidate(
            {
              source_uuid: sourceUuid,
              session_id: sessionId,
              skill_name: commandMatch[1],
              args_text: argsText,
              invoked_at: invokedAt,
              trigger_type: agentId !== null ? 'subagent' : 'user_invoked',
              agent_id: agentId,
              preceding_user_text: truncatePrecedingText(slashCommandText),
              skill_path: recordedSkillPath(markerChild)
            },
            'structured'
          )
        }
      }
      continue
    }

    const attributedSkill =
      typeof record.attributionSkill === 'string' ? record.attributionSkill.trim() : null
    if (
      attributedSkill !== null &&
      attributedSkill !== '' &&
      !attributedSkillKeys.has(`${userTurn}\u0000${attributedSkill}`)
    ) {
      const sourceUuid = record.uuid
      const sessionId = record.sessionId
      const invokedAt = normalizeTranscriptTimestamp(record.timestamp)
      if (
        typeof sourceUuid === 'string' &&
        typeof sessionId === 'string' &&
        typeof invokedAt === 'string'
      ) {
        addCandidate(
          {
            source_uuid: sourceUuid,
            session_id: sessionId,
            skill_name: attributedSkill,
            args_text: null,
            invoked_at: invokedAt,
            trigger_type:
              agentId !== null ? 'subagent' : classifyTrigger(precedingMessage, attributedSkill),
            agent_id: agentId,
            preceding_user_text: truncatePrecedingText(precedingMessage),
            skill_path: null
          },
          'attribution'
        )
      }
    }

    const message = record.message
    if (!isRecord(message)) continue
    const content = message.content
    if (!Array.isArray(content)) continue

    for (const block of content) {
      if (!isRecord(block)) continue
      if (block.type !== 'tool_use' || block.name !== 'Skill') continue

      const input = block.input
      if (!isRecord(input)) continue
      const skillName = input.skill
      if (typeof skillName !== 'string') continue

      const sourceUuid = record.uuid
      const sessionId = record.sessionId
      const invokedAt = normalizeTranscriptTimestamp(record.timestamp)
      if (
        typeof sourceUuid !== 'string' ||
        typeof sessionId !== 'string' ||
        typeof invokedAt !== 'string'
      ) {
        continue
      }

      addCandidate(
        {
          source_uuid: sourceUuid,
          session_id: sessionId,
          skill_name: skillName,
          args_text: typeof input.args === 'string' ? input.args : null,
          invoked_at: invokedAt,
          // A cascade of several invocations from one trigger message all get that same
          // message's classification, even several turns later — accepted heuristic
          // limitation, not a bug. See docs/transcript-ingest.md, Invocation trigger
          // classification.
          trigger_type:
            agentId !== null ? 'subagent' : classifyTrigger(precedingMessage, skillName),
          agent_id: agentId,
          preceding_user_text: truncatePrecedingText(precedingMessage),
          skill_path: typeof block.id === 'string' ? (skillPaths.get(block.id) ?? null) : null
        },
        'structured'
      )
    }
  }

  // An attribution repeats a real call of its skill: by its bare name, in any later turn, or from
  // the parent session. Only a skill with no real call anywhere counts by attribution alone (#83).
  const calledSkills = new Set([
    ...inheritedSkills,
    ...candidates
      .filter((candidate) => candidate.source === 'structured')
      .map((candidate) => bareSkillName(candidate.invocation.skill_name))
  ])
  return candidates
    .filter(
      (candidate) =>
        candidate.source !== 'attribution' ||
        !calledSkills.has(bareSkillName(candidate.invocation.skill_name))
    )
    .sort((a, b) => a.order - b.order)
    .map((candidate) => candidate.invocation)
}

// Same double-count rule as Skill invocations (docs/transcript-ingest.md): a main transcript's
// interleaved sidechain records duplicate its subagent files, which are read in full.
function extractMcpCalls(
  records: Record<string, unknown>[],
  agentId: string | null = null
): McpToolCall[] {
  const results = new Map<string, { block: Record<string, unknown>; denied: boolean }>()
  for (const record of records) {
    // Only the user record holds the real result: an `api-request-blob` (the recorded request)
    // repeats earlier results without the record's toolDenialKind.
    if (record.type !== 'user') continue
    const content = isRecord(record.message) ? record.message.content : null
    if (!Array.isArray(content)) continue
    for (const block of content)
      if (isRecord(block) && block.type === 'tool_result' && typeof block.tool_use_id === 'string')
        results.set(block.tool_use_id, { block, denied: record.toolDenialKind !== undefined })
  }

  const calls: McpToolCall[] = []
  for (const record of records) {
    if (agentId === null && record.isSidechain !== false) continue
    if (record.type !== 'assistant' || !isRecord(record.message)) continue
    const content = record.message.content
    const sessionId = record.sessionId
    const invokedAt = normalizeTranscriptTimestamp(record.timestamp)
    if (!Array.isArray(content) || typeof sessionId !== 'string' || typeof invokedAt !== 'string')
      continue
    for (const block of content) {
      if (!isRecord(block) || block.type !== 'tool_use' || !isMcpToolName(block.name)) continue
      if (typeof block.id !== 'string' || block.id === '') continue
      const paired = results.get(block.id)
      const result = paired?.block
      calls.push({
        tool_use_id: block.id,
        session_id: sessionId,
        cwd: typeof record.cwd === 'string' ? record.cwd : null,
        qualified_name: block.name.slice(MCP_TOOL_PREFIX.length),
        invoked_at: invokedAt,
        agent_id: agentId,
        is_error: result === undefined ? null : result.is_error === true ? 1 : 0,
        is_denied: paired === undefined ? null : paired.denied ? 1 : 0,
        result_chars: result === undefined ? null : (result.result_chars as number),
        result_images: result === undefined ? null : (result.result_images as number)
      })
    }
  }
  return calls
}

function unreadTranscript(failure: TranscriptReadFailure): TranscriptParse {
  return { session: null, failure, invocations: [], turns: [], mcpCalls: [], cost: null }
}

export function parseTranscript(
  filePath: string,
  limits = DEFAULT_TRANSCRIPT_LIMITS
): TranscriptParse {
  if (!isPathAllowed(filePath)) return unreadTranscript('source_unavailable')

  const records = parseLines(filePath, limits)
  if (typeof records === 'string') return unreadTranscript(records)
  let cost: SessionCost | null
  try {
    cost = extractCostState(records)
  } catch (error) {
    if (!(error instanceof InvalidCostStateError)) throw error
    return unreadTranscript('source_invalid')
  }
  const session = extractSession(records, basename(filePath, '.jsonl'))
  return {
    session,
    failure: null,
    ...keyedTo(
      session?.session_id ?? null,
      extractInvocations(records),
      extractTurnUsage(records),
      extractMcpCalls(records)
    ),
    cost
  }
}

// The filename, not a record's sessionId, is a transcript's identity: a Claude desktop fork copies
// its parent's records with the parent's sessionId, which would otherwise overwrite the parent's
// row and file the fork's turns under a session that may since have been pruned.
function keyedTo(
  sessionId: string | null,
  invocations: TranscriptInvocation[],
  turns: TurnUsageRow[],
  mcpCalls: McpToolCall[]
): SubagentParse {
  if (sessionId === null) return { invocations, turns, mcpCalls }
  return {
    invocations: invocations.map((row) => ({ ...row, session_id: sessionId })),
    turns: turns.map((row) => ({ ...row, session_id: sessionId })),
    mcpCalls: mcpCalls.map((row) => ({ ...row, session_id: sessionId }))
  }
}

interface SubagentParse {
  invocations: TranscriptInvocation[]
  turns: TurnUsageRow[]
  mcpCalls: McpToolCall[]
}

// `parentCalls` (bare name → called name) are the skills the parent session ran: the subagent
// inherits their attribution rather than invoking them.
function parseSubagent(
  filePath: string,
  limits = DEFAULT_TRANSCRIPT_LIMITS,
  parentCalls: ReadonlyMap<string, string> = new Map()
): SubagentParse | TranscriptReadFailure {
  if (!isPathAllowed(filePath)) return 'source_unavailable'
  const agentId = basename(filePath, '.jsonl')
  const records = parseLines(filePath, limits)
  if (typeof records === 'string') return records
  // <project>/<session>/subagents/<agent>.jsonl belongs to the <session>.jsonl beside it.
  return keyedTo(
    basename(dirname(dirname(filePath))),
    extractInvocations(records, agentId, new Set(parentCalls.keys())),
    extractTurnUsage(records, agentId, parentCalls),
    extractMcpCalls(records, agentId)
  )
}

// Deliberately never calls extractSession: every record in a subagent file carries the parent
// session's own sessionId and cwd, so upserting a "session" from this file would overwrite the
// parent's real sessions_meta row with the subagent's own started_at/message_count.
export function parseSubagentInvocations(filePath: string): TranscriptInvocation[] {
  const parsed = parseSubagent(filePath)
  return typeof parsed === 'string' ? [] : parsed.invocations
}

interface TranscriptSource {
  sessionId: string
  filePath: string
  subagent: boolean
}

// A globally keyed row (skill invocation, MCP call) deleted with its first owner's rescan is
// re-inserted from another session that also holds it: one parsed this Scan, else an unchanged one.
interface ReplayedRows<Row> {
  label: string
  keyOf: (row: Row) => string
  isIndexed: (key: string) => boolean
  insert: (row: Row) => void
  rowsOf: (parse: SubagentParse) => Row[]
  sessionsMissingRows: () => Set<string>
}

// An unchanged source was indexed before, so it must still read as a session: null otherwise.
function readReplaySource(source: TranscriptSource): SubagentParse | null {
  if (source.subagent) {
    const parsed = parseSubagent(source.filePath)
    return typeof parsed === 'string' ? null : parsed
  }
  const parsed = parseTranscript(source.filePath)
  return parsed.session === null ? null : parsed
}

// Sessions holding a call or turn that no row stands for. Reading every other transcript to look for
// one took longer than a first Scan each time Claude Code deleted an expired session (#101).
function sessionsMissingSkillInvocations(db: Database.Database): Set<string> {
  return new Set(
    db
      .prepare(
        `SELECT DISTINCT session_id FROM session_call held
         WHERE kind = 'skill'
           AND NOT EXISTS (SELECT 1 FROM skill_invocations WHERE source_uuid = held.call_key)`
      )
      .pluck()
      .all() as string[]
  )
}

function sessionsMissingMcpCalls(db: Database.Database): Set<string> {
  return new Set(
    db
      .prepare(
        `SELECT DISTINCT session_id FROM session_call held
         WHERE kind = 'mcp'
           AND NOT EXISTS (SELECT 1 FROM mcp_tool_calls WHERE tool_use_id = held.call_key)`
      )
      .pluck()
      .all() as string[]
  )
}

function sessionsMissingTurns(db: Database.Database): Set<string> {
  return new Set(
    db
      .prepare(
        `SELECT DISTINCT session_id FROM session_turn held
         WHERE NOT EXISTS
           (SELECT 1 FROM turn_usage WHERE logical_turn_key = held.logical_turn_key)`
      )
      .pluck()
      .all() as string[]
  )
}

function reconcileReplayedRows<Row>(
  previous: Row[],
  parsed: Row[],
  unchanged: TranscriptSource[],
  rows: ReplayedRows<Row>
): void {
  let missing = new Set(previous.map(rows.keyOf).filter((key) => !rows.isIndexed(key)))
  const restore = (candidates: Row[]): void => {
    for (const row of candidates) if (missing.has(rows.keyOf(row))) rows.insert(row)
    missing = new Set([...missing].filter((key) => !rows.isIndexed(key)))
  }
  restore(parsed)
  if (missing.size === 0) return
  const holders = rows.sessionsMissingRows()
  for (const source of unchanged) {
    if (missing.size === 0) break
    if (!holders.has(source.sessionId)) continue
    const replay = readReplaySource(source)
    if (replay === null) {
      throw new Error(`Unable to reconcile replayed ${rows.label} from ${source.filePath}`)
    }
    restore(rows.rowsOf(replay))
  }
}

function reconcileReplayedTurns(
  db: Database.Database,
  previousTurns: TurnUsageRow[],
  parsedTurns: TurnUsageRow[],
  unchangedSources: TranscriptSource[],
  insertTurn: Database.Statement
): void {
  if (previousTurns.length === 0) return
  const indexedTurn = db.prepare(
    'SELECT 1 FROM turn_usage WHERE logical_turn_key = ? OR source_uuid = ?'
  )
  const isMissing = (turn: TurnUsageRow): boolean =>
    indexedTurn.get(turn.logical_turn_key, turn.source_uuid) === undefined
  let missingTurns = previousTurns.filter(isMissing)
  if (missingTurns.length === 0) return

  function restoreMatchingTurns(turns: TurnUsageRow[]): void {
    const missingKeys = new Set(missingTurns.map((turn) => turn.logical_turn_key))
    const missingUuids = new Set(missingTurns.map((turn) => turn.source_uuid))
    for (const turn of turns) {
      if (missingKeys.has(turn.logical_turn_key) || missingUuids.has(turn.source_uuid)) {
        insertTurn.run(turn)
      }
    }
    missingTurns = missingTurns.filter(isMissing)
  }

  // A replay parsed earlier in this scan may have collided with an owner deleted later.
  restoreMatchingTurns(parsedTurns)
  if (missingTurns.length === 0) return
  const holders = sessionsMissingTurns(db)
  for (const source of unchangedSources) {
    if (missingTurns.length === 0) break
    if (!holders.has(source.sessionId)) continue
    const parsed = readReplaySource(source)
    if (parsed === null) {
      // Roll back the enclosing scan rather than commit an index with missing replay evidence.
      throw new Error(`Unable to reconcile replayed turns from ${source.filePath}`)
    }
    restoreMatchingTurns(parsed.turns)
  }
}

export function scanTranscripts(
  db: Database.Database,
  projectsDir: string = claudeConfig().projects,
  limits: TranscriptLimits = DEFAULT_TRANSCRIPT_LIMITS
): ScanTaskResult {
  assertConfigRootAvailable()
  const upsertSession = db.prepare(`
    INSERT INTO sessions_meta
      (session_id, cwd, git_branch, started_at, message_count, continued_in_session_id,
       source_mtime_ms, source_size_bytes, transcript_parser_version, title)
    VALUES
      (@session_id, @cwd, @git_branch, @started_at, @message_count, @continued_in_session_id,
       @source_mtime_ms, @source_size_bytes, @transcript_parser_version, @title)
    ON CONFLICT(session_id) DO UPDATE SET
      cwd = excluded.cwd,
      title = excluded.title,
      git_branch = excluded.git_branch,
      started_at = excluded.started_at,
      message_count = excluded.message_count,
      continued_in_session_id = excluded.continued_in_session_id,
      source_mtime_ms = excluded.source_mtime_ms,
      source_size_bytes = excluded.source_size_bytes,
      transcript_parser_version = excluded.transcript_parser_version
  `)

  const insertInvocation = db.prepare(`
    INSERT OR IGNORE INTO skill_invocations
      (source_uuid, session_id, skill_name, args_text, invoked_at, trigger_type, agent_id,
       preceding_user_text, skill_path)
    VALUES (@source_uuid, @session_id, @skill_name, @args_text, @invoked_at, @trigger_type,
       @agent_id, @preceding_user_text, @skill_path)
  `)

  const deleteSessionInvocations = db.prepare('DELETE FROM skill_invocations WHERE session_id = ?')
  const insertMcpCall = db.prepare(`
    INSERT OR IGNORE INTO mcp_tool_calls
      (tool_use_id, session_id, cwd, qualified_name, invoked_at, agent_id, is_error, is_denied,
       result_chars, result_images)
    VALUES (@tool_use_id, @session_id, @cwd, @qualified_name, @invoked_at, @agent_id, @is_error,
      @is_denied, @result_chars, @result_images)
  `)
  const deleteSessionMcpCalls = db.prepare('DELETE FROM mcp_tool_calls WHERE session_id = ?')
  const indexedInvocation = db.prepare('SELECT 1 FROM skill_invocations WHERE source_uuid = ?')
  const indexedMcpCall = db.prepare('SELECT 1 FROM mcp_tool_calls WHERE tool_use_id = ?')
  const replayedInvocations: ReplayedRows<TranscriptInvocation> = {
    label: 'invocations',
    keyOf: (row) => row.source_uuid,
    isIndexed: (key) => indexedInvocation.get(key) !== undefined,
    insert: (row) => insertInvocation.run(row),
    rowsOf: (parse) => parse.invocations,
    sessionsMissingRows: () => sessionsMissingSkillInvocations(db)
  }
  const replayedMcpCalls: ReplayedRows<McpToolCall> = {
    label: 'MCP calls',
    keyOf: (row) => row.tool_use_id,
    isIndexed: (key) => indexedMcpCall.get(key) !== undefined,
    insert: (row) => insertMcpCall.run(row),
    rowsOf: (parse) => parse.mcpCalls,
    sessionsMissingRows: () => sessionsMissingMcpCalls(db)
  }
  const deleteSessionTurns = db.prepare('DELETE FROM turn_usage WHERE session_id = ?')
  const getSessionTurns = db.prepare('SELECT * FROM turn_usage WHERE session_id = ?')

  // Resumed sessions replay prior assistant records, sometimes under a different session id.
  // Both global uniques are deliberate dedup seams. This UPSERT form ignores only uniqueness
  // conflicts; foreign-key, NOT NULL, and CHECK violations still fail the scan loudly.
  const insertTurn = db.prepare(`
    INSERT INTO turn_usage
      (logical_turn_key, source_uuid, session_id, request_id, message_id, turn_index, model,
       effort, input_tokens, cache_read_tokens, cache_creation_tokens,
       cache_creation_5m_tokens, cache_creation_1h_tokens, output_tokens, thinking_tokens,
       web_search_requests, agent_id, active_skill, invoked_at)
    VALUES
      (@logical_turn_key, @source_uuid, @session_id, @request_id, @message_id, @turn_index, @model,
       @effort, @input_tokens, @cache_read_tokens, @cache_creation_tokens,
       @cache_creation_5m_tokens, @cache_creation_1h_tokens, @output_tokens, @thinking_tokens,
       @web_search_requests, @agent_id, @active_skill, @invoked_at)
    ON CONFLICT DO NOTHING
  `)

  // session_model_cost rows cascade off session_cost (ON DELETE CASCADE); FKs are enabled by
  // applySchema, so a bare DELETE here also clears the per-model rows.
  const deleteSessionCost = db.prepare('DELETE FROM session_cost WHERE session_id = ?')

  const insertSessionCost = db.prepare(`
    INSERT INTO session_cost
      (session_id, total_cost_usd, has_unknown_model_cost, is_zeroed, cost_state_start_time)
    VALUES
      (@session_id, @total_cost_usd, @has_unknown_model_cost, @is_zeroed, @cost_state_start_time)
  `)
  const deleteSessionTurnKeys = db.prepare('DELETE FROM session_turn WHERE session_id = ?')
  const insertSessionTurnKey = db.prepare(
    'INSERT OR IGNORE INTO session_turn (session_id, logical_turn_key) VALUES (?, ?)'
  )

  const deleteSessionCallKeys = db.prepare('DELETE FROM session_call WHERE session_id = ?')
  const insertSessionCallKey = db.prepare(
    'INSERT OR IGNORE INTO session_call (session_id, kind, call_key) VALUES (?, ?, ?)'
  )

  const insertModelCost = db.prepare(`
    INSERT INTO session_model_cost
      (session_id, model, cost_usd, input_tokens, output_tokens, thinking_tokens,
       cache_read_tokens, cache_creation_tokens, web_search_requests)
    VALUES
      (@session_id, @model, @cost_usd, @input_tokens, @output_tokens, @thinking_tokens,
       @cache_read_tokens, @cache_creation_tokens, @web_search_requests)
  `)

  const getStoredMtime = db.prepare(
    `SELECT source_mtime_ms, source_size_bytes, transcript_parser_version
     FROM sessions_meta WHERE session_id = ?`
  )

  const runScan = db.transaction((): ScanTaskResult => {
    const seenSessionIds = new Set<string>()
    let scanIsAuthoritative = true
    // Every incomplete read names its file, so Scan details can say what to fix (#81).
    const issues = new Map<string, ScanIssue>()
    const markIncomplete = (code: TranscriptReadFailure, path: string): void => {
      scanIsAuthoritative = false
      issues.set(`${code}\0${path}`, { code, path })
    }
    const previousTurns: TurnUsageRow[] = []
    const parsedTurns: TurnUsageRow[] = []
    const previousInvocations: TranscriptInvocation[] = []
    const parsedInvocations: TranscriptInvocation[] = []
    const previousMcpCalls: McpToolCall[] = []
    const parsedMcpCalls: McpToolCall[] = []
    const unchangedSources: TranscriptSource[] = []

    const projectsDirectory = readAllowedDirectory(projectsDir)
    if (projectsDirectory.status === 'unavailable')
      return { status: 'partial', issues: [{ code: 'source_unavailable', path: projectsDir }] }

    for (const projectDirName of projectsDirectory.entries) {
      const projectDirPath = join(projectsDir, projectDirName)

      const projectStat = allowedStatSync(projectDirPath)
      if (projectStat === null) {
        markIncomplete('source_unavailable', projectDirPath)
        continue
      }
      if (!projectStat.isDirectory()) continue

      const projectDirectory = readAllowedDirectory(projectDirPath)
      if (projectDirectory.status === 'unavailable') {
        markIncomplete('source_unavailable', projectDirPath)
        continue
      }

      for (const fileName of projectDirectory.entries) {
        if (!fileName.endsWith('.jsonl')) continue
        const filePath = join(projectDirPath, fileName)
        if (!isPathAllowed(filePath)) continue

        const fileStat = allowedStatSync(filePath)
        if (fileStat === null) {
          markIncomplete('source_unavailable', filePath)
          continue
        }
        const basenameSessionId = fileName.slice(0, -'.jsonl'.length)

        // A subagent transcript can be written after its parent's mtime was last cached, so
        // freshness is the max of the parent and every one of its subagent files — any of them
        // changing forces a rescan of this session.
        const subagentsDir = join(projectDirPath, basenameSessionId, 'subagents')
        const subagentsDirectory = readAllowedDirectory(subagentsDir)
        const subagentsStat = allowedStatSync(subagentsDir)
        if (
          subagentsDirectory.status === 'unavailable' ||
          (subagentsStat?.isDirectory() && subagentsDirectory.status !== 'ok')
        ) {
          markIncomplete('source_unavailable', subagentsDir)
          continue
        }
        const subagentFilePaths = subagentsDirectory.entries
          .filter((name) => name.endsWith('.jsonl'))
          .map((name) => join(subagentsDir, name))
        const subagentStatsByPath = subagentFilePaths.map((path) => ({
          path,
          stat: allowedStatSync(path)
        }))
        const unstatable = subagentStatsByPath.find((entry) => entry.stat === null)
        if (unstatable !== undefined) {
          markIncomplete('source_unavailable', unstatable.path)
          continue
        }
        const subagentStats = subagentStatsByPath
          .map((entry) => entry.stat)
          .filter((stat): stat is NonNullable<typeof stat> => stat !== null)
        const subagentMtimes = subagentStats.map((stat) => stat.mtimeMs)

        const mtimeMs = Math.round(Math.max(fileStat.mtimeMs, ...subagentMtimes))
        const sourceSizeBytes =
          fileStat.size + subagentStats.reduce((total, stat) => total + stat.size, 0)

        const stored = getStoredMtime.get(basenameSessionId) as
          | {
              source_mtime_ms: number
              source_size_bytes: number
              transcript_parser_version: number
            }
          | undefined
        if (
          stored !== undefined &&
          stored.source_mtime_ms === mtimeMs &&
          stored.source_size_bytes === sourceSizeBytes &&
          stored.transcript_parser_version === TRANSCRIPT_PARSER_VERSION
        ) {
          seenSessionIds.add(basenameSessionId)
          unchangedSources.push(
            { sessionId: basenameSessionId, filePath, subagent: false },
            ...subagentFilePaths.map((path) => ({
              sessionId: basenameSessionId,
              filePath: path,
              subagent: true
            }))
          )
          continue
        }

        const parsed = parseTranscript(filePath, limits)
        if (parsed.failure !== null) {
          markIncomplete(parsed.failure, filePath)
          continue
        }
        // Read in full with nothing to index, e.g. a title-only stub: not a session, and not a
        // reason to distrust the rest of the scan.
        if (parsed.session === null) continue
        const parentCalls = calledSkillNames(
          parsed.invocations.map((invocation) => invocation.skill_name)
        )
        const subagentReads = subagentFilePaths.map((path) => ({
          path,
          parsed: parseSubagent(path, limits, parentCalls)
        }))
        const failedSubagent = subagentReads.find((read) => typeof read.parsed === 'string')
        if (failedSubagent !== undefined) {
          markIncomplete(failedSubagent.parsed as TranscriptReadFailure, failedSubagent.path)
          continue
        }
        const subagents = subagentReads.map((read) => read.parsed as SubagentParse)

        seenSessionIds.add(parsed.session.session_id)
        previousTurns.push(...(getSessionTurns.all(parsed.session.session_id) as TurnUsageRow[]))
        previousInvocations.push(
          ...(db
            .prepare('SELECT * FROM skill_invocations WHERE session_id = ?')
            .all(parsed.session.session_id) as TranscriptInvocation[])
        )
        previousMcpCalls.push(
          ...(db
            .prepare('SELECT * FROM mcp_tool_calls WHERE session_id = ?')
            .all(parsed.session.session_id) as McpToolCall[])
        )
        upsertSession.run({
          ...parsed.session,
          source_mtime_ms: mtimeMs,
          source_size_bytes: sourceSizeBytes,
          transcript_parser_version: TRANSCRIPT_PARSER_VERSION
        })
        deleteSessionInvocations.run(parsed.session.session_id)
        deleteSessionMcpCalls.run(parsed.session.session_id)
        deleteSessionTurns.run(parsed.session.session_id)
        deleteSessionTurnKeys.run(parsed.session.session_id)
        deleteSessionCallKeys.run(parsed.session.session_id)
        deleteSessionCost.run(parsed.session.session_id)
        if (parsed.cost !== null) {
          insertSessionCost.run({
            session_id: parsed.session.session_id,
            total_cost_usd: parsed.cost.totalCostUsd,
            has_unknown_model_cost: parsed.cost.hasUnknownModelCost ? 1 : 0,
            is_zeroed: parsed.cost.isZeroed ? 1 : 0,
            cost_state_start_time: parsed.cost.costStateStartTime
          })
          for (const row of toModelCostRows(parsed.cost)) {
            insertModelCost.run({ session_id: parsed.session.session_id, ...row })
          }
        }
        for (const invocation of parsed.invocations) {
          insertInvocation.run(invocation)
          insertSessionCallKey.run(invocation.session_id, 'skill', invocation.source_uuid)
          parsedInvocations.push(invocation)
        }
        for (const turn of parsed.turns) {
          insertTurn.run(turn)
          insertSessionTurnKey.run(turn.session_id, turn.logical_turn_key)
          parsedTurns.push(turn)
        }
        for (const call of parsed.mcpCalls) {
          insertMcpCall.run(call)
          insertSessionCallKey.run(call.session_id, 'mcp', call.tool_use_id)
          parsedMcpCalls.push(call)
        }
        for (const subagent of subagents) {
          for (const call of subagent.mcpCalls) {
            insertMcpCall.run(call)
            insertSessionCallKey.run(call.session_id, 'mcp', call.tool_use_id)
            parsedMcpCalls.push(call)
          }
          for (const invocation of subagent.invocations) {
            insertInvocation.run(invocation)
            insertSessionCallKey.run(invocation.session_id, 'skill', invocation.source_uuid)
            parsedInvocations.push(invocation)
          }
          for (const turn of subagent.turns) {
            insertTurn.run(turn)
            insertSessionTurnKey.run(turn.session_id, turn.logical_turn_key)
            parsedTurns.push(turn)
          }
        }
      }
    }

    assertConfigRootAvailable()
    if (!scanIsAuthoritative) {
      reconcileReplayedRows(
        previousInvocations,
        parsedInvocations,
        unchangedSources,
        replayedInvocations
      )
      reconcileReplayedRows(previousMcpCalls, parsedMcpCalls, unchangedSources, replayedMcpCalls)
      reconcileReplayedTurns(db, previousTurns, parsedTurns, unchangedSources, insertTurn)
      rebuildCostLineages(db)
      rebuildSessionSkillCosts(db)
      return { status: 'partial', issues: [...issues.values()] }
    }

    // session_cost is deleted before sessions_meta: its FK to sessions_meta has no cascade, so a
    // parent row can't go first. session_model_cost follows session_cost via cascade.
    if (seenSessionIds.size === 0) {
      db.prepare('DELETE FROM skill_invocations').run()
      db.prepare('DELETE FROM mcp_tool_calls').run()
      db.prepare('DELETE FROM turn_usage').run()
      db.prepare('DELETE FROM session_cost').run()
      db.prepare('DELETE FROM sessions_meta').run()
    } else {
      const placeholders = [...seenSessionIds].map(() => '?').join(', ')
      previousInvocations.push(
        ...(db
          .prepare(`SELECT * FROM skill_invocations WHERE session_id NOT IN (${placeholders})`)
          .all(...seenSessionIds) as TranscriptInvocation[])
      )
      previousMcpCalls.push(
        ...(db
          .prepare(`SELECT * FROM mcp_tool_calls WHERE session_id NOT IN (${placeholders})`)
          .all(...seenSessionIds) as McpToolCall[])
      )
      previousTurns.push(
        ...(db
          .prepare(`SELECT * FROM turn_usage WHERE session_id NOT IN (${placeholders})`)
          .all(...seenSessionIds) as TurnUsageRow[])
      )
      db.prepare(`DELETE FROM skill_invocations WHERE session_id NOT IN (${placeholders})`).run(
        ...seenSessionIds
      )
      db.prepare(`DELETE FROM mcp_tool_calls WHERE session_id NOT IN (${placeholders})`).run(
        ...seenSessionIds
      )
      db.prepare(`DELETE FROM turn_usage WHERE session_id NOT IN (${placeholders})`).run(
        ...seenSessionIds
      )
      db.prepare(`DELETE FROM session_cost WHERE session_id NOT IN (${placeholders})`).run(
        ...seenSessionIds
      )
      db.prepare(`DELETE FROM sessions_meta WHERE session_id NOT IN (${placeholders})`).run(
        ...seenSessionIds
      )
    }
    reconcileReplayedRows(
      previousInvocations,
      parsedInvocations,
      unchangedSources,
      replayedInvocations
    )
    reconcileReplayedRows(previousMcpCalls, parsedMcpCalls, unchangedSources, replayedMcpCalls)
    reconcileReplayedTurns(db, previousTurns, parsedTurns, unchangedSources, insertTurn)
    rebuildCostLineages(db)
    rebuildSessionSkillCosts(db)
    assertConfigRootAvailable()
    return { status: 'complete' }
  })

  return runScan()
}
