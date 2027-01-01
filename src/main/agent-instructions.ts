import type { AgentInstructions } from '../shared/ipc'
import { agentInstructions } from './ingest/agent-parser'
import { readAllowedFile } from './permissions'

const MAX_INSTRUCTIONS_BYTES = 256 * 1024

// Read when an agent is opened, and never stored.
export function readAgentInstructions(path: string): AgentInstructions {
  const { status, contents } = readAllowedFile(path, MAX_INSTRUCTIONS_BYTES)
  if (status === 'missing') return { status: 'missing' }
  if (status === 'too_large') return { status: 'too-large' }
  if (contents === null || contents.includes(0)) return { status: 'unreadable' }
  const text = agentInstructions(contents.toString('utf8'))
  return text === null ? { status: 'settings-not-closed' } : { status: 'read', text }
}
