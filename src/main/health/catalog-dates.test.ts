import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { grantPath, resetGrantedPaths } from '../permissions'
import { readCatalogDates } from './catalog-dates'

let directory: string
let file: string
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'megatron-catalog-'))
  file = join(directory, 'known_marketplaces.json')
  grantPath(directory)
})
afterEach(() => {
  resetGrantedPaths()
  rmSync(directory, { recursive: true, force: true })
})

describe('readCatalogDates', () => {
  it('reads when Claude Code last refreshed each catalog', () => {
    writeFileSync(
      file,
      JSON.stringify({
        official: { source: {}, lastUpdated: '2026-12-30T03:34:12.227Z' },
        never: { source: {} },
        wrong: { lastUpdated: 'yesterday' },
        number: { lastUpdated: 5 },
        text: 'x'
      })
    )
    expect(readCatalogDates(file)).toEqual(new Map([['official', '2026-12-30T03:34:12.227Z']]))
  })

  it('knows no dates when the file is missing, damaged or not allowed', () => {
    expect(readCatalogDates(file).size).toBe(0)
    writeFileSync(file, '[not json')
    expect(readCatalogDates(file).size).toBe(0)
    writeFileSync(file, '["official"]')
    expect(readCatalogDates(file).size).toBe(0)
    writeFileSync(file, JSON.stringify({ a: { lastUpdated: '2026-12-30T03:34:12.227Z' } }))
    resetGrantedPaths()
    expect(readCatalogDates(file).size).toBe(0)
  })
})
