import { describe, expect, it } from 'vitest'
import { redactRule, redactText, safeName } from './redact'

const TOKEN = 'sk-ant-SENTINEL0123456789abcdef'

describe('redactText', () => {
  it.each([
    'opus',
    'npm run test:*',
    'git commit -m *',
    './src/**/*.ts',
    'C:\\Users\\me\\notes',
    'rm -rf node_modules',
    'domain:example.com',
    'gh auth login',
    'git push -u origin main',
    'git log --author=me',
    'find . -path ./src -print0',
    'docker run -p 80:80 app',
    'mysql -p db',
    'psql -U me db',
    'curl -u $USER:$PASSWORD api',
    'curl --user=$USER:$PASSWORD api',
    'tool --bypass cache',
    'mkdir -p build'
  ])('keeps %s as written', (text) => {
    expect(redactText(text)).toEqual({ text, redacted: false })
  })

  it.each([
    [`curl -H "Authorization: Bearer ${TOKEN}" api`],
    ['curl -H "Authorization: Basic c2VudGluZWw=" api'],
    ['curl -H "X-Api-Key: SENTINEL" api'],
    ['curl -u me:SENTINEL api'],
    ['curl --user me:SENTINEL api'],
    ['mysql -pSENTINEL db'],
    ['deploy --token SENTINEL now'],
    ['deploy --token=SENTINEL now'],
    ['deploy --client-secret "SENTINEL two words" now'],
    ["PGPASSWORD='SENTINEL' psql"],
    ['REGION=SENTINEL deploy'],
    ['echo 0123456789abcdef0123456789abcdefSENTINEL'],
    ['open https://me:SENTINEL@host.example/SENTINEL?key=SENTINEL#SENTINEL'],
    ['psql postgres://me:SENTINEL@db/app'],
    ['redis-cli -a SENTINEL ping'],
    ['curl -H"Authorization: Bearer SENTINEL" api'],
    [`curl -d '{"password":"SENTINEL"}' api`],
    [`curl -d '{"password": "SENTINEL"}' api`],
    [`curl -d "{\\"apiKey\\": \\"SENTINEL\\"}" api`],
    ["$env:API_TOKEN='SENTINEL'; deploy"],
    ["$env:API_TOKEN = 'SENTINEL'; deploy"],
    ['npm config set //registry.example/:_authToken SENTINEL'],
    ['setx GITHUB_TOKEN SENTINEL'],
    ['deploy --no-auth --token SENTINEL'],
    ['curl api.example/v1?token=SENTINEL'],
    ['deploy --token "SENTINEL'],
    ['sshpass -pSENTINEL ssh host'],
    ['sshpass -p SENTINEL ssh host'],
    ['gpg --batch --passphrase SENTINEL -d file.gpg'],
    ['gpg --passphrase=SENTINEL -d file.gpg'],
    ['deploy "passphrase: SENTINEL"'],
    ['openssl rsa -passin pass:SENTINEL -in key.pem'],
    ['curl --cert c.pem --pass SENTINEL api'],
    ['curl --pass=SENTINEL api'],
    ['curl --proxy-pass SENTINEL api'],
    ['keytool -list -storepass SENTINEL'],
    ['keytool -list -keypass=SENTINEL'],
    ['curl --proxy-user me:SENTINEL api'],
    ['curl -u $USER:SENTINEL api'],
    ['curl --proxy-user=$USER:SENTINEL api'],
    ['curl -fsSu me:SENTINEL api'],
    ['curl -fsSume:SENTINEL api'],
    ['docker login -u me -p SENTINEL'],
    ['docker login -u me -pSENTINEL'],
    ['zip -P SENTINEL a.zip a'],
    ['unzip -PSENTINEL a.zip'],
    ['7z x -pSENTINEL a.7z'],
    ['curl --proxy-user=me:SENTINEL api'],
    ['curl -U me:SENTINEL api'],
    ['curl -Ume:SENTINEL api'],
    ['curl -uroot:SENTINEL api'],
    ['curl --user=root:SENTINEL api']
  ])('withholds the secret in %s', (text) => {
    const result = redactText(text)
    expect(result.redacted).toBe(true)
    expect(result.text).not.toContain('SENTINEL')
    expect(result.text).not.toContain('c2VudGluZWw')
    expect(result.text).not.toContain('two words')
  })

  it('keeps the program and the host, so the text still says what it is about', () => {
    expect(redactText('curl https://host.example/a/b?c=d').text).toBe('curl https://host.example/…')
    expect(redactText('REGION=eu deploy --token abc').text).toBe('REGION=… deploy --token …')
  })

  it('keeps a wildcard or a variable after a credential flag, which name no secret', () => {
    expect(redactText('deploy --token *').redacted).toBe(false)
    expect(redactText('deploy --token $TOKEN').redacted).toBe(false)
  })

  it('cuts a long text', () => {
    const result = redactText('word '.repeat(500))
    expect(result.text.length).toBeLessThanOrEqual(301)
    expect(result.redacted).toBe(true)
  })
})

describe('text built to be slow', () => {
  it.each(['a', 'token', '-', '"\\', "'", 'token ', 'a.', '_', 'auth '])(
    'reads a long run of %j quickly',
    (part) => {
      const started = performance.now()
      redactRule(`Bash(${part.repeat(100_000)})`)
      expect(performance.now() - started).toBeLessThan(1_000)
    }
  )
})

// Each level is a nested call, and a Mac runs out of stack where Windows does not.
describe('text nested to be deep', () => {
  it('reads the nesting real commands have', () => {
    const command = `bash -c "ssh host 'echo \\"hi\\"'"`
    expect(redactText(command)).toEqual({ text: command, redacted: false })
    expect(redactText('--define=--name=value').redacted).toBe(false)
  })

  it.each([
    ['quotes', '"\\'.repeat(20)],
    ['flags', `${'--a='.repeat(20)}b`]
  ])('hides %s nested past any real command instead of following them', (_name, text) => {
    expect(redactText(text).redacted).toBe(true)
  })
})

describe('redactRule', () => {
  it('keeps the tool name and redacts only what is in the parentheses', () => {
    expect(redactRule(`Bash(deploy --token ${TOKEN})`)).toEqual({
      text: 'Bash(deploy --token …)',
      redacted: true
    })
    expect(redactRule('mcp__github__*')).toEqual({ text: 'mcp__github__*', redacted: false })
  })
})

describe('safeName', () => {
  it('withholds a name that is itself a credential or is too long to be a name', () => {
    expect(safeName('ANTHROPIC_API_KEY')).toBe('ANTHROPIC_API_KEY')
    expect(safeName(TOKEN)).toBe('…')
    expect(safeName('x'.repeat(201))).toBe('…')
  })
})
