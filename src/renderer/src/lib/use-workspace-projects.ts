import { useMemo } from 'react'
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import type { ProjectActivityList } from '../../../shared/ipc'
import { listWorkspaceProjects, type WorkspaceProject } from '../../../shared/project-workspace'
import type { UsageProjectCatalog } from '../../../shared/usage-projects'
import { labelProjects } from './project-view'
import { useUsageProjects } from './use-usage-projects'

export interface WorkspaceProjects {
  // Undefined until both the folders and the hidden ones are known: a hidden project must not show
  // for a moment as an ordinary one.
  list: { projects: WorkspaceProject[]; catalog: UsageProjectCatalog } | undefined
  isError: boolean
  retry: () => void
}

export function useWorkspaceProjects(): WorkspaceProjects {
  const catalogQuery = useUsageProjects()
  const hiddenQuery = useQuery({
    queryKey: ['hiddenProjects'],
    queryFn: () => window.api.listHiddenProjects()
  })
  const catalog = catalogQuery.data
  const hidden = hiddenQuery.data
  const list = useMemo(
    () =>
      catalog &&
      hidden && { catalog, projects: labelProjects(listWorkspaceProjects(catalog, hidden)) },
    [catalog, hidden]
  )
  return {
    list,
    isError: list === undefined && (catalogQuery.isError || hiddenQuery.isError),
    retry: () => {
      void catalogQuery.refetch()
      void hiddenQuery.refetch()
    }
  }
}

// Under `projects`, so every scan and folder change reads it again.
export function useProjectActivity(): UseQueryResult<ProjectActivityList> {
  return useQuery({
    queryKey: ['projects', 'activity'],
    queryFn: () => window.api.getProjectActivity()
  })
}
