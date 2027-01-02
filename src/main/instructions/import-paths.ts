// Which `@path` imports a file holds: docs/instructions.md, Imports.

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])\s/
const INDENTED = /^(?: {4}|\t)/
// After a space, emphasis or an HTML tag, never after a quotation mark or a bracket.
const IMPORT = /(?<=^|[\s*_~]|<\/?[a-zA-Z][^<>]{0,200}>)@((?:\\ |[^\s\\<*])+)/gm
const BACKSLASH_IMPORT = /(?<=^|[\s*_~])@([^\s\\<*@]+\\[^\s<*]+\.\w+)/gm
const COMMENT_START = '<!--'
const COMMENT_END = '-->'

// Takes out fenced and indented code. A blank line stays in its place to end the paragraph.
function withoutCodeBlocks(text: string): string {
  const kept: string[] = []
  let fence: string | null = null
  let isAfterBlank = true
  let isInList = false
  let isIndentedCode = false
  for (const line of text.split('\n')) {
    const marker = FENCE.exec(line)
    if (fence !== null) {
      const isClosing =
        marker !== null &&
        marker[1][0] === fence[0] &&
        marker[1].length >= fence.length &&
        marker[2].trim() === ''
      if (isClosing) fence = null
      kept.push('')
      continue
    }
    if (marker !== null && !(marker[1][0] === '`' && marker[2].includes('`'))) {
      fence = marker[1]
      kept.push('')
      continue
    }
    const isBlank = line.trim() === ''
    if (LIST_ITEM.test(line) && !isIndentedCode) isInList = true
    else if (!isBlank && !/^\s/.test(line) && isAfterBlank) isInList = false
    isIndentedCode =
      INDENTED.test(line) && !isInList && (isIndentedCode || isAfterBlank) && !isBlank
    kept.push(isIndentedCode ? '' : line)
    isAfterBlank = isBlank || isIndentedCode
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
  const text = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  return withoutInlineCodeAndComments(withoutCodeBlocks(text))
}

// Windows paths, which Claude Code doesn't import.
export function backslashImports(content: string): string[] {
  return [...new Set([...proseOf(content).matchAll(BACKSLASH_IMPORT)].map(([, path]) => path))]
}

export function importPaths(content: string): string[] {
  const prose = proseOf(content)
  const paths = new Set<string>()
  for (const { 1: written, index } of prose.matchAll(IMPORT)) {
    const isInUnderscores = prose[index - 1] === '_'
    const path = (isInUnderscores ? written.replace(/_+$/, '') : written)
      .replace(/#.*$/, '')
      .replace(/[.,:;!?]+$/, '')
      .replaceAll('\\ ', ' ')
    if (/^[\p{L}\p{N}._~/-]/u.test(path)) paths.add(path)
  }
  return [...paths]
}
