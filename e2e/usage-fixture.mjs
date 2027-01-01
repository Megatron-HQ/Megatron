// Synthetic prompt history and transcripts. Only the record shapes follow Claude Code
// (docs/transcript-ingest.md); nothing here is copied from a real session.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { folder } from './harness.mjs'

const MINUTE_MS = 60_000
const STARTED_MINUTES_AGO = 120
export const MODEL = 'claude-opus-5'

const minutesAgo = (minutes) => Date.now() - minutes * MINUTE_MS
const jsonLines = (records) => records.map((record) => `${JSON.stringify(record)}\n`).join('')

export function writePromptHistory({ config, project }) {
  writeFileSync(
    join(config, 'history.jsonl'),
    jsonLines(
      ['tracked', 'tracked', 'untracked'].map((sessionId, index) => ({
        display: 'An invented prompt',
        project,
        sessionId,
        timestamp: minutesAgo(STARTED_MINUTES_AGO - index)
      }))
    )
  )
}

// Prompts in several projects, most-used first, so a chart has rows to move through. They are from
// now, because History opens on the current year.
export function writePromptsInProjects({ config, root }, names) {
  writeFileSync(
    join(config, 'history.jsonl'),
    jsonLines(
      names.flatMap((name, index) =>
        Array.from({ length: names.length - index }, () => ({
          display: 'An invented prompt',
          project: join(root, name),
          sessionId: name,
          timestamp: Date.now()
        }))
      )
    )
  )
}

function sessionRecords(project, sessionId) {
  let minute = STARTED_MINUTES_AGO
  const record = (type, message, extra = {}) => ({
    type,
    message: { role: type, ...message },
    parentUuid: null,
    isSidechain: false,
    cwd: project,
    sessionId,
    version: '2.1.400',
    gitBranch: 'main',
    uuid: `${sessionId}-${minute}`,
    timestamp: new Date(minutesAgo(minute--)).toISOString(),
    ...extra
  })
  const turn = (content) =>
    record(
      'assistant',
      {
        id: `msg_${sessionId}_${minute}`,
        type: 'message',
        model: MODEL,
        content,
        usage: {
          input_tokens: 100,
          output_tokens: 50,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0
        }
      },
      { requestId: `req_${sessionId}_${minute}`, effort: 'high' }
    )
  return { record, turn }
}

function writeTranscript({ config }, sessionId, records) {
  writeFileSync(
    join(folder(config, 'projects', 'fixture-project'), `${sessionId}.jsonl`),
    jsonLines(records)
  )
}

// A session Claude Code recorded no totals for: its model is known, its tokens and cost aren't.
export function writeUntrackedSession(fixture) {
  const { record, turn } = sessionRecords(fixture.project, 'untracked')
  writeTranscript(fixture, 'untracked', [
    record('user', { content: 'An invented prompt' }),
    turn([{ type: 'text', text: 'An invented reply' }])
  ])
}

// One session that ran global-skill, called an MCP server once and cost $1.25. Claude Code can start
// its cost counter after the first replies, whose cost is then never recorded.
export function writeTrackedSession(fixture, { counterStartedLate = false } = {}) {
  const { record, turn } = sessionRecords(fixture.project, 'tracked')
  writeTranscript(fixture, 'tracked', [
    record('user', { content: 'An invented prompt' }),
    turn([
      { type: 'tool_use', id: 'toolu_skill', name: 'Skill', input: { skill: 'global-skill' } }
    ]),
    record(
      'user',
      {
        content: [
          {
            type: 'text',
            text: `Base directory for this skill: ${join(fixture.config, 'skills', 'global-skill')}`
          }
        ]
      },
      { isMeta: true, sourceToolUseID: 'toolu_skill' }
    ),
    turn([{ type: 'tool_use', id: 'toolu_mcp', name: 'mcp__tracker__search', input: {} }]),
    record('user', {
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'toolu_mcp',
          content: [{ type: 'text', text: 'An invented result' }]
        }
      ]
    }),
    {
      type: 'cost-state',
      sessionId: 'tracked',
      totalCostUSD: 1.25,
      startTime: minutesAgo(counterStartedLate ? STARTED_MINUTES_AGO - 2 : STARTED_MINUTES_AGO + 1),
      hasUnknownModelCost: false,
      modelUsage: {
        [MODEL]: {
          inputTokens: 200,
          outputTokens: 100,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          webSearchRequests: 0,
          costUSD: 1.25
        }
      }
    }
  ])
}

// One session that started agents: each is a transcript of its own with a settings file beside it.
export function writeAgentRuns(fixture, agentTypes) {
  const { record, turn } = sessionRecords(fixture.project, 'with-agents')
  writeTranscript(fixture, 'with-agents', [
    record('user', { content: 'An invented prompt' }),
    turn([{ type: 'text', text: 'An invented reply' }])
  ])
  const directory = folder(
    fixture.config,
    'projects',
    'fixture-project',
    'with-agents',
    'subagents'
  )
  for (const [index, agentType] of agentTypes.entries()) {
    const agentId = `e2e${index}`
    const sidechain = { isSidechain: true, agentId }
    const reply = turn([{ type: 'text', text: 'An invented agent reply' }])
    writeFileSync(
      join(directory, `agent-${agentId}.jsonl`),
      jsonLines([
        record('user', { content: 'SENTINEL-agent-task' }, sidechain),
        { ...reply, ...sidechain, attributionAgent: agentType }
      ])
    )
    writeFileSync(
      join(directory, `agent-${agentId}.meta.json`),
      JSON.stringify({
        agentType,
        isBuiltIn: agentType === 'Explore',
        description: 'SENTINEL-agent-task',
        toolUseId: `toolu_${agentId}`
      })
    )
  }
}
