import { skillUse, transcript, type Tokens, type TranscriptRecord } from './build'
import { expectState, type CorpusCase } from './case'

const CURRENT = '2.1.358'
const session = (id: string): ReturnType<typeof transcript> => transcript(id, { version: CURRENT })

const opus = (usd: number, tokens: Tokens): Record<string, { usd: number; tokens: Tokens }> => ({
  'claude-opus-5': { usd, tokens }
})

// A resume or fork copies its source's records into its own file under its own session id.
function copied(records: TranscriptRecord[], sessionId: string): TranscriptRecord[] {
  return records.map((record) => ({ ...record, sessionId }))
}

const source = session('source')
const sourceRecords = [
  source.prompt('p1', 0),
  source.turn('t1', 1, { tokens: [10, 200, 1000, 40], content: [skillUse('toolu_1', 'review')] })
]
const branch = (
  id: string,
  uuid: string,
  usd: number,
  turn: Tokens,
  total: Tokens
): TranscriptRecord[] => [
  ...copied(sourceRecords, id),
  session(id).turn(uuid, 5, { tokens: turn }),
  session(id).costState({ usd, startMinute: 0, models: opus(usd, total) })
]

const SPLIT_REPLY = 'msg_split'

export const costCases: CorpusCase[] = [
  {
    name: 'a resumed session is counted once, at its last counter',
    claudeCode: '2.1.247 and later',
    evidence: { kind: 'verified', note: 'docs/usage-analytics.md, hazard 3' },
    steps: [
      {
        files: {
          'repo/source.jsonl': [
            ...sourceRecords,
            source.costState({ usd: 2, startMinute: 0, models: opus(2, [10, 200, 1000, 40]) }),
            source.continuedIn('resumed')
          ],
          'repo/resumed.jsonl': branch('resumed', 't2', 3.5, [20, 150, 500, 0], [30, 350, 1500, 40])
        },
        expected: expectState({
          sessions: ['resumed', 'source'],
          skills: ['review autonomous main'],
          turnsByEffort: { high: [2, 350] },
          costs: [{ head: 'resumed', usd: 3.5, tokens: { 'claude-opus-5': [30, 350, 1500, 40] } }],
          archive: { skills: 1, tokens: { 'claude-opus-5': [30, 350, 1500, 40] } }
        })
      }
    ]
  },
  {
    // source $2, plus $1.50 and $1.00 of new work: each branch's counter includes the source's $2.
    name: 'two forks of one session count the shared start once',
    claudeCode: '2.1.247 and later',
    evidence: { kind: 'verified', note: 'docs/usage-analytics.md, hazard 3' },
    steps: [
      {
        files: {
          'repo/source.jsonl': [
            ...sourceRecords,
            source.costState({ usd: 2, startMinute: 0, models: opus(2, [10, 200, 1000, 40]) })
          ],
          'repo/fork-a.jsonl': branch('fork-a', 'a1', 3.5, [20, 150, 0, 0], [30, 350, 1000, 40]),
          'repo/fork-b.jsonl': branch('fork-b', 'b1', 3, [15, 100, 0, 0], [25, 300, 1000, 40])
        },
        expected: expectState({
          sessions: ['fork-a', 'fork-b', 'source'],
          skills: ['review autonomous main'],
          turnsByEffort: { high: [3, 450] },
          costs: [{ head: 'fork-a', usd: 4.5, tokens: { 'claude-opus-5': [45, 450, 1000, 40] } }],
          archive: { skills: 1, tokens: { 'claude-opus-5': [45, 450, 1000, 40] } }
        })
      },
      {
        files: { 'repo/source.jsonl': null },
        // Without the source the index can only estimate from the largest branch, and that smaller
        // total replaces the exact one already archived.
        knownGap: {
          issue: '#126',
          archivedTokens: { 'claude-opus-5': [30, 350, 1000, 40] }
        },
        expected: expectState({
          sessions: ['fork-a', 'fork-b'],
          skills: ['review autonomous main'],
          turnsByEffort: { high: [3, 450] },
          costs: [
            {
              head: 'fork-a',
              usd: 3.5,
              tokens: { 'claude-opus-5': [30, 350, 1000, 40] },
              estimate: true
            }
          ],
          archive: {
            skills: 1,
            tokens: { 'claude-opus-5': [45, 450, 1000, 40] },
            coverage: [['2026-12-02T00:00:00.000Z', '2026-12-02T12:01:00.001Z']]
          }
        })
      }
    ]
  },
  {
    name: 'a fork whose counter restarted is added to its source',
    claudeCode: '2.1.337',
    evidence: { kind: 'verified', note: 'docs/usage-analytics.md, hazard 11 (2026-12-24)' },
    steps: [
      {
        files: {
          'repo/source.jsonl': [
            ...sourceRecords,
            source.costState({ usd: 2, startMinute: 0, models: opus(2, [10, 200, 1000, 40]) })
          ],
          'repo/fork.jsonl': [
            ...copied(sourceRecords, 'fork'),
            session('fork').turn('f1', 65, { tokens: [20, 300, 0, 0] }),
            session('fork').costState({
              usd: 3,
              startMinute: 60,
              models: opus(3, [20, 300, 0, 0])
            })
          ]
        },
        expected: expectState({
          sessions: ['fork', 'source'],
          skills: ['review autonomous main'],
          turnsByEffort: { high: [2, 500] },
          costs: [
            { head: 'fork', usd: 3, tokens: { 'claude-opus-5': [20, 300, 0, 0] } },
            { head: 'source', usd: 2, tokens: { 'claude-opus-5': [10, 200, 1000, 40] } }
          ],
          archive: { skills: 1, tokens: { 'claude-opus-5': [30, 500, 1000, 40] } }
        })
      }
    ]
  },
  {
    // Only the $3 recorded after the restart is known. The first turn's cost is not in the file, and
    // pricing it from tokens is ruled out (docs/usage-analytics.md, Cost figures).
    name: 'a counter that restarted mid-session is reported exactly as recorded',
    claudeCode: '2.1.334 to 2.1.349',
    evidence: { kind: 'verified', note: 'docs/usage-analytics.md, hazard 11 (2026-12-24)' },
    steps: [
      {
        files: {
          'repo/alpha.jsonl': [
            session('alpha').prompt('p1', 0),
            session('alpha').turn('t1', 1, { tokens: [10, 100, 0, 0] }),
            session('alpha').turn('t2', 65, { tokens: [20, 300, 0, 0] }),
            session('alpha').costState({
              usd: 3,
              startMinute: 60,
              models: opus(3, [20, 300, 0, 0])
            })
          ]
        },
        expected: expectState({
          sessions: ['alpha'],
          turnsByEffort: { high: [2, 400] },
          costs: [{ head: 'alpha', usd: 3, tokens: { 'claude-opus-5': [20, 300, 0, 0] } }],
          archive: { tokens: { 'claude-opus-5': [20, 300, 0, 0] } }
        })
      }
    ]
  },
  {
    name: 'a session after /clear is separate from the one before it',
    claudeCode: '2.1.247 and later',
    evidence: { kind: 'verified', note: 'docs/usage-analytics.md, hazard 3' },
    steps: [
      {
        files: {
          'repo/before.jsonl': [
            session('before').prompt('p1', 0),
            session('before').turn('t1', 1, { tokens: [10, 100, 0, 0] }),
            session('before').costState({
              usd: 1,
              startMinute: 0,
              models: opus(1, [10, 100, 0, 0])
            })
          ],
          'repo/after.jsonl': [
            session('after').command('c1', 30, 'clear'),
            session('after').turn('t2', 31, { tokens: [20, 200, 0, 0] }),
            session('after').costState({
              usd: 2,
              startMinute: 30,
              models: opus(2, [20, 200, 0, 0])
            })
          ]
        },
        expected: expectState({
          sessions: ['after', 'before'],
          turnsByEffort: { high: [2, 300] },
          costs: [
            { head: 'after', usd: 2, tokens: { 'claude-opus-5': [20, 200, 0, 0] } },
            { head: 'before', usd: 1, tokens: { 'claude-opus-5': [10, 100, 0, 0] } }
          ],
          archive: { tokens: { 'claude-opus-5': [30, 300, 0, 0] } }
        })
      }
    ]
  },
  {
    name: 'a session without a usable counter has no cost, not a zero cost',
    claudeCode: 'before 2.1.247, and resumes in 2.1.334 to 2.1.347',
    evidence: { kind: 'verified', note: 'docs/usage-analytics.md, hazards 6 and 11' },
    steps: [
      {
        files: {
          'repo/untracked.jsonl': [
            transcript('untracked', { version: '2.1.200' }).prompt('p1', 0),
            transcript('untracked', { version: '2.1.200' }).turn('t1', 1, {
              tokens: [10, 100, 0, 0]
            })
          ],
          'repo/zeroed.jsonl': [
            transcript('zeroed', { version: '2.1.243' }).prompt('p2', 0),
            transcript('zeroed', { version: '2.1.243' }).turn('t2', 1, { tokens: [20, 200, 0, 0] }),
            transcript('zeroed', { version: '2.1.243' }).costState({
              usd: 0,
              startMinute: 0,
              models: {}
            })
          ]
        },
        expected: expectState({
          sessions: ['untracked', 'zeroed'],
          turnsByEffort: { high: [2, 300] },
          costs: []
        })
      }
    ]
  },
  {
    name: 'dated model names, split replies and local messages do not add tokens',
    claudeCode: '2.1.x',
    evidence: { kind: 'verified', note: 'docs/usage-analytics.md, hazards 7, 8 and 10' },
    steps: [
      {
        files: {
          'repo/alpha.jsonl': [
            session('alpha').prompt('p1', 0),
            session('alpha').turn('t1', 1, { messageId: SPLIT_REPLY, tokens: [10, 1, 0, 0] }),
            session('alpha').turn('t2', 1, { messageId: SPLIT_REPLY, tokens: [10, 100, 0, 0] }),
            session('alpha').turn('t3', 2, { model: '<synthetic>', tokens: [0, 0, 0, 0] }),
            session('alpha').turn('t4', 3, {
              model: 'claude-haiku-4-5-20251001',
              effort: undefined,
              tokens: [5, 50, 0, 0]
            }),
            session('alpha').costState({
              usd: 1.25,
              startMinute: 0,
              models: {
                ...opus(1, [10, 100, 0, 0]),
                'claude-haiku-4-5-20251001': { usd: 0.25, tokens: [5, 50, 0, 0] }
              }
            })
          ]
        },
        expected: expectState({
          sessions: ['alpha'],
          turnsByEffort: { high: [1, 100], 'not recorded': [1, 50] },
          costs: [
            {
              head: 'alpha',
              usd: 1.25,
              tokens: { 'claude-haiku-4-5': [5, 50, 0, 0], 'claude-opus-5': [10, 100, 0, 0] }
            }
          ],
          archive: {
            tokens: { 'claude-haiku-4-5': [5, 50, 0, 0], 'claude-opus-5': [10, 100, 0, 0] }
          }
        })
      }
    ]
  }
]
