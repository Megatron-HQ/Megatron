import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import type { ConfigInspection } from '../../../shared/config-inspector'

export const CONFIG_QUERY_KEY = ['config']

// Settings files change without a scan, so every visit to the page and every return to the window
// reads them again.
export function useConfig(
  projectPath: string | null,
  enabled = true
): UseQueryResult<ConfigInspection> {
  return useQuery({
    queryKey: [...CONFIG_QUERY_KEY, projectPath],
    queryFn: () => window.api.inspectConfig(projectPath),
    staleTime: 0,
    refetchOnWindowFocus: 'always',
    enabled
  })
}
