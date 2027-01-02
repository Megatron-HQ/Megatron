import { join } from 'path'
import { shouldSkipDirectory } from '../ingest/project-discovery'
import { readAllowedDirectoryEntries } from '../permissions'

// Finds the folders below a project whose instructions wait until Claude opens a file there
// (docs/instructions.md). A project can be very large, so the search pauses for the app's other
// work and stops at a limit.

const FOLDERS_PER_TURN = 50
// In small letters: most file systems open CLAUDE.md under any spelling. Where they don't, the file
// isn't found at its path later.
const INSTRUCTION_NAMES = new Set(['claude.md', 'claude.local.md', 'agents.md', '.claude'])

export const SEARCH_LIMITS = { maxDepth: 64, maxFolders: 10_000, maxMilliseconds: 10_000 }

export interface FoldersBelow {
  folders: string[]
  isComplete: boolean
}

export async function findInstructionFoldersBelow(
  projectPath: string | null,
  limits = SEARCH_LIMITS
): Promise<FoldersBelow> {
  const folders: string[] = []
  let isComplete = true
  if (projectPath === null) return { folders, isComplete }
  const deadline = performance.now() + limits.maxMilliseconds
  const pending = [{ path: projectPath, depth: 0 }]
  let visited = 0
  while (pending.length > 0) {
    if (visited >= limits.maxFolders || performance.now() > deadline) {
      isComplete = false
      break
    }
    const { path, depth } = pending.pop()!
    visited++
    if (visited % FOLDERS_PER_TURN === 0) await new Promise((resolve) => setImmediate(resolve))
    const listing = readAllowedDirectoryEntries(path)
    if (listing.status !== 'ok') {
      if (listing.status !== 'missing') isComplete = false
      continue
    }
    if (depth > 0 && listing.entries.some(({ name }) => INSTRUCTION_NAMES.has(name.toLowerCase())))
      folders.push(path)
    for (const { name, type } of listing.entries) {
      if (type !== 'directory' || shouldSkipDirectory(name)) continue
      if (depth < limits.maxDepth) pending.push({ path: join(path, name), depth: depth + 1 })
      else isComplete = false
    }
  }
  return { folders: folders.sort(), isComplete }
}
