import Database from 'better-sqlite3'
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  openSync,
  readSync,
  statSync
} from 'fs'
import type { ArchiveSummary } from '../shared/usage-archive'
import { combineArchives, replaceArchive } from './db/archive-merge'
import { openUsageArchive } from './db/usage-archive'
import { MAX_SAFE_COST_USD } from './ingest/cost-parser'
import { DERIVED_TABLES } from './ingest/usage-history'
import {
  ArchiveError,
  archiveHealth,
  assertIntact,
  listSafetyCopies,
  pruneSafetyCopies,
  removeDatabaseFile,
  toArchiveError
} from './usage-archive-files'
import {
  BACKUP_FORMAT_VERSION,
  countRows,
  MANIFEST_TABLE,
  readManifest,
  tableNames,
  writeSafetyCopy,
  type BackupManifest,
  type BackupOrigin
} from './usage-backup'

const SQLITE_HEADER = 'SQLite format 3\0'
const HEADER_BYTES = 20
// The header's "file format read version": 2 means the database uses a -wal file.
const READ_VERSION_OFFSET = 19
const WAL_READ_VERSION = 2
const DEFAULT_BUSY_TIMEOUT_MS = 5_000
// What the first version with an archive wrote; later tables may be missing from an older file.
const ORIGINAL_TABLES = [
  'history_prompts',
  'history_coverage',
  'history_sessions',
  'history_models',
  'history_turns'
]

interface Column {
  name: string
  type: string
  notnull: number
  pk: number
}
type Shape = Map<string, Column[]>

function shapeOf(database: Database.Database): Shape {
  return new Map(
    tableNames(database).map((table) => [
      table,
      database.prepare(`PRAGMA table_info("${table.replaceAll('"', '""')}")`).all() as Column[]
    ])
  )
}

function knownShape(): Shape {
  const empty = openUsageArchive(':memory:')
  try {
    return shapeOf(empty)
  } finally {
    empty.close()
  }
}

// The user chose this file, not Megatron, so it is copied into the private folder and read there:
// opening a database can write beside it, and what was confirmed is then what gets restored.
export function restoreSourcePath(archivePath: string): string {
  return `${archivePath}.restore-source`
}

export function discardRestoreSource(archivePath: string): void {
  removeDatabaseFile(restoreSourcePath(archivePath))
}

function readHeader(path: string): Buffer {
  const header = Buffer.alloc(HEADER_BYTES)
  const descriptor = openSync(path, 'r')
  try {
    readSync(descriptor, header, 0, HEADER_BYTES, 0)
  } finally {
    closeSync(descriptor)
  }
  return header
}

function copyPrivately(from: string, to: string): void {
  copyFileSync(from, to, constants.COPYFILE_EXCL)
  // A copy keeps a read-only mark, and SQLite needs to write to open one in WAL mode.
  chmodSync(to, 0o600)
}

function takePrivateCopy(chosenPath: string, archivePath: string): string {
  const notAnArchive = new ArchiveError('not_an_archive', 'The file is not a usage archive')
  // Checked before copying, so choosing a huge unrelated file doesn't fill the disk.
  if (!statSync(chosenPath).isFile()) throw notAnArchive
  const header = readHeader(chosenPath)
  if (!header.toString('latin1').startsWith(SQLITE_HEADER)) throw notAnArchive
  discardRestoreSource(archivePath)
  const copy = restoreSourcePath(archivePath)
  copyPrivately(chosenPath, copy)
  // A copy made by hand can still have its latest writes in a -wal file. A finished backup never
  // does, so one lying beside it belongs to something else.
  const usesWal = header[READ_VERSION_OFFSET] === WAL_READ_VERSION
  if (usesWal && existsSync(`${chosenPath}-wal`)) copyPrivately(`${chosenPath}-wal`, `${copy}-wal`)
  return copy
}

function openForReading(path: string): Database.Database {
  const database = new Database(path, { fileMustExist: true })
  // Functions named by the file's own schema (views, expressions) must not run.
  database.pragma('trusted_schema = OFF')
  return database
}

