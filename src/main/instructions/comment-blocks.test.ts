import { expect, it } from 'vitest'
import { withoutCommentBlocks } from './comment-blocks'

const FENCE = '```'

// Each pair is what Claude Code 2.1.358 sent for that `MEMORY.md`.
it.each([
  ['a comment between lines', 'F1\n<!-- F2 -->\nF3', 'F1\nF3'],
  ['one left open after another', '<!-- A1 --><!-- A2\nA3\n-->\nA4', '<!-- A2\nA3\n-->\nA4'],
  ['two on a line', '<!-- B1 --><!-- B2 --> B3\nB4', ' B3\nB4'],
  ['text after a comment', '<!-- C1 --> C2 <!-- C3\nC4\n-->\nC5', ' C2 <!-- C3\nC4\n-->\nC5'],
  [
    'inline code in three backticks',
    `${FENCE}D1${FENCE}\n\n<!-- D2\nD3 -->\nD4`,
    `${FENCE}D1${FENCE}\n\nD4`
  ],
  [
    'a fence with a language inside a fence',
    `${FENCE}\nE1\n${FENCE}js\n<!-- E2 -->\n${FENCE}\n<!-- E3 -->\nE4`,
    `${FENCE}\nE1\n${FENCE}js\n<!-- E2 -->\n${FENCE}\nE4`
  ],
  ['a comment in a list', '- G1\n  <!-- G2 -->\n- G3', '- G1\n  <!-- G2 -->\n- G3'],
  [
    'indented comments',
    'H1\n\n    <!-- H2 -->\n\n   <!-- H3 -->\nH4',
    'H1\n\n    <!-- H2 -->\n\nH4'
  ],
  [
    'backticks inside tildes',
    `~~~\n${FENCE}\n<!-- I1 -->\n~~~\n<!-- I2 -->`,
    `~~~\n${FENCE}\n<!-- I1 -->\n~~~`
  ]
])('keeps what Claude Code keeps: %s', (_name, text, expected) => {
  expect(withoutCommentBlocks(text)).toBe(expected)
})
