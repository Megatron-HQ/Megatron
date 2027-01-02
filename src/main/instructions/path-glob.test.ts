import { describe, expect, it } from 'vitest'
import { matchesPathGlob } from './path-glob'

const FILE = 'C:/Work/app/CLAUDE.md'

describe('a pattern in claudeMdExcludes', () => {
  it.each([
    ['**/app/CLAUDE.md', FILE],
    ['C:/Work/app/CLAUDE.md', FILE],
    ['C:/Work/**', FILE],
    ['**/*.md', FILE],
    ['**', FILE],
    ['C:/*/app/CLAUDE.md', FILE],
    ['C:/Work/a?p/CLAUDE.md', FILE],
    ['C:/Work/[a-c]pp/CLAUDE.md', FILE],
    ['**/{web,app}/CLAUDE.md', FILE],
    ['C:/Work/**/app/CLAUDE.md', FILE],
    ['C:\\Work\\app\\CLAUDE.md', FILE],
    ['/home/me/.claude/rules/**', '/home/me/.claude/rules/a/b.md'],
    ['**/a(b)+.md', '/x/a(b)+.md']
  ])('%s matches %s', (pattern, path) => {
    expect(matchesPathGlob(pattern, path)).toBe(true)
  })

  it.each([
    ['CLAUDE.md', FILE],
    ['app/CLAUDE.md', FILE],
    ['**/APP/CLAUDE.md', FILE],
    ['C:/*/CLAUDE.md', FILE],
    ['**/CLAUDE', FILE],
    ['C:/Work/[!a]pp/CLAUDE.md', FILE],
    ['', FILE],
    ['C:/Work/[app/CLAUDE.md', FILE]
  ])('%s does not match %s', (pattern, path) => {
    expect(matchesPathGlob(pattern, path)).toBe(false)
  })

  it('matches a file by its Windows path', () => {
    expect(matchesPathGlob('**/app/CLAUDE.md', 'C:\\Work\\app\\CLAUDE.md')).toBe(true)
  })

  it('gives up on a pattern made to take forever', () => {
    const stars = `${'*a'.repeat(400)}b`
    const braces = `${'{a,b}'.repeat(40)}`
    const startedAt = performance.now()
    expect(matchesPathGlob(stars, 'a'.repeat(2_000))).toBe(false)
    expect(matchesPathGlob(braces, 'a'.repeat(40))).toBe(false)
    expect(
      matchesPathGlob(
        `{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}${'*a'.repeat(1_500)}`,
        'a'.repeat(2_000)
      )
    ).toBe(false)
    expect(performance.now() - startedAt).toBeLessThan(1_000)
  })
})
