import { mcpUse, PAYLOAD_TEXT, skillUse, transcript, type Tokens } from './build'
import { expectState, UNREADABLE, type CorpusCase, type FixtureFile } from './case'

const CURRENT = '2.1.358'
const alpha = transcript('alpha', { version: CURRENT })

// Sessions sharing a start time read as forks of each other, so unrelated ones start apart.
const START_MINUTE: Record<string, number> = { alpha: 0, beta: 10, large: 20 }

// One priced session holding a skill call and an MCP call, so every kind of row is at stake.
function priced(id: string, usd: number, tokens: Tokens): Exclude<FixtureFile, string | null> {
  const records = transcript(id, { version: CURRENT })
  const startMinute = START_MINUTE[id]
  return [
    records.prompt(`${id}-p1`, startMinute),
    records.turn(`${id}-t1`, startMinute + 1, {
      tokens,
      content: [
        skillUse(`toolu_${id}_1`, `${id}-skill`),
        mcpUse(`toolu_${id}_2`, `${id}-server__tool`)
      ]
    }),
    records.costState({ usd, startMinute, models: { 'claude-opus-5': { usd, tokens } } })
  ]
}

const corruptCounter = [
  ...priced('beta', 2, [20, 200, 0, 0]).slice(0, 2),
  { type: 'cost-state', sessionId: 'beta', totalCostUSD: -1, modelUsage: {} }
]

