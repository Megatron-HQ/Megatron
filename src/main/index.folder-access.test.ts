import Database from 'better-sqlite3'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'fs'
import { basename, join, resolve } from 'path'
import { homedir, tmpdir } from 'os'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { applySchema } from './db/schema'
import { openUsageArchive } from './db/usage-archive'
import { changeAllowedPaths, listAllowedPaths } from './folder-grants'
import type { ThemeStore } from './theme'
import { getGrantedPaths, grantPath, isPathAllowed, resetGrantedPaths } from './permissions'
import { IPC_CHANNELS, type ScanSummary } from '../shared/ipc'

const runtime = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  contents: {
    mainFrame: { url: 'megatron://app/index.html' },
    on: vi.fn(),
    send: vi.fn(),
    setWindowOpenHandler: vi.fn()
  },
  pickFolders: vi.fn(),
  startWorker: vi.fn(),
  reattach: vi.fn(),
  updatePlugin: vi.fn(),
  enablePlugin: vi.fn(),
  disablePlugin: vi.fn(),
  uninstallPlugin: vi.fn(),
  failProjectCatalogSave: false,
  startupUsageReady: [] as boolean[],
  database: undefined as Database.Database | undefined,
  archive: undefined as Database.Database | undefined,
  stores: [] as unknown[],
  initialPreferences: [] as [string, unknown][],
  startupGrants: { stored: [] as string[], readable: [] as string[] },
  failGrantWrites: false
}))

vi.mock('electron', () => {
  class BrowserWindow {
    webContents = runtime.contents
    on = vi.fn()
    loadURL = vi.fn()
    static getAllWindows(): BrowserWindow[] {
      return [new BrowserWindow()]
    }
    static fromWebContents(): BrowserWindow {
      return new BrowserWindow()
    }
  }
  return {
    app: {
      // An isolated --user-data-dir launch, so startup keeps the fake '/unused' data folder.
      commandLine: { appendSwitch: vi.fn(), hasSwitch: (name: string) => name === 'user-data-dir' },
      getPath: () => '/unused',
      getName: () => 'folder-access-test',
      requestSingleInstanceLock: () => true,
      quit: vi.fn(),
      whenReady: () => Promise.resolve(),
      on: vi.fn()
    },
    BrowserWindow,
    ipcMain: {
      handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
        runtime.handlers.set(channel, handler),
      on: vi.fn()
    },
    dialog: { showOpenDialog: runtime.pickFolders },
    powerMonitor: { on: vi.fn() },
    session: {
      defaultSession: {
        setPermissionCheckHandler: vi.fn(),
        setPermissionRequestHandler: vi.fn(),
        setDevicePermissionHandler: vi.fn()
      }
    },
    protocol: { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn() },
    net: {},
    shell: {}
  }
})
vi.mock('electron-store', () => ({
  default: class {
    values = new Map(runtime.initialPreferences)
    constructor() {
      runtime.stores.push(this)
    }
    get(key: string): unknown {
      return this.values.get(key)
    }
    set(key: string, value: unknown): void {
      if (key === 'grantedFolders' && runtime.failGrantWrites)
        throw new Error('Fixture: grant could not be saved')
      if (key === 'projectFolders' && runtime.failProjectCatalogSave)
        throw new Error('Catalog could not be saved')
      this.values.set(key, value)
    }
  }
}))
vi.mock('electron-updater', () => ({
  default: {
    autoUpdater: { on: vi.fn(), checkForUpdates: vi.fn(), quitAndInstall: vi.fn() }
  }
}))
vi.mock('@electron-toolkit/utils', () => ({
  electronApp: { setAppUserModelId: vi.fn() },
  optimizer: { watchWindowShortcuts: vi.fn() },
  is: { dev: false }
}))
vi.mock('../../resources/icon.png?asset', () => ({ default: 'icon.png' }))
vi.mock('../../resources/icon.ico?asset', () => ({ default: 'icon.ico' }))
vi.mock('./db', () => ({
  getDb: () => runtime.database,
  getUsageArchive: () => runtime.archive,
  usageArchivePath: () => ':memory:',
  startFreshArchive: vi.fn(),
  reattachUsageArchive: runtime.reattach
}))
vi.mock('./usage-archive-files', async (original) => ({
  ...(await original<typeof import('./usage-archive-files')>()),
  removeLeftovers: vi.fn()
}))
vi.mock('./plugin-actions', async (original) => ({
  ...(await original<typeof import('./plugin-actions')>()),
  updatePlugin: runtime.updatePlugin,
  enablePlugin: runtime.enablePlugin,
  disablePlugin: runtime.disablePlugin,
  uninstallPlugin: runtime.uninstallPlugin
}))