// Columns added after a table shipped are nullable (docs/data-model.md), so only those may be
// missing from an older file.
function assertArchiveShape(shape: Shape, known: Shape): void {
  const missing =
    ORIGINAL_TABLES.some((table) => !shape.has(table)) ||
    [...known].some(([table, columns]) => {
      const present = shape.get(table)?.map((column) => column.name)
      return (
        present !== undefined &&
        columns.some(
          (column) => (column.notnull === 1 || column.pk > 0) && !present.includes(column.name)
        )
      )
    })
  if (missing) throw new ArchiveError('not_an_archive', 'The file is not a usage archive')
}

const isYesOrNo = (column: Column): boolean => /^(is|has)_/.test(column.name)

function isUsable(value: unknown, column: Column): boolean {
  if (value === null) return column.notnull === 0 && column.pk === 0
  if (isYesOrNo(column)) return value === 0 || value === 1
  if (column.type === 'INTEGER') return Number.isSafeInteger(value) && (value as number) >= 0
  if (column.type === 'REAL')
    return typeof value === 'number' && value >= 0 && value <= MAX_SAFE_COST_USD
  if (typeof value !== 'string') return false
  // A Scan stores a session's own start as it finds it, and nothing compares it.
  return !column.name.endsWith('_at') || column.name === 'started_at'
    ? true
    : Number.isFinite(Date.parse(value))
}

// SQLite accepts any type in any column, and one negative or fractional count would make every
// later Scan fail to update the archive.
function assertUsableValues(database: Database.Database, shape: Shape, known: Shape): void {
  for (const [table, columns] of known) {
    const present = shape.get(table)?.map((column) => column.name)
    if (present === undefined || DERIVED_TABLES.includes(table)) continue
    const readable = columns.filter((column) => present.includes(column.name))
    const names = readable.map((column) => column.name)
    for (const row of database
      .prepare(`SELECT ${names.join()} FROM ${table}`)
      .raw()
      .iterate() as Iterable<unknown[]>) {
      const bad = readable.find((column, index) => !isUsable(row[index], column))
      if (bad) throw new ArchiveError('damaged', `Unusable value in ${table}.${bad.name}`)
    }
  }
}

function assertCompleteRows(
  database: Database.Database,
  shape: Shape,
  { rowCounts }: BackupManifest
): void {
  for (const [table, count] of Object.entries(rowCounts))
    if (!shape.has(table) || countRows(database, table) !== count)
      throw new ArchiveError('damaged', `${table} doesn't hold the rows the backup recorded`)
}

interface CheckedArchive {
  manifest: BackupManifest | null
  shape: Shape
  hasUnknownData: boolean
}

// `ownCopy`: a safety copy only returns the archive to values it already held, so checks meant for a
// file from elsewhere must not take Undo away.
function checkArchive(database: Database.Database, { ownCopy = false } = {}): CheckedArchive {
  try {
    assertIntact(database, 'damaged')
    const shape = shapeOf(database)
    const manifest = readManifest(database)
    if (manifest && manifest.formatVersion > BACKUP_FORMAT_VERSION)
      throw new ArchiveError('newer_version', 'A newer version of Megatron wrote this backup')
    const known = knownShape()
    assertArchiveShape(shape, known)
    if (manifest) assertCompleteRows(database, shape, manifest)
    if (!ownCopy) assertUsableValues(database, shape, known)
    const hasUnknownData = [...shape].some(([table, columns]) => {
      if (table === MANIFEST_TABLE) return false
      const knownColumns = known.get(table)?.map((column) => column.name)
      return columns.some((column) => !knownColumns?.includes(column.name))
    })
    return { manifest, shape, hasUnknownData }
  } catch (error) {
    throw toArchiveError(error, 'damaged')
  }
}

function summarize(
  database: Database.Database,
  { manifest, shape, hasUnknownData }: CheckedArchive,
  claudeFolder: string
): ArchiveSummary {
  const count = (table: string): number => (shape.has(table) ? countRows(database, table) : 0)
  const activity = database
    .prepare(
      `SELECT MIN(at) AS first, MAX(at) AS last FROM
         (SELECT typed_at AS at FROM history_prompts UNION ALL SELECT invoked_at FROM history_turns)`
    )
    .get() as { first: string | null; last: string | null }
  return {
    createdAt: manifest?.createdAt ?? null,
    appVersion: manifest?.appVersion ?? null,
    claudeFolder: manifest?.claudeFolder ?? null,
    sameClaudeFolder: manifest === null ? null : manifest.claudeFolder === claudeFolder,
    hasUnknownData,
    firstActivityAt: activity.first,
    lastActivityAt: activity.last,
    prompts: database
      .prepare('SELECT COALESCE(SUM(copies), 0) FROM history_prompts')
      .pluck()
      .get() as number,
    sessions: count('history_sessions'),
    responses: count('history_turns'),
    skillUses: count('history_skill_invocations'),
    mcpCalls: count('history_mcp_calls')
  }
}

