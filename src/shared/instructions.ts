import type { ReadStatus } from './resource'

// Which instruction files Claude Code loads for a folder: docs/instructions.md.

export type InstructionScope = 'user' | 'project' | 'local'
export type InstructionKind = 'claude-md' | 'rule' | 'agents-md' | 'import'

export type InstructionLoad =
  | { when: 'start' }
  | { when: 'matching-file'; paths: string[] }
  // In a folder below the project: once Claude opens a file in one of these.
  | { when: 'folder-opened'; folders: string[] }
  | {
      when: 'never'
      reason:
        | 'blank'
        | 'too-large'
        | 'excluded'
        | 'main-checkout'
        | 'claude-md-first'
        | 'agents-md-off'
        | 'needs-approval'
    }
  // The file, or something that decides about it, couldn't be read or judged.
  | { when: 'unknown' }

export type InstructionProblem =
  // As written in the file.
  | { code: 'import-missing' | 'import-too-deep' | 'import-backslash'; path: string }
  // The earlier file with the same text.
  | { code: 'same-text'; path: string }
  // The rule's first pattern. None of them can match a file.
  | { code: 'rule-never-matches'; path: string }
  | { code: 'very-long' }

export interface InstructionFile {
  path: string
  scope: InstructionScope
  kind: InstructionKind
  importedBy: string[] // empty for a file Claude Code finds by itself
  status: ReadStatus
  load: InstructionLoad
  // Null when the file wasn't read.
  characters: number | null
  estimatedTokens: number | null
  problems: InstructionProblem[]
}

// The notes Claude keeps about a project for itself.
export interface AutoMemoryFile {
  path: string
  bytes: number
}

export type AutoMemory =
  // The user hasn't asked Megatron to look.
  | { status: 'not-shown' }
  | {
      status: 'shown'
      folder: string
      // Why Claude Code may use another folder: a repository around the project, or a settings file,
      // that Megatron can't read.
      folderDoubt: 'repository-above' | 'unread-settings' | null
      use: 'on' | 'off' | 'unknown'
      access: Extract<ReadStatus, 'read' | 'missing' | 'needs-access' | 'unreadable'>
      // `MEMORY.md`, the only file sent at the start.
      index: (AutoMemoryFile & { estimatedTokens: number | null; isCut: boolean }) | null
      notes: AutoMemoryFile[]
      isComplete: boolean
    }

export interface InstructionsReport {
  // Null for the user's own files only.
  projectPath: string | null
  // In the order Claude Code reaches them, those below the project last.
  files: InstructionFile[]
  // The nearest folder above the project that Megatron may not read. It and those above can hold more.
  unreadAbove: string | null
  isComplete: boolean
}

export interface ProjectInstructionsReport extends InstructionsReport {
  // Null for the user's own files: Claude keeps its notes by project.
  autoMemory: AutoMemory | null
}

// One file's text, read when the user opens it and never stored.
export type InstructionText =
  { status: 'read'; text: string } | { status: 'missing' | 'too-large' | 'unreadable' }

export type InstructionsInspection =
  | { ok: true; report: ProjectInstructionsReport }
  | { ok: false; reason: 'needs-access' | 'missing' | 'unavailable' }
