import { createHash } from 'crypto'
import { homedir } from 'os'
import type {
  InstructionFile,
  InstructionLoad,
  InstructionProblem,
  InstructionsInspection
} from '../../shared/instructions'
import { isWithinProjectPath, normalizeProjectPath } from '../../shared/project-path'
import type { ReadStatus } from '../../shared/resource'
import { readStatusOf } from '../ingest/read-status'
import { CHARS_PER_TOKEN } from '../ingest/skill-parser'
import {
  allowedRealpathSync,
  allowedStatSync,
  isPathAllowed,
  readAllowedFile
} from '../permissions'
import { backslashImports, importPaths } from './import-paths'
import { readLoadRules, type LoadRules } from './load-rules'
import type { FoldersBelow } from './folders-below'
import { locateInstructions, resolveImport, type InstructionCandidate } from './locate'
import { canMatchPath } from './path-glob'
import { rulePaths } from './rule-paths'

// Answers, on request, which instruction files Claude Code would load for a folder and why
// (docs/instructions.md). Nothing is stored, changed or run.

const MAX_FILE_BYTES = 4 * 1024 * 1024 // Claude Code skips a larger file
const MAX_TOTAL_BYTES = 32 * 1024 * 1024
const MAX_FILES = 2_000
const MAX_IMPORT_DEPTH = 4
const VERY_LONG_CHARS = 40_000 // where Claude Code's own /status starts to warn

// `@name` is also how people write a username or a package, so only these are called missing.
const LOOKS_LIKE_A_FILE = /^(?:~|\.{1,2})?\/|\.(?:md|mdx|markdown|txt|json|ya?ml|toml)$/i
const NOT_TEXT = /\.(?:png|jpe?g|gif|webp|bmp|ico|pdf|zip|gz|mp[34]|mov|woff2?)$/i

const START: InstructionLoad = { when: 'start' }

// A file by its real place, so a link and its target count once.
const identityOf = (path: string): string => normalizeProjectPath(allowedRealpathSync(path) ?? path)

// A link Megatron may not follow counts as there: Claude Code would follow it.
function isFileThere(path: string): boolean {
  if (!isPathAllowed(path)) return false
  const stats = allowedStatSync(path)
  return stats === null ? readAllowedFile(path, 0).status !== 'missing' : stats.isFile()
}

interface TextRead {
  status: ReadStatus
  text: string | null
}

// What becomes of a file that would otherwise load as `intended`, once its text is known.
function loadOf(
  intended: InstructionLoad,
  kind: InstructionFile['kind'],
  { status, text }: TextRead
): InstructionLoad {
  if (intended.when === 'never') return intended
  if (status === 'over-limit') return { when: 'never', reason: 'too-large' }
  if (text === null) return { when: 'unknown' }
  if (text.trim() === '') return { when: 'never', reason: 'blank' }
  const paths = kind === 'rule' ? rulePaths(text) : null
  return paths === null ? intended : { when: 'matching-file', paths }
}

// Collects files in the order Claude Code sends them, each followed by what it imports.
class InstructionCollector {
  readonly files: InstructionFile[] = []
  isComplete = true
  private readonly seen = new Set<string>()
  private readonly firstWithText = new Map<string, string>()
  private readonly reads = new Map<string, TextRead>()
  private bytesLeft = MAX_TOTAL_BYTES

  constructor(
    private readonly projectPath: string | null,
    private readonly home: string,
    private readonly rules: LoadRules
  ) {}

  add(
    path: string,
    details: Pick<InstructionFile, 'scope' | 'kind' | 'importedBy'>,
    intended: InstructionLoad,
    depth = 0
  ): void {
    const identity = identityOf(path)
    if (this.seen.has(identity)) return
    if (this.files.length >= MAX_FILES || this.bytesLeft <= 0) {
      this.isComplete = false
      return
    }
    this.seen.add(identity)
    const read = this.read(path)
    const { status, text } = read
    const load = loadOf(intended, details.kind, read)
    if (text === null && load.when === 'unknown') this.isComplete = false
    const file: InstructionFile = {
      path,
      ...details,
      status,
      load,
      characters: text?.length ?? null,
      estimatedTokens: text === null ? null : Math.round(text.length / CHARS_PER_TOKEN),
      problems: []
    }
    this.files.push(file)
    if (text === null || load.when === 'never') return
    file.problems.push(...this.problemsOf(file, text))
    for (const written of importPaths(text)) this.addImport(written, file, depth + 1)
  }

  isWaitingRule({ kind, path }: InstructionCandidate): boolean {
    if (kind !== 'rule') return false
    const { text } = this.read(path)
    return text !== null && rulePaths(text) !== null
  }

  private read(path: string): TextRead {
    const known = this.reads.get(path)
    if (known !== undefined) return known
    const result = readAllowedFile(path, MAX_FILE_BYTES)
    this.bytesLeft -= result.contents?.length ?? 0
    const read = {
      status: readStatusOf(path, result),
      text: result.contents?.toString('utf8').replace(/^\uFEFF/, '') ?? null
    }
    this.reads.set(path, read)
    return read
  }

