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

const sourceWithCost = [
  ...sourceRecords,
  source.costState({ usd: 2, startMinute: 0, models: opus(2, [10, 200, 1000, 40]) })
]

const alphaBeforeRestart = [
  session('alpha').prompt('p1', 0),
  session('alpha').turn('t1', 1, { tokens: [10, 100, 0, 0] }),
  session('alpha').costState({ usd: 5, startMinute: 0, models: opus(5, [10, 100, 0, 0]) })
]

// One unbroken range: from the first step's oldest file to the scan of the given step.
const coveredThrough = (step: number): Array<[string, string]> => [
  ['2026-12-02T00:00:00.000Z', `2026-12-02T12:0${step}:00.001Z`]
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
          archive: { skills: 1, tokens: { 'claude-opus-5': [30, 350, 1500, 40] }, usd: 3.5 }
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
          archive: { skills: 1, tokens: { 'claude-opus-5': [45, 450, 1000, 40] }, usd: 4.5 }
        })
      },
      {
        files: { 'repo/source.jsonl': null },
        // Without the source the index can only estimate from the largest branch. The archive knows
        // what each branch started from, so its totals stay exact.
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
            usd: 4.5,
            coverage: coveredThrough(1)
          }
        })
      },
      {
        // fork-a goes on: $1.50 more.
        files: {
          'repo/fork-a.jsonl': [
            ...copied(sourceRecords, 'fork-a'),
            session('fork-a').turn('a1', 5, { tokens: [20, 150, 0, 0] }),
            session('fork-a').turn('a2', 9, { tokens: [10, 150, 0, 0] }),
            session('fork-a').costState({
              usd: 5,
              startMinute: 0,
              models: opus(5, [40, 500, 1000, 40])
            })
          ]
        },
        expected: expectState({
          sessions: ['fork-a', 'fork-b'],
          skills: ['review autonomous main'],
          turnsByEffort: { high: [4, 600] },
          costs: [
            {
              head: 'fork-a',
              usd: 5,
              tokens: { 'claude-opus-5': [40, 500, 1000, 40] },
              estimate: true
            }
          ],
          archive: {
            skills: 1,
            tokens: { 'claude-opus-5': [55, 600, 1000, 40] },
            usd: 6,
            coverage: coveredThrough(2)
          }
        })
      }
    ]
  },
  {
    // source $2, fork-a $1.50, fork-b $1, then $1 more in fork-b.
    name: 'the last fork left keeps the cost of the sessions deleted before it',
    claudeCode: '2.1.247 and later',
    evidence: { kind: 'verified', note: 'docs/usage-analytics.md, hazard 3' },
    steps: [
      {
        files: {
          'repo/source.jsonl': sourceWithCost,
          'repo/fork-a.jsonl': branch('fork-a', 'a1', 3.5, [20, 150, 0, 0], [30, 350, 1000, 40]),
          'repo/fork-b.jsonl': branch('fork-b', 'b1', 3, [15, 100, 0, 0], [25, 300, 1000, 40])
        },
        expected: expectState({
          sessions: ['fork-a', 'fork-b', 'source'],
          skills: ['review autonomous main'],
          turnsByEffort: { high: [3, 450] },
          costs: [{ head: 'fork-a', usd: 4.5, tokens: { 'claude-opus-5': [45, 450, 1000, 40] } }],
          archive: { skills: 1, tokens: { 'claude-opus-5': [45, 450, 1000, 40] }, usd: 4.5 }
        })
      },
      {
        files: { 'repo/source.jsonl': null, 'repo/fork-a.jsonl': null },
        expected: expectState({
          sessions: ['fork-b'],
          skills: ['review autonomous main'],
          turnsByEffort: { high: [2, 300] },
          costs: [{ head: 'fork-b', usd: 3, tokens: { 'claude-opus-5': [25, 300, 1000, 40] } }],
          archive: {
            skills: 1,
            tokens: { 'claude-opus-5': [45, 450, 1000, 40] },
            usd: 4.5,
            coverage: coveredThrough(1)
          }
        })
      },
      {
        files: {
          'repo/fork-b.jsonl': [
            ...copied(sourceRecords, 'fork-b'),
            session('fork-b').turn('b1', 5, { tokens: [15, 100, 0, 0] }),
            session('fork-b').turn('b2', 9, { tokens: [5, 100, 0, 0] }),
            session('fork-b').costState({
              usd: 4,
              startMinute: 0,
              models: opus(4, [30, 400, 1000, 40])
            })
          ]
        },
        expected: expectState({
          sessions: ['fork-b'],
          skills: ['review autonomous main'],
          turnsByEffort: { high: [3, 400] },
          costs: [{ head: 'fork-b', usd: 4, tokens: { 'claude-opus-5': [30, 400, 1000, 40] } }],
          archive: {
            skills: 1,
            tokens: { 'claude-opus-5': [50, 550, 1000, 40] },
            usd: 5.5,
            coverage: coveredThrough(2)
          }
        })
      }
    ]
  },
  {
    // source $2, fork-b $1, then $8 more in the source: neither counter contains the other.
    name: 'a source that went on after its fork keeps both exact in the archive',
    claudeCode: '2.1.247 and later',
    evidence: { kind: 'hypothetical', note: 'follows from docs/usage-analytics.md, hazard 3' },
    steps: [
      {
        files: {
          'repo/source.jsonl': sourceWithCost,
          'repo/fork-b.jsonl': branch('fork-b', 'b1', 3, [15, 100, 0, 0], [25, 300, 1000, 40])
        },
        expected: expectState({
          sessions: ['fork-b', 'source'],
          skills: ['review autonomous main'],
          turnsByEffort: { high: [2, 300] },
          costs: [{ head: 'fork-b', usd: 3, tokens: { 'claude-opus-5': [25, 300, 1000, 40] } }],
          archive: { skills: 1, tokens: { 'claude-opus-5': [25, 300, 1000, 40] }, usd: 3 }
        })
      },
      {
        files: {
          'repo/source.jsonl': [
            ...sourceRecords,
            source.turn('t2', 9, { tokens: [20, 800, 0, 0] }),
            source.costState({ usd: 10, startMinute: 0, models: opus(10, [30, 1000, 1000, 40]) })
          ]
        },
        expected: expectState({
          sessions: ['fork-b', 'source'],
          skills: ['review autonomous main'],
          turnsByEffort: { high: [3, 1100] },
          costs: [
            {
              head: 'source',
              usd: 10,
              tokens: { 'claude-opus-5': [30, 1000, 1000, 40] },
              estimate: true
            }
          ],
          archive: {
            skills: 1,
            tokens: { 'claude-opus-5': [45, 1100, 1000, 40] },
            usd: 11,
            coverage: coveredThrough(1)
          }
        })
      }
    ]
  },
  {
    // Nothing left on disk says that fork-b started from the source's $2. The two could share all of
    // the smaller counter, so the source is assumed to be inside fork-b: here, exactly right.
    name: 'a fork first read after its source was deleted never counts the start twice',
    claudeCode: '2.1.247 and later',
    evidence: { kind: 'hypothetical', note: 'follows from docs/usage-analytics.md, hazard 3' },
    steps: [
      {
        files: {
          'repo/source.jsonl': sourceWithCost,
          'repo/fork-a.jsonl': branch('fork-a', 'a1', 3.5, [20, 150, 0, 0], [30, 350, 1000, 40])
        },
        expected: expectState({
          sessions: ['fork-a', 'source'],
          skills: ['review autonomous main'],
          turnsByEffort: { high: [2, 350] },
          costs: [{ head: 'fork-a', usd: 3.5, tokens: { 'claude-opus-5': [30, 350, 1000, 40] } }],
          archive: { skills: 1, tokens: { 'claude-opus-5': [30, 350, 1000, 40] }, usd: 3.5 }
        })
      },
      {
        files: {
          'repo/source.jsonl': null,
          'repo/fork-b.jsonl': branch('fork-b', 'b1', 3, [15, 100, 0, 0], [25, 300, 1000, 40])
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
            usd: 4.5,
            coverage: coveredThrough(1)
          }
        })
      }
    ]
  },
  {
    name: 'a continued session whose counter restarted is added to the one before it',
    claudeCode: '2.1.334 to 2.1.349',
    evidence: {
      kind: 'verified',
      note: 'docs/usage-analytics.md, hazard 11: one local session (2026-12-25)'
    },
    steps: [
      {
        files: {
          'repo/source.jsonl': [...sourceWithCost, source.continuedIn('next')],
          'repo/next.jsonl': [
            ...copied(sourceRecords, 'next'),
            session('next').turn('n1', 65, { tokens: [20, 300, 0, 0] }),
            session('next').costState({ usd: 3, startMinute: 60, models: opus(3, [20, 300, 0, 0]) })
          ]
        },
        expected: expectState({
          sessions: ['next', 'source'],
          skills: ['review autonomous main'],
          turnsByEffort: { high: [2, 500] },
          costs: [{ head: 'next', usd: 5, tokens: { 'claude-opus-5': [30, 500, 1000, 40] } }],
          archive: { skills: 1, tokens: { 'claude-opus-5': [30, 500, 1000, 40] }, usd: 5 }
        })
      }
    ]
  },
  {
    // Megatron read $5 before the restart, so the archive can add what came after it.
    name: 'a counter that restarts between two scans keeps what the first one read',
    claudeCode: '2.1.334 to 2.1.349',
    evidence: {
      kind: 'hypothetical',
      note: 'restarts are verified (hazard 11); no restarted transcript held an earlier counter'
    },
    steps: [
      {
        files: { 'repo/alpha.jsonl': alphaBeforeRestart },
        expected: expectState({
          sessions: ['alpha'],
          turnsByEffort: { high: [1, 100] },
          costs: [{ head: 'alpha', usd: 5, tokens: { 'claude-opus-5': [10, 100, 0, 0] } }],
          archive: { tokens: { 'claude-opus-5': [10, 100, 0, 0] }, usd: 5 }
        })
      },
      {
        files: {
          'repo/alpha.jsonl': [
            ...alphaBeforeRestart,
            session('alpha').turn('t2', 65, { tokens: [20, 50, 0, 0] }),
            session('alpha').costState({
              usd: 1,
              startMinute: 60,
              models: opus(1, [20, 50, 0, 0])
            })
          ]
        },
        expected: expectState({
          sessions: ['alpha'],
          turnsByEffort: { high: [2, 150] },
          costs: [{ head: 'alpha', usd: 1, tokens: { 'claude-opus-5': [20, 50, 0, 0] } }],
          archive: {
            tokens: { 'claude-opus-5': [30, 150, 0, 0] },
            usd: 6,
            coverage: coveredThrough(1)
          }
        })
      },
      {
        files: {
          'repo/alpha.jsonl': [
            ...alphaBeforeRestart,
            session('alpha').turn('t2', 65, { tokens: [20, 50, 0, 0] }),
            session('alpha').costState({ usd: 0, startMinute: 90, models: {} })
          ]
        },
        expected: expectState({
          sessions: ['alpha'],
          turnsByEffort: { high: [2, 150] },
          archive: {
            tokens: { 'claude-opus-5': [30, 150, 0, 0] },
            usd: 6,
            coverage: coveredThrough(2)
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
          archive: { skills: 1, tokens: { 'claude-opus-5': [30, 500, 1000, 40] }, usd: 5 }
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
          archive: { tokens: { 'claude-opus-5': [20, 300, 0, 0] }, usd: 3 }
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
          archive: { tokens: { 'claude-opus-5': [30, 300, 0, 0] }, usd: 3 }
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
            tokens: { 'claude-haiku-4-5': [5, 50, 0, 0], 'claude-opus-5': [10, 100, 0, 0] },
            usd: 1.25
          }
        })
      }
    ]
  }
]
