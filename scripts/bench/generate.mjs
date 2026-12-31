// Writes an invented Claude Code folder and the repos its sessions ran in. Only the record shapes
// follow Claude Code (docs/transcript-ingest.md); no text, name or number comes from a real one.
// The same seed and size always give the same data, apart from the folder it is written to.
import { appendFileSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const SIZES = {
  small: { sessions: 100, repos: 8, nested: 2, worktrees: 2, folders: 200, skills: 15, servers: 4 },
  medium: {
    sessions: 1_000,
    repos: 30,
    nested: 8,
    worktrees: 8,
    folders: 2_000,
    skills: 40,
    servers: 8
  },
  large: {
    sessions: 10_000,
    repos: 120,
    nested: 30,
    worktrees: 30,
    folders: 10_000,
    skills: 120,
    servers: 20
  }
}
export const DEFAULT_SEED = 101

// Fixed, so windows such as "last 30 days" hold the same rows in every run.
export const REFERENCE_TIME = Date.parse('2026-12-01T12:00:00.000Z')
export const HISTORY_DAYS = 30
const SECOND_MS = 1_000
const DAY_MS = 24 * 60 * 60 * SECOND_MS

const MODELS = ['claude-opus-5', 'claude-sonnet-5']
const EFFORTS = ['high', 'high', 'medium']
const VERSION = '2.1.400'
const MEDIAN_TURNS = 10
const TURNS_SIGMA = 0.9
const MAX_TURNS = 200
const TURNS_PER_PROMPT = 5
const PLUGIN_COUNT = 5
const PLUGIN_SKILLS = 4
const MARKETPLACE = 'fixture'
const MCP_TOOLS = 6

const SHARE = {
  continued: 0.04,
  forked: 0.06,
  subagents: 0.15,
  command: 0.1,
  withoutCost: 0.2,
  zeroedCost: 0.05,
  malformedLine: 0.02,
  otherModel: 0.2,
  splitResponse: 0.2,
  skillCall: 0.06,
  mcpCall: 0.25,
  mcpError: 0.05,
  inWorktree: 0.1,
  inPackage: 0.1
}

// mulberry32: small, fast and the same on every platform.
export function createRandom(seed) {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32
  }
  const integer = (min, max) => min + Math.floor(next() * (max - min + 1))
  const hex = (length) =>
    Array.from({ length }, () => Math.floor(next() * 16).toString(16)).join('')
  return {
    next,
    integer,
    chance: (share) => next() < share,
    pick: (values) => values[Math.floor(next() * values.length)],
    // A few entries get most of the picks, as projects do.
    pickSkewed: (values) => values[Math.floor(next() ** 2 * values.length)],
    logNormal: (middle, sigma) =>
      middle *
      Math.exp(sigma * Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next())),
    uuid: () => [8, 4, 4, 4, 12].map(hex).join('-')
  }
}

const WORDS = 'alpha beta gamma delta omega river stone cloud amber cedar maple north south'.split(
  ' '
)
const TEXT_POOL_LENGTH = 64 * 1024

function createText(random) {
  let pool = ''
  while (pool.length < TEXT_POOL_LENGTH * 2) pool += `${random.pick(WORDS)} `
  return (length) => {
    const start = random.integer(0, TEXT_POOL_LENGTH)
    return pool.slice(start, start + Math.min(length, TEXT_POOL_LENGTH))
  }
}

const folder = (...parts) => {
  const path = join(...parts)
  mkdirSync(path, { recursive: true })
  return path
}
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2))
const number = (value, width = 3) => String(value).padStart(width, '0')
const toLines = (records) =>
  records
    .map((record) => `${typeof record === 'string' ? record : JSON.stringify(record)}\n`)
    .join('')

function writeSkill(directory, name) {
  writeFileSync(
    join(folder(directory, name), 'SKILL.md'),
    `---\nname: ${name}\ndescription: An invented skill called ${name}.\n---\nInvented instructions.\n`
  )
}

