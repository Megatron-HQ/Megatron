import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { refreshScanQueries } from '@/lib/refresh-scan-queries'
import { usageHistoryFailure } from '@/lib/usage-history-messages'
import type {
  ChosenBackup,
  UsageHistoryFailure,
  UsageHistoryOutcome,
  UsageHistoryStatus
} from '../../../shared/usage-archive'

const STATUS_QUERY_KEY = ['usage-history-status']

export type UsageHistoryJob = 'back-up' | 'choose' | 'restore' | 'undo' | 'start-fresh'
export type UsageHistoryConfirmation =
  | { kind: 'restore'; backup: Extract<ChosenBackup, { outcome: 'chosen' }> }
  | { kind: 'undo'; createdAt: string }
  | { kind: 'start-fresh' }

export interface UsageHistoryControls {
  status: UsageHistoryStatus | undefined
  job: UsageHistoryJob | null
  confirmation: UsageHistoryConfirmation | null
  notice: { failed: boolean; text: string } | null
  refreshStatus: () => void
  backUp: () => void
  chooseBackup: () => void
  ask: (confirmation: UsageHistoryConfirmation) => void
  confirm: (otherFolderConfirmed: boolean) => void
  cancel: () => void
}

// Shared by Settings and the Usage view's damaged-history notice. `enabled` gates only the status,
// which checks the whole archive file.
export function useUsageHistory(enabled: boolean): UsageHistoryControls {
  const queryClient = useQueryClient()
  const { data: status } = useQuery({
    queryKey: STATUS_QUERY_KEY,
    queryFn: () => window.api.getUsageHistoryStatus(),
    enabled
  })
  const [job, setJob] = useState<UsageHistoryJob | null>(null)
  const [confirmation, setConfirmation] = useState<UsageHistoryConfirmation | null>(null)
  const [notice, setNotice] = useState<UsageHistoryControls['notice']>(null)

  // Closing Settings with the confirmation open gives the chosen file up, so main drops its copy.
  const awaitingRestore = useRef<number | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    awaitingRestore.current =
      confirmation?.kind === 'restore' ? confirmation.backup.selection : null
  }, [confirmation])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (awaitingRestore.current !== null)
        void window.api.discardUsageBackup(awaitingRestore.current)
    }
  }, [])

  const refreshStatus = (): void =>
    void queryClient.invalidateQueries({ queryKey: STATUS_QUERY_KEY })

  async function perform<Result extends { outcome: string }>(
    name: UsageHistoryJob,
    request: () => Promise<Result | UsageHistoryFailure>
  ): Promise<Result | UsageHistoryFailure | null> {
    setJob(name)
    setNotice(null)
    try {
      const result = await request()
      if ('code' in result)
        setNotice({ failed: true, text: usageHistoryFailure(result.code, result.startedFresh) })
      return result
    } catch {
      setNotice({ failed: true, text: usageHistoryFailure('unexpected') })
      return null
    } finally {
      setJob(null)
      refreshStatus()
    }
  }

  async function change(
    name: UsageHistoryJob,
    request: () => Promise<UsageHistoryOutcome>,
    success: string
  ): Promise<void> {
    const result = await perform(name, request)
    if (result && 'code' in result && result.startedFresh) void refreshScanQueries(queryClient)
    if (result?.outcome !== 'done') return
    setConfirmation(null)
    setNotice({ failed: false, text: success })
    void refreshScanQueries(queryClient)
  }

  return {
    status,
    job,
    confirmation,
    notice,
    refreshStatus,
    backUp: () =>
      void perform('back-up', () => window.api.backUpUsageHistory()).then((result) => {
        if (result?.outcome === 'done') setNotice({ failed: false, text: 'Backup saved.' })
      }),
    chooseBackup: () =>
      void perform('choose', () => window.api.chooseUsageBackup()).then((result) => {
        if (result?.outcome !== 'chosen') return
        // Settings was closed while the file was being checked, so nobody will answer.
        if (mounted.current) setConfirmation({ kind: 'restore', backup: result })
        else void window.api.discardUsageBackup(result.selection)
      }),
    ask: (next) => {
      setNotice(null)
      setConfirmation(next)
    },
    confirm: (otherFolderConfirmed) => {
      if (confirmation?.kind === 'restore')
        void change(
          'restore',
          () => window.api.restoreUsageBackup(confirmation.backup.selection, otherFolderConfirmed),
          'Backup restored.'
        )
      else if (confirmation?.kind === 'undo')
        void change(
          'undo',
          () => window.api.undoUsageRestore(confirmation.createdAt),
          'Usage history is back to the earlier copy.'
        )
      else if (confirmation?.kind === 'start-fresh')
        void change(
          'start-fresh',
          () => window.api.startFreshUsageHistory(),
          'Started a new usage history. The damaged file is kept in the data folder.'
        )
    },
    cancel: () => {
      if (confirmation?.kind === 'restore')
        void window.api.discardUsageBackup(confirmation.backup.selection)
      setConfirmation(null)
      setNotice(null)
    }
  }
}
