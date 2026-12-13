import { claudeConfig } from '../permissions'
import { isRecord, readJson } from './claude-settings'

// claude.ai syncs skills and Cowork plugins into one folder per signed-in account, named
// `<organizationUuid>_<accountUuid>`, and Claude Code loads only the signed-in account's: a folder
// left by an earlier sign-in holds copies it never reads (verified 2026-12-13, Claude Code 2.1.346).
// null when .claude.json names no account (API-key sign-in, unreadable file): every bucket counts.
export function signedInSyncBucket(
  claudeJsonPath: string = claudeConfig().claudeJson
): string | null {
  const read = readJson(claudeJsonPath)
  if (read.status !== 'ok' || !isRecord(read.value)) return null
  const account = read.value.oauthAccount
  if (!isRecord(account)) return null
  const { organizationUuid, accountUuid } = account
  if (typeof organizationUuid !== 'string' || typeof accountUuid !== 'string') return null
  return `${organizationUuid}_${accountUuid}`.toLowerCase()
}

export function isLoadedSyncBucket(bucketName: string, signedIn: string | null): boolean {
  return signedIn === null || bucketName.toLowerCase() === signedIn
}
