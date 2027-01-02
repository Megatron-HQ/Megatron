const FENCE = /^ {0,3}(`{3,}|~{3,})/
const COMMENT_START = /^ {0,3}<!--/
const COMMENT_END = '-->'

// Takes out comments that start a line, as Claude Code does before it sends `MEMORY.md`. One inside a
// sentence or a code block is sent: docs/instructions.md, Auto-memory.
export function withoutCommentBlocks(text: string): string {
  const lines = text.split('\n')
  const lastEnd = lines.findLastIndex((line) => line.includes(COMMENT_END))
  const kept: string[] = []
  let fence: string | null = null
  let isInComment = false
  lines.forEach((line, index) => {
    if (!isInComment) {
      const marks = FENCE.exec(line)?.[1]
      if (fence !== null) {
        if (marks?.startsWith(fence)) fence = null
      } else if (marks !== undefined) fence = marks
      else isInComment = COMMENT_START.test(line) && index <= lastEnd
    }
    if (!isInComment) {
      kept.push(line)
      return
    }
    const end = line.indexOf(COMMENT_END)
    if (end === -1) return
    isInComment = false
    const rest = line.slice(end + COMMENT_END.length)
    if (rest.trim() !== '') kept.push(rest)
  })
  return kept.join('\n')
}
