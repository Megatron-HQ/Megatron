import { dirname } from 'path'
import type { ScanIssue } from '../../shared/ipc'
import type { ReadStatus } from '../../shared/resource'
import { isPathAllowed } from '../permissions'

// What readJson, readAllowedFile and readAllowedDirectory return, whichever was used.
export interface SourceRead {
  status: 'ok' | 'missing' | 'unavailable' | 'invalid' | 'too_large'
  reason?: 'scan_limit' | 'unapproved'
  target?: string // the linked file itself; a ScanIssue names its folder
}

// A missing file is an answer, not a problem. Whether a missing project folder is one depends on
// who asked, so callers that care check the folder themselves.
const ISSUE_CODES: Record<ReadStatus, ScanIssue['code'] | null> = {
  read: null,
  missing: null,
  'needs-access': 'permission_required',
  unreadable: 'source_unavailable',
  invalid: 'settings_invalid',
  'over-limit': 'scan_limit'
}

export function readStatusOf(path: string, read: SourceRead): ReadStatus {
  if (read.status === 'ok') return 'read'
  // The reads report a denial as unavailable, the same as an I/O failure.
  if (!isPathAllowed(path) || read.reason === 'unapproved') return 'needs-access'
  if (read.status === 'too_large' || read.reason === 'scan_limit') return 'over-limit'
  return read.status === 'unavailable' ? 'unreadable' : read.status
}

export function scanIssueForRead(path: string, read: SourceRead): ScanIssue | null {
  if (read.reason === 'unapproved' && read.target !== undefined)
    return { code: 'link_unapproved', path, target: dirname(read.target) }
  const code = ISSUE_CODES[readStatusOf(path, read)]
  return code && { code, path }
}
