import { HEALTH_FINDING_ID, type HealthDismissal } from '../../shared/health'
import type { ThemeStore } from '../theme'

// What the user acknowledged or snoozed (docs/health.md). It lives in preferences, not the index,
// so it survives a rebuild, and holds hashes only: no path, name or message.
export interface StoredDismissal {
  id: string
  // The facts the finding held then. One that isn't here brings the finding back.
  facts: string[]
  until: string | null
}
interface Observed {
  id: string
  facts: string[]
}

const MAX_DISMISSALS = 1000
const MAX_FACTS = 10_000
const FACT = /^[0-9a-f]{16}$/

function isStoredDismissal(entry: unknown): entry is StoredDismissal {
  if (typeof entry !== 'object' || entry === null) return false
  const { id, facts, until } = entry as Record<string, unknown>
  return (
    typeof id === 'string' &&
    HEALTH_FINDING_ID.test(id) &&
    Array.isArray(facts) &&
    facts.length > 0 &&
    facts.length <= MAX_FACTS &&
    facts.every((fact) => typeof fact === 'string' && FACT.test(fact)) &&
    (until === null || (typeof until === 'string' && Number.isFinite(Date.parse(until))))
  )
}

function readAll(store: ThemeStore): Record<string, unknown> {
  const stored: unknown = store.get('healthDismissals')
  return typeof stored === 'object' && stored !== null && !Array.isArray(stored)
    ? (stored as Record<string, unknown>)
    : {}
}

function write(store: ThemeStore, folder: string, dismissals: StoredDismissal[]): void {
  store.set('healthDismissals', { ...readAll(store), [folder]: dismissals } as Record<
    string,
    StoredDismissal[]
  >)
}

export function readDismissals(store: ThemeStore, folder: string): StoredDismissal[] {
  const stored = readAll(store)[folder]
  if (!Array.isArray(stored)) return []
  const byId = new Map<string, StoredDismissal>()
  for (const entry of stored as unknown[]) {
    if (!isStoredDismissal(entry) || byId.has(entry.id)) continue
    byId.set(entry.id, entry)
    if (byId.size === MAX_DISMISSALS) break
  }
  return [...byId.values()]
}

export function dismissFinding(
  store: ThemeStore,
  folder: string,
  dismissal: StoredDismissal
): void {
  const others = readDismissals(store, folder).filter(({ id }) => id !== dismissal.id)
  if (others.length >= MAX_DISMISSALS || dismissal.facts.length > MAX_FACTS)
    throw new Error('Too many hidden findings')
  write(store, folder, [...others, dismissal])
}

export function restoreFinding(store: ThemeStore, folder: string, id: string): void {
  write(
    store,
    folder,
    readDismissals(store, folder).filter((dismissal) => dismissal.id !== id)
  )
}

export function dismissalOf(
  finding: Observed,
  stored: StoredDismissal[],
  now: Date
): HealthDismissal | null {
  const dismissal = stored.find(({ id }) => id === finding.id)
  if (!dismissal) return null
  if (dismissal.until !== null && Date.parse(dismissal.until) <= now.getTime()) return null
  const known = new Set(dismissal.facts)
  return finding.facts.every((fact) => known.has(fact)) ? { until: dismissal.until } : null
}

// Drops what is no longer found, so a problem that comes back is shown again. `isSettled` says
// whether the last scan could have found it: a source that wasn't read proves nothing.
export function settleDismissals(
  store: ThemeStore,
  folder: string,
  findings: Observed[],
  isSettled: (id: string) => boolean
): void {
  const stored = readDismissals(store, folder)
  const found = new Map(findings.map(({ id, facts }) => [id, new Set(facts)]))
  const settled = stored.flatMap((dismissal) => {
    if (!isSettled(dismissal.id)) return [dismissal]
    const facts = dismissal.facts.filter((fact) => found.get(dismissal.id)?.has(fact))
    return facts.length === 0 ? [] : [{ ...dismissal, facts }]
  })
  const kept = (dismissals: StoredDismissal[]): number =>
    dismissals.reduce((total, { facts }) => total + facts.length, 0)
  if (kept(settled) !== kept(stored)) write(store, folder, settled)
}
