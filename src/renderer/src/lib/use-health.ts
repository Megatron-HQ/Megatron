import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import type { HealthReport } from '../../../shared/health'

export const HEALTH_QUERY_KEY = ['health']

// Shared by the page and its sidebar, and asked for only while one of them shows.
export function useHealth(): UseQueryResult<HealthReport> {
  return useQuery({ queryKey: HEALTH_QUERY_KEY, queryFn: () => window.api.getHealth() })
}