vi.mock('./permissions', async (original) => ({
  ...(await original<typeof import('./permissions')>()),
  securePrivateDataDirectory: vi.fn()
}))
vi.mock('./ingest/scan-all', async (original) => ({
  ...(await original<typeof import('./ingest/scan-all')>()),
  startScanWorker: runtime.startWorker
}))

const summary: ScanSummary = {
  outcome: 'complete',
  completedAt: '2026-10-20T12:00:00.000Z',
  sources: []
}
const folder = resolve(tmpdir(), 'megatron-folder-access-test')
const child = join(folder, 'repo')
// Two folders Claude Code ran in that no grant covers; their only shared ancestor is
// suggestRoot, so the picker's suggested start moves when one of them is hidden.
const suggestRoot = resolve(tmpdir(), 'megatron-suggest-test')
const hiddenRepo = join(suggestRoot, 'a', 'hidden-repo')
const shownRepo = join(suggestRoot, 'b', 'shown-repo')
const preferences = (): ThemeStore => runtime.stores[0] as ThemeStore
const event = { sender: runtime.contents, senderFrame: runtime.contents.mainFrame }

function grant(path: string): void {
  changeAllowedPaths(preferences(), { add: [grantPath(path)] })
}

function insertProjectSkill(projectRoot: string, name: string): void {
  runtime
    .database!.prepare(
      `INSERT INTO skills (name, source_type, source_path, last_scanned_at, project_root)
       VALUES (?, 'project', ?, '2026-11-10', ?)`
    )
    .run(name, join(projectRoot, '.claude', 'skills', name), projectRoot)
}

function insertProjectAgent(projectRoot: string, name: string): void {
  runtime
    .database!.prepare(
      `INSERT INTO agents (scope, source_path, project_path, name, status, fields)
       VALUES ('project', ?, ?, ?, 'loaded', '[]')`
    )
    .run(join(projectRoot, '.claude', 'agents', `${name}.md`), projectRoot, name)
}

function projectSkillNames(): string[] {
  return (
    runtime
      .database!.prepare("SELECT name FROM skills WHERE source_type = 'project' ORDER BY name")
      .all() as { name: string }[]
  ).map((row) => row.name)
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let complete!: (value: T) => void
  const promise = new Promise<T>((resolve) => (complete = resolve))
  return { promise, resolve: complete }
}

async function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
  return runtime.handlers.get(channel)!(event, ...args)
}

beforeAll(async () => {
  runtime.archive = openUsageArchive(':memory:')
  runtime.database = new Database(':memory:')
  applySchema(runtime.database)
  runtime.startWorker.mockImplementation(() => ({
    result: Promise.resolve(summary),
    cancel: async () => undefined
  }))
  const startup = deferred<ScanSummary>()
  runtime.startWorker.mockReturnValueOnce({
    result: startup.promise,
    cancel: async () => undefined
  })
  runtime.initialPreferences = [
    [
      'usageProjects',
      [
        { id: 'hidden-repo', path: hiddenRepo, kind: 'repository', status: 'needs_access' },
        { id: 'shown-repo', path: shownRepo, kind: 'repository', status: 'needs_access' }
      ]
    ],
    [
      'grantedFolders',
      [
        { path: child, granted_at: '2026-01-01T00:00:00.000Z' },
        { path: folder, granted_at: '2026-01-02T00:00:00.000Z' }
      ]
    ]
  ]
  await import('./index')
  await new Promise((resolve) => setImmediate(resolve))
  runtime.startupGrants = {
    stored: listAllowedPaths(preferences()).map((row) => row.path),
    readable: getGrantedPaths()
  }
  runtime.startupUsageReady.push(
    ((await invoke(IPC_CHANNELS.usageOverview)) as { scanComplete: boolean }).scanComplete
  )
  const reportProgress = runtime.startWorker.mock.calls[0][3]
  reportProgress?.({
    type: 'source-complete',
    source: { name: 'archivePrompts', status: 'complete' }
  })
  runtime.startupUsageReady.push(
    ((await invoke(IPC_CHANNELS.usageOverview)) as { scanComplete: boolean }).scanComplete
  )
  startup.resolve(summary)
  await new Promise((resolve) => setImmediate(resolve))
})

