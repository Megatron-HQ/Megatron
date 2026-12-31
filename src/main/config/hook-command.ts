import { redactText, safeName } from './redact'

export interface CommandSummary {
  program: string
  script: string | null
  hidesMore: boolean
  // The script as the command writes it, for checking that it exists. Never sent to the window.
  scriptPath: string | null
}

const HIDDEN = '…'
const MAX_READ = 2_000
const WORDS = /(?:[^\s"']|"(?:\\.|[^"\\])*"|'[^']*')+/g
const QUOTES = /"((?:\\.|[^"\\])*)"|'([^']*)'/g
const ASSIGNMENT = /^[A-Za-z_]\w*=/
const SCRIPT_FILE = /\.(?:sh|bash|zsh|py|js|mjs|cjs|ts|mts|rb|pl|php|ps1|bat|cmd)$/i

// A quoted word can be a whole command line, or an assignment, rather than one file.
const NOT_A_FILE_NAME = /[\s;&|<>()=`'"]/

const unquoted = (word: string): string =>
  word.replace(QUOTES, (_match, double?: string, single?: string) => double ?? single ?? '')
const fileName = (path: string): string => path.split(/[\\/]/).at(-1) ?? ''

// The word before can announce a credential: `--password x.sh`.
function isScript(word: string, previous: string): boolean {
  if (word.startsWith('-') || word.includes('://') || !SCRIPT_FILE.test(word)) return false
  if (NOT_A_FILE_NAME.test(fileName(word))) return false
  return !redactText(`${previous} ${fileName(word)}`).redacted
}

// Hook commands hold tokens in arguments, variables and addresses, so only the program and the
// script's file name are ever shown. With `args`, `command` is one path, spaces and all.
export function describeCommand(command: string, args: unknown): CommandSummary {
  const text = command.slice(0, MAX_READ)
  const words = Array.isArray(args)
    ? [text, ...args.filter((arg): arg is string => typeof arg === 'string')]
    : (text.match(WORDS) ?? []).map(unquoted)
  const start = Array.isArray(args) ? 0 : words.findIndex((word) => !ASSIGNMENT.test(word))
  if (start === -1) return { program: HIDDEN, script: null, hidesMore: true, scriptPath: null }

  const program = words[start]
  const rest = words.slice(start + 1)
  const scriptIndex = isScript(program, '')
    ? -1
    : rest.findIndex((word, index) => isScript(word, rest[index - 1] ?? ''))
  const scriptPath = scriptIndex >= 0 ? rest[scriptIndex] : isScript(program, '') ? program : null
  const programName = fileName(program)
  const isProgramHidden = programName === '' || NOT_A_FILE_NAME.test(programName)
  return {
    program: isProgramHidden ? HIDDEN : safeName(programName),
    script: scriptPath === null ? null : safeName(fileName(scriptPath)),
    hidesMore:
      isProgramHidden || rest.length > (scriptIndex >= 0 ? 1 : 0) || command.length > MAX_READ,
    scriptPath
  }
}
