import Database from 'better-sqlite3'
import { existsSync, readdirSync, renameSync, rmSync } from 'fs'
import { basename, dirname, join } from 'path'
import type { ArchiveErrorCode } from '../shared/usage-archive'

// The files beside usage-history.db that backup and restore create. permissions.ts lists the same
// names, so each is private like the archive itself.

export const SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal'] as const
const KEPT_SAFETY_COPIES = 2
const BUSY_TIMEOUT_MS = 5_000

export class ArchiveError extends Error {
  constructor(
    readonly code: ArchiveErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options)
    this.name = 'ArchiveError'
  }
}

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : ''
}

function isCorruption(error: unknown): boolean {
  return /^SQLITE_(NOTADB|CORRUPT)/.test(errorCode(error))
}

// `corrupt` names whose file was being read, since SQLite's error is the same for both.
export function toArchiveError(
  error: unknown,
  corrupt: 'damaged' | 'archive_damaged'
): ArchiveError {
  if (error instanceof ArchiveError) return error
  const code = errorCode(error)
  const kind: ArchiveErrorCode = isCorruption(error)
    ? corrupt
    : /^(ENOSPC|EDQUOT|SQLITE_FULL)/.test(code)
      ? 'disk_full'
      : /^(EBUSY|SQLITE_BUSY|SQLITE_LOCKED)/.test(code)
        ? 'in_use'
        : /^(ENOENT|ENOTDIR|EISDIR|EACCES|EPERM|EROFS|SQLITE_(CANTOPEN|IOERR|READONLY|PERM))/.test(
              code
            )
          ? 'file_access'
          : 'unexpected'
  return new ArchiveError(kind, error instanceof Error ? error.message : String(error), {
    cause: error
  })
}

export function assertIntact(
  database: Database.Database,
  corrupt: 'damaged' | 'archive_damaged'
): void {
  try {
    const result = database.pragma('integrity_check(1)', { simple: true })
    if (result !== 'ok') throw new ArchiveError(corrupt, String(result))
  } catch (error) {
    throw toArchiveError(error, corrupt)
  }
}

export type ArchiveHealth = 'ok' | 'damaged' | 'unavailable'

// Only corruption counts as damage. A locked file, a full disk or a missing permission can pass by
// itself, and offering to start fresh for one of those would cost the user their history.
export function archiveHealth(path: string, busyTimeoutMs = BUSY_TIMEOUT_MS): ArchiveHealth {
  if (!existsSync(path)) return 'ok'
  let database: Database.Database | undefined
  try {
    // Read-only: closing a writable connection folds in and deletes the -wal of a damaged file.
    database = new Database(path, { readonly: true, timeout: busyTimeoutMs })
    assertIntact(database, 'archive_damaged')
    return 'ok'
  } catch (error) {
    return toArchiveError(error, 'archive_damaged').code === 'archive_damaged'
      ? 'damaged'
      : 'unavailable'
  } finally {
    database?.close()
  }
}

function fileStamp(date: Date): string {
  return date.toISOString().replace(/[-:.]/g, '')
}

// Every connection to the archive must be closed first: Windows won't rename an open file.
// Sidecars go first, so a crash in between never leaves a stale -wal beside a new archive.
export function setDamagedArchiveAside(archivePath: string, now: Date): string {
  if (archiveHealth(archivePath) !== 'damaged')
    throw new ArchiveError('unexpected', 'The usage archive is not damaged')
  const aside = `${archivePath}.damaged-${fileStamp(now)}`
  const moved: string[] = []
  try {
    for (const suffix of [...SIDECAR_SUFFIXES, '']) {
      if (!existsSync(archivePath + suffix)) continue
      renameSync(archivePath + suffix, aside + suffix)
      moved.push(suffix)
    }
  } catch (error) {
    for (const suffix of moved) renameSync(aside + suffix, archivePath + suffix)
    throw toArchiveError(error, 'archive_damaged')
  }
  return aside
}

export function removeDatabaseFile(path: string): void {
  for (const suffix of ['', ...SIDECAR_SUFFIXES]) rmSync(path + suffix, { force: true })
}

export function safetyCopyPath(archivePath: string, now: Date): string {
  return `${archivePath}.before-restore-${fileStamp(now)}`
}

export interface SafetyCopy {
  path: string
  createdAt: string
}

export function listSafetyCopies(archivePath: string): SafetyCopy[] {
  const directory = dirname(archivePath)
  const prefix = `${basename(archivePath)}.before-restore-`
  const copies: SafetyCopy[] = []
  for (const name of readdirSync(directory)) {
    if (!name.startsWith(prefix)) continue
    const stamp = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})Z$/.exec(name.slice(prefix.length))
    if (!stamp) continue
    const [, year, month, day, hour, minute, second, millisecond] = stamp
    copies.push({
      path: join(directory, name),
      createdAt: `${year}-${month}-${day}T${hour}:${minute}:${second}.${millisecond}Z`
    })
  }
  return copies.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
}

export function pruneSafetyCopies(archivePath: string): void {
  for (const copy of listSafetyCopies(archivePath).slice(KEPT_SAFETY_COPIES))
    removeDatabaseFile(copy.path)
}

// Only while no other job can be running: at launch, by the one instance that owns this folder.
export function removeLeftovers(privateDirectory: string): void {
  for (const name of readdirSync(privateDirectory))
    if (
      /^usage-history(-[0-9a-f]{16})?\.db\..*(restore-source|\.partial)(-wal|-shm|-journal)?$/.test(
        name
      )
    )
      rmSync(join(privateDirectory, name), { force: true })
}