beforeEach(() => {
  runtime.startWorker.mockReset().mockImplementation(() => ({
    result: Promise.resolve(summary),
    cancel: async () => undefined
  }))
  preferences().set('grantedFolders', [])
  preferences().set('hiddenProjects', [])
  resetGrantedPaths()
  runtime.database!.prepare('DELETE FROM skills').run()
  runtime.database!.prepare('DELETE FROM plugin_registry').run()
  runtime.database!.prepare('DELETE FROM mcp_project_state').run()
  runtime.contents.send.mockClear()
  runtime.pickFolders.mockReset()
})

afterAll(() => {
  runtime.database?.close()
  runtime.archive?.close()
})

describe('folder access IPC', () => {
  it('makes completed usage data available while startup inventory scanning continues', () => {
    expect(runtime.startupUsageReady).toEqual([false, true])
  })

  it('takes a new snapshot when Settings requests a rescan during an older scan', async () => {
    const older = deferred<ScanSummary>()
    const fresh = deferred<ScanSummary>()
    runtime.startWorker
      .mockReturnValueOnce({ result: older.promise, cancel: async () => undefined })
      .mockReturnValueOnce({ result: fresh.promise, cancel: async () => undefined })
    const background = invoke(IPC_CHANNELS.rescan)
    const manual = invoke(IPC_CHANNELS.rescan)
    older.resolve(summary)
    const updated = { ...summary, completedAt: '2026-11-03T18:00:00.000Z' }
    fresh.resolve(updated)
    expect(await manual).toMatchObject({
      completedAt: '2026-11-03T18:00:00.000Z',
      isStartup: false
    })
    expect(await background).toMatchObject({ completedAt: '2026-11-03T18:00:00.000Z' })
  })

  // The window refreshes usage only after a scan that read it, so counts that recover at any other
  // time would stay hidden.
  it.each([
    ['archivePrompts', 'complete', 1],
    ['archivePrompts', 'failed', 0],
    ['scanSkills', 'complete', 0]
  ])('looks for the usage archive again after %s is %s: %i', async (name, status, times) => {
    await invoke(IPC_CHANNELS.rescan)
    runtime.reattach.mockClear()
    runtime.startWorker.mockReturnValueOnce({
      result: Promise.resolve({
        outcome: 'complete',
        completedAt: '2026-11-03T18:00:00.000Z',
        sources: [{ name, status }],
        projects: []
      }),
      cancel: vi.fn()
    })
    await invoke(IPC_CHANNELS.rescan)
    expect(runtime.reattach).toHaveBeenCalledTimes(times)
  })

  it('keeps a successful ingestion result when saving the project catalog fails', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    runtime.failProjectCatalogSave = true
    runtime.startWorker.mockReturnValueOnce({
      result: Promise.resolve({ ...summary, projects: [] }),
      cancel: async () => undefined
    })
    try {
      expect(await invoke(IPC_CHANNELS.rescan)).toMatchObject({ outcome: 'complete' })
    } finally {
      runtime.failProjectCatalogSave = false
      logged.mockRestore()
    }
  })

  it('restarts an interrupted scan even if saving the folder grant fails', async () => {
    let interrupt!: (error: Error) => void
    const interrupted = new Promise<ScanSummary>((_resolve, reject) => (interrupt = reject))
    const replacement = deferred<ScanSummary>()
    runtime.startWorker
      .mockReturnValueOnce({
        result: interrupted,
        cancel: async () => interrupt(new Error('Scan cancelled after folder permissions changed'))
      })
      .mockReturnValueOnce({ result: replacement.promise, cancel: async () => undefined })
    grant(folder)
    runtime.failGrantWrites = true
    runtime.pickFolders.mockResolvedValueOnce({ canceled: false, filePaths: [folder] })
    let completed = false
    const scanning = invoke(IPC_CHANNELS.rescan).then(() => (completed = true))
    try {
      await expect(invoke(IPC_CHANNELS.pickAndAddFolders)).rejects.toThrow(
        'grant could not be saved'
      )
      replacement.resolve(summary)
      await vi.waitFor(() => expect(completed).toBe(true), { timeout: 500 })
      expect(listAllowedPaths(preferences())).toHaveLength(1)
    } finally {
      runtime.failGrantWrites = false
      replacement.resolve(summary)
      await invoke(IPC_CHANNELS.rescan)
      await scanning
    }
  })

  it.each(['add', 'revoke'] as const)(
    'does not publish a failure when %s replaces an active scan',
    async (action) => {
      let interrupt!: (error: Error) => void
      const interrupted = new Promise<ScanSummary>((_resolve, reject) => (interrupt = reject))
      const replacement = deferred<ScanSummary>()
      const reportError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      runtime.startWorker
        .mockReturnValueOnce({
          result: interrupted,
          cancel: async () =>
            interrupt(new Error('Scan cancelled after folder permissions changed'))
        })
        .mockReturnValueOnce({ result: replacement.promise, cancel: async () => undefined })
      grant(folder)
      runtime.pickFolders.mockResolvedValueOnce({ canceled: false, filePaths: [folder] })
      const scanning = invoke(IPC_CHANNELS.rescan)
      try {
        await invoke(
          action === 'add' ? IPC_CHANNELS.pickAndAddFolders : IPC_CHANNELS.revokeAllowedPath,
          ...(action === 'revoke' ? [folder] : [])
        )
        expect(reportError).not.toHaveBeenCalled()
        expect(
          runtime.contents.send.mock.calls.filter(
            ([channel]) => channel === IPC_CHANNELS.scanComplete
          )
        ).toEqual([])
        expect((await invoke(IPC_CHANNELS.listSkills)) as { scanActivity: unknown }).toMatchObject({
          scanActivity: expect.objectContaining({ id: expect.any(Number) })
        })
      } finally {
        replacement.resolve(summary)
        await scanning
        reportError.mockRestore()
      }
      expect(
        runtime.contents.send.mock.calls.filter(
          ([channel]) => channel === IPC_CHANNELS.scanComplete
        )
      ).toEqual([
        [
          IPC_CHANNELS.scanComplete,
          expect.objectContaining({ summary: expect.objectContaining(summary) })
        ]
      ])
    }
  )

  it('returns a persisted revocation before the replacement scan completes', async () => {
    const scan = deferred<ScanSummary>()
    runtime.startWorker.mockReturnValueOnce({ result: scan.promise, cancel: async () => undefined })
    grant(folder)
    let result: unknown
    const operation = invoke(IPC_CHANNELS.revokeAllowedPath, folder).then(
      (value) => (result = value)
    )
    try {
      await vi.waitFor(() => expect(result).toEqual([]), { timeout: 500 })
      expect(isPathAllowed(join(folder, 'SKILL.md'))).toBe(false)
      expect(listAllowedPaths(preferences())).toEqual([])
      expect(
        runtime.contents.send.mock.calls.some(([channel]) => channel === 'scan:complete')
      ).toBe(false)
    } finally {
      scan.resolve(summary)
      await operation
    }
    await vi.waitFor(() =>
      expect(
        runtime.contents.send.mock.calls.some(([channel]) => channel === 'scan:complete')
      ).toBe(true)
    )
  })

  it('returns newly granted folders before their inventory scan completes', async () => {
    const scan = deferred<ScanSummary>()
    runtime.startWorker.mockReturnValueOnce({ result: scan.promise, cancel: async () => undefined })
    runtime.pickFolders.mockResolvedValueOnce({ canceled: false, filePaths: [folder] })
    let result: unknown
    const operation = invoke(IPC_CHANNELS.pickAndAddFolders).then((value) => (result = value))
    try {
      await vi.waitFor(
        () =>
          expect(result).toEqual({
            folders: [{ path: folder, granted_at: expect.any(String) }],
            skipped: []
          }),
        {
          timeout: 500
        }
      )
      expect(isPathAllowed(join(folder, 'SKILL.md'))).toBe(true)
    } finally {
      scan.resolve(summary)
      await operation
    }
  })

  it('collapses overlapping grants saved by an older version before restoring access', () => {
    expect(runtime.startupGrants).toEqual({ stored: [folder], readable: [folder] })
  })

  it('reports a pick inside a granted folder without making it separately readable', async () => {
    grant(folder)
    runtime.pickFolders.mockResolvedValueOnce({ canceled: false, filePaths: [child] })
    expect(await invoke(IPC_CHANNELS.pickAndAddFolders)).toEqual({
      folders: [{ path: folder, granted_at: expect.any(String) }],
      skipped: [{ path: child, coveredBy: folder }]
    })
    await invoke(IPC_CHANNELS.revokeAllowedPath, folder)
    expect(isPathAllowed(child)).toBe(false)
  })

  it('drops the agents of a revoked folder before the next scan', async () => {
    grant(folder)
    insertProjectAgent(child, 'reviewer')
    expect(await invoke(IPC_CHANNELS.listAgents)).toMatchObject([{ name: 'reviewer' }])
    await invoke(IPC_CHANNELS.revokeAllowedPath, folder)
    expect(await invoke(IPC_CHANNELS.listAgents)).toEqual([])
  })

  it('keeps cached skills of a grant absorbed into a new parent until the parent is revoked', async () => {
    grant(child)
    insertProjectSkill(child, 'child-skill')
    runtime.pickFolders.mockResolvedValueOnce({ canceled: false, filePaths: [folder] })
    expect(await invoke(IPC_CHANNELS.pickAndAddFolders)).toMatchObject({
      folders: [{ path: folder }],
      skipped: []
    })
    expect(projectSkillNames()).toEqual(['child-skill'])
    await invoke(IPC_CHANNELS.revokeAllowedPath, folder)
    expect(isPathAllowed(child)).toBe(false)
    expect(projectSkillNames()).toEqual([])
  })

  it('refuses to narrow a folder that is not a grant, without opening a dialog', async () => {
    grant(child)
    await expect(invoke(IPC_CHANNELS.narrowAllowedPath, folder)).rejects.toThrow('not granted')
    expect(runtime.pickFolders).not.toHaveBeenCalled()
    expect(listAllowedPaths(preferences()).map((row) => row.path)).toEqual([child])
  })

  it('opens the narrowing dialog inside the grant and changes nothing on cancel', async () => {
    grant(folder)
    runtime.pickFolders.mockResolvedValueOnce({ canceled: true, filePaths: [] })
    expect(await invoke(IPC_CHANNELS.narrowAllowedPath, folder)).toEqual({
      folders: [{ path: folder, granted_at: expect.any(String) }],
      skipped: []
    })
    expect(runtime.pickFolders.mock.calls[0][1]).toMatchObject({
      defaultPath: folder,
      properties: expect.arrayContaining(['openDirectory', 'multiSelections'])
    })
    expect(isPathAllowed(child)).toBe(true)
  })

  it('narrows a grant to the picked folders and drops skills outside them', async () => {
    const dropped = join(folder, 'dropped')
    grant(folder)
    insertProjectSkill(child, 'kept-skill')
    insertProjectSkill(dropped, 'dropped-skill')
    runtime.pickFolders.mockResolvedValueOnce({ canceled: false, filePaths: [child] })
    expect(await invoke(IPC_CHANNELS.narrowAllowedPath, folder)).toEqual({
      folders: [{ path: child, granted_at: expect.any(String) }],
      skipped: []
    })
    expect(isPathAllowed(child)).toBe(true)
    expect(isPathAllowed(dropped)).toBe(false)
    expect(projectSkillNames()).toEqual(['kept-skill'])
  })

  it('stops the old worker before revoking its access', async () => {
    const oldScan = deferred<ScanSummary>()
    const stopped = deferred<void>()
    runtime.startWorker.mockReturnValueOnce({
      result: oldScan.promise,
      cancel: async () => {
        await stopped.promise
        oldScan.resolve(summary)
      }
    })
    grant(folder)
    const scanning = invoke(IPC_CHANNELS.rescan)
    const revoking = invoke(IPC_CHANNELS.revokeAllowedPath, folder)
    await Promise.resolve()
    expect(isPathAllowed(folder)).toBe(true)
    expect(listAllowedPaths(preferences())).toHaveLength(1)
    stopped.resolve()
    await Promise.all([scanning, revoking])
    expect(isPathAllowed(folder)).toBe(false)
    expect(listAllowedPaths(preferences())).toEqual([])
  })

  it('keeps access intact if the old worker cannot be stopped', async () => {
    const scan = deferred<ScanSummary>()
    runtime.startWorker.mockReturnValueOnce({
      result: scan.promise,
      cancel: async () => {
        throw new Error('Worker termination failed')
      }
    })
    grant(folder)
    const scanning = invoke(IPC_CHANNELS.rescan)
    try {
      await expect(invoke(IPC_CHANNELS.revokeAllowedPath, folder)).rejects.toThrow(
        'Worker termination failed'
      )
      expect(isPathAllowed(folder)).toBe(true)
      expect(listAllowedPaths(preferences())).toHaveLength(1)
    } finally {
      scan.resolve(summary)
      await scanning
    }
  })

  it('reports a failed background scan without undoing the persisted revocation', async () => {
    let fail!: (error: Error) => void
    const failedScan = new Promise<ScanSummary>((_resolve, reject) => (fail = reject))
    const reportError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    runtime.startWorker.mockReturnValueOnce({ result: failedScan, cancel: async () => undefined })
    grant(folder)
    const operation = invoke(IPC_CHANNELS.revokeAllowedPath, folder)
    try {
      await vi.waitFor(() => expect(listAllowedPaths(preferences())).toEqual([]))
      fail(new Error('Unreadable inventory'))
      await expect(operation).resolves.toEqual([])
      await vi.waitFor(() =>
        expect(runtime.contents.send.mock.calls).toContainEqual([
          IPC_CHANNELS.scanComplete,
          expect.objectContaining({ summary: expect.objectContaining({ outcome: 'failed' }) })
        ])
      )
      expect(isPathAllowed(folder)).toBe(false)
    } finally {
      reportError.mockRestore()
    }
  })
})

