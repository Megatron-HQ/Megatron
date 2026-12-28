import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupportReportSections } from './support-report'
import { createSupportReport, type SupportReportDependencies } from './support-report-service'

const PRIVATE = '/Users/pat-example/secret-client sk-ant-PLANTED'
const failing = (): never => {
  throw new Error(PRIVATE)
}

let folder: string
let copy: ReturnType<typeof vi.fn<(text: string) => void>>
let logError: ReturnType<typeof vi.fn<(message: string) => void>>

const sectionNames = [
  ...['app', 'updates', 'claudeCli', 'claudeFolder', 'scans', 'indexHealth', 'indexCounts'],
  ...['archiveHealth', 'archiveContents', 'projects', 'problems']
] as (keyof SupportReportSections)[]
const allFailing = Object.fromEntries(
  sectionNames.map((name) => [name, failing])
) as unknown as SupportReportDependencies['collect']

function make(
  changes: Partial<SupportReportDependencies['collect']> = {},
  options: Partial<SupportReportDependencies> = {}
): ReturnType<typeof createSupportReport> {
  return createSupportReport({
    collect: { ...allFailing, ...changes },
    now: () => new Date('2026-12-27T10:15:00.000Z'),
    privateDirectory: join(folder, 'data'),
    copy,
    logError,
    ...options
  })
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'megatron-support-report-'))
  mkdirSync(join(folder, 'data'))
  copy = vi.fn()
  logError = vi.fn()
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

describe('create', () => {
  it('reports what it can when other sections fail, and logs no error text', async () => {
    const text = await make({ problems: () => [{ code: 'scan_failed', count: 2 }] }).create()
    expect(text).toContain('scan_failed: 2')
    expect(text).toContain('Claude CLI\n  unavailable')
    expect(text).not.toMatch(/pat-example|PLANTED/)
    expect(logError).toHaveBeenCalledTimes(sectionNames.length - 1)
    expect(logError).toHaveBeenCalledWith('[support-report] claudeCli is unavailable')
    expect(JSON.stringify(logError.mock.calls)).not.toMatch(/pat-example|PLANTED/)
  })

  it('does not wait for a section that hangs', async () => {
    const report = make(
      { claudeCli: () => new Promise(() => {}), problems: () => [] },
      { sectionTimeoutMs: 5 }
    )
    expect(await report.create()).toContain('Claude CLI\n  unavailable')
  })

  it('makes one report when asked twice at once', async () => {
    const problems = vi.fn(() => [])
    const report = make({ problems })
    const [first, second] = await Promise.all([report.create(), report.create()])
    expect(first).toBe(second)
    expect(problems).toHaveBeenCalledTimes(1)
    await report.create()
    expect(problems).toHaveBeenCalledTimes(2)
  })
})

describe('copy', () => {
  it('copies exactly the previewed text', async () => {
    const report = make()
    const text = await report.create()
    report.copy()
    expect(copy).toHaveBeenCalledWith(text)
  })

  it('refuses before a report exists', () => {
    expect(() => make().copy()).toThrow('No support report was created')
  })
})

describe('save', () => {
  it('writes exactly the previewed text where the user chose', async () => {
    const report = make()
    const text = await report.create()
    const destination = join(folder, 'report.txt')
    const pick = vi.fn(async () => destination)
    expect(await report.save(pick)).toEqual({ outcome: 'saved' })
    expect(pick).toHaveBeenCalledWith('megatron-support-report-2026-12-27.txt')
    expect(readFileSync(destination, 'utf8')).toBe(text)
  })

  it('writes nothing when the user cancels', async () => {
    const writeFile = vi.fn()
    const report = make({}, { writeFile })
    await report.create()
    expect(await report.save(async () => null)).toEqual({ outcome: 'canceled' })
    expect(writeFile).not.toHaveBeenCalled()
  })

  it("refuses Megatron's own data folder", async () => {
    const report = make()
    await report.create()
    const destination = join(folder, 'data', 'preferences.json')
    writeFileSync(destination, '{}')
    expect(await report.save(async () => destination)).toEqual({
      outcome: 'failed',
      code: 'inside_data_folder'
    })
    expect(readFileSync(destination, 'utf8')).toBe('{}')
  })

  const fullDisk: Partial<SupportReportDependencies> = {
    writeFile: (path, text) => {
      writeFileSync(path, text.slice(0, 10))
      throw Object.assign(new Error(PRIVATE), { code: 'ENOSPC' })
    }
  }

  it('replaces a file the user chose to replace', async () => {
    const report = make()
    const text = await report.create()
    const destination = join(folder, 'report.txt')
    writeFileSync(destination, 'an older report')
    expect(await report.save(async () => destination)).toEqual({ outcome: 'saved' })
    expect(readFileSync(destination, 'utf8')).toBe(text)
    expect(readdirSync(folder).sort()).toEqual(['data', 'report.txt'])
  })

  it('keeps the file it could not replace', async () => {
    const report = make({}, fullDisk)
    await report.create()
    const destination = join(folder, 'report.txt')
    writeFileSync(destination, 'an older report')
    expect(await report.save(async () => destination)).toMatchObject({ code: 'disk_full' })
    expect(readFileSync(destination, 'utf8')).toBe('an older report')
    expect(readdirSync(folder).sort()).toEqual(['data', 'report.txt'])
  })

  // Creating a file link needs Developer Mode on Windows.
  it.skipIf(process.platform === 'win32')(
    "never writes through a link into Megatron's data folder",
    async () => {
      const report = make()
      const text = await report.create()
      const target = join(folder, 'data', 'preferences.json')
      writeFileSync(target, '{}')
      const destination = join(folder, 'notes.txt')
      symlinkSync(target, destination)
      expect(await report.save(async () => destination)).toEqual({ outcome: 'saved' })
      expect(readFileSync(target, 'utf8')).toBe('{}')
      expect(readFileSync(destination, 'utf8')).toBe(text)
    }
  )

  it.skipIf(process.platform === 'win32')('replaces a link whose target is gone', async () => {
    const report = make()
    const text = await report.create()
    const target = join(folder, 'gone.txt')
    const destination = join(folder, 'notes.txt')
    symlinkSync(target, destination)
    expect(await report.save(async () => destination)).toEqual({ outcome: 'saved' })
    expect(readFileSync(destination, 'utf8')).toBe(text)
    expect(existsSync(target)).toBe(false)
  })

  it('leaves no half-written file behind, and logs only the code', async () => {
    const report = make({}, fullDisk)
    await report.create()
    logError.mockClear()
    const destination = join(folder, 'report.txt')
    expect(await report.save(async () => destination)).toEqual({
      outcome: 'failed',
      code: 'disk_full'
    })
    expect(existsSync(destination)).toBe(false)
    expect(logError.mock.calls).toEqual([['[support-report] not saved: disk_full']])
  })

  it('says when the chosen place cannot be written', async () => {
    const report = make()
    await report.create()
    expect(await report.save(async () => join(folder, 'gone', 'report.txt'))).toEqual({
      outcome: 'failed',
      code: 'file_access'
    })
    expect(await report.save(failing)).toEqual({ outcome: 'failed', code: 'unexpected' })
  })

  it('refuses before a report exists', async () => {
    await expect(make().save(async () => null)).rejects.toThrow('No support report was created')
  })
})
