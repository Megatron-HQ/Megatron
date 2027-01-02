import { createHash } from 'crypto'
import { homedir } from 'os'
import { isAbsolute } from 'path'
import type {
  InstructionFile,
  InstructionLoad,
  InstructionProblem,
  InstructionsInspection,
  InstructionsReport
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
import {
  locateInstructions,
  resolveImport,
  type InstructionCandidate,
  type InstructionHost
} from './locate'
import { canMatchPath } from './path-glob'
import { rulePaths } from './rule-paths'

// Answers, on request, which instruction files Claude Code would load for a folder and why
// (docs/instructions.md). Nothing is stored, changed or run.

const MAX_FILE_BYTES = 4 * 1024 * 1024 // Claude Code skips a larger file
const MAX_TOTAL_BYTES = 32 * 1024 * 1024
const MAX_FILES = 2_000
const MAX_IMPORT_DEPTH = 4
const MAX_IMPORT_LOOKUPS = 2_000
const VERY_LONG_CHARS = 40_000 // where Claude Code's own /status starts to warn

// `@name` is also how people write a username, a package or a code alias (`@/components/x`), so only
// these are called missing.
const LOOKS_LIKE_A_FILE = /^(?:~|\.{1,2})\/|\.(?:md|mdx|markdown|txt|json|ya?ml|toml)$/i
const NOT_TEXT = /\.(?:png|jpe?g|gif|webp|bmp|ico|pdf|zip|gz|mp[34]|mov|woff2?)$/i

const START: InstructionLoad = { when: 'start' }
const UNKNOWN: InstructionLoad = { when: 'unknown' }

const isCertain = ({ when }: InstructionLoad): boolean => when !== 'never' && when !== 'unknown'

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
  if (text === null) return UNKNOWN
  if (text.trim() === '') return { when: 'never', reason: 'blank' }
  const paths = kind === 'rule' ? rulePaths(text) : null
  if (paths === 'unknown') return UNKNOWN
  return paths === null ? intended : { when: 'matching-file', paths }
}

// Null for a file from outside the project that the user approved.
function outsideLoad(approval: LoadRules['approval']): InstructionLoad | null {
  if (approval === 'given') return null
  return approval === 'missing' ? { when: 'never', reason: 'needs-approval' } : UNKNOWN
}

const isRelative = (written: string): boolean => !written.startsWith('~/') && !isAbsolute(written)

// Collects files in the order Claude Code reaches them, each followed by what it imports. The first
// way a file is reached settles when it loads (docs/instructions.md, Imports). A way that is refused,
// or that Megatron can't judge, settles nothing.
class InstructionCollector {
  readonly files: InstructionFile[] = []
  isComplete = true
  private readonly seen = new Map<string, { file: InstructionFile; isSettled: boolean }>()
  private readonly firstWithText = new Map<string, string>()
  private readonly projectRoots: string[]
  private bytesLeft = MAX_TOTAL_BYTES
  private importLookupsLeft = MAX_IMPORT_LOOKUPS

  constructor(
    projectPath: string | null,
    private readonly home: string,
    private readonly rules: LoadRules
  ) {
    this.projectRoots =
      projectPath === null ? [] : [projectPath, allowedRealpathSync(projectPath) ?? projectPath]
  }

  add(
    path: string,
    details: Pick<InstructionFile, 'scope' | 'kind' | 'importedBy'>,
    intended: InstructionLoad,
    depth = 0
  ): InstructionFile | null {
    const identity = identityOf(path)
    const known = this.seen.get(identity)
    if (known !== undefined) {
      if (known.isSettled || !isCertain(intended)) {
        this.addRoute(known.file, details.importedBy, intended)
        return known.file
      }
      this.files.splice(this.files.indexOf(known.file), 1)
    }
    if (this.files.length >= MAX_FILES || this.bytesLeft <= 0) {
      this.isComplete = false
      return null
    }
    const read = this.read(path)
    const { status, text } = read
    const load = loadOf(intended, details.kind, read)
    if (load.when === 'unknown' && intended.when !== 'unknown') this.isComplete = false
    const file: InstructionFile = {
      path,
      ...details,
      status,
      load,
      characters: text?.length ?? null,
      estimatedTokens: text === null ? null : Math.round(text.length / CHARS_PER_TOKEN),
      problems: []
    }
    this.seen.set(identity, { file, isSettled: isCertain(intended) })
    this.files.push(file)
    if (text === null || load.when === 'never') return file
    const imports = importPaths(text)
    file.problems.push(...this.problemsOf(file, text, imports))
    // What a waiting rule imports doesn't wait with it.
    for (const written of imports) this.addImport(written, file, intended, depth + 1)
    return file
  }

