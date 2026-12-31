import { createHash } from 'crypto'
import { basename, join, resolve } from 'path'
import type { PluginComponent } from '../../shared/ipc'
import {
  allowedRealpathSync,
  allowedStatSync,
  isWithinGrant,
  readAllowedDirectoryEntries,
  readAllowedFile
} from '../permissions'
import { parsePluginAgentFile, type AgentDefinition } from './agent-parser'
import { isRecord, readJson, type JsonRead } from './claude-settings'
import { mcpEndpointKey, summarizeMcpServer, type McpConfigProblem } from './mcp-server-config'
import { parseFrontmatter } from './skill-parser'

export type ResolvedComponent = Omit<PluginComponent, 'install_path'>

export interface MarketplaceEntryRef {
  value: Record<string, unknown>
  path: string
}

export interface PluginComponentsRead {
  // 'unavailable' when any read failed for a reason other than absence: the caller keeps the
  // cached rows rather than replacing them with a partial set (docs/skill-scanner.md).
  status: 'ok' | 'unavailable'
  components: ResolvedComponent[]
  // MCP server name -> endpoint key, for comparison during this Scan only: it holds the full URL
  // or command line, credentials included, so it stays out of `components`, which get stored.
  mcpEndpoints?: ReadonlyMap<string, string>
  // What the agents among `components` declare, by the same names.
  agents?: PluginAgent[]
}

export interface PluginAgent extends AgentDefinition {
  sourcePath: string
}

interface Declaration {
  value: unknown
  origin: string
}

class Unavailable extends Error {}

function readText(path: string): string | null {
  const read = readAllowedFile(path)
  if (read.status === 'missing') return null
  if (read.status !== 'ok' || read.contents === null) throw new Unavailable()
  return read.contents.toString('utf8')
}

// Malformed JSON declares nothing — Claude Code fails to load it too.
function readJsonValue(path: string): unknown {
  const read = readJson(path)
  if (read.status === 'unavailable') throw new Unavailable()
  return read.value
}

function toList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value === undefined ? [] : [value]
}

// Claude Code refuses a component path that resolves outside the plugin root.
function insideRoot(root: string, declared: unknown): string | null {
  if (typeof declared !== 'string' || declared === '') return null
  const path = resolve(root, declared)
  return isWithinGrant(path, root) ? path : null
}

function isMarkdownFile(path: string): boolean {
  return path.endsWith('.md') && allowedStatSync(path)?.isFile() === true
}

function stem(path: string): string {
  return basename(path, '.md')
}

// Every .md below `dir`, with the subfolder names between them — Claude Code turns those into
// `:` name segments.
function walkMarkdown(
  dir: string,
  prefix: string[] = [],
  seen = new Set<string>()
): { segments: string[]; path: string }[] {
  const listing = readAllowedDirectoryEntries(dir)
  if (listing.status === 'missing') return []
  if (listing.status !== 'ok') throw new Unavailable()
  const canonical = allowedRealpathSync(dir)
  if (canonical === null || seen.has(canonical)) return []
  seen.add(canonical)

  return listing.entries.flatMap((entry) => {
    const path = join(dir, entry.name)
    const type =
      entry.type === 'symlink'
        ? allowedStatSync(path)?.isDirectory()
          ? 'directory'
          : 'file'
        : entry.type
    if (type === 'directory') return walkMarkdown(path, [...prefix, entry.name], seen)
    return type === 'file' && isMarkdownFile(path) ? [{ segments: prefix, path }] : []
  })
}

// [] unless the path is a readable .md file, so every caller can flatMap it.
function commandComponent(path: string | null, segments: string[] = []): ResolvedComponent[] {
  if (path === null || !isMarkdownFile(path)) return []
  const text = readText(path)
  if (text === null) return []
  const { description } = parseFrontmatter(text, stem(path))
  // A command is called by its file name, whatever its frontmatter says.
  const name = [...segments, stem(path)].join(':')
  return [{ kind: 'command', name, detail: description, source_path: path }]
}

function readAgent(path: string | null, segments: string[] = []): PluginAgent[] {
  if (path === null || !isMarkdownFile(path)) return []
  const text = readText(path)
  if (text === null) return []
  const definition = parsePluginAgentFile(text, stem(path))
  // An agent's frontmatter name replaces only its file segment.
  const name = [...segments, definition.name].join(':')
  return [{ ...definition, name, sourcePath: path }]
}

function resolveAgents(root: string, declarations: Declaration[]): PluginAgent[] {
  if (declarations.length === 0)
    return walkMarkdown(join(root, 'agents')).flatMap(({ segments, path }) =>
      readAgent(path, segments)
    )
  // The manifest key takes files only, and a listed file loads without its subfolder names.
  return declarations.flatMap(({ value }) =>
    toList(value).flatMap((item) => readAgent(insideRoot(root, item)))
  )
}

function agentComponent({ name, description, sourcePath }: PluginAgent): ResolvedComponent {
  return { kind: 'agent', name, detail: description, source_path: sourcePath }
}

