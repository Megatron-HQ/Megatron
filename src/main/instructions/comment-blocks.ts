const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const COMMENT_START = /^( {0,3})<!--/
const CLOSED_COMMENT = /<!--.*?-->/g
const COMMENT_END = '-->'
const LIST_ITEM = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:\s|$)/

interface Fence {
  marks: string
}

function openingFence(line: string): Fence | null {
  const match = FENCE.exec(line)
  // With another backtick after it, the line is inline code.
  if (match === null || (match[1][0] === '`' && match[2].includes('`'))) return null
  return { marks: match[1] }
}

function closesFence(line: string, { marks }: Fence): boolean {
  const match = FENCE.exec(line)
  return match !== null && match[1].startsWith(marks) && match[2].trim() === ''
}

// Takes out comments that start a line, as Claude Code does before it sends `MEMORY.md`:
// docs/instructions.md, Auto-memory. One inside a sentence, a list or a code block is sent, and so is
// a second one that starts where the first ends and runs on to later lines.
export function withoutCommentBlocks(text: string): string {
  const lines = text.split('\n')
  const lastEnd = lines.findLastIndex((line) => line.includes(COMMENT_END))
  const kept: string[] = []
  let fence: Fence | null = null
  let isInList = false
  let isInComment = false
  lines.forEach((line, index) => {
    if (fence !== null) {
      if (closesFence(line, fence)) fence = null
      kept.push(line)
      return
    }
    if (!isInComment) {
      if (LIST_ITEM.test(line)) isInList = true
      else if (/^\S/.test(line)) isInList = false
      fence = openingFence(line)
      const indent = fence === null ? COMMENT_START.exec(line)?.[1] : undefined
      const startsBlock = indent !== undefined && (indent === '' || !isInList)
      if (!startsBlock || index > lastEnd) {
        kept.push(line)
        return
      }
      isInComment = true
    }
    const end = line.indexOf(COMMENT_END)
    if (end === -1) return
    isInComment = false
    const rest = line.slice(end + COMMENT_END.length).replace(CLOSED_COMMENT, '')
    if (rest.trim() !== '') kept.push(rest)
  })
  return kept.join('\n')
}
