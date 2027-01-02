import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { SidebarFrame } from '@/components/SidebarFrame'
import { CommandPalette } from '@/components/CommandPalette'
import { OnboardingDialog } from '@/components/onboarding/OnboardingDialog'
import { PluginActionToasts, type PluginActionToast } from '@/components/PluginActionToasts'
import { QuitDialog } from '@/components/QuitDialog'
import { PluginSidebar } from '@/components/PluginSidebar'
import { AgentSidebar } from '@/components/AgentSidebar'
import { McpSidebar } from '@/components/McpSidebar'
import { McpCheckDialog } from '@/components/McpCheckDialog'
import { ScreenTransition } from '@/components/ScreenTransition'
import { SettingsDialog } from '@/components/settings/SettingsDialog'
import type { SettingsTarget } from '@/lib/settings-target'
import { ScanStatusBanner, ScanUpdatingBanner } from '@/components/ScanStatus'
import { ClaudeFolderBanner } from '@/components/ClaudeFolder'
import { useScanBanner } from '@/lib/use-scan-banner'
import { HEALTH_QUERY_KEY } from '@/lib/use-health'
import { USAGE_PROJECTS_QUERY_KEY } from '@/lib/use-usage-projects'
import { refreshScanQueries } from '@/lib/refresh-scan-queries'
import { Sidebar } from '@/components/Sidebar'
import { UsageSidebar, type UsagePanel } from '@/components/UsageSidebar'
import { initialReportSettings } from '@/lib/reports-view'
import { ConfigurationSidebar } from '@/components/ConfigurationSidebar'
import { OverviewSidebar } from '@/components/OverviewSidebar'
import { ProjectSidebar } from '@/components/ProjectSidebar'
import type { ProjectFilter } from '@/lib/project-view'
import { offeredProject, type ConfigPanel } from '@/lib/config-view'
import type { HealthFilter, HealthLevel } from '@/lib/health-view'
import {
  SkillInvocationDialog,
  type SkillInvocationSelection
} from '@/components/usage/SkillInvocationDialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { SpotlightRing } from '@/components/whats-new/SpotlightRing'
import { WhatsNewCard } from '@/components/whats-new/WhatsNewCard'
import { useWhatsNew } from '@/lib/use-whats-new'
import {
  WHATS_NEW_ANCHOR_PANELS,
  WHATS_NEW_SIDEBAR_ANCHORS,
  WhatsNewDotsContext
} from '@/lib/whats-new'
import type { WhatsNewAction } from '../../shared/whats-new'
import { navigationTargetFor, type NavigationTarget } from '../../shared/navigation-target'
import type { HealthFinding, HealthTarget } from '../../shared/health'
import { pluginKey } from '../../shared/resource'
import { TREE_WIDTH_DEFAULT } from '@/lib/file-tree'
import {
  createPluginRows,
  pluginRowKey,
  type PluginContext,
  type PluginFilter
} from '@/lib/plugin-filter'
import { agentListRows, matchesAgentFilter, type AgentFilter } from '@/lib/agent-filter'
import { matchesMcpFilter, type McpFilter } from '@/lib/mcp-filter'
import { isWithinProjectPath, normalizeProjectPath } from '../../shared/project-path'
import { matchesFilter, type SourceFilter } from '@/lib/source-filter'
import {
  createProjectAvailabilityResolver,
  createProjectLabelResolver,
  projectDisplayLabels
} from '@/lib/project-tree'
import { Announcements } from '@/components/Announcements'
import { ProjectLabelContext } from '@/lib/use-project-label'
import { useScreenFocus } from '@/lib/screen-focus'
import { SkillDetail } from './views/SkillDetail'
import { SkillInventory } from './views/SkillInventory'
import { SkillFileViewer } from './views/SkillFileViewer'
import { AgentDetail } from './views/AgentDetail'
import { AgentInventory } from './views/AgentInventory'
import { PluginDetail } from './views/PluginDetail'
import { PluginInventory } from './views/PluginInventory'
import { McpDetail } from './views/McpDetail'
import { McpInventory } from './views/McpInventory'
import { UsageView, type ActivityWindowKey } from './views/UsageView'
import { ConfigurationView } from './views/ConfigurationView'
import { OverviewView } from './views/OverviewView'
import {
  ProjectDetail,
  PROJECT_USAGE_LINK,
  type ProjectInventoryLists
} from './views/ProjectDetail'
import { ProjectInventory } from './views/ProjectInventory'
import type {
  AppSection,
  ContextBudget,
  CostWindowKey,
  GrantChangeResult,
  SettingsPane,
  SkippedGrant,
  SkillStatsWindowKey,
  ThemePreference,
  PluginUpdateProgress,
  ProjectFolder,
  PluginRow,
  QuitState,
  SkillsListResult
} from '../../shared/ipc'

type View =
  { kind: 'list' } | { kind: 'detail'; skillId: number } | { kind: 'files'; skillId: number }

type PluginView =
  { kind: 'list' } | { kind: 'detail'; name: string; marketplace: string; context?: PluginContext }
type McpView = { kind: 'list' } | { kind: 'detail'; id: string }
type AgentView = { kind: 'list' } | { kind: 'detail'; key: string }
type ProjectView = { kind: 'list' } | { kind: 'detail'; id: string }
// Where Back leads from a detail page: its own list, the project, Overview or Usage panel that opened
// it, or that panel's invocation dialog.
type BackTarget = 'inventory' | 'overview' | 'project' | 'usage' | 'usage-dialog'

// Real value always arrives from the listSkills IPC round-trip almost immediately; this only
// covers the brief pre-response instant.
const DEFAULT_CONTEXT_BUDGET: ContextBudget = {
  used: 0,
  measured: null,
  excludedTokens: 0,
  excludedCount: 0,
  userInvocableOnlyTokens: 0,
  userInvocableOnlyCount: 0
}
const SUCCESS_TOAST_DURATION_MS = 3_000
const ACTION_TOAST_DURATION_MS = 12_000
const MAX_SUCCESS_TOASTS = 3

