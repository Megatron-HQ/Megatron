import type { TranscriptLimits } from '../../transcript-scanner'
import type { Tokens, TranscriptRecord } from './build'

// A string line is written as is, for text that isn't a JSON record. UNREADABLE puts a folder where
// the transcript should be, a read failure every OS reports the same way. null deletes the file.
export const UNREADABLE = 'unreadable'
export type FixtureFile = Array<TranscriptRecord | string> | typeof UNREADABLE | null

type TokensByModel = Record<string, Tokens>

export interface ExpectedState {
  scan: 'complete' | string[] // else one '<issue code> <file>' per file the scan could not read
  sessions: string[]
  skills: string[] // '<name> <trigger type> <main or agent id>'
  mcp: string[] // '<qualified name> <ok, error, denied or no result> <main or agent id>'
  turnsByEffort: Record<string, [turns: number, outputTokens: number]>
  costs: Array<{ head: string; usd: number; tokens: TokensByModel; estimate?: true }>
  archive: {
    skills: number
    mcp: number
    tokens: TokensByModel
    coverage: Array<[start: string, end: string]>
  }
}

export interface CorpusStep {
  files: Record<string, FixtureFile> // by path under projects/, applied over the previous step
  expected: ExpectedState
  // A bug left for its own issue: `expected` is right, and this is what the archive holds today.
  knownGap?: { issue: string; archivedTokens: TokensByModel }
}

export interface CorpusCase {
  name: string
  // The Claude Code versions the shape belongs to. Keep old cases when a newer shape is added.
  claudeCode: string
  // 'verified': seen in real transcripts or a real CLI run, and where that is recorded.
  // 'hypothetical': never seen; it guards against a plausible change or damage.
  evidence: { kind: 'verified' | 'hypothetical'; note: string }
  limits?: TranscriptLimits
  steps: CorpusStep[]
}

// Step n's files are modified at 00:0n on 2 December and scanned at 12:0n.
export function modifiedAt(step: number): Date {
  return new Date(Date.UTC(2026, 11, 2, 0, step))
}
export function scannedAt(step: number): Date {
  return new Date(Date.UTC(2026, 11, 2, 12, step))
}

const FIRST_SCAN_COVERAGE: Array<[string, string]> = [
  ['2026-12-02T00:00:00.000Z', '2026-12-02T12:00:00.001Z']
]

// Only for what a case isn't about: every value a case does exercise is written out in it.
export function expectState(
  state: Partial<Omit<ExpectedState, 'archive'>> & { archive?: Partial<ExpectedState['archive']> }
): ExpectedState {
  return {
    scan: 'complete',
    sessions: [],
    skills: [],
    mcp: [],
    turnsByEffort: {},
    costs: [],
    ...state,
    archive: {
      skills: 0,
      mcp: 0,
      tokens: {},
      coverage: FIRST_SCAN_COVERAGE,
      ...state.archive
    }
  }
}