function resolveCommands(root: string, declarations: Declaration[]): ResolvedComponent[] {
  const fromPath = (path: string | null): ResolvedComponent[] =>
    path !== null && allowedStatSync(path)?.isDirectory()
      ? walkMarkdown(path).flatMap(({ segments, path: file }) => commandComponent(file, segments))
      : commandComponent(path)
  if (declarations.length === 0) return fromPath(join(root, 'commands'))

  return declarations.flatMap(({ value, origin }) => {
    if (!isRecord(value)) return toList(value).flatMap((item) => fromPath(insideRoot(root, item)))
    // The object map: each entry sets exactly one of `source` or `content`.
    return Object.entries(value).flatMap(([name, entry]): ResolvedComponent[] => {
      if (!isRecord(entry) || (entry.source === undefined) === (entry.content === undefined))
        return []
      const description = typeof entry.description === 'string' ? entry.description : null
      if (typeof entry.content === 'string')
        return [{ kind: 'command', name, detail: description, source_path: origin }]
      return commandComponent(insideRoot(root, entry.source)).map((file) => ({
        ...file,
        name,
        detail: description ?? file.detail
      }))
    })
  })
}

const PROBLEM_LABEL: Partial<Record<McpConfigProblem, string>> = {
  url_without_type: 'missing type',
  unknown_type: 'unknown type'
}

// Configs in the wild inline credentials, so only the transport and the host or program are kept.
function mcpDetail(config: Record<string, unknown>): string | null {
  const { transport, problem, location } = summarizeMcpServer(config)
  const kind = transport ?? (problem === null ? null : (PROBLEM_LABEL[problem] ?? null))
  return [kind, location].filter(Boolean).join(' · ') || null
}

function isBundle(declared: string): boolean {
  return declared.endsWith('.mcpb') || declared.endsWith('.dxt')
}

// A bundle's server is named by its own manifest.json, which exists on disk only once Claude Code
// has extracted it. Layout read from Claude Code 2.1.322's binary: `.mcpb-cache/` holds
// `<first 8 hex of md5(declared source)>.metadata.json`, whose `extractedPath` holds the manifest.
function extractedBundleName(root: string, declared: string): string | null {
  const hash = createHash('md5').update(declared).digest('hex').slice(0, 8)
  const metadata = readJsonValue(join(root, '.mcpb-cache', `${hash}.metadata.json`))
  const extracted = isRecord(metadata) ? insideRoot(root, metadata.extractedPath) : null
  if (extracted === null) return null
  const manifest = readJsonValue(join(extracted, 'manifest.json'))
  return isRecord(manifest) && typeof manifest.name === 'string' && manifest.name !== ''
    ? manifest.name
    : null
}

function resolveMcp(
  root: string,
  declarations: Declaration[]
): { components: ResolvedComponent[]; endpoints: Map<string, string> } {
  const servers = new Map<string, ResolvedComponent>()
  const endpoints = new Map<string, string>()
  const addMap = (map: unknown, origin: string): void => {
    // `.mcp.json` and a referenced file may wrap the map in `mcpServers` or not.
    const flat = isRecord(map) && isRecord(map.mcpServers) ? map.mcpServers : map
    if (!isRecord(flat)) return
    for (const [name, config] of Object.entries(flat)) {
      if (!isRecord(config)) continue
      servers.set(name, { kind: 'mcp', name, detail: mcpDetail(config), source_path: origin })
      const endpoint = mcpEndpointKey(config)
      if (endpoint === null) endpoints.delete(name)
      else endpoints.set(name, endpoint)
    }
  }

  const defaultPath = join(root, '.mcp.json')
  addMap(readJsonValue(defaultPath), defaultPath)
  for (const { value, origin } of declarations)
    for (const item of toList(value)) {
      if (isRecord(item)) {
        addMap(item, origin)
        continue
      }
      if (typeof item !== 'string') continue
      if (isBundle(item)) {
        const remote = /^https?:\/\//.test(item)
        const path = remote ? null : insideRoot(root, item)
        if (!remote && path === null) continue
        const name =
          extractedBundleName(root, item) ??
          basename(remote ? new URL(item).pathname : item).replace(/\.(mcpb|dxt)$/, '')
        servers.set(name, { kind: 'mcp', name, detail: 'bundle', source_path: path ?? origin })
        endpoints.delete(name)
        continue
      }
      const path = insideRoot(root, item)
      if (path !== null) addMap(readJsonValue(path), path)
    }
  return { components: [...servers.values()], endpoints }
}

export interface PluginHookSource {
  path: string
  // The event map of an inline declaration. Undefined for a hooks file, which must carry the
  // `hooks` wrapper.
  inline?: Record<string, unknown>
  // False for the default file, which a plugin may simply not have.
  declared: boolean
}

function hookSources(root: string, declarations: Declaration[]): PluginHookSource[] {
  const defaultPath = join(root, 'hooks', 'hooks.json')
  const sources: PluginHookSource[] = [{ path: defaultPath, declared: false }]
  for (const { value, origin } of declarations)
    for (const item of toList(value)) {
      const path = isRecord(item) ? null : insideRoot(root, item)
      if (isRecord(item)) sources.push({ path: origin, inline: item, declared: true })
      else if (path !== null && !sources.some((source) => !source.inline && source.path === path))
        sources.push({ path, declared: true })
    }
  return sources
}

