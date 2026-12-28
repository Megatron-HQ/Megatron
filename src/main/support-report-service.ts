import { lstatSync, renameSync, rmSync, writeFileSync } from 'fs'
import type { SupportReportSave, SupportReportSaveError } from '../shared/support-report'
import {
  buildSupportReport,
  type Section,
  type SupportReportInput,
  type SupportReportSections
} from './support-report'
import { toArchiveError } from './usage-archive-files'
import { assertOutsideDataFolder } from './usage-backup'

// Long enough to check a large archive file, short enough that the preview always appears.
const SECTION_TIMEOUT_MS = 20_000

type Collectors = {
  [Name in keyof SupportReportSections]: () =>
    SupportReportSections[Name] | Promise<SupportReportSections[Name]>
}

export interface SupportReportDependencies {
  collect: Collectors
  now: () => Date
  privateDirectory: string
  copy: (text: string) => void
  writeFile?: (path: string, text: string) => void
  sectionTimeoutMs?: number
  logError?: (message: string) => void
}

export interface SupportReport {
  create: () => Promise<string>
  // Both use the text the last create returned, so what the user read is what leaves the app.
  copy: () => void
  save: (pick: (suggestedName: string) => Promise<string | null>) => Promise<SupportReportSave>
}

const SAVE_ERRORS: Record<SupportReportSaveError, true> = {
  inside_data_folder: true,
  disk_full: true,
  in_use: true,
  file_access: true,
  unexpected: true
}

function saveError(error: unknown): SupportReportSaveError {
  const { code } = toArchiveError(error, 'damaged')
  return code in SAVE_ERRORS ? (code as SupportReportSaveError) : 'unexpected'
}

export function createSupportReport({
  collect,
  now,
  privateDirectory,
  copy,
  writeFile = (path, text) => writeFileSync(path, text, { flag: 'wx' }),
  sectionTimeoutMs = SECTION_TIMEOUT_MS,
  logError = console.error
}: SupportReportDependencies): SupportReport {
  let created: { text: string; at: Date } | null = null
  let creating: Promise<string> | null = null

  // Alone and with a time limit: a missing CLI or a damaged archive is exactly when a report is
  // needed. The error itself can name files, so only the section is logged.
  async function section<Name extends keyof SupportReportSections>(
    name: Name
  ): Promise<Section<SupportReportSections[Name]>> {
    let timer: NodeJS.Timeout | undefined
    try {
      return await Promise.race([
        (async () => collect[name]())(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('Timed out')), sectionTimeoutMs)
        })
      ])
    } catch {
      logError(`[support-report] ${name} is unavailable`)
      return 'unavailable'
    } finally {
      clearTimeout(timer)
    }
  }

  async function build(): Promise<string> {
    const names = Object.keys(collect) as (keyof SupportReportSections)[]
    const sections = await Promise.all(names.map(async (name) => [name, await section(name)]))
    const at = now()
    const text = buildSupportReport({
      createdAt: at,
      ...Object.fromEntries(sections)
    } as SupportReportInput)
    created = { text, at }
    return text
  }

  function current(): { text: string; at: Date } {
    if (created === null) throw new Error('No support report was created')
    return created
  }

  function writeNew(path: string, text: string): void {
    try {
      writeFile(path, text)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') rmSync(path, { force: true })
      throw error
    }
  }

  // A new file is written in place: choosing it in Documents lets macOS open that one name, while a
  // neighbour there could ask for the whole folder. Replacing goes through a neighbour, so a failure
  // keeps the old file, and a link is replaced rather than followed into Megatron's own data.
  function write(destination: string, text: string): void {
    assertOutsideDataFolder(destination, privateDirectory)
    // lstat, so a link whose target is gone counts as something to replace.
    if (lstatSync(destination, { throwIfNoEntry: false }) === undefined)
      return writeNew(destination, text)
    const partial = `${destination}.${now().getTime()}.partial`
    writeNew(partial, text)
    try {
      renameSync(partial, destination)
    } catch (error) {
      rmSync(partial, { force: true })
      throw error
    }
  }

  return {
    create() {
      creating ??= build().finally(() => {
        creating = null
      })
      return creating
    },
    copy: () => copy(current().text),
    async save(pick) {
      const { text, at } = current()
      try {
        const destination = await pick(
          `megatron-support-report-${at.toISOString().slice(0, 10)}.txt`
        )
        if (destination === null) return { outcome: 'canceled' }
        write(destination, text)
        return { outcome: 'saved' }
      } catch (error) {
        const code = saveError(error)
        logError(`[support-report] not saved: ${code}`)
        return { outcome: 'failed', code }
      }
    }
  }
}