describe('hidden folders and the aimed picker', () => {
  let recorded: string
  beforeEach(() => {
    recorded = realpathSync(mkdtempSync(join(tmpdir(), 'megatron-recorded-')))
    runtime.pickFolders.mockResolvedValue({ canceled: true, filePaths: [] })
  })
  afterEach(() => {
    rmSync(recorded, { recursive: true, force: true })
  })

  function recordPluginInstall(projectPath: string): void {
    runtime
      .database!.prepare(
        `INSERT INTO plugin_registry
           (name, marketplace, installed_version, scope, install_path, last_scanned_at, project_path)
         VALUES ('demo', 'market', '1.0.0', 'project', '/cache/demo', '2026-11-21', ?)`
      )
      .run(projectPath)
  }

  function recordMcpProject(projectPath: string): void {
    runtime
      .database!.prepare(
        "INSERT INTO mcp_project_state (project_path, mcp_json, connectors_disabled) VALUES (?, 'ungranted', 0)"
      )
      .run(projectPath)
  }

  async function pickerOptions(...args: unknown[]): Promise<Electron.OpenDialogOptions> {
    await invoke(IPC_CHANNELS.pickAndAddFolders, ...args)
    return runtime.pickFolders.mock.calls.at(-1)![1]
  }

  it("hides a recorded folder under main's spelling and rescans without it", async () => {
    recordPluginInstall(recorded)
    expect(await invoke(IPC_CHANNELS.hideProject, `${recorded}/`)).toEqual([recorded])
    expect(await invoke(IPC_CHANNELS.listHiddenProjects)).toEqual([recorded])
    await vi.waitFor(() =>
      expect(runtime.startWorker.mock.calls.at(-1)?.[1]).toMatchObject({
        hiddenProjects: [recorded]
      })
    )
  })

  it('hides a folder recorded only as a Usage location', async () => {
    expect(await invoke(IPC_CHANNELS.hideProject, hiddenRepo)).toEqual([hiddenRepo])
  })

  it('refuses to hide a folder main has no record of', async () => {
    recordMcpProject(recorded)
    await expect(invoke(IPC_CHANNELS.hideProject, join(recorded, 'other'))).rejects.toThrow()
    expect(await invoke(IPC_CHANNELS.listHiddenProjects)).toEqual([])
  })

  it('refuses to hide the home folder even when Claude Code ran there', async () => {
    recordMcpProject(homedir())
    await expect(invoke(IPC_CHANNELS.hideProject, homedir())).rejects.toThrow()
    expect(await invoke(IPC_CHANNELS.listHiddenProjects)).toEqual([])
  })

  it('shows a hidden folder again, and refuses one that is not hidden', async () => {
    preferences().set('hiddenProjects', [recorded])
    await expect(invoke(IPC_CHANNELS.showProject, join(recorded, 'x'))).rejects.toThrow(
      'not hidden'
    )
    expect(await invoke(IPC_CHANNELS.showProject, recorded)).toEqual([])
  })

  it('opens the picker inside a recorded folder no grant covers', async () => {
    recordMcpProject(recorded)
    expect(await pickerOptions(recorded)).toMatchObject({
      defaultPath: recorded,
      title: `Add ${basename(recorded)}`,
      buttonLabel: 'Add'
    })
  })

  it.each([
    ['no longer exists', (path: string) => join(path, 'staghorn'), true],
    ['is not recorded', (path: string) => path, false]
  ])('falls back to the suggested start when the folder %s', async (_case, target, record) => {
    const path = target(recorded)
    if (record) recordPluginInstall(path)
    const options = await pickerOptions(path)
    expect(options.defaultPath).toBe(suggestRoot)
    expect(options.buttonLabel).toBeUndefined()
  })

  it('falls back to the suggested start when a grant already covers the folder', async () => {
    recordMcpProject(recorded)
    grant(recorded)
    expect((await pickerOptions(recorded)).defaultPath).toBe(suggestRoot)
  })

  it('leaves hidden folders out of the suggested start', async () => {
    preferences().set('hiddenProjects', [hiddenRepo])
    expect((await pickerOptions()).defaultPath).toBe(join(suggestRoot, 'b'))
  })

  it('shows a hidden folder when the user picks it or a folder inside it', async () => {
    const inner = join(recorded, 'web')
    mkdirSync(inner)
    preferences().set('hiddenProjects', [recorded, hiddenRepo])
    runtime.pickFolders.mockResolvedValueOnce({ canceled: false, filePaths: [inner] })
    await invoke(IPC_CHANNELS.pickAndAddFolders)
    expect(await invoke(IPC_CHANNELS.listHiddenProjects)).toEqual([hiddenRepo])
  })

  it('shows a hidden folder even when its pick is skipped as already covered', async () => {
    const inner = join(recorded, 'web')
    mkdirSync(inner)
    grant(recorded)
    preferences().set('hiddenProjects', [inner])
    runtime.pickFolders.mockResolvedValueOnce({ canceled: false, filePaths: [inner] })
    expect(await invoke(IPC_CHANNELS.pickAndAddFolders)).toMatchObject({
      skipped: [{ path: inner, coveredBy: recorded }]
    })
    expect(await invoke(IPC_CHANNELS.listHiddenProjects)).toEqual([])
  })

  it('keeps a hidden folder hidden when the user picks a folder around it', async () => {
    const inner = join(recorded, 'web')
    preferences().set('hiddenProjects', [inner])
    runtime.pickFolders.mockResolvedValueOnce({ canceled: false, filePaths: [recorded] })
    await invoke(IPC_CHANNELS.pickAndAddFolders)
    expect(await invoke(IPC_CHANNELS.listHiddenProjects)).toEqual([inner])
  })
})

