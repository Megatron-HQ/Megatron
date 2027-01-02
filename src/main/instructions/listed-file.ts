import type { InstructionText, InstructionsInspection } from '../../shared/instructions'
import { allowedStatSync, readAllowedFile } from '../permissions'
import { findInstructionFoldersBelow } from './folders-below'
import { inspectInstructions } from './instruction-inspector'
import type { InstructionHost } from './locate'

const MAX_PREVIEW_BYTES = 256 * 1024

export interface InstructionFiles {
  inspect: (projectPath: string | null) => Promise<InstructionsInspection>
  read: (projectPath: string | null, path: string) => InstructionText
  revealable: (projectPath: string | null, path: string) => string | null
}

// The window names the file to open, so it must be one the project's last list held. Searching again
// for each would be slow in a large repository, and could run out of time before finding it. Access
// is still checked on every read.
export function createInstructionFiles(host: Partial<InstructionHost> = {}): InstructionFiles {
  const listedPaths = new Map<string | null, ReadonlySet<string>>()
  const isListed = (projectPath: string | null, path: string): boolean =>
    listedPaths.get(projectPath)?.has(path) ?? false

  return {
    async inspect(projectPath) {
      const below = await findInstructionFoldersBelow(projectPath)
      const inspection = inspectInstructions(projectPath, { ...host, below })
      if (inspection.ok)
        listedPaths.set(projectPath, new Set(inspection.report.files.map(({ path }) => path)))
      else listedPaths.delete(projectPath)
      return inspection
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
