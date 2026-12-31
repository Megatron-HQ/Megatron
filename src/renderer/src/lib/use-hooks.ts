import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import type { HooksInspection } from '../../../shared/hook-inspector'
import { CONFIG_QUERY_KEY } from './use-config'

// Under the settings key, so the page's Refresh reads both again. Hooks change without a scan too.
export function useHooks(
  projectPath: string | null,
  enabled: boolean
): UseQueryResult<HooksInspection> {
  return useQuery({
    queryKey: [...CONFIG_QUERY_KEY, 'hooks', projectPath],
    queryFn: () => window.api.inspectHooks(projectPath),
    staleTime: 0,
    refetchOnWindowFocus: 'always',
    enabled
  })
}