describe('plugin update IPC', () => {
  const input = { name: 'demo', marketplace: 'market', scope: 'user', projectPath: null }
  function seedInstall(): void {
    runtime.database!.prepare('DELETE FROM plugin_registry').run()
    runtime
      .database!.prepare(
        `INSERT INTO plugin_registry
      (name, marketplace, scope, project_path, install_path, installed_version, available_version, last_scanned_at)
      VALUES ('demo', 'market', 'user', '', '/fixture/plugin', '1.0.0', '2.0.0', '2026-10-20')`
      )
      .run()
    runtime.updatePlugin.mockImplementation(async () => {
      runtime.database!.prepare("UPDATE plugin_registry SET installed_version = '2.0.0'").run()
      return { ok: true }
    })
  }

  it('returns the refreshed plugin snapshot and requests only plugin work before completion', async () => {
    seedInstall()
    const scopes: string[] = []
    runtime.startWorker.mockImplementation((_entry, input) => {
      scopes.push(input.scope)
      return {
        result: Promise.resolve({
          ...summary,
          sources: [{ name: 'scanPluginRegistry', status: 'complete' }]
        }),
        cancel: async () => undefined
      }
    })
    const result = await invoke(IPC_CHANNELS.updatePlugin, input)
    expect(result).toMatchObject({ ok: true, detail: { plugin: { installed_version: '2.0.0' } } })
    expect(scopes[0]).toBe('plugins')
    expect(runtime.contents.send.mock.calls).toContainEqual([
      IPC_CHANNELS.pluginUpdateProgress,
      { input, phase: 'verify' }
    ])
    await new Promise((resolve) => setImmediate(resolve))
  })

  it('accepts a refreshed target when only unrelated projects need folder access', async () => {
    seedInstall()
    runtime.startWorker.mockImplementation(() => ({
      result: Promise.resolve({
        ...summary,
        outcome: 'partial',
        sources: [
          {
            name: 'scanPluginRegistry',
            status: 'partial',
            issues: [{ code: 'permission_required', path: '/unrelated/project' }]
          }
        ]
      }),
      cancel: async () => undefined
    }))
    const result = await invoke(IPC_CHANNELS.updatePlugin, input)
    expect(result).toMatchObject({ ok: true, detail: { plugin: { installed_version: '2.0.0' } } })
    await new Promise((resolve) => setImmediate(resolve))
  })

  it('blocks a duplicate update while the first command is awaiting verification', async () => {
    seedInstall()
    const focusedScan = deferred<ScanSummary>()
    runtime.startWorker.mockImplementation((_entry, input) => ({
      result: input.scope === 'plugins' ? focusedScan.promise : Promise.resolve(summary),
      cancel: async () => undefined
    }))
    const first = invoke(IPC_CHANNELS.updatePlugin, input)
    await new Promise((resolve) => setImmediate(resolve))
    try {
      await expect(invoke(IPC_CHANNELS.updatePlugin, input)).resolves.toMatchObject({
        ok: false,
        stderr: expect.stringMatching(/already running/)
      })
    } finally {
      focusedScan.resolve({
        ...summary,
        sources: [{ name: 'scanPluginRegistry', status: 'complete' }]
      })
      await first
      await new Promise((resolve) => setImmediate(resolve))
    }
  })

  it('reports verification failure separately after the CLI has succeeded', async () => {
    seedInstall()
    runtime.startWorker.mockImplementation(() => ({
      result: Promise.resolve({
        ...summary,
        outcome: 'failed',
        sources: [{ name: 'scanPluginRegistry', status: 'failed' }]
      }),
      cancel: async () => undefined
    }))
    const result = await invoke(IPC_CHANNELS.updatePlugin, input)
    expect(result).toMatchObject({
      ok: true,
      verificationError: expect.stringMatching(/command completed.*inventory/i)
    })
    await new Promise((resolve) => setImmediate(resolve))
  })
})

