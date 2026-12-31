// Builders for synthetic Claude Code transcripts. Nothing here may be copied from a real transcript:
// the text is invented, and only the record shapes follow Claude Code
// (docs/transcript-ingest.md, New Claude Code version).

export type TranscriptRecord = Record<string, unknown>
// input, output, cache read, cache creation
export type Tokens = readonly [number, number, number, number]

// Conversation text. The index may keep a little of it; the usage archive must never hold any.
export const PROMPT_TEXT = 'synthetic-prompt-text'
// Tool inputs, tool results, replies and skill bodies. Neither database may ever hold any.
export const PAYLOAD_TEXT = 'synthetic-payload-text'

export const OPUS = 'claude-opus-5'
export const SONNET = 'claude-sonnet-5'

const DAY_START = Date.parse('2026-12-01T10:00:00.000Z')
const MINUTE_MS = 60_000

function epochMs(minute: number): number {
  return DAY_START + minute * MINUTE_MS
}

function timestamp(minute: number): string {
  return new Date(epochMs(minute)).toISOString()
}

interface TurnOptions {
  tokens?: Tokens
  model?: string
  effort?: unknown
  content?: unknown[]
  // Records of one response share a message id; each record keeps its own uuid.
  messageId?: string
  attributionSkill?: string
  attributionAgent?: string
}

interface CostOptions {
  usd: number
  startMinute: number
  models: Record<string, { usd: number; tokens: Tokens }>
}

export interface TranscriptBuilder {
  prompt: (uuid: string, minute: number, text?: string) => TranscriptRecord
  turn: (uuid: string, minute: number, options?: TurnOptions) => TranscriptRecord
  skillLoaded: (
    uuid: string,
    minute: number,
    link: { toolUseId: string } | { parentUuid: string }
  ) => TranscriptRecord
  command: (uuid: string, minute: number, name: string) => TranscriptRecord
  toolResult: (
    uuid: string,
    minute: number,
    toolUseId: string,
    result?: { isError?: boolean; denialKind?: string }
  ) => TranscriptRecord
  costState: (options: CostOptions) => TranscriptRecord
  continuedIn: (sessionId: string) => TranscriptRecord
}

export function skillUse(id: string, skill: string): TranscriptRecord {
  return { type: 'tool_use', id, name: 'Skill', input: { skill, args: PROMPT_TEXT } }
}

export function mcpUse(id: string, qualifiedName: string): TranscriptRecord {
  return {
    type: 'tool_use',
    id,
    name: `mcp__${qualifiedName}`,
    input: { query: PAYLOAD_TEXT }
  }
}

// The agent-<id>.meta.json beside a subagent's transcript. A skill that forks has no tool use id.
export function agentMeta(
  agentType: string,
  options: { builtIn?: boolean; toolUseId?: string } = {}
): TranscriptRecord {
  return {
    agentType,
    ...(options.builtIn === undefined ? {} : { isBuiltIn: options.builtIn }),
    description: PAYLOAD_TEXT,
    ...(options.toolUseId === undefined ? {} : { toolUseId: options.toolUseId }),
    spawnDepth: 1
  }
}

export function transcript(
  sessionId: string,
  options: { version: string; sidechain?: boolean }
): TranscriptBuilder {
  const record = (uuid: string, minute: number): TranscriptRecord => ({
    parentUuid: null,
    isSidechain: options.sidechain ?? false,
    userType: 'external',
    entrypoint: 'cli',
    cwd: '/synthetic/repo',
    sessionId,
    version: options.version,
    gitBranch: 'main',
    uuid,
    timestamp: timestamp(minute)
  })
  const user = (uuid: string, minute: number, content: unknown): TranscriptRecord => ({
    ...record(uuid, minute),
    type: 'user',
    message: { role: 'user', content }
  })

  return {
    prompt: (uuid, minute, text = PROMPT_TEXT) => user(uuid, minute, text),
    turn: (uuid, minute, turn = {}) => {
      const [input, output, cacheRead, cacheCreation] = turn.tokens ?? [0, 0, 0, 0]
      const messageId = turn.messageId ?? `msg_${uuid}`
      return {
        ...record(uuid, minute),
        type: 'assistant',
        requestId: `req_${messageId}`,
        effort: 'effort' in turn ? turn.effort : 'high',
        ...(turn.attributionSkill === undefined ? {} : { attributionSkill: turn.attributionSkill }),
        ...(turn.attributionAgent === undefined ? {} : { attributionAgent: turn.attributionAgent }),
        message: {
          id: messageId,
          type: 'message',
          role: 'assistant',
          model: turn.model ?? OPUS,
          content: turn.content ?? [{ type: 'text', text: PAYLOAD_TEXT }],
          usage: {
            input_tokens: input,
            output_tokens: output,
            cache_read_input_tokens: cacheRead,
            cache_creation_input_tokens: cacheCreation
          }
        }
      }
    },
    skillLoaded: (uuid, minute, link) => ({
      ...user(uuid, minute, [
        {
          type: 'text',
          text: `Base directory for this skill: /synthetic/skills/x\n\n${PAYLOAD_TEXT}`
        }
      ]),
      isMeta: true,
      ...('toolUseId' in link ? { sourceToolUseID: link.toolUseId } : link)
    }),
    command: (uuid, minute, name) =>
      user(
        uuid,
        minute,
        `<command-message>${name}</command-message>\n<command-name>/${name}</command-name>\n<command-args>${PROMPT_TEXT}</command-args>`
      ),
    toolResult: (uuid, minute, toolUseId, result = {}) => ({
      ...user(uuid, minute, [
        {
          type: 'tool_result',
          tool_use_id: toolUseId,
          content: [{ type: 'text', text: PAYLOAD_TEXT }],
          ...(result.isError === true ? { is_error: true } : {})
        }
      ]),
      toolUseResult: PAYLOAD_TEXT,
      ...(result.denialKind === undefined ? {} : { toolDenialKind: result.denialKind })
    }),
    costState: ({ usd, startMinute, models }) => ({
      type: 'cost-state',
      sessionId,
      totalCostUSD: usd,
      startTime: epochMs(startMinute),
      hasUnknownModelCost: false,
      modelUsage: Object.fromEntries(
        Object.entries(models).map(([model, usage]) => [
          model,
          {
            inputTokens: usage.tokens[0],
            outputTokens: usage.tokens[1],
            cacheReadInputTokens: usage.tokens[2],
            cacheCreationInputTokens: usage.tokens[3],
            webSearchRequests: 0,
            costUSD: usage.usd
          }
        ])
      )
    }),
    continuedIn: (continuedInSessionId) => ({
      type: 'continued-in',
      sessionId,
      continuedInSessionId
    })
  }
}
