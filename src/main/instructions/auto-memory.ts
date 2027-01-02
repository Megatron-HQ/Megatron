import { homedir } from 'os'
import { isAbsolute, join } from 'path'
import type { AutoMemory, AutoMemoryFile } from '../../shared/instructions'
import { readSources, type SourceContent } from '../config/config-inspector'
import { withoutFrontmatter } from '../ingest/claude-frontmatter'
import { repositoryRootOf } from '../ingest/local-settings'
import {
  allowedStatSync,
  claudeConfig,
  isPathAllowed,
  readAllowedDirectoryEntries,
  readAllowedFile
} from '../permissions'
import { CHARS_PER_TOKEN } from '../ingest/skill-parser'
import { hasUnreadFolderAbove } from './load-rules'

// Claude's own notes about a project: docs/instructions.md, Auto-memory. Call only once the user
// has asked to see them.

type ShownAutoMemory = Extract<AutoMemory, { status: 'shown' }>

const INDEX_FILE = 'MEMORY.md'
const SENT_LINES = 200
const SENT_CHARACTERS = 25_000
const MAX_INDEX_BYTES = 4 * 1024 * 1024
const MAX_NOTES = 1_000
const MAX_FOLDER_NAME = 200

// Claude Code's own suffix for a name it had to cut.
function suffixOf(path: string): string {
  let hash = 0
  for (let index = 0; index < path.length; index++)
    hash = ((hash << 5) - hash + path.charCodeAt(index)) | 0
  return Math.abs(hash).toString(36)
}

export function memoryFolderName(projectRoot: string): string {
  const name = projectRoot.replace(/[^a-zA-Z0-9]/g, '-')
  return name.length <= MAX_FOLDER_NAME
    ? name
    : `${name.slice(0, MAX_FOLDER_NAME)}-${suffixOf(projectRoot)}`
}

function chosenFolder(sources: readonly SourceContent[], home: string): string | null {
  for (const { settings } of sources) {
    const value = settings.autoMemoryDirectory
    if (typeof value !== 'string') continue
    if (value.startsWith('~/')) return join(home, value.slice(2))
    if (isAbsolute(value)) return join(value)
  }
  return null
}

// A file that couldn't be read leaves the answer open only when nothing above it decides.
function stateOfUse(sources: readonly SourceContent[]): ShownAutoMemory['use'] {
  for (const { settings, status } of sources) {
    if (status !== 'read' && status !== 'missing') return 'unknown'
    if (typeof settings.autoMemoryEnabled === 'boolean')
      return settings.autoMemoryEnabled ? 'on' : 'off'
  }
  return 'on'
}

function sentPart(contents: string): { text: string; isCut: boolean } {
  const text = withoutFrontmatter(contents).trim()
  const sent = text.split('\n').slice(0, SENT_LINES).join('\n').slice(0, SENT_CHARACTERS)
  return { text: sent, isCut: sent.length < text.length }
}

function readIndex(file: AutoMemoryFile): ShownAutoMemory['index'] {
  const { status, contents } = readAllowedFile(file.path, MAX_INDEX_BYTES)
  if (status === 'too_large') return { ...file, estimatedTokens: null, isCut: true }
  if (contents === null) return { ...file, estimatedTokens: null, isCut: false }
  const { text, isCut } = sentPart(contents.toString('utf8'))
  return { ...file, estimatedTokens: Math.round(text.length / CHARS_PER_TOKEN), isCut }
}

function accessTo(folder: string): {
  access: ShownAutoMemory['access']
  names: string[]
} {
  if (!isPathAllowed(folder)) return { access: 'needs-access', names: [] }
  const { status, entries, unapprovedTarget } = readAllowedDirectoryEntries(folder)
  if (unapprovedTarget !== undefined) return { access: 'needs-access', names: [] }
  if (status === 'ok') return { access: 'read', names: entries.map(({ name }) => name) }
  return { access: status === 'missing' ? 'missing' : 'unreadable', names: [] }
}

export function inspectAutoMemory(projectPath: string, home: string = homedir()): ShownAutoMemory {
  const { sources } = readSources(projectPath, claudeConfig().settings)
  const repositoryRoot = repositoryRootOf(projectPath)
  const chosen = chosenFolder(sources, home)
  const folder =
    chosen ??
    join(claudeConfig().projects, memoryFolderName(repositoryRoot ?? projectPath), 'memory')

  const { access, names } = accessTo(folder)
  const noteNames = names.filter((name) => name.endsWith('.md') && name !== INDEX_FILE)
  const fileAt = (name: string): AutoMemoryFile | null => {
    const path = join(folder, name)
    const stats = allowedStatSync(path)
    return stats?.isFile() ? { path, bytes: stats.size } : null
  }
  const notes = noteNames
    .slice(0, MAX_NOTES)
    .map(fileAt)
    .filter((file) => file !== null)
  const index = names.includes(INDEX_FILE) ? fileAt(INDEX_FILE) : null
  return {
    status: 'shown',
    folder,
    isFolderCertain:
      chosen !== null || repositoryRoot !== null || !hasUnreadFolderAbove(projectPath),
    use: stateOfUse(sources),
    access,
    index: index && readIndex(index),
    notes,
    isComplete:
      (access === 'read' || access === 'missing') &&
      notes.length === noteNames.length &&
      (index !== null || !names.includes(INDEX_FILE))
  }
}
