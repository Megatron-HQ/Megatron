import type {
  AutoMemory,
  InstructionFile,
  InstructionKind,
  InstructionLoad,
  InstructionProblem,
  InstructionText
} from '../../../shared/instructions'
import { isWithinProjectPath } from '../../../shared/project-path'
import type { ReadStatus } from '../../../shared/resource'
import { SOURCE_STATUS } from './config-view'

export const KIND_LABELS: Record<InstructionKind, string> = {
  'claude-md': 'Instructions',
  rule: 'Rule',
  'agents-md': 'AGENTS.md',
  import: 'Import'
}

export type InstructionGroup = 'start' | 'later' | 'unknown' | 'never'

export const GROUP_TITLES: Record<InstructionGroup, { title: string; hint: string }> = {
  start: { title: 'At the start', hint: 'Claude Code sends these with your first message.' },
  later: { title: 'Later', hint: 'Added when Claude opens a matching file or folder.' },
  unknown: { title: 'Can’t tell', hint: 'Megatron can’t work out whether these load.' },
  never: { title: 'Not loaded', hint: 'Claude Code leaves these out.' }
}

const GROUP_OF: Record<InstructionLoad['when'], InstructionGroup> = {
  start: 'start',
  'matching-file': 'later',
  'folder-opened': 'later',
  unknown: 'unknown',
  never: 'never'
}

export interface InstructionSection {
  group: InstructionGroup
  files: InstructionFile[]
  estimatedTokens: number
}

// Keeps the order Claude Code reaches them, and leaves out a group with no files.
export function groupByLoad(files: readonly InstructionFile[]): InstructionSection[] {
  return (Object.keys(GROUP_TITLES) as InstructionGroup[])
    .map((group) => {
      const members = files.filter(({ load }) => GROUP_OF[load.when] === group)
      return {
        group,
        files: members,
        estimatedTokens: members.reduce((sum, file) => sum + (file.estimatedTokens ?? 0), 0)
      }
    })
    .filter((section) => section.files.length > 0)
}

const withForwardSlashes = (path: string): string => path.replaceAll('\\', '/')

// Below the project a file goes by its place in it, elsewhere by its full path.
export function displayPath(path: string, projectPath: string | null): string {
  if (projectPath === null || !isWithinProjectPath(path, projectPath)) return path
  // Not measured on the normalized path: lowercasing can change a name's length.
  const folder = withForwardSlashes(projectPath).replace(/\/+$/, '')
  return withForwardSlashes(path).slice(folder.length + 1) || '.'
}

// A row cuts the folder short before the file's name.
export function splitPath(path: string): [folder: string, name: string] {
  const nameAt = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1
  return [path.slice(0, nameAt), path.slice(nameAt)]
}

export function matchesSearch(
  file: InstructionFile,
  projectPath: string | null,
  search: string
): boolean {
  const wanted = withForwardSlashes(search.trim()).toLowerCase()
  const shown = withForwardSlashes(displayPath(file.path, projectPath)).toLowerCase()
  return shown.includes(wanted)
}

const NEVER_REASONS: Record<Extract<InstructionLoad, { when: 'never' }>['reason'], string> = {
  blank: 'The file is empty.',
  'too-large': 'The file is over 4 MB, and Claude Code skips files that large.',
  excluded: 'The claudeMdExcludes setting leaves it out.',
  'main-checkout':
    'It belongs to the main checkout. A worktree inside that checkout uses its own files instead.',
  'claude-md-first': 'Claude Code reads AGENTS.md only where no CLAUDE.md loads.',
  'agents-md-off': 'Your settings tell Claude Code not to read AGENTS.md.',
  'needs-approval':
    'It’s outside the project, and Claude Code isn’t allowed to import from there. Claude Code asks about this once in each project, and leaves such files out if you decline.'
}

const UNREAD_REASONS: Partial<Record<ReadStatus, string>> = {
  'needs-access': 'Megatron may not read this folder, so it can’t say what the file holds.',
  missing: 'The file is no longer there.',
  unreadable: 'Megatron can’t read this file right now.'
}

export function loadReason(file: InstructionFile, projectPath: string | null): string {
  const { load } = file
  switch (load.when) {
    case 'start':
      return 'Claude Code sends it with your first message.'
    case 'matching-file':
      return `Claude Code adds it when Claude opens a file that matches ${load.paths.join(' or ')}.`
    case 'folder-opened': {
      const folders = load.folders.map((folder) => displayPath(folder, projectPath))
      return `Claude Code adds it when Claude opens a file in ${folders.join(' or ')}.`
    }
    case 'never':
      return NEVER_REASONS[load.reason]
    case 'unknown':
      return (
        UNREAD_REASONS[file.status] ??
        'Something that decides this couldn’t be read or judged, such as a folder above the project, the approval for outside files, or a claudeMdExcludes pattern.'
      )
  }
}

const SHORT_REASONS: Record<Extract<InstructionLoad, { when: 'never' }>['reason'], string> = {
  blank: 'Empty',
  'too-large': 'Too large',
  excluded: 'Excluded',
  'main-checkout': 'Main checkout’s',
  'claude-md-first': 'CLAUDE.md is used',
  'agents-md-off': 'Turned off',
  'needs-approval': 'Needs approval'
}

