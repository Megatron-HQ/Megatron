import { homedir } from 'os'
import { isAbsolute, join } from 'path'
import type { AutoMemory, AutoMemoryFile } from '../../shared/instructions'
import { readSources, type SourceContent } from '../config/config-inspector'
import { withoutFrontmatter } from '../ingest/claude-frontmatter'
import { sharedRepositoryPathOf } from '../ingest/local-settings'
import {
  allowedRealpathSync,
  allowedStatSync,
  claudeConfig,
  isPathAllowed,
  readAllowedDirectoryEntries,
  readAllowedFile
} from '../permissions'
import { CHARS_PER_TOKEN } from '../ingest/skill-parser'
import { withoutCommentBlocks } from './comment-blocks'
import { hasUnreadFolderAbove } from './load-rules'
import { markdownFilesIn } from './locate'

// Claude's own notes about a project: docs/instructions.md, Auto-memory. Call only once the user
// has asked to see them.

type ShownAutoMemory = Extract<AutoMemory, { status: 'shown' }>

const INDEX_FILE = 'MEMORY.md'
const SENT_LINES = 200
const SENT_CHARACTERS = 25_000
const MAX_INDEX_BYTES = 4 * 1024 * 1024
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

// A project's file decides before the user's. Claude Code passes over a file that isn't valid JSON,
// but one that only Megatron couldn't read may hold the answer.
function decide<Value>(
  sources: readonly SourceContent[],
  read: (settings: SourceContent['settings']) => Value | null
): { value: Value | null; isCertain: boolean } {
  for (const { settings, status } of sources) {
    if (status !== 'read' && status !== 'missing' && status !== 'invalid')
      return { value: null, isCertain: false }
    const value = read(settings)
    if (value !== null) return { value, isCertain: true }
  }
  return { value: null, isCertain: true }
}

function folderSetting(value: unknown, home: string): string | null {
  if (typeof value !== 'string') return null
  if (value.startsWith('~/')) return join(home, value.slice(2))
  return isAbsolute(value) ? join(value) : null
}

function locateFolder(
  projectPath: string,
  sources: readonly SourceContent[],
  home: string
): Pick<ShownAutoMemory, 'folder' | 'folderDoubt'> {
  const chosen = decide(sources, (settings) => folderSetting(settings.autoMemoryDirectory, home))
  if (chosen.value !== null) return { folder: chosen.value, folderDoubt: null }
  const realPath = allowedRealpathSync(projectPath) ?? projectPath
  const repository = sharedRepositoryPathOf(realPath)
  const name = memoryFolderName(repository ?? realPath)
  const isRepositoryKnown = repository !== null || !hasUnreadFolderAbove(realPath)
  return {
    folder: join(claudeConfig().projects, name, 'memory'),
    folderDoubt: !chosen.isCertain
      ? 'unread-settings'
      : isRepositoryKnown
        ? null
        : 'repository-above'
  }
}

function stateOfUse(sources: readonly SourceContent[]): ShownAutoMemory['use'] {
  const { value, isCertain } = decide(sources, ({ autoMemoryEnabled }) =>
    typeof autoMemoryEnabled === 'boolean' ? autoMemoryEnabled : null
  )
  if (!isCertain) return 'unknown'
  return value === false ? 'off' : 'on'
}

function sentPart(contents: string): { text: string; isCut: boolean } {
  const text = withoutCommentBlocks(withoutFrontmatter(contents)).trim()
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

function accessTo(folder: string): ShownAutoMemory['access'] {
  if (!isPathAllowed(folder)) return 'needs-access'
  const { status, unapprovedTarget } = readAllowedDirectoryEntries(folder)
  if (unapprovedTarget !== undefined) return 'needs-access'
  if (status === 'ok') return 'read'
  return status === 'missing' ? 'missing' : 'unreadable'
}

function fileAt(path: string): AutoMemoryFile | null {
  const stats = allowedStatSync(path)
  return stats?.isFile() ? { path, bytes: stats.size } : null
}

export function inspectAutoMemory(projectPath: string, home: string = homedir()): ShownAutoMemory {
  const { sources } = readSources(projectPath, claudeConfig().settings)
  const { folder, folderDoubt } = locateFolder(projectPath, sources, home)
  const access = accessTo(folder)
  const listing = access === 'read' ? markdownFilesIn(folder) : { files: [], isComplete: true }
  const files = listing.files.map(fileAt).filter((file) => file !== null)
  const indexPath = join(folder, INDEX_FILE)
  const index = files.find(({ path }) => path === indexPath)
  return {
    status: 'shown',
    folder,
    folderDoubt,
    use: stateOfUse(sources),
    access,
    index: index ? readIndex(index) : null,
    notes: files.filter((file) => file !== index),
    isComplete:
      (access === 'read' || access === 'missing') &&
      listing.isComplete &&
      files.length === listing.files.length
  }
}
