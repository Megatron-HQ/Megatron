import { keepPreviousData, useQuery, type UseQueryResult } from '@tanstack/react-query'
import type { UsageReport, UsageReportRequest } from '../../../shared/usage-report'
import { reportPeriodOf, type ReportSettings } from './reports-view'

// With its request, because an older report stays on screen until the next one is ready.
export interface ReportResult {
  request: UsageReportRequest
  report: UsageReport
}

export function useUsageReport(
  settings: ReportSettings,
  enabled: boolean
): UseQueryResult<ReportResult> {
  const { groupBy, project } = settings
  const period = reportPeriodOf(settings, new Date())
  const request = period && { period, groupBy, project }
  return useQuery({
    queryKey: ['usage', 'report', request],
    queryFn: async () => ({
      request: request!,
      report: await window.api.getUsageReport(request!)
    }),
    enabled: enabled && request !== null,
    placeholderData: keepPreviousData
  })
}