  private problemsOf({ path, kind, load }: InstructionFile, text: string): InstructionProblem[] {
    const problems: InstructionProblem[] = backslashImports(text).map((written) => ({
      code: 'import-backslash',
      path: written
    }))
    if (kind === 'rule' && load.when === 'matching-file' && !load.paths.some(canMatchPath))
      problems.push({ code: 'rule-never-matches', path: load.paths[0] })
    const hash = createHash('sha256').update(text.trim()).digest('hex')
    const first = this.firstWithText.get(hash)
    if (first === undefined) this.firstWithText.set(hash, path)
    else problems.push({ code: 'same-text', path: first })
    if (text.length > VERY_LONG_CHARS) problems.push({ code: 'very-long' })
    return problems
  }

  private addImport(written: string, importer: InstructionFile, depth: number): void {
    const path = resolveImport(written, importer.path, this.home)
    const looksLikeFile = LOOKS_LIKE_A_FILE.test(written)
    if (NOT_TEXT.test(path) || this.seen.has(identityOf(path))) return
    if (isPathAllowed(path)) {
      if (!isFileThere(path)) {
        const isFolder = allowedStatSync(path) !== null
        if (looksLikeFile && !isFolder)
          importer.problems.push({ code: 'import-missing', path: written })
        return
      }
      // Whether anything is there can't be known, so a name that isn't clearly a file is left out.
    } else if (!looksLikeFile) return
    if (depth > MAX_IMPORT_DEPTH) {
      importer.problems.push({ code: 'import-too-deep', path: written })
      return
    }
    const { scope } = importer
    const isOutside =
      scope !== 'user' && this.projectPath !== null && !isWithinProjectPath(path, this.projectPath)
    const load: InstructionLoad =
      isOutside && !this.rules.isExternalApproved
        ? { when: 'never', reason: 'needs-approval' }
        : importer.load
    this.add(path, { scope, kind: 'import', importedBy: importer.path }, load, depth)
  }
}

function agentsLoad(
  mode: LoadRules['agentsMode'],
  hasClaudeFile: boolean,
  isAllRead: boolean
): InstructionLoad {
  if (mode === 'off') return { when: 'never', reason: 'agents-md-off' }
  if (mode === 'always') return START
  if (hasClaudeFile) return { when: 'never', reason: 'claude-md-first' }
  return isAllRead ? START : { when: 'unknown' }
}

export function inspectInstructions(
  projectPath: string | null,
  {
    home = homedir(),
    below = { folders: [], isComplete: true }
  }: { home?: string; below?: FoldersBelow } = {}
): InstructionsInspection {
  if (projectPath !== null) {
    if (!isPathAllowed(projectPath)) return { ok: false, reason: 'needs-access' }
    if (allowedStatSync(projectPath)?.isDirectory() !== true)
      return { ok: false, reason: 'missing' }
  }
  const rules = readLoadRules(projectPath)
  const located = locateInstructions(projectPath, home, below.folders)
  const collector = new InstructionCollector(projectPath, home, rules)

  const present = located.files.filter(({ path }) => isFileThere(path))
  const hasClaudeFile = present.some(({ kind, scope }) => kind === 'claude-md' && scope !== 'user')
  const agentsFiles = located.agentsFiles.filter(({ path }) => isFileThere(path))
  const whenAgents = agentsLoad(rules.agentsMode, hasClaudeFile, located.unreadAbove === null)
  const collect = (candidate: InstructionCandidate, otherwise: InstructionLoad): void => {
    const { path, scope, kind, isLinkedOut, isMainCheckout } = candidate
    const load: InstructionLoad = isMainCheckout
      ? { when: 'never', reason: 'main-checkout' }
      : rules.isExcluded(path)
        ? { when: 'never', reason: 'excluded' }
        : isLinkedOut && !rules.isExternalApproved
          ? { when: 'never', reason: 'needs-approval' }
          : otherwise
    collector.add(path, { scope, kind, importedBy: null }, load)
  }
  // What waits goes last, so a file that is also reached from one loading at the start counts there.
  const waiting = new Set(present.filter((candidate) => collector.isWaitingRule(candidate)))
  for (const candidate of present) if (!waiting.has(candidate)) collect(candidate, START)
  for (const candidate of agentsFiles) collect(candidate, whenAgents)
  for (const candidate of waiting) collect(candidate, START)
  for (const { folder, files } of located.nested)
    for (const candidate of files)
      if (isFileThere(candidate.path)) collect(candidate, { when: 'folder-opened', folder })

  return {
    ok: true,
    report: {
      projectPath,
      files: collector.files,
      unreadAbove: located.unreadAbove,
      isComplete:
        collector.isComplete && rules.isComplete && below.isComplete && !located.hasUnreadRules
    }
  }
}
