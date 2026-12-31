import { redactText, safeName } from './redact'

export interface CommandSummary {
  program: string
  script: string | null
  hidesMore: boolean
  // The script the command certainly runs, as written, for checking that it exists. Never sent to
  // the window.
  scriptPath: string | null
}

const HIDDEN = '…'
const MAX_READ = 2_000
const WORDS = /(?:[^\s"']|"(?:\\.|[^"\\])*"|'[^']*')+/g
const QUOTES = /"((?:\\.|[^"\\])*)"|'([^']*)'/g
const ASSIGNMENT = /^[A-Za-z_]\w*=/
const SCRIPT_FILE = /\.(?:sh|bash|zsh|py|js|mjs|cjs|ts|mts|rb|pl|php|ps1|bat|cmd)$/i

interface Interpreter {
  name: RegExp
  // The code comes from the command line or a module, so a file after it is only an argument.
  runsNoFile: RegExp
  // The next word belongs to the flag.
  takesValue: RegExp
}
const NONE = /(?!)/
const INTERPRETERS: readonly Interpreter[] = [
  {
    name: /^(?:sh|bash|dash|zsh|ksh|fish)$/i,
    runsNoFile: /^-[a-z]*[cs][a-z]*$/,
    takesValue: /^-[oO]$/
  },
  { name: /^python[\d.]*$/i, runsNoFile: /^-[a-zA-Z]*[cm]$/, takesValue: /^-[WX]$/ },
  {
    name: /^(?:node|bun|deno)$/i,
    runsNoFile: /^(?:-e|-p|-pe|--eval|--print)$/,
    takesValue: /^(?:-r|-C|--require|--import|--loader|--conditions|--env-file)$/
  },
  { name: /^(?:ruby|perl)$/i, runsNoFile: /^-[a-zA-Z]*[eE]$/, takesValue: NONE },
  { name: /^php$/i, runsNoFile: /^-[rBRE]$/, takesValue: /^-[cd]$/ },
  {
    name: /^(?:pwsh|powershell)$/i,
    runsNoFile: /^-(?:c|com[a-z]*|e|ec|enc[a-z]*)$/i,
    takesValue: /^-(?:ep|ex[a-z]*|w|windowstyle|inputformat|outputformat|version)$/i
  }
]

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

// Whether a script after the words `before` is certainly the one that runs. Other programs can name
// a file that needn't exist: `[ -f x.sh ]`, `cp a.sh b.sh`. After a word that isn't a flag, so can
// an interpreter: `node cli out.js`.
function runsScript(program: string, before: string[]): boolean {
  const name = program.replace(/\.exe$/i, '')
  const interpreter = INTERPRETERS.find((known) => known.name.test(name))
  if (interpreter === undefined) return false
  const { runsNoFile, takesValue } = interpreter
  return before.every((word, index) => {
    if (word.startsWith('-')) return !runsNoFile.test(word)
    if (index === 0) return word === 'run' && /^(?:bun|deno)$/i.test(name)
    return takesValue.test(before[index - 1])
  })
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
  const script = scriptIndex >= 0 ? rest[scriptIndex] : isScript(program, '') ? program : null
  const programName = fileName(program)
  const isRun = scriptIndex === -1 || runsScript(programName, rest.slice(0, scriptIndex))
  const isProgramHidden = programName === '' || NOT_A_FILE_NAME.test(programName)
  return {
    program: isProgramHidden ? HIDDEN : safeName(programName),
    script: script === null ? null : safeName(fileName(script)),
    hidesMore:
      isProgramHidden || rest.length > (scriptIndex >= 0 ? 1 : 0) || command.length > MAX_READ,
    scriptPath: isRun ? script : null
  }
}
