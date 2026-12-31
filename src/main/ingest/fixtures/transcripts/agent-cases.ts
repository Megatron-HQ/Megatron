import { agentMeta, transcript } from './build'
import { expectState, type CorpusCase } from './case'

const CURRENT = '2.1.358'
const alpha = transcript('alpha', { version: CURRENT })
const beta = transcript('beta', { version: CURRENT })
const agent = transcript('alpha', { version: CURRENT, sidechain: true })

const main = [alpha.prompt('p1', 0), alpha.turn('t1', 1)]
const reviewer = [
  agent.prompt('a1', 2),
  agent.turn('a2', 3, { attributionAgent: 'reviewer' }),
  agent.turn('a3', 4, { attributionAgent: 'reviewer' })
]
const reviewerMeta = [agentMeta('reviewer', { builtIn: false, toolUseId: 'toolu_1' })]

export const agentCases: CorpusCase[] = [
  {
    name: 'an agent counts once per run, under the name Claude Code started it by',
    claudeCode: '2.1.337 to 2.1.358',
    evidence: { kind: 'verified', note: 'docs/transcript-ingest.md, Agent runs (2026-12-31)' },
    steps: [
      {
        files: {
          'repo/alpha.jsonl': main,
          'repo/alpha/subagents/agent-1.jsonl': reviewer,
          'repo/alpha/subagents/agent-1.meta.json': reviewerMeta,
          'repo/alpha/subagents/agent-2.jsonl': [
            agent.prompt('b1', 2),
            agent.turn('b2', 3, { attributionAgent: 'kit:deep:tester' })
          ],
          'repo/alpha/subagents/agent-2.meta.json': [
            agentMeta('kit:deep:tester', { builtIn: false, toolUseId: 'toolu_2' })
          ],
          'repo/alpha/subagents/agent-3.jsonl': [
            agent.prompt('c1', 2),
            agent.turn('c2', 3, { attributionAgent: 'Explore' })
          ],
          'repo/alpha/subagents/agent-3.meta.json': [
            agentMeta('Explore', { builtIn: true, toolUseId: 'toolu_3' })
          ]
        },
        expected: expectState({
          sessions: ['alpha'],
          agents: [
            'Explore built-in agent-3',
            'kit:deep:tester custom agent-2',
            'reviewer custom agent-1'
          ],
          turnsByEffort: { high: [5, 0] },
          archive: { agents: 3 }
        })
      }
    ]
  },
  {
    name: 'a skill that forks is not an agent run, though Claude Code files it as general-purpose',
    claudeCode: CURRENT,
    evidence: { kind: 'verified', note: 'docs/transcript-ingest.md, Agent runs (2026-12-31)' },
    steps: [
      {
        files: {
          'repo/alpha.jsonl': main,
          'repo/alpha/subagents/agent-1.jsonl': [agent.prompt('a1', 2), agent.turn('a2', 3)],
          'repo/alpha/subagents/agent-1.meta.json': [
            agentMeta('general-purpose', { builtIn: true })
          ]
        },
        expected: expectState({ sessions: ['alpha'], turnsByEffort: { high: [2, 0] } })
      }
    ]
  },
  {
    name: 'an agent that has not answered yet is named by its settings file',
    claudeCode: CURRENT,
    evidence: {
      kind: 'hypothetical',
      note: 'a Scan while an agent starts, or one stopped at once'
    },
    steps: [
      {
        files: {
          'repo/alpha.jsonl': main,
          'repo/alpha/subagents/agent-1.jsonl': [agent.prompt('a1', 2)],
          'repo/alpha/subagents/agent-1.meta.json': reviewerMeta
        },
        expected: expectState({
          sessions: ['alpha'],
          agents: ['reviewer custom agent-1'],
          turnsByEffort: { high: [1, 0] },
          archive: { agents: 1 }
        })
      }
    ]
  },
  {
    name: 'a missing or damaged settings file leaves only whether the agent is built in unknown',
    claudeCode: CURRENT,
    evidence: { kind: 'hypothetical', note: 'the file is newer than the transcripts it describes' },
    steps: [
      {
        files: {
          'repo/alpha.jsonl': main,
          'repo/alpha/subagents/agent-1.jsonl': reviewer,
          'repo/alpha/subagents/agent-2.jsonl': [
            agent.prompt('b1', 2),
            agent.turn('b2', 3, { attributionAgent: 'tester' })
          ],
          'repo/alpha/subagents/agent-2.meta.json': ['{"agentType": "tes']
        },
        expected: expectState({
          sessions: ['alpha'],
          agents: ['reviewer unknown agent-1', 'tester unknown agent-2'],
          turnsByEffort: { high: [4, 0] },
          archive: { agents: 2 }
        })
      }
    ]
  },
  {
    name: 'a settings file that arrives after its transcript was read is still used',
    claudeCode: CURRENT,
    evidence: { kind: 'hypothetical', note: 'a Scan between the two files being written' },
    steps: [
      {
        files: {
          'repo/alpha.jsonl': main,
          'repo/alpha/subagents/agent-1.jsonl': [agent.prompt('a1', 2)],
          'repo/alpha/subagents/agent-2.jsonl': reviewer,
          'repo/alpha/subagents/agent-2.meta.json': ['{"agentType": "revi']
        },
        expected: expectState({
          sessions: ['alpha'],
          agents: ['reviewer unknown agent-2'],
          turnsByEffort: { high: [3, 0] },
          archive: { agents: 1 }
        })
      },
      {
        files: {
          'repo/alpha/subagents/agent-1.meta.json': [
            agentMeta('tester', { builtIn: false, toolUseId: 'toolu_2' })
          ],
          'repo/alpha/subagents/agent-2.meta.json': reviewerMeta
        },
        expected: expectState({
          sessions: ['alpha'],
          agents: ['reviewer custom agent-2', 'tester custom agent-1'],
          turnsByEffort: { high: [3, 0] },
          archive: {
            agents: 2,
            coverage: [['2026-12-02T00:00:00.000Z', '2026-12-02T12:01:00.001Z']]
          }
        })
      }
    ]
  },
  {
    name: 'a run outlives the transcript Claude Code deletes',
    claudeCode: CURRENT,
    evidence: { kind: 'verified', note: 'docs/data-model.md, usage-history.db' },
    steps: [
      {
        files: {
          'repo/alpha.jsonl': main,
          'repo/alpha/subagents/agent-1.jsonl': reviewer,
          'repo/alpha/subagents/agent-1.meta.json': reviewerMeta,
          'repo/beta.jsonl': [beta.prompt('x1', 5)]
        },
        expected: expectState({
          sessions: ['alpha', 'beta'],
          agents: ['reviewer custom agent-1'],
          turnsByEffort: { high: [3, 0] },
          archive: { agents: 1 }
        })
      },
      {
        files: { 'repo/alpha.jsonl': null, 'repo/alpha/subagents': null },
        expected: expectState({
          sessions: ['beta'],
          archive: {
            agents: 1,
            coverage: [['2026-12-02T00:00:00.000Z', '2026-12-02T12:01:00.001Z']]
          }
        })
      }
    ]
  },
  {
    name: 'a session copied with its agents counts each run once, and keeps it when one copy goes',
    claudeCode: CURRENT,
    evidence: { kind: 'hypothetical', note: 'no copied subagents folder has been seen' },
    steps: [
      {
        files: {
          'repo/alpha.jsonl': main,
          'repo/alpha/subagents/agent-1.jsonl': reviewer,
          'repo/alpha/subagents/agent-1.meta.json': reviewerMeta,
          'repo/beta.jsonl': main,
          'repo/beta/subagents/agent-1.jsonl': reviewer,
          'repo/beta/subagents/agent-1.meta.json': reviewerMeta
        },
        expected: expectState({
          sessions: ['alpha', 'beta'],
          agents: ['reviewer custom agent-1'],
          turnsByEffort: { high: [3, 0] },
          archive: { agents: 1 }
        })
      },
      {
        files: { 'repo/alpha.jsonl': null, 'repo/alpha/subagents': null },
        expected: expectState({
          sessions: ['beta'],
          agents: ['reviewer custom agent-1'],
          turnsByEffort: { high: [3, 0] },
          archive: {
            agents: 1,
            coverage: [['2026-12-02T00:00:00.000Z', '2026-12-02T12:01:00.001Z']]
          }
        })
      }
    ]
  }
]
