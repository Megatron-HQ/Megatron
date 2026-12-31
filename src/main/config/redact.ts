import { CREDENTIAL_NAME, looksLikeToken } from '../ingest/mcp-server-config'

// Settings values and permission rules hold whatever people pasted into them, credentials
// included. Text leaves the main process only through here, and doubt hides the word: a rule that
// reads `Bash(deploy --token …)` still says what it allows.

export interface RedactedText {
  text: string
  redacted: boolean
}

export const HIDDEN = '…'
const MAX_TEXT = 300
// Read past what is shown, so a credential cut in two is still recognized, and no further: the
// patterns below take quadratic time on text built to be slow.
const MAX_READ = 2_000
const MAX_NAME = 200
// Quotes and `--flag=--flag=` are read by nested calls. Real commands nest two or three deep, and
// text built to nest a thousand deep overflows the stack, so anything deeper is hidden.
const MAX_NESTING = 8
const URL_PATTERN = /([a-z][a-z0-9+.-]*:\/\/)([^\s"'`]*)/gi
// A quoted run stays in one word; an unclosed quote takes the rest of the text with it.
const WORDS = /\s+|(?:[^\s"']|"(?:\\.|[^"\\])*"|'[^']*')+|["'][\s\S]*/g
const QUOTED = /"(?:\\.|[^"\\])*"|'[^']*'|["'][\s\S]*/g
const LONG_RUN = /[A-Za-z0-9+]{32,}/
const PASSWORD_IN_SHORT_FLAG = /(?:^|[\\/])(?:mysql\w*|mariadb[\w-]*|sshpass|7z\w*)(?:\.exe)?$/i
// `docker login -p x`; elsewhere docker's -p is a port.
const PASSWORD_AFTER_DASH_P = /^login$|(?:^|[\\/])sshpass(?:\.exe)?$/i
const PASSWORD_AFTER_CAPITAL_P = /(?:^|[\\/])(?:un)?zip(?:\.exe)?$/i
const CURL = /(?:^|[\\/])curl(?:\.exe)?$/i
const PASSWORD_AFTER_DASH_A = /(?:^|[\\/])(?:redis-cli|valkey-cli)(?:\.exe)?$/i

// Flags that take `user:password`, curl's among them, also at the end of joined ones: `-fsSu`.
const USER_PASSWORD_FLAG = /^(?:-[a-zA-Z]*[uU]|--(?:proxy-)?user)$/
// The MCP list, and names only a command line has: `gpg --passphrase x`, `keytool -storepass x`.
const CREDENTIAL_WORD = new RegExp(
  `${CREDENTIAL_NAME.source}|passphrase|^--?[\\w-]*(?<!by)pass(?:in|out)?$`,
  'i'
)

// A credential's name, then a value: `token=x`, `"password": "x"`, `Authorization: x`.
const LABELLED_CREDENTIAL = new RegExp(
  `(?:${CREDENTIAL_NAME.source}|passphrase)[\\w-]*["'\\\\]*\\s*[:=]\\s*["'\\\\]*[^\\s"'\\\\*$%]`,
  'i'
)
// A config key or variable whose value is the next word: `user.password x`, `setx API_TOKEN x`.
const CREDENTIAL_KEY =
  /[\w./:]*[._:](?:token|secret|passw(?:or)?d|passphrase|api[-_]?key|access[-_]?key)$|authToken$/i

// `--author` would otherwise read as an `auth` flag.
const withoutAuthor = (text: string): string => text.replace(/author(?!iz)/gi, '')
const namesCredential = (name: string): boolean => CREDENTIAL_WORD.test(withoutAuthor(name))
const labelsCredential = (text: string): boolean => LABELLED_CREDENTIAL.test(withoutAuthor(text))

const isPlaceholder = (value: string): boolean => /^["']?(?:\*|[$%])/.test(value)
// `$USER:$PASSWORD` names no secret, and `$USER:hunter2` does.
const holdsUserPassword = (value: string): boolean =>
  value.includes(':') &&
  !(isPlaceholder(value) && isPlaceholder(value.slice(value.indexOf(':') + 1)))
const isOneOf = (programs: string[], known: RegExp): boolean =>
  programs.some((program) => known.test(program))

function holdsToken(word: string): boolean {
  if (looksLikeToken(word)) return true
  const run = LONG_RUN.exec(word)?.[0]
  if (run !== undefined && /\d/.test(run) && /[A-Za-z]/.test(run)) return true
  return word.split(/[^A-Za-z0-9_+=-]+/).some(looksLikeToken)
}

function redactUrls(word: string): string {
  return word.replace(URL_PATTERN, (_match, scheme: string, rest: string) => {
    const end = rest.search(/[/?#]/)
    const authority = end === -1 ? rest : rest.slice(0, end)
    const tail = end === -1 ? '' : rest.slice(end)
    const host = authority.slice(authority.lastIndexOf('@') + 1)
    return scheme + host + (/^\/?\**$/.test(tail) ? tail : `/${HIDDEN}`)
  })
}

function redactQuoted(quoted: string, nesting: number): string {
  const mark = quoted[0]
  const inner = quoted.slice(1, quoted.length > 1 && quoted.endsWith(mark) ? -1 : undefined)
  return labelsCredential(inner) || redactNested(inner, nesting + 1).redacted
    ? mark + HIDDEN + mark
    : quoted
}

function redactWord(word: string, nesting: number): string {
  if (nesting >= MAX_NESTING) return HIDDEN
  const assignment = /^(--?[\w-]+|[A-Za-z_]\w*)=([\s\S]+)$/.exec(word)
  if (assignment) {
    const [, name, value] = assignment
    const isUserPassword = USER_PASSWORD_FLAG.test(name) && holdsUserPassword(value)
    if (isPlaceholder(value) && !isUserPassword) return word
    if (!name.startsWith('-') || namesCredential(name) || isUserPassword) return `${name}=${HIDDEN}`
    return `${name}=${redactWord(value, nesting + 1)}`
  }
  const shown = redactUrls(word.replace(QUOTED, (quoted) => redactQuoted(quoted, nesting)))
  return labelsCredential(shown) || holdsToken(shown) ? HIDDEN : shown
}

function announcesSecret(word: string, programs: string[]): boolean {
  if (/^(?:bearer|basic)$/i.test(word)) return true
  if (word === '-p') return isOneOf(programs, PASSWORD_AFTER_DASH_P)
  if (word === '-P') return isOneOf(programs, PASSWORD_AFTER_CAPITAL_P)
  if (word === '-a') return isOneOf(programs, PASSWORD_AFTER_DASH_A)
  if (/^--?[\w-]+$|^[\w-]+:$/.test(word)) return namesCredential(word)
  return CREDENTIAL_KEY.test(word)
}

export function redactText(text: string): RedactedText {
  return redactNested(text, 0)
}

function redactNested(text: string, nesting: number): RedactedText {
  const programs: string[] = []
  let hideNext = false
  let previous = ''
  let result = ''
  for (const word of text.slice(0, MAX_READ).match(WORDS) ?? []) {
    if (/^\s/.test(word)) {
      result += word
      continue
    }
    const isUserPassword = USER_PASSWORD_FLAG.test(previous) && holdsUserPassword(word)
    const isGluedUserPassword =
      /^-[uU][^\s:]+:/.test(word) ||
      (/^-[a-zA-Z]+[uU][^\s:]+:/.test(word) && isOneOf(programs, CURL))
    const isShortFlagPassword =
      (/^-p./.test(word) &&
        (isOneOf(programs, PASSWORD_IN_SHORT_FLAG) || isOneOf(programs, PASSWORD_AFTER_DASH_P))) ||
      (/^-P./.test(word) && isOneOf(programs, PASSWORD_AFTER_CAPITAL_P))
    if (isUserPassword || (hideNext && !isPlaceholder(word) && word !== '=')) result += HIDDEN
    else if (isShortFlagPassword) result += word.slice(0, 2) + HIDDEN
    else if (isGluedUserPassword) result += word.slice(0, 2) + HIDDEN
    else result += redactWord(word, nesting)
    // Checked on a hidden word too: `--no-auth --token x` must still hide x.
    // `$env:TOKEN = x` keeps waiting past the equals sign.
    hideNext = (hideNext && word === '=') || announcesSecret(word, programs)
    programs.push(word)
    previous = word
  }
  const isCut = result.length > MAX_TEXT || text.length > MAX_READ
  const short = isCut ? result.slice(0, MAX_TEXT) + HIDDEN : result
  return { text: short, redacted: short !== text }
}

export function redactRule(rule: string): RedactedText {
  const parts = /^([^()]{1,200})\(([\s\S]*)\)$/.exec(rule)
  if (!parts) return redactText(rule)
  const name = redactText(parts[1])
  const content = redactText(parts[2])
  return { text: `${name.text}(${content.text})`, redacted: name.redacted || content.redacted }
}

export function safeName(name: string): string {
  return name.length > MAX_NAME || redactText(name).redacted ? HIDDEN : name
}