  // Null when Megatron can't tell.
  willLoad(path: string): boolean | null {
    const load = this.seen.get(identityOf(path))?.file.load ?? { when: 'never' }
    return load.when === 'unknown' ? null : load.when !== 'never'
  }

  // In a session that only opens files of the second folder, that folder's import is the first.
  private addRoute(file: InstructionFile, importedBy: string[], load: InstructionLoad): void {
    for (const importer of importedBy)
      if (file.importedBy.length > 0 && !file.importedBy.includes(importer))
        file.importedBy.push(importer)
    if (load.when === 'folder-opened') this.addFolders(file, load.folders)
  }

  private addFolders(file: InstructionFile, folders: string[]): void {
    if (file.load.when !== 'folder-opened') return
    const known = file.load.folders
    const added = folders.filter((folder) => !known.includes(folder))
    if (added.length === 0) return
    file.load = { when: 'folder-opened', folders: [...known, ...added] }
    for (const imported of this.files)
      if (imported.importedBy.includes(file.path)) this.addFolders(imported, added)
  }

  private read(path: string): TextRead {
    const result = readAllowedFile(path, MAX_FILE_BYTES)
    this.bytesLeft -= result.contents?.length ?? 0
    return {
      status: readStatusOf(path, result),
      text: result.contents?.toString('utf8').replace(/^\uFEFF/, '') ?? null
    }
  }

  private problemsOf(
    { path, kind, load }: InstructionFile,
    text: string,
    imports: string[]
  ): InstructionProblem[] {
    const problems: InstructionProblem[] = backslashImports(text).map((written) => ({
      code: 'import-backslash',
      path: written
    }))
    if (kind === 'rule' && load.when === 'matching-file' && !load.paths.some(canMatchPath))
      problems.push({ code: 'rule-never-matches', path: load.paths[0] })
    // The same relative import names another file in another folder.
    if (!imports.some(isRelative)) {
      const hash = createHash('sha256').update(text.trim()).digest('hex')
      const first = this.firstWithText.get(hash)
      if (first === undefined) this.firstWithText.set(hash, path)
      else problems.push({ code: 'same-text', path: first })
    }
    if (text.length > VERY_LONG_CHARS) problems.push({ code: 'very-long' })
    return problems
  }

  private addImport(
    written: string,
    importer: InstructionFile,
    importerLoad: InstructionLoad,
    depth: number
  ): void {
    if (this.importLookupsLeft-- <= 0) {
      this.isComplete = false
      return
    }
    const realImporter = allowedRealpathSync(importer.path) ?? importer.path
    const path = resolveImport(written, realImporter, this.home)
    if (NOT_TEXT.test(path)) return
    const looksLikeFile = LOOKS_LIKE_A_FILE.test(written)
    if (isPathAllowed(path)) {
      if (!isFileThere(path)) {
        const isFolder = allowedStatSync(path) !== null
        if (looksLikeFile && !isFolder)
          importer.problems.push({ code: 'import-missing', path: written })
        return
      }
      // Whether anything is there can't be known, so a name that isn't clearly a file is left out.
    } else if (!looksLikeFile) return
    const isKnown = this.seen.has(identityOf(path))
    if (depth > MAX_IMPORT_DEPTH && !isKnown) {
      importer.problems.push({ code: 'import-too-deep', path: written })
      return
    }
    const { scope } = importer
    const load = this.importLoad(path, scope, importerLoad)
    this.add(path, { scope, kind: 'import', importedBy: [importer.path] }, load, depth)
  }

