import { describe, expect, it } from 'vitest'
import { importPaths } from './import-paths'

// Each case is what Claude Code 2.1.358 did with an invented file (docs/instructions.md, Imports).
describe('the imports in a file', () => {
  it.each([
    ['at the start of the text', '@a.md', ['a.md']],
    ['after a space', 'see @docs/a.md now', ['docs/a.md']],
    ['on a later line', 'first\n@a.md', ['a.md']],
    ['in a list', '- @a.md', ['a.md']],
    ['in a heading', '# @a.md', ['a.md']],
    ['in a quote', '> @a.md', ['a.md']],
    ['in bold', '**@a.md**', ['a.md']],
    ['in italics', '*@a.md*', ['a.md']],
    ['in an HTML tag', '<b>@a.md</b>', ['a.md']],
    ['after a byte order mark', '\uFEFF@a.md', ['a.md']],
    ['with Windows line endings', '@a.md\r\n@b.md\r\n', ['a.md', 'b.md']],
    ['without an extension', '@notes', ['notes']],
    ['from the home folder', '@~/notes/a.md', ['~/notes/a.md']],
    ['from a full path', '@C:/notes/a.md', ['C:/notes/a.md']],
    ['in an indented line that continues a paragraph', 'text\n    @a.md', ['a.md']]
  ])('count %s', (_where, text, expected) => {
    expect(importPaths(text)).toEqual(expected)
  })

  it('are listed in order, each once', () => {
    expect(importPaths('@b.md @a.md\n@b.md')).toEqual(['b.md', 'a.md'])
  })

  it.each([
    ['.', 'a.md'],
    [',', 'a.md'],
    [':', 'a.md'],
    [';', 'a.md'],
    ['!', 'a.md'],
    ['?', 'a.md'],
    ['#part', 'a.md']
  ])('lose a closing %s', (ending, expected) => {
    expect(importPaths(`@a.md${ending} more`)).toEqual([expected])
  })

  it('read an escaped space as a space', () => {
    expect(importPaths('@Design\\ Docs/a.md')).toEqual(['Design Docs/a.md'])
  })

  it.each([
    ['after a quotation mark', '"@a.md"'],
    ['after a round bracket', '(@a.md)'],
    ['after a square bracket', '[@a.md]'],
    ['in the address of a link', '[x](@a.md)'],
    ['in an email address', 'me@a.md'],
    ['in inline code', 'use `@a.md` here'],
    ['in inline code with two backticks', '``a ` @a.md``'],
    ['in a fenced block', '```\n@a.md\n```'],
    ['in a fenced block that never closes', '```\n@a.md'],
    ['in a fence of tildes', '~~~ts\n@a.md\n~~~'],
    ['in an indented block', 'text\n\n    @a.md\n'],
    ['in an HTML comment', '<!-- @a.md -->'],
    ['in an HTML comment over several lines', '<!--\n@a.md\n-->'],
    ['as a lone at sign', 'a @ b']
  ])('leave out a path %s', (_where, text) => {
    expect(importPaths(text)).toEqual([])
  })

  it('go on after a block of code or a comment', () => {
    expect(importPaths('```\n@a.md\n```\n@b.md\n<!-- @c.md -->\n@d.md')).toEqual(['b.md', 'd.md'])
  })

  it('treat a comment shown as code as code', () => {
    expect(importPaths('`<!--` @a.md `-->`')).toEqual(['a.md'])
  })
})
