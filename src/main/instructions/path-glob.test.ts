import { describe, expect, it } from 'vitest'
import { canMatchPath, matchesPathGlob } from './path-glob'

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
    ['/x/a(b)+.md', '/x/a(b)+.md'],
    ['**/[id]/x.md', '/app/[id]/x.md'],
    ['**/[id]/x.md', '/app/i/x.md'],
    ['!**/rules/keep.md', '/app/rules/other.md'],
    ['**/dot/*.md', '/app/dot/.hidden.md']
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
    ['C:/Work/[app/CLAUDE.md', FILE],
    ['!**/rules/keep.md', '/app/rules/keep.md'],
    ['C:\\Work\\\\[app\\]\\CLAUDE.md', 'C:/Work/[app]/CLAUDE.md']
  ])('%s does not match %s', (pattern, path) => {
    expect(matchesPathGlob(pattern, path)).toBe(false)
  })

  it('matches a file by its Windows path', () => {
    expect(matchesPathGlob('**/app/CLAUDE.md', 'C:\\Work\\app\\CLAUDE.md')).toBe(true)
  })

  // Claude Code knows these forms, and this matcher doesn't.
  it.each(['**/@(app|web)/CLAUDE.md', '**/!(web)/*.md', '**/x{1..3}.md', '**/x[[:digit:]].md'])(
    'can’t judge %s',
    (pattern) => {
      expect(matchesPathGlob(pattern, FILE)).toBeNull()
    }
  )

  it('gives up on a pattern made to take forever', () => {
    const stars = `${'*a'.repeat(400)}b`
    const braces = `${'{a,b}'.repeat(40)}`
    const startedAt = performance.now()
    expect(matchesPathGlob(stars, 'a'.repeat(2_000))).toBe(false)
    expect(matchesPathGlob(braces, 'a'.repeat(40))).toBeNull()
    expect(
      matchesPathGlob(
        `{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}${'*a'.repeat(1_500)}`,
        'a'.repeat(2_000)
      )
    ).toBeNull()
    expect(performance.now() - startedAt).toBeLessThan(1_000)
  })

  it('is checked quickly for whether it can match at all', () => {
    const startedAt = performance.now()
    canMatchPath(`{${','.repeat(200_000)}`)
    canMatchPath('{'.repeat(4_000))
    canMatchPath(`{${','.repeat(4_000)}`)
    expect(performance.now() - startedAt).toBeLessThan(1_000)
  })
})