describe('plugin toggle IPC', () => {
  const input = { name: 'demo', marketplace: 'market', scope: 'user', projectPath: null }

  it.each(['enable', 'disable'] as const)(
    '%s returns verified state while unrelated background work is unfinished',
    async (verb) => {
      runtime.database!.prepare('DELETE FROM plugin_registry').run()
      runtime
        .database!.prepare(
          `INSERT INTO plugin_registry
      (name, marketplace, scope, project_path, install_path, installed_version, last_scanned_at, disabled_reason)
      VALUES ('demo', 'market', 'user', '', '/fixture/plugin', '1.0.0', '2026-10-20', ?)`
        )
        .run(verb === 'enable' ? 'plugin' : null)
      runtime[`${verb}Plugin`].mockImplementation(async () => {
        runtime
          .database!.prepare('UPDATE plugin_registry SET disabled_reason = ?')
          .run(verb === 'disable' ? 'plugin' : null)
        return { ok: true }
      })
      const background = deferred<ScanSummary>()
      const focused: ScanSummary = {
        ...summary,
        sources: [{ name: 'scanPluginRegistry', status: 'complete' }]
      }
      const scopes: string[] = []
      runtime.startWorker.mockImplementation((_entry, input) => {
        scopes.push(input.scope)
        return {
          result: input.scope === 'plugins' ? Promise.resolve(focused) : background.promise,
          cancel: async () => undefined
        }
      })
      let completed = false
      const operation = invoke(
        verb === 'enable' ? IPC_CHANNELS.enablePlugin : IPC_CHANNELS.disablePlugin,
        input
      ).then((result) => {
        completed = true
        return result
      })
      await new Promise((resolve) => setImmediate(resolve))
      try {
        expect(completed).toBe(true)
        expect(await operation).toMatchObject({
          ok: true,
          detail: {
            plugin: { installs: [{ disabled_reason: verb === 'disable' ? 'plugin' : null }] }
          }
        })
        expect(scopes[0]).toBe('plugins')
      } finally {
        background.resolve(focused)
        await operation
        await new Promise((resolve) => setImmediate(resolve))
      }
    }
  )
})