// Leaves the private copy in place for restoreBackup, or removes it when the file can't be used.
export function inspectBackup(input: {
  chosenPath: string
  archivePath: string
  claudeFolder: string
}): ArchiveSummary {
  let database: Database.Database | undefined
  let usable = false
  try {
    database = openForReading(takePrivateCopy(input.chosenPath, input.archivePath))
    const summary = summarize(database, checkArchive(database), input.claudeFolder)
    usable = true
    return summary
  } catch (error) {
    throw toArchiveError(error, 'damaged')
  } finally {
    database?.close()
    if (!usable) discardRestoreSource(input.archivePath)
  }
}

// The archive has already changed, so a file that can't be removed must not read as a failed change.
// The next restore prunes safety copies again, and removeLeftovers takes the rest at launch.
function tidyUp(remove: () => void): void {
  try {
    remove()
  } catch (error) {
    console.error('[usage-history] could not remove a file that is no longer needed', error)
  }
}

// Shared by restore and undo: checks both files, keeps a safety copy, then changes the live archive
// in one transaction. Megatron's own open connections see the result without a restart.
async function changeArchive(input: {
  archivePath: string
  sourcePath: string
  origin: BackupOrigin
  busyTimeoutMs: number
  ownCopy?: boolean
  change: (archive: Database.Database, source: Database.Database) => void
}): Promise<void> {
  const { archivePath, sourcePath, origin } = input
  let source: Database.Database | undefined
  let archive: Database.Database | undefined
  let safetyCopy: string | undefined
  try {
    source = openForReading(sourcePath)
    checkArchive(source, { ownCopy: input.ownCopy })
    if (archiveHealth(archivePath, input.busyTimeoutMs) === 'damaged')
      throw new ArchiveError('archive_damaged', 'The usage archive is damaged')
    archive = openUsageArchive(archivePath)
    archive.pragma(`busy_timeout = ${input.busyTimeoutMs}`)
    safetyCopy = await writeSafetyCopy(archivePath, origin)
    input.change(archive, source)
  } catch (error) {
    // It holds a state that never changed, and would push out a useful one.
    if (safetyCopy !== undefined) removeDatabaseFile(safetyCopy)
    throw toArchiveError(error, 'archive_damaged')
  } finally {
    source?.close()
    archive?.close()
  }
  tidyUp(() => pruneSafetyCopies(archivePath))
}

export async function restoreBackup(input: {
  archivePath: string
  origin: BackupOrigin
  busyTimeoutMs?: number
}): Promise<void> {
  const { archivePath, origin, busyTimeoutMs = DEFAULT_BUSY_TIMEOUT_MS } = input
  await changeArchive({
    archivePath,
    sourcePath: restoreSourcePath(archivePath),
    origin,
    busyTimeoutMs,
    change: (archive, source) => combineArchives(archive, source, origin.now)
  })
  tidyUp(() => discardRestoreSource(archivePath))
}

export async function undoRestore(input: {
  archivePath: string
  // Names one of listSafetyCopies(), never a path.
  createdAt: string
  origin: BackupOrigin
  busyTimeoutMs?: number
}): Promise<void> {
  const { archivePath, createdAt, origin, busyTimeoutMs = DEFAULT_BUSY_TIMEOUT_MS } = input
  const copy = listSafetyCopies(archivePath).find((candidate) => candidate.createdAt === createdAt)
  if (!copy) throw new ArchiveError('file_access', 'That safety copy no longer exists')
  await changeArchive({
    archivePath,
    sourcePath: copy.path,
    origin,
    busyTimeoutMs,
    ownCopy: true,
    change: replaceArchive
  })
}
