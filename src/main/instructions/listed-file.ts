import type { InstructionText, InstructionsInspection } from '../../shared/instructions'
import { allowedStatSync, readAllowedFile } from '../permissions'
import { findInstructionFoldersBelow } from './folders-below'
import { inspectInstructions } from './instruction-inspector'
import type { InstructionHost } from './locate'

const MAX_PREVIEW_BYTES = 256 * 1024

export async function inspectProjectInstructions(
  projectPath: string | null,
  host: Partial<InstructionHost> = {}
): Promise<InstructionsInspection> {
  const below = await findInstructionFoldersBelow(projectPath)
  return inspectInstructions(projectPath, { ...host, below })
}

// The window names the file, so it must be one the project's own list holds at that moment.
async function isListed(
  projectPath: string | null,
  path: string,
  host: Partial<InstructionHost>
): Promise<boolean> {
  const inspection = await inspectProjectInstructions(projectPath, host)
  return inspection.ok && inspection.report.files.some((file) => file.path === path)
}

export async function readInstruction(
  projectPath: string | null,
  path: string,
  host: Partial<InstructionHost> = {}
): Promise<InstructionText> {
  if (!(await isListed(projectPath, path, host))) return { status: 'missing' }
  const { status, contents } = readAllowedFile(path, MAX_PREVIEW_BYTES)
  if (status === 'missing') return { status: 'missing' }
  if (status === 'too_large') return { status: 'too-large' }
  if (contents === null || contents.includes(0)) return { status: 'unreadable' }
  return { status: 'read', text: contents.toString('utf8').replace(/^\uFEFF/, '') }
}

export async function revealableInstruction(
  projectPath: string | null,
  path: string,
  host: Partial<InstructionHost> = {}
): Promise<string | null> {
  return allowedStatSync(path) !== null && (await isListed(projectPath, path, host)) ? path : null
}
