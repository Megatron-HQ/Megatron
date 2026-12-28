import { useEffect, useRef, useState } from 'react'
import type { ScanActivity, ScanSummary } from '../../../shared/ipc'
import {
  nextScanActivity,
  isMissingProjectOnlyScan,
  preferScanSummary,
  resolveScanBanner,
  type ScanBannerState
} from '../../../shared/scan-banner'

export function useScanBanner(input: {
  skillsLoaded: boolean
  pluginsLoaded: boolean
  skillCount: number
  pluginCount: number
  reportedSummary: ScanSummary | undefined
  reportedActivity: ScanActivity | null | undefined
}): {
  banner: ScanBannerState
  summary: ScanSummary | undefined
  scanning: boolean
  firstScanFinished: boolean
} {
  const [scanRun, setScanRun] = useState<ScanActivity | null>(null)
  const [lock, setLock] = useState<{ id: number; message: string } | null>(null)
  const [finishedSummary, setFinishedSummary] = useState<ScanSummary | null>(null)
  // Latched: a rescan often follows the first scan at once, and must not take its message away. Any
  // scan can be the first to finish, since the launch scan may fail or find its folder missing.
  const [firstScanFinished, setFirstScanFinished] = useState(false)
  const [now, setNow] = useState(0)
  const closedIds = useRef(new Set<number>())
  const scanRunRef = useRef<ScanActivity | null>(null)

  const latestRunId = useRef(0)

  function beginRun(activity: ScanActivity): void {
    if (closedIds.current.has(activity.id) || activity.id < latestRunId.current) return
    const next = nextScanActivity(scanRunRef.current, activity)
    if (next === null) return
    const starting = scanRunRef.current?.id !== next.id
    scanRunRef.current = next
    latestRunId.current = next.id
    if (starting) setFinishedSummary(null)
    setNow(Date.now())
    setScanRun(next)
  }

  useEffect(() => window.api.onScanStarted(beginRun), [])

  useEffect(
    () =>
      window.api.onScanComplete((finished) => {
        closedIds.current.add(finished.id)
        if (finished.summary.outcome === 'complete') setFirstScanFinished(true)
        if (finished.id < latestRunId.current) return
        latestRunId.current = finished.id
        scanRunRef.current = null
        setScanRun(null)
        setFinishedSummary(finished.summary)
      }),
    []
  )

  useEffect(() => {
    const activity = input.reportedActivity
    if (!activity) return
    const timer = window.setTimeout(() => beginRun(activity), 0)
    return () => window.clearTimeout(timer)
  }, [input.reportedActivity])

  useEffect(() => {
    if (!scanRun?.isStartup) return
    const delay = scanRun.startedAt + scanRun.revealMs - Date.now()
    if (delay <= 0) return
    const timer = window.setTimeout(() => setNow(Date.now()), delay)
    return () => window.clearTimeout(timer)
  }, [scanRun])

  const applicableLock = scanRun && lock?.id === scanRun.id ? lock.message : null
  const summary = scanRun
    ? input.reportedSummary
    : preferScanSummary(finishedSummary, input.reportedSummary)
  const decision = resolveScanBanner({
    scanning: scanRun !== null,
    isStartup: scanRun?.isStartup ?? summary?.isStartup ?? false,
    elapsedMs: scanRun === null || now === 0 ? 0 : now - scanRun.startedAt,
    skillsLoaded: input.skillsLoaded,
    pluginsLoaded: input.pluginsLoaded,
    skillCount: input.skillCount,
    pluginCount: input.pluginCount,
    lockedMessage: applicableLock,
    hasPriorWarning:
      summary !== undefined && summary.outcome !== 'complete' && !isMissingProjectOnlyScan(summary),
    revealMs: scanRun?.revealMs
  })

  if (scanRun && decision.lockedMessage && decision.lockedMessage !== applicableLock) {
    setLock({ id: scanRun.id, message: decision.lockedMessage })
  } else if (!scanRun && lock !== null) {
    setLock(null)
  }

  return { banner: decision.state, summary, scanning: scanRun !== null, firstScanFinished }
}