function resolveHooks(root: string, declarations: Declaration[]): ResolvedComponent[] {
  const events = new Map<string, ResolvedComponent>()
  const addEvents = (map: unknown, origin: string): void => {
    if (!isRecord(map)) return
    for (const [event, matchers] of Object.entries(map))
      if (Array.isArray(matchers) && matchers.length > 0)
        events.set(event, { kind: 'hook', name: event, detail: null, source_path: origin })
  }
  for (const { path, inline } of hookSources(root, declarations)) {
    const value = inline ? { hooks: inline } : readJsonValue(path)
    if (isRecord(value)) addEvents(value.hooks, path)
  }
  return [...events.values()]
}

function resolveLsp(root: string, declarations: Declaration[]): ResolvedComponent[] {
  const servers = new Map<string, ResolvedComponent>()
  const addMap = (map: unknown, origin: string): void => {
    if (!isRecord(map)) return
    for (const [name, config] of Object.entries(map)) {
      if (!isRecord(config)) continue
      const extensions = isRecord(config.extensionToLanguage)
        ? Object.keys(config.extensionToLanguage).join(' ')
        : ''
      servers.set(name, { kind: 'lsp', name, detail: extensions || null, source_path: origin })
    }
  }

  const defaultPath = join(root, '.lsp.json')
  addMap(readJsonValue(defaultPath), defaultPath)
  for (const { value, origin } of declarations)
    for (const item of toList(value)) {
      if (isRecord(item)) {
        addMap(item, origin)
        continue
      }
      const path = insideRoot(root, item)
      if (path !== null) addMap(readJsonValue(path), path)
    }
  return [...servers.values()]
}

interface PluginDeclarations {
  own: (key: string) => Declaration[]
  fromEntry: (key: string) => Declaration[]
  // A strict entry (the default) appends to plugin.json; a non-strict one may not add these.
  appends: boolean
}

function pluginDeclarations(
  manifestPath: string,
  manifestRead: JsonRead,
  entry: MarketplaceEntryRef | null
): PluginDeclarations {
  const manifest = isRecord(manifestRead.value) ? manifestRead.value : {}
  return {
    own: (key) =>
      manifest[key] === undefined ? [] : [{ value: manifest[key], origin: manifestPath }],
    fromEntry: (key) =>
      entry === null || entry.value[key] === undefined
        ? []
        : [{ value: entry.value[key], origin: entry.path }],
    appends: manifestRead.status === 'missing' || entry?.value.strict !== false
  }
}

// An entry's hooks load only in the inline object form.
function hookDeclarations(
  { own, fromEntry, appends }: PluginDeclarations,
  entry: MarketplaceEntryRef | null
): Declaration[] {
  return [...own('hooks'), ...(appends && isRecord(entry?.value.hooks) ? fromEntry('hooks') : [])]
}

const manifestPathOf = (root: string): string => join(root, '.claude-plugin', 'plugin.json')

// Where one install declares hooks, for the hooks inspector, which reads the handlers themselves.
export function readPluginHookSources(
  root: string,
  entry: MarketplaceEntryRef | null
): { manifestPath: string; manifest: JsonRead; sources: PluginHookSource[] } {
  const manifestPath = manifestPathOf(root)
  const manifest = readJson(manifestPath)
  const declarations = pluginDeclarations(manifestPath, manifest, entry)
  return {
    manifestPath,
    manifest,
    sources: hookSources(root, hookDeclarations(declarations, entry))
  }
}

// Rules from Claude Code's plugins reference (docs/skill-scanner.md, Plugin components): the
// `agents` and `commands` keys replace their default directory, while hooks, MCP, and LSP merge
// with their default file. A marketplace entry is the manifest when plugin.json is absent.
export function resolvePluginComponents(
  root: string,
  entry: MarketplaceEntryRef | null
): PluginComponentsRead {
  try {
    const manifestPath = manifestPathOf(root)
    const manifestRead = readJson(manifestPath)
    if (manifestRead.status === 'unavailable') throw new Unavailable()
    const declarations = pluginDeclarations(manifestPath, manifestRead, entry)
    const { own, fromEntry, appends } = declarations
    const appended = (key: string): Declaration[] => [
      ...own(key),
      ...(appends ? fromEntry(key) : [])
    ]

    const mcp = resolveMcp(root, [...own('mcpServers'), ...fromEntry('mcpServers')])
    const agents = resolveAgents(root, appended('agents'))
    return {
      status: 'ok',
      agents,
      mcpEndpoints: mcp.endpoints,
      components: [
        ...agents.map(agentComponent),
        ...resolveCommands(root, appended('commands')),
        ...mcp.components,
        ...resolveHooks(root, hookDeclarations(declarations, entry)),
        ...resolveLsp(root, [...own('lspServers'), ...fromEntry('lspServers')])
      ]
    }
  } catch (error) {
    if (error instanceof Unavailable) return { status: 'unavailable', components: [] }
    throw error
  }
}