  private importLoad(
    path: string,
    scope: InstructionFile['scope'],
    importerLoad: InstructionLoad
  ): InstructionLoad {
    const exclusion = this.exclusionOf(path)
    if (exclusion?.when === 'never') return exclusion
    const isOutside =
      scope !== 'user' &&
      this.projectRoots.length > 0 &&
      !this.projectRoots.some((root) => isWithinProjectPath(path, root))
    return (isOutside ? outsideLoad(this.rules.approval) : null) ?? exclusion ?? importerLoad
  }

  // Null for a file claudeMdExcludes doesn't name.
  exclusionOf(path: string): InstructionLoad | null {
    const isExcluded = this.rules.isExcluded(path)
    if (isExcluded === false) return null
    if (isExcluded) return { when: 'never', reason: 'excluded' }
    this.isComplete = false
    return UNKNOWN
  }
}

export type LoadedInstructions =
  { ok: true; report: InstructionsReport } | Extract<InstructionsInspection, { ok: false }>

export function inspectInstructions(
  projectPath: string | null,
  {
    home = homedir(),
    driveRoot,
    below = { folders: [], isComplete: true }
  }: Partial<InstructionHost> & { below?: FoldersBelow } = {}
): LoadedInstructions {
  if (projectPath !== null) {
    if (!isPathAllowed(projectPath)) return { ok: false, reason: 'needs-access' }
    if (allowedStatSync(projectPath)?.isDirectory() !== true)
      return { ok: false, reason: 'missing' }
  }
  const rules = readLoadRules(projectPath)
  const located = locateInstructions(projectPath, below.folders, { home, driveRoot })
  const collector = new InstructionCollector(projectPath, home, rules)

  const collect = (candidates: InstructionCandidate[], otherwise: InstructionLoad): void => {
    for (const { path, scope, kind, isLinkedOut, isMainCheckout } of candidates) {
      if (!isFileThere(path)) continue
      const load: InstructionLoad = isMainCheckout
        ? { when: 'never', reason: 'main-checkout' }
        : (collector.exclusionOf(path) ??
          (isLinkedOut ? (outsideLoad(rules.approval) ?? otherwise) : otherwise))
      collector.add(path, { scope, kind, importedBy: [] }, load)
    }
  }
  // AGENTS.md gives way only to a file that loads, not to one that is blank or left out.
  const hasClaudeFile = (candidates: InstructionCandidate[]): boolean | null => {
    const answers = candidates
      .filter(({ kind, scope }) => kind === 'claude-md' && scope !== 'user')
      .map(({ path }) => collector.willLoad(path))
    return answers.includes(true) ? true : answers.includes(null) ? null : false
  }
  const agentsLoad = (isReplaced: boolean | null, otherwise: InstructionLoad): InstructionLoad => {
    if (rules.agentsMode === 'off') return { when: 'never', reason: 'agents-md-off' }
    if (rules.agentsMode === 'always') return otherwise
    if (isReplaced) return { when: 'never', reason: 'claude-md-first' }
    return isReplaced === false && located.unreadAbove === null ? otherwise : UNKNOWN
  }

  collect(located.files, START)
  const isReplacedAtStart = hasClaudeFile(located.files)
  collect(located.agentsFiles, agentsLoad(isReplacedAtStart, START))
  for (const { folder, files, agentsFiles } of located.nested) {
    const whenOpened: InstructionLoad = { when: 'folder-opened', folders: [folder] }
    collect(files, whenOpened)
    const isReplacedHere = hasClaudeFile(files)
    const isReplaced =
      isReplacedAtStart === false ? isReplacedHere : isReplacedHere || isReplacedAtStart
    collect(agentsFiles, agentsLoad(isReplaced, whenOpened))
  }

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