// The few words a closed row has room for.
export function loadSummary({ load, status }: InstructionFile, projectPath: string | null): string {
  switch (load.when) {
    case 'start':
      return ''
    case 'matching-file':
      return load.paths.join(', ')
    case 'folder-opened':
      return `In ${load.folders.map((folder) => displayPath(folder, projectPath)).join(', ')}`
    case 'never':
      return SHORT_REASONS[load.reason]
    case 'unknown':
      // The group already says that Megatron can't tell.
      return status === 'read' ? '' : SOURCE_STATUS[status]
  }
}

const PROBLEM_LABELS: Record<InstructionProblem['code'], string> = {
  'import-missing': 'Import not found',
  'import-too-deep': 'Import too deep',
  'import-backslash': 'Import not read',
  'rule-never-matches': 'Never matches',
  'same-text': 'Same text',
  'very-long': 'Very long'
}

// Broken first: a repeated or long file still works.
const PROBLEM_ORDER = Object.keys(PROBLEM_LABELS) as InstructionProblem['code'][]
const IS_BROKEN: ReadonlySet<InstructionProblem['code']> = new Set([
  'import-missing',
  'import-too-deep',
  'import-backslash',
  'rule-never-matches'
])

export function problemTag(
  problems: readonly InstructionProblem[]
): { text: string; isBroken: boolean } | null {
  const code = PROBLEM_ORDER.find((candidate) =>
    problems.some((problem) => problem.code === candidate)
  )
  return code === undefined ? null : { text: PROBLEM_LABELS[code], isBroken: IS_BROKEN.has(code) }
}

export function describeProblem(problem: InstructionProblem, projectPath: string | null): string {
  switch (problem.code) {
    case 'import-missing':
      return `It imports @${problem.path}, but there is no such file. Claude Code skips it without saying so.`
    case 'import-too-deep':
      return `It imports @${problem.path}, which is more than four imports deep, so Claude Code stops before it.`
    case 'import-backslash':
      return `It names @${problem.path} with backslashes, which Claude Code doesn’t read as an import. Write it with forward slashes.`
    case 'rule-never-matches':
      return `Its paths pattern ${problem.path} has a bracket that never closes, so it matches no file and the rule never loads.`
    case 'same-text':
      return `It has the same text as ${displayPath(problem.path, projectPath)}. Claude Code sends both.`
    case 'very-long':
      return 'It’s over 40,000 characters, where Claude Code starts to warn about its length.'
  }
}

export const NO_TEXT: Record<Exclude<InstructionText['status'], 'read'>, string> = {
  missing: 'This file changed or is gone. Refresh to see what applies now.',
  'too-large': 'The file is too large to show here.',
  unreadable: 'Megatron can’t read this file right now.'
}

export function autoMemoryNotices(memory: Extract<AutoMemory, { status: 'shown' }>): string[] {
  const { use, folderDoubt, access, index, notes, isComplete } = memory
  const notices: string[] = []
  if (use === 'off')
    notices.push('Auto-memory is turned off here, so Claude Code sends none of this.')
  if (use === 'unknown')
    notices.push('A settings file couldn’t be read, so Megatron can’t tell if auto-memory is on.')
  if (folderDoubt === 'unread-settings')
    notices.push('A settings file that Megatron couldn’t read may name another folder.')
  if (folderDoubt === 'repository-above')
    notices.push(
      'If this project is inside a repository, Claude Code uses the repository’s notes instead. Megatron can’t see the folders above.'
    )
  if (access === 'needs-access') notices.push('Megatron needs access to this folder.')
  else if (access === 'unreadable') notices.push('Megatron can’t read this folder right now.')
  else if (!isComplete) notices.push('Some notes couldn’t be read, so this list may be incomplete.')
  else if (index === null && notes.length === 0)
    notices.push('Claude has written no notes for this project.')
  return notices
}

type AutoMemoryUse = Extract<AutoMemory, { status: 'shown' }>['use']

interface NoteDescription {
  when: string
  text: string
}

const UNKNOWN_USE: NoteDescription = {
  when: 'Can’t tell',
  text: 'Megatron can’t tell if auto-memory is on here, so it can’t say if this is used.'
}

export function describeIndex(use: AutoMemoryUse, isCut: boolean): NoteDescription {
  if (use === 'unknown') return UNKNOWN_USE
  if (use === 'off')
    return { when: 'Not sent', text: 'Auto-memory is off here, so this index isn’t sent.' }
  return {
    when: 'Sent at the start',
    text: isCut
      ? 'Claude Code sends only its first 200 lines or 25,000 characters, whichever comes first.'
      : 'Claude Code sends this index so Claude knows which notes exist.'
  }
}

export function describeNote(use: AutoMemoryUse): NoteDescription {
  if (use === 'unknown') return UNKNOWN_USE
  if (use === 'off') return { when: 'Not used', text: 'Auto-memory is off here.' }
  return {
    when: 'When Claude needs it',
    text: 'Claude opens this note when it looks useful. It isn’t sent at the start.'
  }
}
