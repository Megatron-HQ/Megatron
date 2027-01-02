import { describe, expect, it } from 'vitest'
import { rulePaths } from './rule-paths'

const rule = (settings: string): string => `---\n${settings}\n---\n\nUse tabs.`

// Each case is what Claude Code 2.1.358 did with an invented rule (docs/instructions.md, Rules).
describe('the paths a rule waits for', () => {
  it.each([
    ['a list', "paths:\n  - 'src/**'\n  - 'lib/**'", ['src/**', 'lib/**']],
    ['one string', "paths: 'src/**'", ['src/**']],
    ['a string split at commas', 'paths: src/**, lib/**', ['src/**', 'lib/**']],
    ['every file below a folder', "paths: '**/*'", ['**/*']],
    ['two stars beside another pattern', "paths:\n  - '**'\n  - 'src/**'", ['**', 'src/**']],
    ['a pattern YAML refuses, which is repaired', 'paths: **/*.ts', ['**/*.ts']],
    ['an unclosed bracket, which is repaired', 'paths: [src', ['[src']]
  ])('are read from %s', (_form, settings, expected) => {
    expect(rulePaths(rule(settings))).toEqual(expected)
  })

  it.each([
    ['has no settings block', 'Use tabs.'],
    ['sets no paths', rule('owner: me')],
    ['has an empty list', rule('paths: []')],
    ['has a blank string', rule("paths: ''")],
    ['has a number', rule('paths: 12')],
    ['has a list of numbers', rule('paths: [1, 2]')],
    ['names every file', rule("paths: '**'")],
    ['has a block nobody can read', rule('paths: "src')],
    ['has a stray line in its block', rule('paths: src/**\nstray line')]
  ])('are null, so it loads at the start, when it %s', (_why, content) => {
    expect(rulePaths(content)).toBeNull()
  })

  it('are unknown when the block is over Megatron’s own limit', () => {
    const numbers = Array.from({ length: 11_000 }, (_, index) => index).join(', ')
    expect(rulePaths(rule(`paths: 'src/**'\nnumbers: [${numbers}]`))).toBe('unknown')
  })

  it('keep a comma inside braces', () => {
    expect(rulePaths(rule('paths: "src/*.{ts,tsx}, lib/**"'))).toEqual(['src/*.{ts,tsx}', 'lib/**'])
  })
})