function App(): React.JSX.Element {
  const queryClient = useQueryClient()
  const [themePreference, setThemePreference] = useState<ThemePreference>(() =>
    window.api.getInitialTheme()
  )
  const [version] = useState(() => window.api.getVersion())
  const [home] = useState(() => window.api.getHomePath())
  const [filter, setFilter] = useState<SourceFilter>({ kind: 'all' })
  // Counts the filters someone picked in any section. A filter that snaps back because its project
  // went away is not a move to another list.
  const [filterPicks, setFilterPicks] = useState(0)
  const [view, setView] = useState<View>({ kind: 'list' })
  const [section, setSection] = useState<AppSection>(() => window.api.getInitialSection())
  const [pluginView, setPluginView] = useState<PluginView>({ kind: 'list' })
  const [pluginFilter, setPluginFilter] = useState<PluginFilter>({ kind: 'all' })
  const [skillExpandedProjects, setSkillExpandedProjects] = useState(() => new Set(['$projects']))
  const [pluginExpandedProjects, setPluginExpandedProjects] = useState(() => new Set(['$projects']))
  const [agentView, setAgentView] = useState<AgentView>({ kind: 'list' })
  const [agentFilter, setAgentFilter] = useState<AgentFilter>({ kind: 'all' })
  const [agentExpandedProjects, setAgentExpandedProjects] = useState(() => new Set(['$projects']))
  const [projectView, setProjectView] = useState<ProjectView>({ kind: 'list' })
  const [projectFilter, setProjectFilter] = useState<ProjectFilter>('all')
  const [projectUsageWindow, setProjectUsageWindow] = useState<ActivityWindowKey>('30d')
  // What was opened from a project's page, for Back to return to.
  // By the kind of page opened: each section keeps its own open page, and so its own way back.
  const [openedFromProject, setOpenedFromProject] = useState<
    Partial<Record<NavigationTarget['kind'], { projectId: string; itemKey: string }>>
  >({})
  const [returnProjectItem, setReturnProjectItem] = useState<string | null>(null)
  const [mcpView, setMcpView] = useState<McpView>({ kind: 'list' })
  const [mcpFilter, setMcpFilter] = useState<McpFilter>({ kind: 'all' })
  const [mcpAddOpen, setMcpAddOpen] = useState(false)
  const [mcpExpandedProjects, setMcpExpandedProjects] = useState(() => new Set(['$projects']))
  const [mcpCheckConfirmed, setMcpCheckConfirmed] = useState(() =>
    window.api.getInitialMcpCheckConfirmed()
  )
  // undefined: no confirmation open. null: the general check. A path: that project's check.
  const [mcpCheckTarget, setMcpCheckTarget] = useState<string | null | undefined>(undefined)
  const [mcpCheckError, setMcpCheckError] = useState<{
    projectPath: string | null
    message: string
  } | null>(null)
  const [usagePanel, setUsagePanel] = useState<UsagePanel>('activity')
  const [usageProjectId, setUsageProjectId] = useState<string | null>(null)
  const [usageActivityWindow, setUsageActivityWindow] = useState<ActivityWindowKey>('30d')
  const [usageTokenWindow, setUsageTokenWindow] = useState<SkillStatsWindowKey>('30d')
  const [usageCalendarYear, setUsageCalendarYear] = useState(() => new Date().getFullYear())
  const [usageReportSettings, setUsageReportSettings] = useState(() =>
    initialReportSettings(new Date())
  )
  const [usageCostWindow, setUsageCostWindow] = useState<CostWindowKey>('30d')
  const [usageModelWindow, setUsageModelWindow] = useState<SkillStatsWindowKey>('30d')
  const [usageSkillWindow, setUsageSkillWindow] = useState<SkillStatsWindowKey>('30d')
  const [usageMcpWindow, setUsageMcpWindow] = useState<SkillStatsWindowKey>('30d')
  const [skillInvocationSelection, setSkillInvocationSelection] =
    useState<SkillInvocationSelection | null>(null)
  const [skillInvocationOpen, setSkillInvocationOpen] = useState(false)
  const [skillBackTarget, setSkillBackTarget] = useState<BackTarget>('inventory')
  const [agentBackTarget, setAgentBackTarget] = useState<BackTarget>('inventory')
  const [mcpBackTarget, setMcpBackTarget] = useState<BackTarget>('inventory')
  const [pluginBackTarget, setPluginBackTarget] = useState<BackTarget>('inventory')
  const [configPanel, setConfigPanel] = useState<ConfigPanel>('settings')
  const [configProject, setConfigProject] = useState<string | null>(null)
  const [healthFilter, setHealthFilter] = useState<HealthFilter>({ kind: 'all' })
  const [healthLevel, setHealthLevel] = useState<HealthLevel>('all')
  // The finding whose resource is open, for Back to return to.
  const [openedFindingId, setOpenedFindingId] = useState<string | null>(null)
  const [returnFindingId, setReturnFindingId] = useState<string | null>(null)
  // The row Back left from, so the list it returns to focuses it and scrolls it into view.
  // Only Back sets these; a filter or section change clears them, so every other route to a list
  // starts at row 0.
  const [returnSkillId, setReturnSkillId] = useState<number | null>(null)
  const [returnAgentKey, setReturnAgentKey] = useState<string | null>(null)
  const [returnPluginKey, setReturnPluginKey] = useState<string | null>(null)
  const [returnProjectId, setReturnProjectId] = useState<string | null>(null)
  const [returnMcpId, setReturnMcpId] = useState<string | null>(null)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  // App never unmounts, so Settings reopens on the pane it was left on, for this session only.
  const [settingsPane, setSettingsPane] = useState<SettingsPane>('general')
  const [settingsTarget, setSettingsTarget] = useState<SettingsTarget | null>(null)
  const [onboardingOpen, setOnboardingOpen] = useState(() => window.api.getInitialOnboarding())
  const [treeWidth, setTreeWidth] = useState(TREE_WIDTH_DEFAULT)
  const [pluginActionToasts, setPluginActionToasts] = useState<PluginActionToast[]>([])
  const whatsNew = useWhatsNew()
  const whatsNewCardRef = useRef<HTMLElement>(null)
  const [firstScanSettled, setFirstScanSettled] = useState(false)
  const nextToastId = useRef(0)
  const [pluginUpdateProgress, setPluginUpdateProgress] = useState<
    Record<string, PluginUpdateProgress>
  >({})
  useEffect(
    () =>
      window.api.onPluginUpdateProgress((progress) => {
        const key = pluginKey(progress.input.name, progress.input.marketplace)
        setPluginUpdateProgress((current) => ({ ...current, [key]: progress }))
      }),
    []
  )

  const {
    data,
    isPending: skillsPending,
    isError: skillsError,
    refetch: retrySkills
  } = useQuery({
    queryKey: ['skills'],
    queryFn: () => window.api.listSkills(),
    refetchInterval: (query) => (query.state.data?.scanComplete ? false : 750)
  })

  const { data: foldersData } = useQuery({
    queryKey: ['folders'],
    queryFn: () => window.api.listAllowedPaths()
  })
  const { data: projectsData } = useQuery({
    queryKey: ['projects'],
    queryFn: () => window.api.listProjects()
  })
  const { data: hiddenProjects = [] } = useQuery({
    queryKey: ['hiddenProjects'],
    queryFn: () => window.api.listHiddenProjects()
  })

  const {
    data: pluginsData,
    isPending: pluginsPending,
    isError: pluginsError,
    refetch: retryPlugins
  } = useQuery({
    queryKey: ['plugins'],
    queryFn: () => window.api.listPlugins()
  })

  const {
    data: agentsData,
    isPending: agentsPending,
    isError: agentsError,
    refetch: retryAgents
  } = useQuery({
    queryKey: ['agents'],
    queryFn: () => window.api.listAgents()
  })
  // Reads every known run, so only while the section or its sidebar can show.
  const { data: agentActivity, isError: agentActivityError } = useQuery({
    queryKey: ['agent-activity'],
    queryFn: () => window.api.getAgentActivity(),
    enabled: section === 'agents'
  })

  const {
    data: mcpData,
    isPending: mcpPending,
    isError: mcpError,
    refetch: retryMcp
  } = useQuery({
    queryKey: ['mcp-servers'],
    queryFn: () => window.api.listMcpServers()
  })

  const { data: claudeFolder } = useQuery({
    queryKey: ['claudeFolder'],
    queryFn: () => window.api.getClaudeFolder()
  })
  useEffect(
    () =>
      window.api.onClaudeFolderState((status) =>
        queryClient.setQueryData(['claudeFolder'], status)
      ),
    [queryClient]
  )
  // While the folder is paused or switching, no scan runs, so its banner replaces the scan's.
  const folderHoldsScans = claudeFolder !== undefined && claudeFolder.state !== 'ok'

  const { data: updateState } = useQuery({
    queryKey: ['updates'],
    queryFn: () => window.api.getUpdateState()
  })
  useEffect(
    () => window.api.onUpdateState((state) => queryClient.setQueryData(['updates'], state)),
    [queryClient]
  )
  const [quitState, setQuitState] = useState<QuitState | null>(null)
  useEffect(() => window.api.onQuitState(setQuitState), [])

  const updateNotice =
    updateState?.status === 'ready'
      ? 'Update ready'
      : updateState?.status === 'manual'
        ? 'Update available'
        : null

  useEffect(
    () =>
      window.api.onScanComplete(({ summary }) => {
        const previousProjects = queryClient.getQueryData<ProjectFolder[]>(['projects']) ?? []
        const previousSkills = queryClient.getQueryData<SkillsListResult>(['skills'])?.skills ?? []
        void refreshScanQueries(queryClient, false, summary).then(() => {
          const projects = queryClient.getQueryData<ProjectFolder[]>(['projects']) ?? []
          const skills = queryClient.getQueryData<SkillsListResult>(['skills'])?.skills
          const plugins = queryClient.getQueryData<PluginRow[]>(['plugins'])
          const disappeared = (path: string): boolean =>
            previousProjects.some(
              (entry) => normalizeProjectPath(entry.path) === normalizeProjectPath(path)
            ) &&
            !projects.some(
              (entry) => normalizeProjectPath(entry.path) === normalizeProjectPath(path)
            )
          setView((current) => {
            if (current.kind === 'list' || skills === undefined) return current
            const previousRoot = previousSkills.find(
              (skill) => skill.id === current.skillId
            )?.project_root
            return !skills.some((skill) => skill.id === current.skillId) ||
              (previousRoot && disappeared(previousRoot))
              ? { kind: 'list' }
              : current
          })
          setPluginView((current) => {
            if (current.kind === 'list' || plugins === undefined) return current
            const plugin = plugins.find(
              (plugin) => plugin.name === current.name && plugin.marketplace === current.marketplace
            )
            const context = current.context
            return !plugin ||
              (context?.kind === 'project' &&
                (disappeared(context.path) ||
                  !plugin.installs.some(
                    (install) =>
                      install.project_path !== null &&
                      normalizeProjectPath(install.project_path) ===
                        normalizeProjectPath(context.path)
                  )))
              ? { kind: 'list' }
              : current
          })
        })
      }),
    [queryClient]
  )

  useEffect(
    () =>
      window.api.onScanProgress(({ source }) => {
        if (source.name === 'archiveTokens' || source.name === 'archivePrompts') {
          void queryClient.invalidateQueries({ queryKey: ['usage'] }, { cancelRefetch: false })
        }
      }),
    [queryClient]
  )

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      // The palette or Settings would stack over the active modal and compete for focus.
      if (onboardingOpen || mcpAddOpen) return
      // `!event.repeat` — a held Cmd+K otherwise toggles the palette on every
      // key-repeat, landing it open or closed at random depending on parity.
      if (event.key === 'k' && (event.metaKey || event.ctrlKey) && !event.repeat) {
        event.preventDefault()
        setPaletteOpen((open) => !open)
      }
      if (event.key === ',' && (event.metaKey || event.ctrlKey) && !event.repeat) {
        event.preventDefault()
        setSettingsTarget(null)
        setSettingsOpen((open) => !open)
      }
      // The What's new card never takes focus on its own; F6 is how a keyboard user reaches it.
      if (event.key === 'F6' && whatsNewCardRef.current) {
        event.preventDefault()
        whatsNewCardRef.current.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onboardingOpen, mcpAddOpen])

  useEffect(() => {
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
    const applyTheme = (): void => {
      const useDarkTheme =
        themePreference === 'dark' || (themePreference === 'system' && mediaQuery.matches)
      document.documentElement.classList.toggle('dark', useDarkTheme)
    }

    applyTheme()
    mediaQuery.addEventListener('change', applyTheme)
    return () => mediaQuery.removeEventListener('change', applyTheme)
  }, [themePreference])

  const skills = useMemo(() => data?.skills ?? [], [data])
  const folders = useMemo(() => foldersData ?? [], [foldersData])
  const projectCatalog = useMemo(() => projectsData ?? [], [projectsData])
  const projectAvailability = useMemo(
    () => createProjectAvailabilityResolver(projectCatalog, folders),
    [projectCatalog, folders]
  )
  const selectedMcpProject = mcpFilter.kind === 'projects' ? (mcpFilter.projectPath ?? null) : null
  const mcpAddProjects = useMemo(() => {
    const paths = new Map<string, string>()
    const candidates = [
      ...folders.map((folder) => folder.path),
      ...projectCatalog.map((project) => project.path),
      ...(selectedMcpProject ? [selectedMcpProject] : [])
    ]
    for (const path of candidates) {
      const status = projectAvailability(path)
      if (
        (status === undefined || status === 'available') &&
        folders.some((folder) => isWithinProjectPath(path, folder.path))
      ) {
        paths.set(normalizeProjectPath(path), path)
      }
    }
    return [...paths.values()].sort((first, second) => first.localeCompare(second))
  }, [folders, projectCatalog, projectAvailability, selectedMcpProject])
  const plugins = useMemo(() => pluginsData ?? [], [pluginsData])
  const agents = useMemo(() => agentsData ?? [], [agentsData])
  const agentRows = useMemo(
    () => agentListRows(agents, agentActivity, pluginsData),
    [agents, agentActivity, pluginsData]
  )
  const mcpServers = useMemo(() => mcpData?.servers ?? [], [mcpData])
  const projectInventory = useMemo<ProjectInventoryLists | undefined>(
    () =>
      data && agentsData && pluginsData && mcpData
        ? { skills, agents: agentRows, agentFiles: agents, plugins, mcpServers }
        : undefined,
    [data, agentsData, pluginsData, mcpData, skills, agentRows, agents, plugins, mcpServers]
  )
  const projectLabels = useMemo(
    () =>
      projectDisplayLabels([
        ...projectCatalog
          .filter((project) => project.kind === 'repository')
          .map((project) => project.path),
        ...skills.flatMap((skill) => (skill.project_root ? [skill.project_root] : [])),
        ...agents.flatMap((agent) => (agent.project_path ? [agent.project_path] : [])),
        ...plugins.flatMap((plugin) =>
          plugin.installs.flatMap((install) => (install.project_path ? [install.project_path] : []))
        ),
        ...mcpServers.flatMap((server) => server.projectPaths)
      ]),
    [projectCatalog, skills, agents, plugins, mcpServers]
  )
  const scanComplete = data?.scanComplete ?? false
  const resolveProjectLabel = useMemo(
    () => createProjectLabelResolver(projectLabels, folders),
    [projectLabels, folders]
  )
  // Latched: the card waits for the launch scan, but a later rescan must not hide it again.
  if (scanComplete && !firstScanSettled) setFirstScanSettled(true)
  const contextBudget = data?.contextBudget ?? DEFAULT_CONTEXT_BUDGET
  const usesSince = data?.usesSince ?? null
  const {
    banner: scanBanner,
    summary: scanBannerSummary,
    scanning,
    firstScanFinished
  } = useScanBanner({
    skillsLoaded: !skillsPending,
    pluginsLoaded: !pluginsPending,
    skillCount: skills.length,
    pluginCount: plugins.length,
    reportedSummary: data?.scanSummary,
    reportedActivity: data?.scanActivity
  })

  const filteredSkills = useMemo(
    () => skills.filter((skill) => matchesFilter(skill, filter)),
    [skills, filter]
  )

  const filteredPlugins = useMemo(
    () => createPluginRows(plugins, pluginFilter, projectCatalog, skills, projectLabels),
    [plugins, pluginFilter, projectCatalog, skills, projectLabels]
  )

  function handleFilterChange(next: SourceFilter): void {
    setReturnSkillId(null)
    setView({ kind: 'list' })
    setFilter(next)
    setFilterPicks((picks) => picks + 1)
  }

  const mcpCheck = useMutation({
    mutationFn: (projectPath: string | null) =>
      window.api.checkMcpConnections(projectPath ?? undefined),
    onSuccess: (result, projectPath) => {
      if (!result.ok) {
        setMcpCheckError({ projectPath, message: result.error })
        return
      }
      setMcpCheckError(null)
      void queryClient.invalidateQueries({ queryKey: ['mcp-servers'] })
      void queryClient.invalidateQueries({ queryKey: ['mcp-detail'] })
    },
    onError: (error, projectPath) =>
      setMcpCheckError({
        projectPath,
        message: error instanceof Error ? error.message : String(error)
      })
  })
  const mcpCheckingPath = mcpCheck.isPending ? (mcpCheck.variables ?? null) : undefined

  // The check starts the user's servers, so the first one waits for a one-time confirmation.
  function requestMcpCheck(projectPath: string | null): void {
    if (mcpCheck.isPending) return
    if (mcpCheckConfirmed) mcpCheck.mutate(projectPath)
    else setMcpCheckTarget(projectPath)
  }

  function confirmMcpCheck(): void {
    const target = mcpCheckTarget
    setMcpCheckTarget(undefined)
    if (target === undefined) return
    setMcpCheckConfirmed(true)
    void window.api.confirmMcpCheck()
    mcpCheck.mutate(target)
  }

  const filteredMcpServers = useMemo(
    () => mcpServers.filter((server) => matchesMcpFilter(server, mcpFilter)),
    [mcpServers, mcpFilter]
  )

  const filteredAgents = useMemo(
    () => agentRows.filter((row) => matchesAgentFilter(row, agentFilter)),
    [agentRows, agentFilter]
  )

  function handleAgentFilterChange(next: AgentFilter): void {
    setReturnAgentKey(null)
    setAgentView({ kind: 'list' })
    setAgentFilter(next)
    setFilterPicks((picks) => picks + 1)
  }

  function openAgentDetail(key: string, backTarget: BackTarget): void {
    setAgentBackTarget(backTarget)
    setReturnAgentKey(null)
    setAgentView({ kind: 'detail', key })
  }

  function leaveAgentDetail(): void {
    setAgentView({ kind: 'list' })
    if (agentBackTarget === 'overview') return returnToOverview()
    if (agentBackTarget === 'project') return returnToProject('agent')
    if (agentView.kind === 'detail') setReturnAgentKey(agentView.key)
  }

  function handleMcpFilterChange(next: McpFilter): void {
    setReturnMcpId(null)
    setMcpView({ kind: 'list' })
    setMcpFilter(next)
    setFilterPicks((picks) => picks + 1)
  }

  function openMcpDetail(id: string, backTarget: BackTarget): void {
    setMcpBackTarget(backTarget)
    setReturnMcpId(null)
    setMcpView({ kind: 'detail', id })
  }

  function handleMcpAdded(
    { serverId, message }: { serverId: string; message: string },
    projectPath: string | null
  ): void {
    void queryClient.invalidateQueries({ queryKey: ['mcp-servers'] })
    void queryClient.invalidateQueries({ queryKey: ['mcp-detail', serverId] })
    openMcpDetail(serverId, 'inventory')
    showPluginActionToast(message, {
      label: 'Check connection',
      run: () => requestMcpCheck(projectPath)
    })
  }

  function returnToOverview(): void {
    handleSectionChange('overview')
    setReturnFindingId(openedFindingId)
  }

  function retryInventory(): void {
    for (const retry of [retrySkills, retryAgents, retryPlugins, retryMcp]) void retry()
  }

  function returnToProject(kind: NavigationTarget['kind']): void {
    handleSectionChange('projects')
    const origin = openedFromProject[kind]
    if (origin === undefined) return
    // The user may have opened another project since.
    setProjectView({ kind: 'detail', id: origin.projectId })
    setReturnProjectItem(origin.itemKey)
  }

  function openProject(id: string): void {
    setReturnProjectId(null)
    setReturnProjectItem(null)
    setProjectView({ kind: 'detail', id })
  }

  function leaveProjectDetail(): void {
    setProjectView({ kind: 'list' })
    setReturnProjectItem(null)
    if (projectView.kind === 'detail') setReturnProjectId(projectView.id)
  }

  function handleProjectFilterChange(next: ProjectFilter): void {
    setReturnProjectId(null)
    setProjectView({ kind: 'list' })
    setProjectFilter(next)
    setFilterPicks((picks) => picks + 1)
  }

  function openFromProject(target: NavigationTarget, itemKey: string): void {
    if (projectView.kind === 'detail') {
      const origin = { projectId: projectView.id, itemKey }
      setOpenedFromProject((current) => ({ ...current, [target.kind]: origin }))
    }
    openTarget(target, 'project')
  }

  function openUsageFromProject(): void {
    if (projectView.kind !== 'detail') return
    handleSectionChange('usage')
    setUsageProjectId(projectView.id)
    setUsagePanel('activity')
    setUsageActivityWindow(projectUsageWindow)
    setUsageTokenWindow(projectUsageWindow)
    setUsageCostWindow(projectUsageWindow)
  }

  function leaveProjectUsage(): void {
    if (usageProjectId === null) return
    handleSectionChange('projects')
    openProject(usageProjectId)
    setProjectUsageWindow(usageActivityWindow)
    setReturnProjectItem(PROJECT_USAGE_LINK)
  }

  function showAllUsage(panel: UsagePanel): void {
    setUsageProjectId(null)
    setUsagePanel(panel)
  }

  function leaveMcpDetail(): void {
    setMcpView({ kind: 'list' })
    if (mcpBackTarget === 'overview') return returnToOverview()
    if (mcpBackTarget === 'project') return returnToProject('mcp')
    if (mcpBackTarget === 'usage') {
      setUsagePanel('mcp')
      handleSectionChange('usage')
      return
    }
    if (mcpView.kind === 'detail') setReturnMcpId(mcpView.id)
  }

  function handlePluginFilterChange(next: PluginFilter): void {
    setReturnPluginKey(null)
    setPluginView({ kind: 'list' })
    setPluginFilter(next)
    setFilterPicks((picks) => picks + 1)
  }

  function openDetail(skillId: number, backTarget: BackTarget): void {
    setSkillBackTarget(backTarget)
    handleSectionChange('skills')
    setView({ kind: 'detail', skillId })
  }

  function openConfiguration(panel: ConfigPanel, project: string | null): void {
    setConfigPanel(panel)
    setConfigProject(project)
    handleSectionChange('configuration')
  }

  // Opens anything from outside its own list, switching section first. The filter is cleared, or
  // Back would land on a narrowed list without what was just opened. Rows of a list skip this and
  // open their page directly, so Back returns to the same filtered list.
  function openTarget(target: NavigationTarget, backTarget: BackTarget = 'inventory'): void {
    switch (target.kind) {
      case 'skill':
        setFilter({ kind: 'all' })
        openDetail(target.skillId, backTarget)
        break
      case 'agent':
        handleSectionChange('agents')
        setAgentFilter({ kind: 'all' })
        openAgentDetail(target.key, backTarget)
        break
      case 'plugin':
        handleSectionChange('plugins')
        setPluginFilter({ kind: 'all' })
        openPluginDetail(target.name, target.marketplace, undefined, backTarget)
        break
      case 'mcp':
        handleSectionChange('mcp')
        setMcpFilter({ kind: 'all' })
        openMcpDetail(target.serverId, backTarget)
        break
      case 'section':
        handleSectionChange(target.section)
        if (target.section === 'skills') setView({ kind: 'list' })
        if (target.section === 'agents') setAgentView({ kind: 'list' })
        if (target.section === 'projects') setProjectView({ kind: 'list' })
        if (target.section === 'plugins') setPluginView({ kind: 'list' })
        if (target.section === 'mcp') setMcpView({ kind: 'list' })
        break
      case 'project':
        handleSectionChange('projects')
        setProjectFilter('all')
        openProject(target.id)
        break
      case 'hooks':
        openConfiguration('hooks', target.project)
        break
      case 'settings':
        openSettings(target.pane)
    }
  }

  function destinationOf(target: HealthTarget): NavigationTarget | null {
    return target.kind === 'resource'
      ? navigationTargetFor(target.ref, { skills, agents, plugins, mcpServers })
      : target
  }

  function openFindingFromProject(target: HealthTarget, itemKey: string): boolean {
    const destination = destinationOf(target)
    if (destination === null) return false
    openFromProject(destination, itemKey)
    return true
  }

  // False when what the finding is about has gone since.
  async function openFinding({ id, target }: HealthFinding): Promise<boolean> {
    const destination = destinationOf(target)
    if (destination === null) return false
    setOpenedFindingId(id)
    openTarget(destination, 'overview')
    return true
  }

  function showSkillInvocations(selection: SkillInvocationSelection): void {
    setSkillInvocationSelection(selection)
    setSkillInvocationOpen(true)
  }

  function changeSkillWindow(windowKey: SkillStatsWindowKey): void {
    setSkillInvocationOpen(false)
    setSkillInvocationSelection(null)
    setUsageSkillWindow(windowKey)
  }

  function navigateSkillDetail(skillId: number): void {
    setFilter({ kind: 'all' })
    setView({ kind: 'detail', skillId })
  }

  function leaveSkillDetail(): void {
    if (skillBackTarget === 'inventory' && view.kind !== 'list') setReturnSkillId(view.skillId)
    setView({ kind: 'list' })
    if (skillBackTarget === 'overview') return returnToOverview()
    if (skillBackTarget === 'project') return returnToProject('skill')
    if (skillBackTarget !== 'inventory') {
      setUsagePanel('skills')
      handleSectionChange('usage')
      if (skillBackTarget === 'usage-dialog') setSkillInvocationOpen(true)
    }
  }

  function handleSectionChange(next: AppSection): void {
    setUsageProjectId(null)
    setReturnSkillId(null)
    setReturnAgentKey(null)
    setReturnPluginKey(null)
    setReturnMcpId(null)
    setReturnFindingId(null)
    setReturnProjectId(null)
    setReturnProjectItem(null)
    setMcpAddOpen(false)
    setSection(next)
    void window.api.setLastSection(next)
  }

  function openPluginDetail(
    name: string,
    marketplace: string,
    context?: PluginContext,
    backTarget: BackTarget = 'inventory'
  ): void {
    setPluginBackTarget(backTarget)
    setReturnPluginKey(null)
    setPluginView({ kind: 'detail', name, marketplace, context })
  }

  function leavePluginDetail(): void {
    // Hiding a folder leaves a plugin page that may not be the one on screen.
    if (section === 'plugins' && pluginBackTarget !== 'inventory') {
      setPluginView({ kind: 'list' })
      return pluginBackTarget === 'project' ? returnToProject('plugin') : returnToOverview()
    }
    if (pluginView.kind === 'detail')
      setReturnPluginKey(
        pluginRowKey(pluginView.name, pluginView.marketplace, pluginView.context ?? { kind: 'all' })
      )
    setPluginView({ kind: 'list' })
  }

  function handleViewSkillsForPlugin(pluginName: string): void {
    handleSectionChange('skills')
    setFilter({ kind: 'plugin', pluginName })
    setView({ kind: 'list' })
  }

  // Without a pane, Settings opens where it was left; a target focuses one group's caption.
  function openSettings(pane?: SettingsPane, target?: SettingsTarget): void {
    if (pane) setSettingsPane(pane)
    setSettingsTarget(target ?? null)
    setSettingsOpen(true)
  }

  function manageFolders(): void {
    openSettings('claude-code', 'project-folders')
  }

  function handleThemeChange(next: ThemePreference): void {
    setThemePreference(next)
    void window.api.setTheme(next)
  }

  // The scan that a change of folders starts ends much later. Until then the last health report would
  // vouch for a folder it never covered; one read now says that a scan is running.
  function forgetProjectStates(): void {
    void queryClient.resetQueries({ queryKey: HEALTH_QUERY_KEY })
    void queryClient.invalidateQueries({ queryKey: USAGE_PROJECTS_QUERY_KEY })
  }

  async function applyGrantChange(change: Promise<GrantChangeResult>): Promise<SkippedGrant[]> {
    const result = await change
    await queryClient.cancelQueries({ queryKey: ['folders'] })
    queryClient.setQueryData(['folders'], result.folders)
    void queryClient.invalidateQueries({ queryKey: ['skills'] })
    void queryClient.invalidateQueries({ queryKey: ['projects'] })
    // Picking a hidden folder, or one inside it, shows it again.
    void queryClient.invalidateQueries({ queryKey: ['hiddenProjects'] })
    forgetProjectStates()
    return result.skipped
  }

  // A target aims the picker at a folder main listed; main falls back when it can't.
  function handleAddFolders(target?: string): Promise<SkippedGrant[]> {
    return applyGrantChange(window.api.pickAndAddFolders(target))
  }

  // The rows go when the rescan main starts reports back; the toast says where to undo it.
  async function handleHideFolder(path: string): Promise<void> {
    queryClient.setQueryData(['hiddenProjects'], await window.api.hideProject(path))
    if (pluginView.kind === 'detail') {
      const plugin = plugins.find(
        (row) => row.name === pluginView.name && row.marketplace === pluginView.marketplace
      )
      const hidden = (projectPath: string | null): boolean =>
        projectPath !== null && isWithinProjectPath(projectPath, path)
      if (
        (pluginView.context?.kind === 'project' && hidden(pluginView.context.path)) ||
        (plugin !== undefined && plugin.installs.every((install) => hidden(install.project_path)))
      )
        leavePluginDetail()
    }
    showPluginActionToast(
      `Hid ${resolveProjectLabel(path)}. Show it again from Settings › Project folders.`
    )
  }

  // A sidebar menu item has no row of its own to carry an error state the way Settings' Hide
  // buttons do, so a refusal from main (a folder that left the catalog since) becomes a toast.
  function handleHideProjectFromSidebar(path: string): void {
    handleHideFolder(path).catch((error: unknown) => {
      console.error('Hiding a project folder failed', error)
      showPluginActionToast(`Couldn't hide ${resolveProjectLabel(path)}. Try again after a rescan.`)
    })
  }

  async function handleShowFolder(path: string): Promise<void> {
    const hidden = await window.api.showProject(path)
    forgetProjectStates()
    queryClient.setQueryData(['hiddenProjects'], hidden)
  }

  function handleNarrowFolder(path: string): Promise<SkippedGrant[]> {
    return applyGrantChange(window.api.narrowAllowedPath(path))
  }

  async function handleRevokeFolder(path: string): Promise<void> {
    const remaining = await window.api.revokeAllowedPath(path)
    await queryClient.cancelQueries({ queryKey: ['folders'] })
    queryClient.setQueryData(['folders'], remaining)
    void queryClient.invalidateQueries({ queryKey: ['agents'] })
    // Sidebar filters snap to a remaining row on their own once the tree rebuilds.
    const covered = (selectedPath: string): boolean =>
      remaining.some((folder) => isWithinProjectPath(selectedPath, folder.path))
    if (
      pluginView.kind === 'detail' &&
      pluginView.context?.kind === 'project' &&
      !covered(pluginView.context.path)
    )
      setPluginView({ kind: 'list' })
    void queryClient.invalidateQueries({ queryKey: ['skills'] })
    void queryClient.invalidateQueries({ queryKey: ['projects'] })
    forgetProjectStates()
  }

  function finishOnboarding(): void {
    setOnboardingOpen(false)
    void window.api.setOnboardingDone()
    setFilter({ kind: 'all' })
    setView({ kind: 'list' })
    handleSectionChange('skills')
  }

  function showWhatsNewAction(action: WhatsNewAction): void {
    const anchor = action.kind === 'palette' ? undefined : action.anchor
    whatsNew.dismiss(anchor)
    if (action.kind === 'palette') setPaletteOpen(true)
    else openTarget(action)
    const panel = action.kind === 'section' && anchor ? WHATS_NEW_ANCHOR_PANELS[anchor] : null
    if (panel) setUsagePanel(panel)
    if (anchor) whatsNew.startSpotlight(anchor)
  }

  // Anything modal, or a toast in the same corner, hides the card until it is gone again.
  const whatsNewVisible =
    whatsNew.releases.length > 0 &&
    firstScanSettled &&
    !onboardingOpen &&
    !settingsOpen &&
    !paletteOpen &&
    !(section === 'mcp' && mcpView.kind === 'list' && mcpAddOpen) &&
    mcpCheckTarget === undefined &&
    quitState === null &&
    !(section === 'usage' && skillInvocationOpen) &&
    pluginActionToasts.length === 0

  function showPluginActionToast(message: string, action?: PluginActionToast['action']): void {
    const id = nextToastId.current++
    setPluginActionToasts((toasts) =>
      [...toasts, { id, message, action }].slice(-MAX_SUCCESS_TOASTS)
    )
    window.setTimeout(
      () => setPluginActionToasts((toasts) => toasts.filter((toast) => toast.id !== id)),
      action ? ACTION_TOAST_DURATION_MS : SUCCESS_TOAST_DURATION_MS
    )
  }

  // A collapsed rail previews another section's sidebar on hover; a pick there (a filter or a Usage
  // panel) is a choice of that section, so it switches the page first. Snaps and tree expansion
  // are bookkeeping, not picks, and never switch.
  function pickIn<T>(target: AppSection, apply: (value: T) => void): (value: T) => void {
    return (value) => {
      if (target !== section) handleSectionChange(target)
      apply(value)
    }
  }

  const renderSidebar = (target: AppSection): React.ReactNode =>
    target === 'overview' ? (
      <OverviewSidebar filter={healthFilter} onFilterChange={pickIn(target, setHealthFilter)} />
    ) : target === 'projects' ? (
      <ProjectSidebar
        filter={projectFilter}
        onFilterChange={pickIn(target, handleProjectFilterChange)}
      />
    ) : target === 'skills' ? (
      <Sidebar
        filter={filter}
        onFilterChange={pickIn(target, handleFilterChange)}
        onFilterSnap={setFilter}
        contextBudget={contextBudget}
        onSelectSkill={(skillId) => openTarget({ kind: 'skill', skillId })}
        skills={skills}
        folders={folders}
        projectCatalog={projectCatalog}
        home={home}
        expandedProjects={skillExpandedProjects}
        setExpandedProjects={setSkillExpandedProjects}
        onHideProject={handleHideProjectFromSidebar}
      />
    ) : target === 'agents' ? (
      <AgentSidebar
        agents={agentRows}
        folders={folders}
        projectCatalog={projectCatalog}
        home={home}
        expandedProjects={agentExpandedProjects}
        setExpandedProjects={setAgentExpandedProjects}
        filter={agentFilter}
        onFilterChange={pickIn(target, handleAgentFilterChange)}
        onFilterSnap={setAgentFilter}
        onHideProject={handleHideProjectFromSidebar}
      />
    ) : target === 'plugins' ? (
      <PluginSidebar
        plugins={plugins}
        folders={folders}
        projectCatalog={projectCatalog}
        home={home}
        expandedProjects={pluginExpandedProjects}
        setExpandedProjects={setPluginExpandedProjects}
        filter={pluginFilter}
        onFilterChange={pickIn(target, handlePluginFilterChange)}
        onFilterSnap={setPluginFilter}
        onHideProject={handleHideProjectFromSidebar}
      />
    ) : target === 'mcp' ? (
      <McpSidebar
        servers={mcpServers}
        folders={folders}
        projectCatalog={projectCatalog}
        home={home}
        expandedProjects={mcpExpandedProjects}
        setExpandedProjects={setMcpExpandedProjects}
        filter={mcpFilter}
        onFilterChange={pickIn(target, handleMcpFilterChange)}
        onFilterSnap={setMcpFilter}
        onHideProject={handleHideProjectFromSidebar}
      />
    ) : target === 'configuration' ? (
      <ConfigurationSidebar
        panel={configPanel}
        onPanelChange={pickIn(target, setConfigPanel)}
        projects={projectCatalog}
        project={configProject}
        onProjectChange={pickIn(target, setConfigProject)}
      />
    ) : (
      <UsageSidebar panel={usagePanel} onPanelChange={pickIn(target, showAllUsage)} />
    )

  const shownConfigProject = offeredProject(configProject, projectCatalog)

  const content =
    section === 'overview' ? (
      <OverviewView
        filter={healthFilter}
        level={healthLevel}
        onLevelChange={setHealthLevel}
        counts={[
          { section: 'skills', label: 'Skills', count: data ? skills.length : null },
          { section: 'agents', label: 'Agents', count: agentsData ? agentRows.length : null },
          { section: 'plugins', label: 'Plugins', count: pluginsData ? plugins.length : null },
          { section: 'mcp', label: 'MCP servers', count: mcpData ? mcpServers.length : null }
        ]}
        lastScanAt={scanBannerSummary?.completedAt ?? null}
        scanning={scanning || !scanComplete}
        onOpenSection={(target) => openTarget({ kind: 'section', section: target })}
        onOpenFinding={openFinding}
        onOpenSearch={() => setPaletteOpen(true)}
        onHidden={(message, undo) => showPluginActionToast(message, { label: 'Undo', run: undo })}
        returnFindingId={returnFindingId}
      />
    ) : section === 'projects' ? (
      projectView.kind === 'detail' ? (
        <ProjectDetail
          id={projectView.id}
          inventory={projectInventory}
          inventoryError={skillsError || agentsError || pluginsError || mcpError}
          onRetryInventory={retryInventory}
          projectCatalog={projectCatalog}
          scanning={scanning || !scanComplete}
          usageWindow={projectUsageWindow}
          onUsageWindowChange={setProjectUsageWindow}
          onBack={leaveProjectDetail}
          onOpenItem={openFromProject}
          onOpenFinding={openFindingFromProject}
          onOpenProject={openProject}
          onOpenConfiguration={openConfiguration}
          onOpenUsage={openUsageFromProject}
          onAddFolders={handleAddFolders}
          onHideFolder={handleHideFolder}
          onManageFolders={manageFolders}
          returnItemKey={returnProjectItem}
        />
      ) : (
        <ProjectInventory
          filter={projectFilter}
          scanning={scanning || !scanComplete}
          onSelect={openProject}
          onOpenSearch={() => setPaletteOpen(true)}
          onManageFolders={manageFolders}
          restoreFocusId={returnProjectId}
        />
      )
    ) : section === 'configuration' ? (
      <ConfigurationView
        panel={configPanel}
        project={shownConfigProject}
        onManageFolders={manageFolders}
        onOpenProject={(id) => openTarget({ kind: 'project', id })}
        onOpenSearch={() => setPaletteOpen(true)}
      />
    ) : section === 'skills' ? (
      view.kind === 'detail' ? (
        <SkillDetail
          skillId={view.skillId}
          summary={skills.find((skill) => skill.id === view.skillId)}
          usesSince={usesSince}
          onBack={leaveSkillDetail}
          backLabel={skillBackTarget === 'project' ? 'Back to project' : undefined}
          onViewFiles={() => setView({ kind: 'files', skillId: view.skillId })}
          onNavigate={navigateSkillDetail}
        />
      ) : view.kind === 'files' ? (
        <SkillFileViewer
          skillId={view.skillId}
          summary={skills.find((skill) => skill.id === view.skillId)}
          treeWidth={treeWidth}
          onTreeWidthChange={setTreeWidth}
          onBack={() => setView({ kind: 'detail', skillId: view.skillId })}
        />
      ) : skillsError ? (
        <div
          role="alert"
          className="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-muted-foreground"
        >
          <p>Could not load skills.</p>
          <button
            type="button"
            className="rounded-[2px] underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => void retrySkills()}
          >
            Retry
          </button>
        </div>
      ) : (
        <SkillInventory
          availability={
            filter.kind === 'project' ? projectAvailability(filter.projectRoot) : undefined
          }
          skills={filteredSkills}
          usesSince={usesSince}
          loading={!skills.length && !scanComplete}
          filter={filter}
          onSelect={(skillId) => openDetail(skillId, 'inventory')}
          onOpenSearch={() => setPaletteOpen(true)}
          onManageFolders={manageFolders}
          onGrantFolder={handleAddFolders}
          onHideFolder={handleHideFolder}
          restoreFocusId={returnSkillId}
        />
      )
    ) : section === 'agents' ? (
      agentView.kind === 'detail' ? (
        <AgentDetail
          agentKey={agentView.key}
          row={agentRows.find((row) => row.key === agentView.key)}
          loading={agentsPending}
          onBack={leaveAgentDetail}
          onOpenPlugin={(name, marketplace) => openTarget({ kind: 'plugin', name, marketplace })}
        />
      ) : agentsError ? (
        <div
          role="alert"
          className="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-muted-foreground"
        >
          <p>Could not load agents.</p>
          <button
            type="button"
            className="rounded-[2px] underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => void retryAgents()}
          >
            Retry
          </button>
        </div>
      ) : (
        <AgentInventory
          availability={
            agentFilter.kind === 'projects' && agentFilter.projectPath
              ? projectAvailability(agentFilter.projectPath)
              : undefined
          }
          agents={filteredAgents}
          others={agentFilter.kind === 'all' ? (agentActivity?.others ?? []) : []}
          loading={agentsPending || (!agents.length && !scanComplete)}
          activityFailed={agentActivityError}
          filter={agentFilter}
          runsSince={agentActivity?.runsSince ?? null}
          onSelect={(key) => openAgentDetail(key, 'inventory')}
          onOpenSearch={() => setPaletteOpen(true)}
          onAddFolders={handleAddFolders}
          onHideFolder={handleHideFolder}
          onManageFolders={manageFolders}
          restoreFocusKey={returnAgentKey}
        />
      )
    ) : section === 'plugins' ? (
      pluginView.kind === 'detail' ? (
        <PluginDetail
          name={pluginView.name}
          marketplace={pluginView.marketplace}
          updateProgress={pluginUpdateProgress[pluginKey(pluginView.name, pluginView.marketplace)]}
          context={pluginView.context}
          availability={
            pluginView.context?.kind === 'project'
              ? projectAvailability(pluginView.context.path)
              : undefined
          }
          onBack={leavePluginDetail}
          backLabel={pluginBackTarget === 'project' ? 'Back to project' : undefined}
          onViewSkills={handleViewSkillsForPlugin}
          folders={folders}
          onActionSuccess={showPluginActionToast}
          onAddFolders={handleAddFolders}
          onHideFolder={handleHideFolder}
          onManageFolders={manageFolders}
        />
      ) : pluginsError ? (
        <div
          role="alert"
          className="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-muted-foreground"
        >
          <p>Could not load plugins.</p>
          <button
            type="button"
            className="rounded-[2px] underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => void retryPlugins()}
          >
            Retry
          </button>
        </div>
      ) : (
        <PluginInventory
          availability={
            pluginFilter.kind === 'projects'
              ? projectAvailability(pluginFilter.projectPath)
              : undefined
          }
          plugins={filteredPlugins}
          loading={pluginsPending}
          filter={pluginFilter}
          folders={folders}
          onSelect={(plugin) => openPluginDetail(plugin.name, plugin.marketplace, plugin.context)}
          onOpenSearch={() => setPaletteOpen(true)}
          onAddFolders={handleAddFolders}
          onHideFolder={handleHideFolder}
          onManageFolders={manageFolders}
          restoreFocusKey={returnPluginKey}
        />
      )
    ) : section === 'mcp' ? (
      mcpView.kind === 'detail' ? (
        <McpDetail
          id={mcpView.id}
          summary={mcpServers.find((server) => server.id === mcpView.id)}
          onBack={leaveMcpDetail}
          backLabel={mcpBackTarget === 'project' ? 'Back to project' : undefined}
          projectAvailability={projectAvailability}
          onCheckProject={requestMcpCheck}
          checkingProject={typeof mcpCheckingPath === 'string' ? mcpCheckingPath : null}
          projectCheckError={
            mcpCheckError && mcpCheckError.projectPath !== null ? mcpCheckError : null
          }
          onActionSuccess={showPluginActionToast}
          onOpenPlugin={(name, marketplace) => openTarget({ kind: 'plugin', name, marketplace })}
          onServerGone={leaveMcpDetail}
          onAddFolders={handleAddFolders}
          onHideFolder={handleHideFolder}
          onManageFolders={manageFolders}
        />
      ) : mcpError ? (
        <div
          role="alert"
          className="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-muted-foreground"
        >
          <p>Could not load MCP servers.</p>
          <button
            type="button"
            className="rounded-[2px] underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => void retryMcp()}
          >
            Retry
          </button>
        </div>
      ) : (
        <McpInventory
          addDialog={{
            projectPath: selectedMcpProject,
            projects: mcpAddProjects,
            onOpenChange: setMcpAddOpen,
            onAdd: (input) => window.api.addMcpServer(input),
            onAdded: handleMcpAdded
          }}
          availability={
            mcpFilter.kind === 'projects' && mcpFilter.projectPath
              ? projectAvailability(mcpFilter.projectPath)
              : undefined
          }
          servers={filteredMcpServers}
          loading={mcpPending}
          filter={mcpFilter}
          callsSince={mcpData?.callsSince ?? null}
          lastCheckedAt={mcpData?.lastCheckedAt ?? null}
          checking={mcpCheckingPath === null}
          checkError={mcpCheckError?.projectPath === null ? mcpCheckError.message : null}
          onCheckConnections={() => requestMcpCheck(null)}
          onSelect={(server) => openMcpDetail(server.id, 'inventory')}
          onOpenSearch={() => setPaletteOpen(true)}
          onAddFolders={handleAddFolders}
          onHideFolder={handleHideFolder}
          onManageFolders={manageFolders}
          restoreFocusId={returnMcpId}
        />
      )
    ) : (
      <UsageView
        panel={usagePanel}
        projectId={usageProjectId}
        onBackToProject={leaveProjectUsage}
        onShowAllProjects={() => showAllUsage('activity')}
        activityWindow={usageActivityWindow}
        tokenWindow={usageTokenWindow}
        onTokenWindowChange={setUsageTokenWindow}
        calendarYear={usageCalendarYear}
        onCalendarYearChange={setUsageCalendarYear}
        onActivityWindowChange={setUsageActivityWindow}
        costWindow={usageCostWindow}
        onCostWindowChange={setUsageCostWindow}
        modelWindow={usageModelWindow}
        onModelWindowChange={setUsageModelWindow}
        skillWindow={usageSkillWindow}
        onSkillWindowChange={changeSkillWindow}
        mcpWindow={usageMcpWindow}
        onMcpWindowChange={setUsageMcpWindow}
        reportSettings={usageReportSettings}
        onReportSettingsChange={setUsageReportSettings}
        onSelectSkill={(skillId) => openTarget({ kind: 'skill', skillId }, 'usage')}
        onSelectMcpServer={(serverId) => openTarget({ kind: 'mcp', serverId }, 'usage')}
        onShowInvocations={showSkillInvocations}
      />
    )

  // Each screen's key and depth; a new key remounts the screen, as the detail views' own keys
  // did, and depth sets which way it enters.
  const screen =
    section === 'overview'
      ? { key: 'overview', depth: 0 }
      : section === 'projects' && projectView.kind === 'detail'
        ? { key: `projects:detail:${projectView.id}`, depth: 1 }
        : section === 'skills'
          ? view.kind === 'list'
            ? { key: 'skills:list', depth: 0 }
            : { key: `skills:${view.kind}:${view.skillId}`, depth: view.kind === 'detail' ? 1 : 2 }
          : section === 'plugins'
            ? pluginView.kind === 'list'
              ? { key: 'plugins:list', depth: 0 }
              : {
                  key: `plugins:detail:${pluginRowKey(pluginView.name, pluginView.marketplace, pluginView.context ?? { kind: 'all' })}`,
                  depth: 1
                }
            : section === 'agents'
              ? agentView.kind === 'list'
                ? { key: 'agents:list', depth: 0 }
                : { key: `agents:detail:${agentView.key}`, depth: 1 }
              : section === 'mcp'
                ? mcpView.kind === 'list'
                  ? { key: 'mcp:list', depth: 0 }
                  : { key: `mcp:detail:${mcpView.id}`, depth: 1 }
                : { key: section, depth: 0 }
  useScreenFocus(`${screen.key} ${filterPicks} ${usageProjectId ?? ''}`)

  const shell = (
    <TooltipProvider>
      <div className="flex h-screen flex-col overflow-hidden">
        {/* hiddenInset needs a drag region below the macOS traffic lights. Windows keeps its
            native titlebar and only needs a small gutter above the sheet. */}
        <div
          className={
            window.api?.platform === 'darwin' ? 'drag-region h-8 shrink-0' : 'h-1.5 shrink-0'
          }
        />
        <div className="flex min-h-0 flex-1">
          <SidebarFrame
            holdOpen={
              whatsNew.spotlight !== null && WHATS_NEW_SIDEBAR_ANCHORS.has(whatsNew.spotlight)
            }
            section={section}
            onSectionChange={handleSectionChange}
            onOpenSettings={() => openSettings(updateNotice ? 'updates' : undefined)}
            updateNotice={updateNotice}
            renderSidebar={renderSidebar}
          />
          {/* The inset is the sheet's own margin so the rail and sidebars reach the window's
              bottom edge; overflow-hidden clips the banner and scrollbars to the radius. */}
          <main className="mr-1.5 mb-1.5 flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-background shadow-sheet">
            {claudeFolder && (
              <ClaudeFolderBanner
                status={claudeFolder}
                home={home}
                onChooseAnother={() => openSettings('claude-code', 'claude-folder')}
              />
            )}
            {!folderHoldsScans && scanBanner.kind === 'updating' && (
              <ScanUpdatingBanner message={scanBanner.message} />
            )}
            {!folderHoldsScans && scanBanner.kind === 'warning' && scanBannerSummary && (
              <ScanStatusBanner
                summary={scanBannerSummary}
                onOpenDetails={() => openSettings('claude-code', 'index')}
              />
            )}
            <div className="flex min-h-0 flex-1">
              <ScreenTransition
                screenKey={screen.key}
                section={section}
                depth={screen.depth}
                className="flex min-h-0 min-w-0 flex-1"
              >
                {content}
              </ScreenTransition>
            </div>
          </main>
        </div>
      </div>
      {skillInvocationSelection && (
        <SkillInvocationDialog
          key={`${skillInvocationSelection.startAt}:${skillInvocationSelection.endAt}:${skillInvocationSelection.skillName ?? ''}`}
          open={section === 'usage' && skillInvocationOpen}
          onOpenChange={setSkillInvocationOpen}
          selection={skillInvocationSelection}
          onSelectSkill={(skillId) => {
            setSkillInvocationOpen(false)
            openTarget({ kind: 'skill', skillId }, 'usage-dialog')
          }}
        />
      )}
      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        skills={skills}
        agents={agentRows}
        plugins={plugins}
        mcpServers={mcpServers}
        onOpenTarget={openTarget}
      />
      <McpCheckDialog
        projectPath={mcpCheckTarget}
        onConfirm={confirmMcpCheck}
        onCancel={() => setMcpCheckTarget(undefined)}
      />
      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        pane={settingsPane}
        onPaneChange={setSettingsPane}
        target={settingsTarget}
        themePreference={themePreference}
        onThemeChange={handleThemeChange}
        version={version}
        scanSummary={scanBannerSummary}
        scanning={scanning}
        onShowWelcome={() => {
          setSettingsOpen(false)
          setOnboardingOpen(true)
        }}
        onShowWhatsNew={
          whatsNew.replay &&
          (() => {
            setSettingsOpen(false)
            whatsNew.replay?.()
          })
        }
        updateState={updateState}
        updateNotice={updateNotice}
        claudeFolder={claudeFolder}
        home={home}
        folders={folders}
        projectCatalog={projectCatalog}
        onAddFolders={handleAddFolders}
        onNarrowFolder={handleNarrowFolder}
        onRevokeFolder={handleRevokeFolder}
        hiddenProjects={hiddenProjects}
        onHideFolder={handleHideFolder}
        onShowFolder={handleShowFolder}
      />
      <OnboardingDialog
        open={onboardingOpen}
        onFinish={finishOnboarding}
        skills={skills}
        plugins={plugins}
        mcpServers={mcpServers}
        mcpLoaded={mcpData !== undefined}
        folders={folders}
        scanComplete={scanComplete}
        home={home}
        hiddenProjects={hiddenProjects}
        onAddFolders={handleAddFolders}
        claudeFolder={claudeFolder}
      />
      <PluginActionToasts
        toasts={pluginActionToasts}
        onDismiss={(id) =>
          setPluginActionToasts((toasts) => toasts.filter((toast) => toast.id !== id))
        }
      />
      <Announcements
        messages={[
          firstScanFinished ? 'Scan finished.' : null,
          mcpCheck.isSuccess && mcpCheck.data.ok ? 'Connection check finished.' : null,
          whatsNewVisible ? 'What’s new in Megatron is open. Press F6 to go to it.' : null
        ]}
      />
      <QuitDialog state={quitState} />
      {whatsNewVisible && (
        <WhatsNewCard
          ref={whatsNewCardRef}
          releases={whatsNew.releases}
          onShowMe={showWhatsNewAction}
          onDismiss={() => whatsNew.dismiss()}
        />
      )}
      {whatsNew.spotlight && (
        <SpotlightRing
          key={whatsNew.spotlight}
          anchor={whatsNew.spotlight}
          onDone={whatsNew.endSpotlight}
        />
      )}
    </TooltipProvider>
  )
  return (
    <ProjectLabelContext.Provider value={resolveProjectLabel}>
      <WhatsNewDotsContext.Provider value={whatsNew.dots}>{shell}</WhatsNewDotsContext.Provider>
    </ProjectLabelContext.Provider>
  )
}

export default App
