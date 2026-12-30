import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blockingAdvisories } from './audit.mjs'

const advisory = (name, severity, id) => ({
  name,
  severity,
  title: `${name} issue`,
  url: `https://github.com/advisories/${id}`
})
const report = (vulnerabilities) => ({ auditReportVersion: 2, vulnerabilities })
const accepted = { 'GHSA-aaaa-aaaa-aaaa': 'fixture reason' }
const squirrelGlob = {
  glob: {
    via: [advisory('glob', 'moderate', 'GHSA-c6wh-w8c3-cv3g')],
    nodes: ['node_modules/glob'],
    effects: ['rimraf']
  },
  rimraf: { via: ['glob'], effects: ['temp'] },
  temp: { via: ['rimraf'], effects: ['electron-winstaller'] },
  'electron-winstaller': { via: ['temp'], effects: ['electron-builder-squirrel-windows'] }
}
const nodeGypTar = {
  via: [advisory('tar', 'high', 'GHSA-9239-v992-p74f')],
  nodes: ['node_modules/node-gyp/node_modules/tar'],
  effects: ['node-gyp']
}

test('ignores an accepted advisory and the packages that only inherit it', () => {
  const found = blockingAdvisories(
    report({
      minimatch: { via: [advisory('minimatch', 'moderate', 'GHSA-aaaa-aaaa-aaaa')] },
      eslint: { via: ['minimatch'] }
    }),
    accepted
  )
  assert.deepEqual(found, [])
})
test('blocks a moderate or higher advisory that is not accepted, once per advisory', () => {
  const found = blockingAdvisories(
    report({
      undici: { via: [advisory('undici', 'high', 'GHSA-bbbb-bbbb-bbbb')] },
      '@electron/get': { via: ['undici'] },
      'fast-uri': {
        via: [
          advisory('fast-uri', 'moderate', 'GHSA-cccc-cccc-cccc'),
          advisory('fast-uri', 'moderate', 'GHSA-cccc-cccc-cccc')
        ]
      }
    }),
    accepted
  )
  assert.equal(found.length, 2)
  assert.match(found.join('\n'), /GHSA-bbbb-bbbb-bbbb/)
  assert.match(found.join('\n'), /GHSA-cccc-cccc-cccc/)
})
test('ignores advisories below moderate', () => {
  const found = blockingAdvisories(
    report({ 'fast-uri': { via: [advisory('fast-uri', 'low', 'GHSA-dddd-dddd-dddd')] } }),
    accepted
  )
  assert.deepEqual(found, [])
})
test('fails closed when npm did not return an audit report', () => {
  assert.throws(
    () => blockingAdvisories({ error: { code: 'ENOAUDIT', summary: 'offline' } }, accepted),
    /audit report/
  )
})

test('accepts legacy glob only in the unused Squirrel packaging chain', () => {
  assert.deepEqual(blockingAdvisories(report(squirrelGlob)), [])
})

test('blocks the glob advisory again if another installation or consumer appears', () => {
  for (const glob of [
    {
      ...squirrelGlob.glob,
      nodes: [...squirrelGlob.glob.nodes, 'node_modules/@electron/asar/node_modules/glob']
    },
    { ...squirrelGlob.glob, effects: ['rimraf', '@electron/asar'] }
  ]) {
    assert.match(
      blockingAdvisories(report({ ...squirrelGlob, glob })).join('\n'),
      /GHSA-c6wh-w8c3-cv3g/
    )
  }
})

const unseen = (severity) => advisory('tar', severity, 'GHSA-eeee-eeee-eeee')

test("accepts any tar advisory while node-gyp's copy is the only one affected", () => {
  for (const severity of ['moderate', 'high', 'critical'])
    assert.deepEqual(
      blockingAdvisories(report({ tar: { ...nodeGypTar, via: [unseen(severity)] } })),
      []
    )
})

test('blocks every tar advisory if another installation or consumer appears', () => {
  const via = [...nodeGypTar.via, unseen('moderate')]
  for (const tar of [
    { ...nodeGypTar, via, nodes: [...nodeGypTar.nodes, 'node_modules/tar'] },
    { ...nodeGypTar, via, nodes: ['node_modules/tar'] },
    { ...nodeGypTar, via, effects: ['node-gyp', 'app-builder-lib'] }
  ])
    assert.equal(blockingAdvisories(report({ tar })).length, 2)
})

test('blocks advisories for node-gyp itself and for its other dependencies', () => {
  const found = blockingAdvisories(
    report({
      tar: nodeGypTar,
      'node-gyp': {
        via: ['tar', advisory('node-gyp', 'moderate', 'GHSA-ffff-ffff-ffff')],
        nodes: ['node_modules/node-gyp'],
        effects: []
      },
      undici: {
        via: [advisory('undici', 'moderate', 'GHSA-bbbb-bbbb-bbbb')],
        nodes: ['node_modules/node-gyp/node_modules/undici'],
        effects: ['node-gyp']
      }
    })
  )
  assert.equal(found.length, 2)
  assert.match(found.join('\n'), /GHSA-ffff-ffff-ffff/)
  assert.match(found.join('\n'), /GHSA-bbbb-bbbb-bbbb/)
})
