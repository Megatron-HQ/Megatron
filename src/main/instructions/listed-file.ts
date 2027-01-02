import type { AutoMemory, InstructionText, InstructionsInspection } from '../../shared/instructions'
import { allowedStatSync, readAllowedFile } from '../permissions'
import { inspectAutoMemory } from './auto-memory'
import { findInstructionFoldersBelow } from './folders-below'
import { inspectInstructions } from './instruction-inspector'
import type { InstructionHost } from './locate'

const MAX_PREVIEW_BYTES = 256 * 1024

interface ListedPaths {
  instructions: ReadonlySet<string>
  autoMemory: ReadonlySet<string>
}

const pathsOf = (memory: AutoMemory | null): string[] =>
  memory?.status === 'shown'
    ? [...(memory.index ? [memory.index] : []), ...memory.notes].map(({ path }) => path)
    : []

export interface InstructionFiles {
  inspect: (projectPath: string | null) => Promise<InstructionsInspection>
  read: (projectPath: string | null, path: string) => InstructionText
  revealable: (projectPath: string | null, path: string) => string | null
}

// The window names the file to open, so it must be one the project's last list held. Searching again
// for each would be slow in a large repository, and could run out of time before finding it. Access
// is still checked on every read.
export function createInstructionFiles(
  // Claude's own notes stay closed until the user asks for them, and again once turned off.
  showsAutoMemory: () => boolean,
  host: Partial<InstructionHost> = {}
): InstructionFiles {
  const listedPaths = new Map<string | null, ListedPaths>()
  const isListed = (projectPath: string | null, path: string): boolean => {
    const listed = listedPaths.get(projectPath)
    if (listed === undefined) return false
    return listed.instructions.has(path) || (showsAutoMemory() && listed.autoMemory.has(path))
  }
  const autoMemoryOf = (projectPath: string | null): AutoMemory | null => {
    if (projectPath === null) return null
    return showsAutoMemory() ? inspectAutoMemory(projectPath, host.home) : { status: 'not-shown' }
  }

  return {
    async inspect(projectPath) {
      const below = await findInstructionFoldersBelow(projectPath)
      const inspection = inspectInstructions(projectPath, { ...host, below })
      if (!inspection.ok) {
        listedPaths.delete(projectPath)
        return inspection
      }
      const autoMemory = autoMemoryOf(projectPath)
      listedPaths.set(projectPath, {
        instructions: new Set(inspection.report.files.map(({ path }) => path)),
        autoMemory: new Set(pathsOf(autoMemory))
      })
      return { ok: true, report: { ...inspection.report, autoMemory } }
    },

    read(projectPath, path) {
      if (!isListed(projectPath, path)) return { status: 'missing' }
      const { status, contents } = readAllowedFile(path, MAX_PREVIEW_BYTES)
      if (status === 'missing') return { status: 'missing' }
      if (status === 'too_large') return { status: 'too-large' }
      if (contents === null || contents.includes(0)) return { status: 'unreadable' }
      return { status: 'read', text: contents.toString('utf8').replace(/^\uFEFF/, '') }
    },

    revealable: (projectPath, path) =>
      isListed(projectPath, path) && allowedStatSync(path) !== null ? path : null
  }
}
