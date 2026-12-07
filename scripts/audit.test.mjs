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

test('accepts listed tar advisories for the node-gyp dependency only', () => {
  assert.deepEqual(blockingAdvisories(report({ tar: nodeGypTar })), [])
})

test('blocks the tar advisory if another installation or consumer appears', () => {
  for (const tar of [
    { ...nodeGypTar, nodes: [...nodeGypTar.nodes, 'node_modules/tar'] },
    { ...nodeGypTar, effects: ['node-gyp', 'app-builder-lib'] }
  ]) {
    assert.match(blockingAdvisories(report({ tar })).join('\n'), /GHSA-9239-v992-p74f/)
  }
})