export const resilienceCases: CorpusCase[] = [
  {
    name: 'records and fields Megatron does not know are ignored',
    claudeCode: '2.1.352 to 2.1.358',
    evidence: {
      kind: 'verified',
      note: 'record types counted in 75 local transcripts, 2026-12-24'
    },
    steps: [
      {
        files: {
          'repo/alpha.jsonl': [
            { type: 'session-owner', sessionId: 'alpha' },
            { type: 'data-flow-records', v: 1, sessionId: 'alpha', records: [PAYLOAD_TEXT] },
            {
              type: 'derived-from',
              v: 1,
              sessionId: 'alpha',
              sessions: [{ type: 'claude_code_session', id: 'alpha', via: 'compact' }]
            },
            alpha.prompt('p1', 0),
            { type: 'attachment', sessionId: 'alpha', attachment: { content: PAYLOAD_TEXT } },
            {
              ...alpha.turn('t1', 1, {
                content: [
                  { type: 'a_new_block', body: PAYLOAD_TEXT },
                  skillUse('toolu_1', 'review')
                ]
              }),
              aNewField: { nested: PAYLOAD_TEXT }
            }
          ]
        },
        expected: expectState({
          sessions: ['alpha'],
          skills: ['review autonomous main'],
          turnsByEffort: { high: [1, 0] },
          archive: { skills: 1 }
        })
      }
    ]
  },
  {
    name: 'damaged lines cost only themselves',
    claudeCode: 'any',
    evidence: { kind: 'hypothetical', note: 'a crash or full disk can cut a line short' },
    steps: [
      {
        files: {
          'repo/alpha.jsonl': [
            '{"type":"assistant","message":{"content":[{"type":"tool_',
            '',
            'null',
            '[]',
            '42',
            alpha.prompt('p1', 0),
            { ...alpha.turn('no-message', 1), message: undefined },
            { ...alpha.turn('no-content', 1), message: { id: 'msg_x', model: '<synthetic>' } },
            { ...alpha.turn('no-time', 1, { tokens: [1, 1, 1, 1] }), timestamp: undefined },
            { ...alpha.turn('bad-time', 1, { tokens: [1, 1, 1, 1] }), timestamp: '2026-02-31' },
            alpha.turn('bad-tokens', 1, { tokens: [-5, 1, 1, 1] }),
            alpha.turn('t1', 2, { content: [skillUse('toolu_1', 'review')] })
          ]
        },
        expected: expectState({
          sessions: ['alpha'],
          skills: ['review autonomous main'],
          turnsByEffort: { high: [1, 0] },
          archive: { skills: 1 }
        })
      }
    ]
  },
  {
    name: 'effort levels are kept, and one Megatron does not know reads as not recorded',
    claudeCode: '2.1.x',
    evidence: {
      kind: 'hypothetical',
      note: 'max is documented by Claude Code but not yet seen in a transcript; the last is invented'
    },
    steps: [
      {
        files: {
          'repo/alpha.jsonl': [
            alpha.prompt('p1', 0),
            alpha.turn('t1', 1, { effort: 'max' }),
            alpha.turn('t2', 2, { effort: 'xhigh' }),
            alpha.turn('t3', 3, { effort: 'low' }),
            alpha.turn('t4', 4, { effort: 'a-new-level' })
          ]
        },
        expected: expectState({
          sessions: ['alpha'],
          turnsByEffort: { max: [1, 0], xhigh: [1, 0], low: [1, 0], 'not recorded': [1, 0] }
        })
      }
    ]
  },
  {
    name: 'a title-only stub is empty, not unreadable',
    claudeCode: '2.1.3xx',
    evidence: { kind: 'verified', note: 'docs/transcript-ingest.md, Integrity (2026-12-04)' },
    steps: [
      {
        files: {
          'repo/stub.jsonl': [
            { type: 'ai-title', sessionId: 'stub', aiTitle: PAYLOAD_TEXT },
            { type: 'agent-name', sessionId: 'stub', agentName: PAYLOAD_TEXT }
          ],
          'repo/alpha.jsonl': priced('alpha', 1, [10, 100, 0, 0])
        },
        expected: expectState({
          sessions: ['alpha'],
          skills: ['alpha-skill autonomous main'],
          mcp: ['alpha-server__tool no result main'],
          turnsByEffort: { high: [1, 100] },
          costs: [{ head: 'alpha', usd: 1, tokens: { 'claude-opus-5': [10, 100, 0, 0] } }],
          archive: { skills: 1, mcp: 1, tokens: { 'claude-opus-5': [10, 100, 0, 0] }, usd: 1 }
        })
      }
    ]
  },
  {
    name: 'a transcript that turns bad keeps its last good reading while others move on',
    claudeCode: 'any',
    evidence: { kind: 'hypothetical', note: 'the freeze fixed in #81 had this shape' },
    steps: [
      {
        files: {
          'repo/alpha.jsonl': priced('alpha', 1, [10, 100, 0, 0]),
          'repo/beta.jsonl': priced('beta', 2, [20, 200, 0, 0])
        },
        expected: expectState({
          sessions: ['alpha', 'beta'],
          skills: ['alpha-skill autonomous main', 'beta-skill autonomous main'],
          mcp: ['alpha-server__tool no result main', 'beta-server__tool no result main'],
          turnsByEffort: { high: [2, 300] },
          costs: [
            { head: 'alpha', usd: 1, tokens: { 'claude-opus-5': [10, 100, 0, 0] } },
            { head: 'beta', usd: 2, tokens: { 'claude-opus-5': [20, 200, 0, 0] } }
          ],
          archive: { skills: 2, mcp: 2, tokens: { 'claude-opus-5': [30, 300, 0, 0] }, usd: 3 }
        })
      },
      {
        files: {
          'repo/alpha.jsonl': priced('alpha', 1.5, [15, 150, 0, 0]),
          'repo/beta.jsonl': corruptCounter,
          'repo/gamma.jsonl': UNREADABLE
        },
        expected: expectState({
          scan: ['source_invalid repo/beta.jsonl', 'source_unavailable repo/gamma.jsonl'],
          sessions: ['alpha', 'beta'],
          skills: ['alpha-skill autonomous main', 'beta-skill autonomous main'],
          mcp: ['alpha-server__tool no result main', 'beta-server__tool no result main'],
          turnsByEffort: { high: [2, 350] },
          costs: [
            { head: 'alpha', usd: 1.5, tokens: { 'claude-opus-5': [15, 150, 0, 0] } },
            { head: 'beta', usd: 2, tokens: { 'claude-opus-5': [20, 200, 0, 0] } }
          ],
          // alpha's new tokens are archived, but the partial scan claims no newly observed time.
          archive: { skills: 2, mcp: 2, tokens: { 'claude-opus-5': [35, 350, 0, 0] }, usd: 3.5 }
        })
      },
      {
        files: {
          'repo/beta.jsonl': priced('beta', 2.5, [25, 250, 0, 0]),
          'repo/gamma.jsonl': null
        },
        expected: expectState({
          sessions: ['alpha', 'beta'],
          skills: ['alpha-skill autonomous main', 'beta-skill autonomous main'],
          mcp: ['alpha-server__tool no result main', 'beta-server__tool no result main'],
          turnsByEffort: { high: [2, 400] },
          costs: [
            { head: 'alpha', usd: 1.5, tokens: { 'claude-opus-5': [15, 150, 0, 0] } },
            { head: 'beta', usd: 2.5, tokens: { 'claude-opus-5': [25, 250, 0, 0] } }
          ],
          archive: {
            skills: 2,
            mcp: 2,
            tokens: { 'claude-opus-5': [40, 400, 0, 0] },
            usd: 4,
            coverage: [['2026-12-02T00:00:00.000Z', '2026-12-02T12:02:00.001Z']]
          }
        })
      }
    ]
  },
  {
    name: 'a transcript over the work limit is named, and the rest are still read',
    claudeCode: 'any',
    evidence: { kind: 'hypothetical', note: 'no real transcript has reached the limit' },
    limits: { maxRecords: 3, maxRetainedBytes: 1024 * 1024 },
    steps: [
      {
        files: {
          'repo/alpha.jsonl': priced('alpha', 1, [10, 100, 0, 0]),
          'repo/large.jsonl': [
            ...priced('large', 9, [90, 900, 0, 0]),
            transcript('large', { version: CURRENT }).turn('one-too-many', 2)
          ]
        },
        expected: expectState({
          scan: ['scan_limit repo/large.jsonl'],
          sessions: ['alpha'],
          skills: ['alpha-skill autonomous main'],
          mcp: ['alpha-server__tool no result main'],
          turnsByEffort: { high: [1, 100] },
          costs: [{ head: 'alpha', usd: 1, tokens: { 'claude-opus-5': [10, 100, 0, 0] } }],
          archive: {
            skills: 1,
            mcp: 1,
            tokens: { 'claude-opus-5': [10, 100, 0, 0] },
            usd: 1,
            coverage: []
          }
        })
      }
    ]
  },
  {
    name: 'the archive outlives a transcript Claude Code deleted',
    claudeCode: 'any',
    evidence: {
      kind: 'verified',
      note: 'docs/data-model.md: transcripts are pruned after ~30 days'
    },
    steps: [
      {
        files: { 'repo/alpha.jsonl': priced('alpha', 1, [10, 100, 0, 0]) },
        expected: expectState({
          sessions: ['alpha'],
          skills: ['alpha-skill autonomous main'],
          mcp: ['alpha-server__tool no result main'],
          turnsByEffort: { high: [1, 100] },
          costs: [{ head: 'alpha', usd: 1, tokens: { 'claude-opus-5': [10, 100, 0, 0] } }],
          archive: { skills: 1, mcp: 1, tokens: { 'claude-opus-5': [10, 100, 0, 0] }, usd: 1 }
        })
      },
      {
        files: { 'repo/alpha.jsonl': null },
        expected: expectState({
          archive: {
            skills: 1,
            mcp: 1,
            tokens: { 'claude-opus-5': [10, 100, 0, 0] },
            usd: 1,
            coverage: [
              ['2026-12-02T00:00:00.000Z', '2026-12-02T12:00:00.001Z'],
              ['2026-12-02T12:01:00.000Z', '2026-12-02T12:01:00.001Z']
            ]
          }
        })
      }
    ]
  }
]
