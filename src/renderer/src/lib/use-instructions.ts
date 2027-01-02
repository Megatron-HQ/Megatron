import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult
} from '@tanstack/react-query'
import type { InstructionText, InstructionsInspection } from '../../../shared/instructions'
import { CONFIG_QUERY_KEY } from './use-config'

// Under the settings key, so the page's Refresh reads the list and an open file again.
const INSTRUCTIONS_QUERY_KEY = [...CONFIG_QUERY_KEY, 'instructions']

export function useInstructions(
  projectPath: string | null,
  enabled: boolean
): UseQueryResult<InstructionsInspection> {
  return useQuery({
    queryKey: [...INSTRUCTIONS_QUERY_KEY, projectPath],
    queryFn: () => window.api.inspectInstructions(projectPath),
    staleTime: 0,
    refetchOnWindowFocus: 'always',
    enabled
  })
}

export function useInstructionText(
  projectPath: string | null,
  path: string
): UseQueryResult<InstructionText> {
  return useQuery({
    queryKey: [...INSTRUCTIONS_QUERY_KEY, projectPath, path],
    queryFn: () => window.api.readInstruction(projectPath, path),
    staleTime: 0
  })
}

// Hiding them again also drops any note's text this window still holds.
export function useShowAutoMemory(): UseMutationResult<void, Error, boolean> {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (shows: boolean) => window.api.setShowsAutoMemory(shows),
    onSuccess: async (_, shows) => {
      await queryClient.invalidateQueries({ queryKey: INSTRUCTIONS_QUERY_KEY })
      if (!shows) queryClient.removeQueries({ queryKey: INSTRUCTIONS_QUERY_KEY, type: 'inactive' })
    }
  })
}