function initRepository(path) {
  const git = folder(path, '.git')
  folder(git, 'objects')
  folder(git, 'refs')
  writeFileSync(join(git, 'HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(join(git, 'config'), '[core]\n\tbare = false\n')
  return git
}

// Both sides of the link, as `git worktree add` writes them.
function addWorktree(git, name, worktree) {
  const entry = folder(git, 'worktrees', name)
  writeFileSync(join(entry, 'gitdir'), `${join(worktree, '.git')}\n`)
  writeFileSync(join(entry, 'HEAD'), `ref: refs/heads/${name}\n`)
  writeFileSync(join(entry, 'commondir'), '../..\n')
  folder(worktree)
  writeFileSync(join(worktree, '.git'), `gitdir: ${entry}\n`)
}

const FOLDERS_PER_PACKAGE = 10

function writeRepos(work, shape) {
  const repos = Array.from({ length: shape.repos }, (_, index) => {
    const path = folder(work, `repo-${number(index)}`)
    writeFileSync(join(path, '.gitignore'), 'ignored/\n*.log\n')
    folder(path, 'ignored', 'never', 'walked')
    writeSkill(join(path, '.claude', 'skills'), `project-skill-${number(index)}`)
    return { path, git: initRepository(path), packages: [] }
  })
  const packageCount = Math.ceil(shape.folders / FOLDERS_PER_PACKAGE)
  for (let index = 0; index < packageCount; index++) {
    const repo = repos[index % repos.length]
    const path = folder(repo.path, 'packages', `package-${number(index, 4)}`)
    for (let leaf = 1; leaf < FOLDERS_PER_PACKAGE; leaf++) folder(path, `source-${leaf}`)
    repo.packages.push(path)
  }
  for (let index = 0; index < shape.nested; index++) {
    const path = folder(repos[index % repos.length].path, 'libraries', `nested-${number(index)}`)
    initRepository(path)
    writeSkill(join(path, '.claude', 'skills'), `nested-skill-${number(index)}`)
  }
  const worktrees = Array.from({ length: shape.worktrees }, (_, index) => {
    const name = `feature-${number(index)}`
    const path = join(work, 'worktrees', name)
    addWorktree(repos[index % repos.length].git, name, path)
    return path
  })
  return { repos, worktrees }
}

function writePlugins(config) {
  const plugins = Array.from({ length: PLUGIN_COUNT }, (_, index) => `plugin-${index}`)
  const marketplace = folder(config, 'plugins', 'marketplaces', MARKETPLACE)
  const registry = {}
  for (const name of plugins) {
    const installPath = folder(config, 'plugins', 'cache', MARKETPLACE, name, '1.0.0')
    for (let skill = 0; skill < PLUGIN_SKILLS; skill++)
      writeSkill(join(installPath, 'skills'), `${name}-skill-${skill}`)
    registry[`${name}@${MARKETPLACE}`] = [{ scope: 'user', installPath, version: '1.0.0' }]
  }
  writeJson(join(folder(marketplace, '.claude-plugin'), 'marketplace.json'), {
    name: MARKETPLACE,
    plugins: plugins.map((name) => ({ name, version: '1.0.0' }))
  })
  writeJson(join(config, 'plugins', 'known_marketplaces.json'), {
    [MARKETPLACE]: { installLocation: marketplace }
  })
  writeJson(join(config, 'plugins', 'installed_plugins.json'), { version: 2, plugins: registry })
  writeJson(join(config, 'settings.json'), {
    enabledPlugins: Object.fromEntries(plugins.map((name) => [`${name}@${MARKETPLACE}`, true]))
  })
}

// One session starts at most this many.
const AGENT_NAMES = ['Explore', 'reviewer', 'plugin-0:tester']

const NO_USAGE = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 }

// One session's records, in the order Claude Code would write them.
function createSession(
  { random, text, skills, servers, counts },
  { id, cwd, startedAt, agentName = null }
) {
  const records = []
  const attribution = agentName === null ? {} : { attributionAgent: agentName }
  let time = startedAt
  const record = (type, message, extra = {}) => {
    time += random.integer(1, 40) * SECOND_MS
    const entry = {
      parentUuid: null,
      isSidechain: agentName !== null,
      userType: 'external',
      entrypoint: 'cli',
      cwd,
      sessionId: id,
      version: VERSION,
      gitBranch: 'main',
      type,
      message: { role: type, ...message },
      uuid: random.uuid(),
      timestamp: new Date(time).toISOString(),
      ...extra
    }
    records.push(entry)
    return entry
  }
  const usage = new Map()

  const prompt = (content = text(random.integer(40, 400))) => record('user', { content })
  const loadedSkill = (skill, link) =>
    record(
      'user',
      {
        content: [
          {
            type: 'text',
            text: `Base directory for this skill: ${skill.path}\n\n${text(random.integer(500, 4_000))}`
          }
        ]
      },
      { isMeta: true, ...link }
    )
  const command = () => {
    const skill = random.pickSkewed(skills)
    const typed = prompt(
      `<command-message>${skill.name}</command-message>\n<command-name>/${skill.name}</command-name>\n<command-args>${text(20)}</command-args>`
    )
    loadedSkill(skill, { parentUuid: typed.uuid })
    counts.skillCalls++
  }
  const toolCall = () => {
    const toolId = `toolu_${random.uuid()}`
    if (random.chance(SHARE.skillCall)) {
      const skill = random.pickSkewed(skills)
      counts.skillCalls++
      return { toolId, name: 'Skill', input: { skill: skill.name }, skill }
    }
    if (random.chance(SHARE.mcpCall)) {
      counts.mcpCalls++
      const name = `mcp__${random.pickSkewed(servers)}__tool_${random.integer(1, MCP_TOOLS)}`
      return { toolId, name, input: { query: text(random.integer(20, 200)) } }
    }
    return { toolId, name: 'Read', input: { file_path: text(30) } }
  }
  const response = (model) => {
    const tokens = {
      input: random.integer(5, 2_000),
      output: random.integer(20, 1_500),
      cacheRead: random.integer(5_000, 90_000),
      cacheCreation: random.integer(0, 6_000)
    }
    const messageId = `msg_${random.uuid()}`
    const write = (content) =>
      record(
        'assistant',
        {
          id: messageId,
          type: 'message',
          model,
          content,
          usage: {
            input_tokens: tokens.input,
            output_tokens: tokens.output,
            cache_read_input_tokens: tokens.cacheRead,
            cache_creation_input_tokens: tokens.cacheCreation
          }
        },
        { requestId: `req_${messageId}`, effort: random.pick(EFFORTS), ...attribution }
      )
    // Claude Code writes one record per content block; they share the message id and its usage.
    if (random.chance(SHARE.splitResponse))
      write([{ type: 'text', text: text(random.integer(50, 800)) }])
    const { toolId, name, input, skill } = toolCall()
    write([
      { type: 'text', text: text(random.integer(50, 1_200)) },
      { type: 'tool_use', id: toolId, name, input }
    ])
    record(
      'user',
      {
        content: [
          {
            type: 'tool_result',
            tool_use_id: toolId,
            content: [{ type: 'text', text: text(random.integer(100, 6_000)) }],
            ...(random.chance(SHARE.mcpError) ? { is_error: true } : {})
          }
        ]
      },
      { toolUseResult: text(random.integer(100, 1_000)) }
    )
    if (skill) loadedSkill(skill, { sourceToolUseID: toolId })
    counts.turns++
    const total = usage.get(model) ?? { ...NO_USAGE }
    for (const [kind, count] of Object.entries(tokens)) total[kind] += count
    usage.set(model, total)
  }
  const converse = (turns) => {
    const main = random.pickSkewed(MODELS)
    for (let turn = 0; turn < turns; turn++) {
      if (turn % TURNS_PER_PROMPT === 0) prompt()
      response(random.chance(SHARE.otherModel) ? random.pick(MODELS) : main)
    }
  }
  return { records, usage, prompt, command, converse, endedAt: () => time }
}

const PRICE_PER_TOKEN = { input: 5e-6, output: 25e-6, cacheRead: 5e-7, cacheCreation: 6e-6 }

function addUsage(...usages) {
  const totals = new Map()
  for (const usage of usages)
    for (const [model, tokens] of usage) {
      const total = totals.get(model) ?? { ...NO_USAGE }
      for (const kind of Object.keys(NO_USAGE)) total[kind] += tokens[kind]
      totals.set(model, total)
    }
  return totals
}

function costState(id, usage, startTime) {
  const modelUsage = Object.fromEntries(
    [...usage].map(([model, tokens]) => [
      model,
      {
        inputTokens: tokens.input,
        outputTokens: tokens.output,
        cacheReadInputTokens: tokens.cacheRead,
        cacheCreationInputTokens: tokens.cacheCreation,
        webSearchRequests: 0,
        costUSD: Object.entries(PRICE_PER_TOKEN).reduce(
          (sum, [kind, price]) => sum + tokens[kind] * price,
          0
        )
      }
    ])
  )
  return {
    type: 'cost-state',
    sessionId: id,
    totalCostUSD: Object.values(modelUsage).reduce((sum, { costUSD }) => sum + costUSD, 0),
    startTime,
    hasUnknownModelCost: false,
    modelUsage
  }
}

function writeSessions({ config, random, shape, places, skills, servers }) {
  const text = createText(random)
  const counts = { sessions: 0, turns: 0, skillCalls: 0, mcpCalls: 0, agentRuns: 0, prompts: 0 }
  const context = { random, text, skills, servers, counts }
  const transcripts = []
  let bytes = 0
  const write = (path, content, modifiedAt) => {
    writeFileSync(path, content)
    utimesSync(path, modifiedAt / SECOND_MS, modifiedAt / SECOND_MS)
    bytes += Buffer.byteLength(content)
  }

  const history = []
  let previous = null
  let continuation = null
  for (let index = 0; index < shape.sessions; index++) {
    const source =
      continuation ?? (previous !== null && random.chance(SHARE.forked) ? previous : null)
    const isFork = source !== null && continuation === null
    const { place, cwd } = source ?? pickPlace(random, places)
    const id = continuation?.nextId ?? random.uuid()
    // Oldest first, so the first transcript is the next one Claude Code would delete.
    const startedAt =
      REFERENCE_TIME -
      Math.round(((shape.sessions - index) / shape.sessions) * HISTORY_DAYS * DAY_MS)
    const session = createSession(context, { id, cwd, startedAt })
    if (random.chance(SHARE.command)) session.command()
    const turns = Math.min(
      MAX_TURNS,
      Math.max(1, Math.round(random.logNormal(MEDIAN_TURNS, TURNS_SIGMA)))
    )
    session.converse(turns)

    const subagents = random.chance(SHARE.subagents)
      ? Array.from({ length: random.integer(1, 3) }, (_, position) => {
          const agentName = AGENT_NAMES[position]
          const agent = createSession(context, { id, cwd, startedAt, agentName })
          agent.converse(random.integer(3, 15))
          return { ...agent, agentName }
        })
      : []
    // Claude Code's counter covers subagents, and a fork or a continuation starts from its source's.
    const usage = addUsage(
      source?.usage ?? new Map(),
      session.usage,
      ...subagents.map((agent) => agent.usage)
    )
    const counterStart = source?.counterStart ?? startedAt
    const nextId = random.chance(SHARE.continued) && index + 1 < shape.sessions && random.uuid()
    const hasCost = source !== null || nextId || !random.chance(SHARE.withoutCost)
    const records = [...(isFork ? source.records : []), ...session.records]
    const extra = []
    if (random.chance(SHARE.malformedLine)) extra.push('{"type":"user","message":{"content":"cut o')
    if (hasCost)
      extra.push(
        source === null && !nextId && random.chance(SHARE.zeroedCost)
          ? costState(id, new Map(), counterStart)
          : costState(id, usage, counterStart)
      )
    if (nextId) extra.push({ type: 'continued-in', sessionId: id, continuedInSessionId: nextId })

    const directory = folder(config, 'projects', place)
    const path = join(directory, `${id}.jsonl`)
    const endedAt = Math.max(session.endedAt(), ...subagents.map((agent) => agent.endedAt()))
    write(path, toLines([...records, ...extra]), endedAt)
    subagents.forEach((agent, position) => {
      const stem = join(folder(directory, id, 'subagents'), `agent-${id.slice(0, 8)}-${position}`)
      write(`${stem}.jsonl`, toLines(agent.records), agent.endedAt())
      writeJson(`${stem}.meta.json`, {
        agentType: agent.agentName,
        isBuiltIn: agent.agentName === 'Explore',
        toolUseId: `toolu_${id}-${position}`
      })
      counts.agentRuns++
    })
    for (const { type, isMeta, message, timestamp } of session.records)
      if (type === 'user' && !isMeta && typeof message.content === 'string')
        history.push({
          display: 'An invented prompt',
          project: cwd,
          sessionId: id,
          timestamp: Date.parse(timestamp)
        })
    counts.sessions++
    transcripts.push({ id, path, cwd })
    previous = { place, cwd, records, usage, counterStart }
    continuation = nextId ? { ...previous, nextId } : null
    // A fork of a source without a cost would have nothing to continue from.
    if (!hasCost) previous = null
  }
  writeFileSync(join(config, 'history.jsonl'), toLines(history))
  counts.prompts = history.length
  return { counts, transcripts, bytes }
}

function pickPlace(random, { repos, worktrees }) {
  if (random.chance(SHARE.inWorktree)) {
    const index = random.integer(0, worktrees.length - 1)
    return { place: `worktree-${number(index)}`, cwd: worktrees[index] }
  }
  const repo = random.pickSkewed(repos)
  const place = `repo-${number(repos.indexOf(repo))}`
  return random.chance(SHARE.inPackage) && repo.packages.length > 0
    ? { place: `${place}-package`, cwd: repo.packages[0] }
    : { place, cwd: repo.path }
}

export function createFolders(root) {
  return {
    root,
    home: folder(root, 'home'),
    config: folder(root, 'claude-config'),
    work: folder(root, 'work'),
    data: folder(root, 'data')
  }
}

export function generateFixture(root, shape, seed = DEFAULT_SEED) {
  const random = createRandom(seed)
  const folders = createFolders(root)
  const { config, work } = folders
  const servers = Array.from({ length: shape.servers }, (_, index) => `server-${index}`)
  const skills = Array.from({ length: shape.skills }, (_, index) => {
    const name = `global-skill-${number(index)}`
    writeSkill(join(config, 'skills'), name)
    return { name, path: join(config, 'skills', name) }
  })
  writePlugins(config)
  writeJson(join(config, '.claude.json'), {
    mcpServers: Object.fromEntries(
      servers.map((name) => [name, { type: 'stdio', command: `invented-${name}`, args: [] }])
    )
  })
  const places = writeRepos(work, shape)
  return { ...folders, ...writeSessions({ config, random, shape, places, skills, servers }) }
}

// A prompt and a reply added to a transcript, as when a session goes on. Adds one turn.
export function appendTurn({ id, path, cwd }, step) {
  const at = (seconds) => new Date(REFERENCE_TIME + (step * 60 + seconds) * SECOND_MS).toISOString()
  const base = { parentUuid: null, isSidechain: false, cwd, sessionId: id, version: VERSION }
  const messageId = `msg_appended_${step}`
  appendFileSync(
    path,
    toLines([
      {
        ...base,
        type: 'user',
        uuid: `appended-prompt-${step}`,
        timestamp: at(0),
        message: { role: 'user', content: 'An invented prompt' }
      },
      {
        ...base,
        type: 'assistant',
        uuid: `appended-reply-${step}`,
        timestamp: at(1),
        requestId: `req_${messageId}`,
        effort: 'high',
        message: {
          id: messageId,
          type: 'message',
          role: 'assistant',
          model: MODELS[0],
          content: [{ type: 'text', text: 'An invented reply' }],
          usage: {
            input_tokens: 100,
            output_tokens: 50,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0
          }
        }
      }
    ])
  )
}

// What Claude Code's own cleanup does to a transcript older than about 30 days.
export function deleteTranscript({ path }) {
  rmSync(path)
  rmSync(path.slice(0, -'.jsonl'.length), { recursive: true, force: true })
}

const smallRecord = (id, index, text = '') => ({
  type: 'user',
  isSidechain: false,
  cwd: '/invented',
  sessionId: id,
  uuid: `${id}-${index}`,
  timestamp: new Date(REFERENCE_TIME).toISOString(),
  message: { role: 'user', content: text }
})

const WRITE_BATCH = 5_000

// `records` user records of about `textLength` characters each, written in parts to stay small.
export function writeLongTranscript(path, records, textLength) {
  const filler = 'x'.repeat(textLength)
  writeFileSync(path, '')
  for (let start = 0; start < records; start += WRITE_BATCH)
    appendFileSync(
      path,
      toLines(
        Array.from({ length: Math.min(WRITE_BATCH, records - start) }, (_, offset) =>
          smallRecord('long', start + offset, filler)
        )
      )
    )
}

// Files Megatron must refuse without losing anything else: a cost it can't trust, and one record
// more than a transcript may hold. Every scan reads both again. `issues` and
// `partial` are what a scan reports for them.
export function addDamagedFiles({ config }, maxRecords) {
  const directory = folder(config, 'projects', 'damaged')
  writeFileSync(
    join(directory, 'invalid-cost.jsonl'),
    toLines([
      smallRecord('invalid-cost', 0),
      { type: 'cost-state', sessionId: 'invalid-cost', totalCostUSD: 'not a number' }
    ])
  )
  writeLongTranscript(join(directory, 'oversized.jsonl'), maxRecords + 1, 0)
  return {
    issues: ['scan_limit', 'source_invalid'],
    partial: ['scanTranscripts'],
    remove: () => rmSync(directory, { recursive: true })
  }
}

// `count` transcripts in one project folder.
export function writeCrowdedProject({ config }, count) {
  const directory = folder(config, 'projects', 'crowded')
  for (let index = 0; index < count; index++) {
    const id = `crowded-${number(index, 6)}`
    writeFileSync(join(directory, `${id}.jsonl`), toLines([smallRecord(id, 0)]))
  }
}

// At least `count` plain folders, a hundred to a parent.
export function writeFolders(root, count) {
  const FOLDERS_PER_PARENT = 100
  for (let index = 0; index < count; index++)
    folder(root, `group-${number(Math.floor(index / FOLDERS_PER_PARENT), 4)}`, `folder-${index}`)
}
