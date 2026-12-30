import Database from 'better-sqlite3'
import { chmodSync, realpathSync, renameSync } from 'fs'
import { dirname, resolve } from 'path'
import { openUsageArchive } from './db/usage-archive'
import { isWithinGrant } from './permissions'
import {
  ArchiveError,
  assertIntact,
  removeDatabaseFile,
  safetyCopyPath,
  toArchiveError
} from './usage-archive-files'
import { SHARE_STATE_TABLE } from './ingest/usage-shares'

// Raised whenever the archive gains a table or column (usage-backup.test.ts enforces it). An older
// Megatron refuses a higher number instead of restoring part of a file it doesn't understand.
export const BACKUP_FORMAT_VERSION = 2
export const MANIFEST_TABLE = 'backup_manifest'
const BUSY_TIMEOUT_MS = 5_000
const ALL_PAGES = 2 ** 31 - 1

export interface BackupOrigin {
  appVersion: string
  // The canonical Claude Code folder, which is what decides whose history an archive is.
  claudeFolder: string
  now: Date
}

export interface BackupManifest {
  formatVersion: number
  appVersion: string
  createdAt: string
  claudeFolder: string
  rowCounts: Record<string, number>
}

export function tableNames(database: Database.Database): string[] {
  return database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .pluck()
    .all() as string[]
}

// Every table but the bookkeeping of the share tables, which a restore makes anew and an older
// Megatron would warn it can't read.
export function backedUpTables(): string[] {
  const empty = openUsageArchive(':memory:')
  try {
    return tableNames(empty).filter((table) => table !== SHARE_STATE_TABLE)
  } finally {
    empty.close()
  }
}

export function countRows(database: Database.Database, table: string): number {
  return database.prepare(`SELECT COUNT(*) FROM "${table}"`).pluck().get() as number
}

function isManifest(value: unknown): value is BackupManifest {
  if (typeof value !== 'object' || value === null) return false
  const manifest = value as Record<keyof BackupManifest, unknown>
  return (
    Number.isSafeInteger(manifest.formatVersion) &&
    typeof manifest.appVersion === 'string' &&
    typeof manifest.createdAt === 'string' &&
    Number.isFinite(Date.parse(manifest.createdAt)) &&
    typeof manifest.claudeFolder === 'string' &&
    typeof manifest.rowCounts === 'object' &&
    manifest.rowCounts !== null &&
    Object.values(manifest.rowCounts).every((count) => Number.isSafeInteger(count))
  )
}

// Null when the file has none: a copy of the archive made by hand.
export function readManifest(database: Database.Database): BackupManifest | null {
  if (!tableNames(database).includes(MANIFEST_TABLE)) return null
  let manifest: unknown
  try {
    const text = database.prepare(`SELECT manifest FROM ${MANIFEST_TABLE}`).pluck().get()
    manifest = JSON.parse(String(text))
  } catch (error) {
    throw new ArchiveError('damaged', 'The backup manifest cannot be read', { cause: error })
  }
  if (!isManifest(manifest)) throw new ArchiveError('damaged', 'The backup manifest is incomplete')
  return manifest
}

// What Megatron can't describe it can't promise is free of prompts, so it stays out of the copy.
// VACUUM rewrites the file, or the dropped rows would still be readable in its free pages.
function dropUnknownTables(copy: Database.Database, known: string[]): void {
  const unknown = tableNames(copy).filter((table) => !known.includes(table))
  if (unknown.length === 0) return
  for (const table of unknown) copy.exec(`DROP TABLE "${table.replaceAll('"', '""')}"`)
  copy.exec('VACUUM')
}

function finishCopy(path: string, origin: BackupOrigin): void {
  const copy = new Database(path, { fileMustExist: true })
  try {
    // Before anything else: dropping tables from corrupt pages fails less clearly.
    assertIntact(copy, 'archive_damaged')
    const known = backedUpTables()
    // The copy inherits WAL mode, in which merely reading it leaves -wal and -shm files beside it.
    copy.pragma('journal_mode = DELETE')
    // Known and free of prompts, so its pages needn't be rewritten like an unknown table's.
    copy.exec(`DROP TABLE IF EXISTS ${SHARE_STATE_TABLE}`)
    dropUnknownTables(copy, known)
    const manifest: BackupManifest = {
      formatVersion: BACKUP_FORMAT_VERSION,
      appVersion: origin.appVersion,
      createdAt: origin.now.toISOString(),
      claudeFolder: origin.claudeFolder,
      rowCounts: Object.fromEntries(known.map((table) => [table, countRows(copy, table)]))
    }
    copy.exec(`CREATE TABLE ${MANIFEST_TABLE} (manifest TEXT NOT NULL)`)
    copy.prepare(`INSERT INTO ${MANIFEST_TABLE} VALUES (?)`).run(JSON.stringify(manifest))
    assertIntact(copy, 'archive_damaged')
  } finally {
    copy.close()
  }
}

// Complete and checked before it takes the destination's name, so a failure leaves whatever was
// there. SQLite's own backup reads one consistent state even while a Scan writes.
async function copyArchive(
  archivePath: string,
  destination: string,
  origin: BackupOrigin
): Promise<void> {
  const partial = `${destination}.${origin.now.getTime()}.partial`
  let archive: Database.Database | undefined
  try {
    archive = new Database(archivePath, { fileMustExist: true, timeout: BUSY_TIMEOUT_MS })
    // All pages in one step: a write by another connection restarts a backup taken in several, so a
    // long Scan could keep it from ever finishing.
    await archive.backup(partial, { progress: () => ALL_PAGES })
    if (process.platform !== 'win32') chmodSync(partial, 0o600)
    finishCopy(partial, origin)
    renameSync(partial, destination)
  } catch (error) {
    removeDatabaseFile(partial)
    throw toArchiveError(error, 'archive_damaged')
  } finally {
    archive?.close()
  }
}

// The save dialog can reach Megatron's own folder, where one click would replace the live archive.
export function assertOutsideDataFolder(destination: string, privateDirectory: string): void {
  let folder: string
  try {
    folder = realpathSync.native(dirname(resolve(destination)))
  } catch (error) {
    throw toArchiveError(error, 'archive_damaged')
  }
  if (isWithinGrant(folder, realpathSync.native(privateDirectory)))
    throw new ArchiveError('inside_data_folder', 'A backup must be saved outside the data folder')
}

export async function writeBackup(input: {
  archivePath: string
  destination: string
  privateDirectory: string
  origin: BackupOrigin
}): Promise<void> {
  assertOutsideDataFolder(input.destination, input.privateDirectory)
  await copyArchive(input.archivePath, input.destination, input.origin)
}

// Taken before every restore and undo, in the same format as a backup. The caller prunes older ones
// once its change has worked, since an undo may still be reading the oldest.
export async function writeSafetyCopy(archivePath: string, origin: BackupOrigin): Promise<string> {
  const path = safetyCopyPath(archivePath, origin.now)
  await copyArchive(archivePath, path, origin)
  return path
}
