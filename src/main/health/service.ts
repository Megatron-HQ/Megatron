import type { HealthReport, HealthSnoozeDays } from '../../shared/health'
import type { ThemeStore } from '../theme'
import {
  dismissalOf,
  dismissFinding,
  readDismissals,
  restoreFinding,
  settleDismissals
} from './dismissals'
import { buildHealth, type HealthInput } from './findings'

export interface HealthService {
  get: () => Promise<HealthReport>
  dismiss: (id: string, snoozeDays: HealthSnoozeDays | null) => void
  restore: (id: string) => void
}

const DAY_MS = 86_400_000

export function createHealthService({
  store,
  folder,
  read,
  now
}: {
  store: ThemeStore
  // Names the Claude Code folder, so two of them never share what was hidden.
  folder: () => string
  read: () => Promise<HealthInput>
  now: () => Date
}): HealthService {
  // What the window was last sent. Hiding a finding hides these facts, not any found since.
  let sent = new Map<string, string[]>()

  return {
    async get() {
      const input = await read()
      const { findings, omittedFindings, sources, gaps, problemGaps, isSettled } =
        buildHealth(input)
      settleDismissals(store, folder(), findings, (id) => isSettled(id.slice(0, id.indexOf(':'))))
      const dismissals = readDismissals(store, folder())
      const at = now()
      sent = new Map(findings.map(({ id, facts }) => [id, facts]))
      return {
        findings: findings.map(({ facts, ...finding }) => ({
          ...finding,
          dismissal: dismissalOf({ id: finding.id, facts }, dismissals, at)
        })),
        omittedFindings,
        sources,
        gaps,
        problemGaps,
        contextMeasuredAt: input.context?.measuredAt ?? null
      }
    },
    dismiss(id, snoozeDays) {
      const facts = sent.get(id)
      if (facts === undefined) throw new Error('This finding is no longer listed')
      const until =
        snoozeDays === null ? null : new Date(now().getTime() + snoozeDays * DAY_MS).toISOString()
      dismissFinding(store, folder(), { id, facts, until })
    },
    restore: (id) => restoreFinding(store, folder(), id)
  }
}
