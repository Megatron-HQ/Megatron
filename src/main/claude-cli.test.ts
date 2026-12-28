import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync
} from 'fs'
import { homedir, tmpdir } from 'os'
import { delimiter, join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveClaudeCommand } from './claude-cli'
import { activeConfigRoot } from './config-root'
import { defaultConfigRoot, setClaudeConfig } from './permissions'

let root: string
let prefix: string
let project: string
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'megatron-resolve-cli-')))
  prefix = join(root, 'trusted prefix')
  project = join(root, 'project')
  mkdirSync(prefix)
  mkdirSync(project)
  vi.stubEnv('PATH', prefix)
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

describe('trusted CLI discovery', () => {
  it('selects an absolute native executable and removes Node startup injection', () => {
    const binary = join(prefix, process.platform === 'win32' ? 'claude.exe' : 'claude')
    writeFileSync(binary, 'synthetic native executable')
    vi.stubEnv('NODE_OPTIONS', '--require=hostile.js')
    vi.stubEnv('NODE_PATH', 'hostile-modules')
    vi.stubEnv('NODE_EXTRA_CA_CERTS', 'hostile.pem')
    expect(resolveClaudeCommand(project)).toMatchObject({ executable: binary, prefixArguments: [] })
    expect(resolveClaudeCommand(project)?.environment.NODE_OPTIONS).toBeUndefined()
    expect(resolveClaudeCommand(project)?.environment.NODE_PATH).toBeUndefined()
    expect(resolveClaudeCommand(project)?.environment.NODE_EXTRA_CA_CERTS).toBeUndefined()
  })

  it('does not discover an executable from empty, relative, or project PATH entries', () => {
    const binaryName = process.platform === 'win32' ? 'claude.exe' : 'claude'
    writeFileSync(join(prefix, binaryName), 'trusted')
    writeFileSync(join(project, binaryName), 'hostile')
    vi.stubEnv('PATH', ['', '.', project, prefix].join(delimiter))
    expect(resolveClaudeCommand(project)?.executable).toBe(join(prefix, binaryName))
    expect(resolveClaudeCommand(project)?.environment.PATH).toBe(prefix)
  })

  it('rejects a PATH directory whose executable resolves into the project', () => {
    const nested = join(project, 'bin')
    mkdirSync(nested)
    writeFileSync(join(nested, process.platform === 'win32' ? 'claude.exe' : 'claude'), 'hostile')
    const link = join(prefix, 'alias')
    symlinkSync(nested, link, process.platform === 'win32' ? 'junction' : 'dir')
    vi.stubEnv('PATH', [link, prefix].join(delimiter))
    const binary = join(prefix, process.platform === 'win32' ? 'claude.exe' : 'claude')
    writeFileSync(binary, 'trusted')
    expect(resolveClaudeCommand(project)?.executable).toBe(binary)
    expect(resolveClaudeCommand(project)?.environment.PATH).toBe(prefix)
  })

  it('supports a trusted npm installation without evaluating its shell wrapper', () => {
    copyFileSync(process.execPath, join(prefix, process.platform === 'win32' ? 'node.exe' : 'node'))
    const packageRoot = join(prefix, 'node_modules', '@anthropic-ai', 'claude-code')
    mkdirSync(packageRoot, { recursive: true })
    const entry = join(packageRoot, 'cli.js')
    writeFileSync(entry, 'synthetic CLI entry')
    expect(resolveClaudeCommand(project)).toMatchObject({
      executable: join(prefix, process.platform === 'win32' ? 'node.exe' : 'node'),
      prefixArguments: [entry]
    })
  })

  // npm on Windows puts only shell wrappers on PATH, so the program is found inside the package.
  describe.runIf(process.platform === 'win32')('the native program in an npm installation', () => {
    const PROGRAM_BYTES = 2 * 1024 * 1024

    function installNpmPackage(directory: string, bytes: number): string {
      const bin = join(directory, 'node_modules', '@anthropic-ai', 'claude-code', 'bin')
      mkdirSync(bin, { recursive: true })
      writeFileSync(join(directory, 'claude.cmd'), 'synthetic wrapper')
      const program = join(bin, 'claude.exe')
      writeFileSync(program, '')
      truncateSync(program, bytes)
      return program
    }

    it('runs it directly, without needing Node', () => {
      const program = installNpmPackage(prefix, PROGRAM_BYTES)
      expect(resolveClaudeCommand(project)).toMatchObject({
        executable: program,
        prefixArguments: []
      })
    })

    it('skips the placeholder npm leaves when it did not run the install script', () => {
      installNpmPackage(prefix, 1078)
      const working = join(root, 'working install')
      mkdirSync(working)
      writeFileSync(join(working, 'claude.exe'), 'synthetic native executable')
      vi.stubEnv('PATH', [prefix, working].join(delimiter))
      expect(resolveClaudeCommand(project)?.executable).toBe(join(working, 'claude.exe'))
    })

    it('never uses one installed inside the project', () => {
      installNpmPackage(project, PROGRAM_BYTES)
      const trusted = installNpmPackage(prefix, PROGRAM_BYTES)
      vi.stubEnv('PATH', [project, prefix].join(delimiter))
      expect(resolveClaudeCommand(project)?.executable).toBe(trusted)
    })
  })
})

describe('the Claude Code config folder the CLI runs against', () => {
  function configEntries(): [string, string | undefined][] {
    const environment = resolveClaudeCommand(project)?.environment ?? {}
    return Object.entries(environment).filter(
      ([name]) => name.toUpperCase() === 'CLAUDE_CONFIG_DIR'
    )
  }

  beforeEach(() => {
    writeFileSync(join(prefix, process.platform === 'win32' ? 'claude.exe' : 'claude'), 'native')
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'inherited'))
    vi.stubEnv('Claude_Config_Dir', join(root, 'inherited-mixed-case'))
  })

  afterEach(() => {
    setClaudeConfig(defaultConfigRoot(homedir()))
  })

  it('strips an inherited CLAUDE_CONFIG_DIR in every casing when Megatron reads ~/.claude', () => {
    expect(configEntries()).toEqual([])
  })

  it('points the CLI at the folder Megatron reads', () => {
    const work = join(root, '.claude-work')
    setClaudeConfig({
      directory: work,
      claudeJson: join(work, '.claude.json'),
      source: 'environment'
    })
    expect(configEntries()).toEqual([['CLAUDE_CONFIG_DIR', work]])
  })

  it('points the CLI at a folder chosen in Settings', () => {
    const work = join(root, '.claude-work')
    setClaudeConfig({ directory: work, claudeJson: join(work, '.claude.json'), source: 'settings' })
    expect(configEntries()).toEqual([['CLAUDE_CONFIG_DIR', work]])
  })

  it('points the CLI at ~/.claude when Settings saved it as a named folder', () => {
    const claude = join(root, '.claude')
    mkdirSync(claude)
    writeFileSync(join(claude, 'settings.json'), '{}')
    setClaudeConfig(activeConfigRoot({ saved: claude, environment: undefined }, root).root)
    expect(configEntries()).toEqual([['CLAUDE_CONFIG_DIR', claude]])
  })

  it('strips the variable when Settings chose ~/.claude, so the CLI reads .claude.json from home', () => {
    setClaudeConfig({ ...defaultConfigRoot(root), source: 'settings' })
    expect(configEntries()).toEqual([])
  })
})
