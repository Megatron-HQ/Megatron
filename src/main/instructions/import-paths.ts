import { withoutFrontmatter } from '../ingest/claude-frontmatter'

// Which `@path` imports a file holds: docs/instructions.md, Imports.

const FENCE = /^(`{3,}|~{3,})(.*)$/
const LIST_MARKER = /^(?:[-*+]|\d{1,9}[.)])(?=\s|$)/
const CODE_INDENT = 4
// After a space, emphasis or an HTML tag, never after a quotation mark or a bracket.
const IMPORT = /(?<=^|[\s*_~]|<\/?[a-zA-Z][^<>]{0,200}>)@((?:\\ |[^\s\\<*])+)/gm
const BACKSLASH_IMPORT = /(?<=^|[\s*_~])@([^\s\\<*@]{1,1024}\\[^\s<*]{1,1024})/gm
const MAX_PATH_CHARS = 4_096
const ENDING = '.,:;!?'
const COMMENT_START = '<!--'
const COMMENT_END = '-->'

// How far the text after the leading space is from `start`. A tab goes to the next multiple of four.
function indentOf(line: string, start = 0): { columns: number; text: string } {
  let columns = start
  let index = 0
  for (; line[index] === ' ' || line[index] === '\t'; index++)
    columns += line[index] === '\t' ? CODE_INDENT - (columns % CODE_INDENT) : 1
  return { columns: columns - start, text: line.slice(index) }
}

// Takes out fenced and indented code, also inside lists, whose text starts further in. A blank line
// stays in its place to end the paragraph.
function withoutCodeBlocks(content: string): string {
  const kept: string[] = []
  const listIndents: number[] = []
  let fence: { marks: string; indent: number } | null = null
  let isAfterBlank = true
  let isIndentedCode = false
  for (const line of content.split('\n')) {
    const { columns, text } = indentOf(line)
    if (text.trim() === '') {
      kept.push('')
      isAfterBlank = true
      continue
    }
    if (fence !== null && columns >= fence.indent) {
      const marks = FENCE.exec(text)
      const isClosing =
        marks !== null &&
        columns - fence.indent < CODE_INDENT &&
        marks[1][0] === fence.marks[0] &&
        marks[1].length >= fence.marks.length &&
        marks[2].trim() === ''
      if (isClosing) fence = null
      kept.push('')
      isAfterBlank = true
      continue
    }
    fence = null
    // A line further out right below a list's text continues that text, unless it starts a block.
    const marker = LIST_MARKER.exec(text)
    if (isAfterBlank || marker !== null || FENCE.test(text))
      while (listIndents.length > 0 && columns < listIndents.at(-1)!) listIndents.pop()
    const indent = listIndents.at(-1) ?? 0
    isIndentedCode = columns - indent >= CODE_INDENT && (isAfterBlank || isIndentedCode)
    if (isIndentedCode) {
      kept.push('')
      continue
    }
    let body = text
    let fenceIndent = indent
    let fenceGap = columns - indent
    if (marker !== null) {
      const rest = indentOf(text.slice(marker[0].length), columns + marker[0].length)
      const gap = rest.columns >= 1 && rest.columns <= CODE_INDENT ? rest.columns : 1
      fenceIndent = columns + marker[0].length + gap
      listIndents.push(fenceIndent)
      fenceGap = rest.columns - gap
      body = rest.text
    }
    const opening = fenceGap < CODE_INDENT ? FENCE.exec(body) : null
    if (opening !== null && !(opening[1][0] === '`' && opening[2].includes('`'))) {
      fence = { marks: opening[1], indent: fenceIndent }
      kept.push('')
    } else kept.push(line)
    isAfterBlank = false
  }
  return kept.join('\n')
}

// Where each run of backticks that opens inline code is closed, by a run of the same length in the
// same paragraph. Worked out backwards so that a long file of stray backticks stays quick.
function codeSpanEnds(text: string): Map<number, number> {
  const ends = new Map<number, number>()
  let nextOfLength = new Map<number, number>()
  const marks = [...text.matchAll(/`+|\n[ \t]*(?=\n)/g)]
  for (const mark of marks.reverse()) {
    if (mark[0][0] !== '`') {
      nextOfLength = new Map()
      continue
    }
    const { length } = mark[0]
    const next = nextOfLength.get(length)
    if (next !== undefined) ends.set(mark.index, next + length)
    nextOfLength.set(length, mark.index)
  }
  return ends
}

function withoutInlineCodeAndComments(text: string): string {
  const ends = codeSpanEnds(text)
  const lastCommentEnd = text.lastIndexOf(COMMENT_END)
  const starts = /`+|<!--/g
  let kept = ''
  let position = 0
  for (let match = starts.exec(text); match !== null; match = starts.exec(text)) {
    const isComment = match[0] === COMMENT_START
    const end = isComment
      ? match.index < lastCommentEnd
        ? text.indexOf(COMMENT_END, match.index) + COMMENT_END.length
        : undefined
      : ends.get(match.index)
    if (end === undefined) continue
    kept += `${text.slice(position, match.index)} `
    position = end
    starts.lastIndex = end
  }
  return kept + text.slice(position)
}

function proseOf(content: string): string {
  const text = withoutFrontmatter(content)
  return withoutInlineCodeAndComments(withoutCodeBlocks(text))
}

// A loop, because a regular expression tries a long run again from each of its characters.
function withoutEnding(text: string, characters: string): string {
  let end = text.length
  while (end > 0 && characters.includes(text[end - 1])) end--
  return text.slice(0, end)
}

// Windows paths, which Claude Code doesn't import.
export function backslashImports(content: string): string[] {
  const paths = [...proseOf(content).matchAll(BACKSLASH_IMPORT)]
    .map(([, written]) => withoutEnding(written, ENDING))
    .filter((path) => /\.\w{1,16}$/.test(path))
  return [...new Set(paths)]
}

export function importPaths(content: string): string[] {
  const prose = proseOf(content)
  const paths = new Set<string>()
  for (const { 1: written, index } of prose.matchAll(IMPORT)) {
    if (written.length > MAX_PATH_CHARS) continue
    const isInUnderscores = prose[index - 1] === '_'
    const [whole] = (isInUnderscores ? withoutEnding(written, '_') : written).split('#', 1)
    const path = withoutEnding(whole, ENDING).replaceAll('\\ ', ' ')
    if (/^[\p{L}\p{N}._~/-]/u.test(path)) paths.add(path)
  }
  return [...paths]
}
