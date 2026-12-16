import { queryOptions } from '@tanstack/react-query'

// Measured once per app launch (the CLI run takes seconds and starts MCP servers and hooks),
// then only on Refresh or the skill budget dialog's Check, and never before the one-time
// confirmation. Kept in memory; never written to the index. `always`: this is local IPC, so an
// offline machine must not park it as a paused network request.
//
// The skills list carries the budget verdict built from this run, so every run refreshes it.
export const contextBaselineQuery = queryOptions({
  queryKey: ['context-baseline'],
  queryFn: async ({ client }) => {
    const result = await window.api.getContextBaseline()
    if (result.ok) void client.invalidateQueries({ queryKey: ['skills'] })
    return result
  },
  staleTime: Infinity,
  gcTime: Infinity,
  retry: false,
  networkMode: 'always'
})
