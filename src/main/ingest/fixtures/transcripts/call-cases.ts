import { mcpUse, PAYLOAD_TEXT, skillUse, transcript } from './build'
import { expectState, type CorpusCase } from './case'

const CURRENT = '2.1.358'
const alpha = transcript('alpha', { version: CURRENT })
const agent = transcript('alpha', { version: CURRENT, sidechain: true })

const agentTurn = agent.turn('g1', 3, {
  tokens: [5, 50, 0, 0],
  content: [skillUse('toolu_g1', 'agent-skill'), mcpUse('toolu_g2', 'docs__search')]
})

export const callCases: CorpusCase[] = [
  {
    name: 'a Skill call counts once, however often later records attribute it',
    claudeCode: '2.1.3xx',
    evidence: { kind: 'verified', note: 'docs/transcript-ingest.md, detection paths 1 and 3' },
    steps: [
      {
        files: {
          'repo/alpha.jsonl': [
            alpha.prompt('p1', 0),
            alpha.turn('t1', 1, { content: [skillUse('toolu_1', 'pack:review')] }),
            alpha.skillLoaded('l1', 2, { toolUseId: 'toolu_1' }),
            alpha.turn('t2', 3, { attributionSkill: 'review' }),
            alpha.prompt('p2', 4),
            alpha.turn('t3', 5, { attributionSkill: 'review' }),
            alpha.prompt('p3', 6, 'please run /release now'),
            alpha.turn('t4', 7, { content: [skillUse('toolu_2', 'release')] })
          ]
        },
        expected: expectState({
          sessions: ['alpha'],
          skills: ['pack:review autonomous main', 'release user_invoked main'],
          turnsByEffort: { high: [4, 0] },
          archive: { skills: 2 }
        })
      }
    ]
  },
  {
    name: 'a slash command counts only when a skill loaded under it',
    claudeCode: '2.1.x',
    evidence: { kind: 'verified', note: 'docs/transcript-ingest.md, detection path 2' },
    steps: [
      {
        files: {
          'repo/alpha.jsonl': [
            alpha.command('c1', 0, 'model'),
            alpha.command('c2', 1, 'grill-me'),
            alpha.skillLoaded('l2', 2, { parentUuid: 'c2' }),
            alpha.turn('t1', 3, { attributionSkill: 'grill-me' })
          ]
        },
        expected: expectState({
          sessions: ['alpha'],
          skills: ['grill-me user_invoked main'],
          turnsByEffort: { high: [1, 0] },
          archive: { skills: 1 }
        })
      }
    ]
  },
  {
    name: 'an attribution with no recorded call counts once per user turn',
    claudeCode: '2.1.3xx',
    evidence: {
      kind: 'hypothetical',
      note: 'attributionSkill has never been seen without a real call (2026-12-13)'
    },
    steps: [
      {
        files: {
          'repo/alpha.jsonl': [
            alpha.prompt('p1', 0),
            alpha.turn('t1', 1, { attributionSkill: 'silent' }),
            alpha.turn('t2', 2, { attributionSkill: 'silent' }),
            alpha.prompt('p2', 3),
            alpha.turn('t3', 4, { attributionSkill: 'silent' })
          ]
        },
        expected: expectState({
          sessions: ['alpha'],
          skills: ['silent autonomous main', 'silent autonomous main'],
          turnsByEffort: { high: [3, 0] },
          archive: { skills: 2 }
        })
      }
    ]
  },
  {
    name: 'an MCP result keeps its outcome when a recorded request repeats it',
    claudeCode: '2.1.300 and later record requests',
    evidence: { kind: 'verified', note: 'docs/transcript-ingest.md, MCP call shape (2026-11-18)' },
    steps: [
      {
        files: {
          'repo/alpha.jsonl': [
            alpha.prompt('p1', 0),
            alpha.turn('t1', 1, {
              content: [
                mcpUse('toolu_ok', 'docs__search'),
                mcpUse('toolu_error', 'docs__fetch'),
                mcpUse('toolu_denied', 'mail__send'),
                mcpUse('toolu_open', 'mail__list')
              ]
            }),
            alpha.toolResult('r1', 2, 'toolu_ok'),
            alpha.toolResult('r2', 3, 'toolu_error', { isError: true }),
            alpha.toolResult('r3', 4, 'toolu_denied', {
              isError: true,
              denialKind: 'permission-rule'
            }),
            { type: 'api-request-shape', sessionId: 'alpha', hash: 'shape', tools: [] },
            {
              type: 'api-request-blob',
              sessionId: 'alpha',
              hash: 'blob',
              message: {
                role: 'user',
                content: [
                  {
                    type: 'tool_result',
                    tool_use_id: 'toolu_denied',
                    is_error: true,
                    content: PAYLOAD_TEXT
                  }
                ]
              }
            },
            { type: 'api-request', sessionId: 'alpha', shapeHash: 'shape', keep: 0, tail: ['blob'] }
          ]
        },
        expected: expectState({
          sessions: ['alpha'],
          mcp: [
            'docs__fetch error main',
            'docs__search ok main',
            'mail__list no result main',
            'mail__send denied main'
          ],
          turnsByEffort: { high: [1, 0] },
          archive: { mcp: 4 }
        })
      }
    ]
  },
  {
    name: 'subagent work counts once and stays inside the session cost',
    claudeCode: '2.1.x',
    evidence: { kind: 'verified', note: 'docs/transcript-ingest.md, Transcript double-count' },
    steps: [
      {
        files: {
          'repo/alpha.jsonl': [
            alpha.prompt('p1', 0),
            alpha.turn('t1', 1, { tokens: [10, 100, 0, 0] }),
            agentTurn, // interleaved copy of the subagent file's record
            alpha.costState({
              usd: 1.5,
              startMinute: 0,
              models: { 'claude-opus-5': { usd: 1.5, tokens: [15, 150, 0, 0] } }
            })
          ],
          'repo/alpha/subagents/agent-1.jsonl': [
            agent.prompt('gp', 2),
            agentTurn,
            // A subagent file's own counter is already inside the parent's.
            agent.costState({
              usd: 0.5,
              startMinute: 2,
              models: { 'claude-opus-5': { usd: 0.5, tokens: [5, 50, 0, 0] } }
            })
          ]
        },
        expected: expectState({
          sessions: ['alpha'],
          skills: ['agent-skill subagent agent-1'],
          mcp: ['docs__search no result agent-1'],
          turnsByEffort: { high: [2, 150] },
          costs: [{ head: 'alpha', usd: 1.5, tokens: { 'claude-opus-5': [15, 150, 0, 0] } }],
          archive: {
            skills: 1,
            mcp: 1,
            tokens: { 'claude-opus-5': [15, 150, 0, 0] },
            usd: 1.5
          }
        })
      }
    ]
  }
]
