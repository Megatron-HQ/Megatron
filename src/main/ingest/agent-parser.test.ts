import { describe, expect, it } from 'vitest'
import { agentInstructions, parseAgentFile, parsePluginAgentFile } from './agent-parser'

const file = (...lines: string[]): string => `---\n${lines.join('\n')}\n---\nInstructions`

// What Claude Code 2.1.358 did with each of these files (docs/agents.md, How a file is read).
describe('parseAgentFile, against what Claude Code loads', () => {
  it.each([
    ['a plain agent', file('name: a', 'description: ok')],
    [
      'a byte order mark and Windows line ends',
      '\uFEFF---\r\nname: a\r\ndescription: ok\r\n---\r\n'
    ],
    ['spaces after the dashes', '---   \nname: a\ndescription: ok\n---  \n'],
    ['no text after the settings', '---\nname: a\ndescription: ok\n---'],
    ['a colon inside the description', file('name: a', 'description: Use this: when needed')],
    ['an unclosed bracket', file('name: a', 'description: [oops')],
    ['a value starting with @', file('name: a', 'description: @foo bar')],
    ['a tab as indentation', file('name: a', 'description: ok', 'skills:', '\t- one')],
    ['a space in the name', file('name: a b', 'description: ok')],
    ['a name of 256 characters', file(`name: ${'x'.repeat(256)}`, 'description: ok')],
    ['values Claude Code ignores', file('name: a', 'description: ok', 'model: x', 'memory: x')]
  ])('loads %s', (_case, content) => {
    expect(parseAgentFile(content)).toMatchObject({ status: 'loaded', problem: null })
  })

  it.each([
    ['no settings block', 'Just notes'],
    ['a blank line before the dashes', '\n---\nname: a\ndescription: ok\n---\n'],
    ['dashes that never close', '---\nname: a\ndescription: ok\n'],
    ['no name', file('description: ok')],
    ['an empty name', file('name:', 'description: ok')],
    ['a number for a name', file('name: 123', 'description: ok')],
    ['a capitalized key', file('Name: a', 'description: ok')],
    ['an unreadable block that names nothing', file('title: "abc', 'description: ok')]
  ])('takes a file with %s for a note, not an agent', (_case, content) => {
    expect(parseAgentFile(content)).toBeNull()
  })

  it.each([
    ['no description', file('name: a'), 'missing-description'],
    ['a blank description', file('name: a', 'description: ""'), 'missing-description'],
    ['a number for a description', file('name: a', 'description: 5'), 'missing-description'],
    ['a list for a description', file('name: a', 'description:', '  - b'), 'missing-description'],
    ['a colon in the name', file('name: a:b', 'description: ok'), 'invalid-name'],
    ['a name starting with a dash', file('name: -a', 'description: ok'), 'invalid-name'],
    [
      'a name over 256 characters',
      file(`name: ${'x'.repeat(257)}`, 'description: ok'),
      'invalid-name'
    ],
    ['an unclosed quote', file('name: a', 'description: "abc'), 'settings-unreadable'],
    ['a stray line', file('name: a', 'description: ok', 'stray words'), 'settings-unreadable'],
    ['text after a quote', file('name: a', 'description: "b" and c'), 'settings-unreadable'],
    [
      'a colon on a continued line',
      file('name: a', 'description: Use', '  when: needed'),
      'settings-unreadable'
    ],
    [
      'a repairable line beside a broken one',
      file('name: a', 'description: b: c', ' bad indent: [x'),
      'settings-unreadable'
    ]
  ])('reports a file with %s as skipped', (_case, content, problem) => {
    expect(parseAgentFile(content)).toMatchObject({ status: 'skipped', problem })
  })

  it('still names an agent whose settings block is unreadable', () => {
    expect(parseAgentFile(file('name: "reviewer"', 'description: "abc'))?.name).toBe('reviewer')
  })

  it('keeps the last of a repeated setting', () => {
    const agent = parseAgentFile(file('name: a', 'description: one', 'description: two'))
    expect(agent?.description).toBe('two')
  })

  it('says it could not judge a settings block over its own limit', () => {
    const content = file('name: a', 'description: ok', `color: ${'x'.repeat(300_000)}`)
    expect(parseAgentFile(content)).toMatchObject({
      name: 'a',
      status: 'unknown',
      problem: 'over-limit'
    })
  })
})

describe('what an agent file declares', () => {
  it('reads lists written as commas or as YAML', () => {
    const agent = parseAgentFile(
      file(
        'name: a',
        'description: ok',
        'tools: Read, Bash(git log, git diff), Grep',
        'disallowedTools: [Write, Edit]',
        'skills:',
        '  - one',
        '  - two'
      )
    )
    expect(agent).toMatchObject({
      tools: ['Read', 'Bash(git log, git diff)', 'Grep'],
      disallowedTools: ['Write', 'Edit'],
      skills: ['one', 'two']
    })
  })

  // Counted from the tools Claude Code 2.1.358 gave a session started as each agent.
  it.each([
    ['tools: Read Grep Edit', ['Read', 'Grep', 'Edit']],
    ['tools: Read Bash(git log:*), Edit', ['Read', 'Bash(git log:*)', 'Edit']],
    ['tools:\n  - Read Grep', ['Read', 'Grep']],
    ['color: a: b\ntools: [Read, Grep]', ['Read', 'Grep']],
    ['color: a: b\ntools: ["Read", \'Grep\']', ['Read', 'Grep']],
    ['color: a: b\ntools: ["*"]', null],
    ['tools:', []],
    ['tools: ""', []],
    ['tools: 5', []],
    ['tools: "*"', null],
    ['color: red', null]
  ])('reads %j as Claude Code does', (setting, tools) => {
    expect(parseAgentFile(file('name: a', 'description: ok', setting))?.tools).toEqual(tools)
  })

  it('hides a password in a rule too long to keep whole', () => {
    const rule = `Bash(mysql -u root -phunter2 -e "${'SELECT 1; '.repeat(40)}")`
    const agent = parseAgentFile(
      file('name: a', 'description: ok', 'tools:', `  - ${JSON.stringify(rule)}`)
    )
    expect(agent?.tools?.[0]).toContain('mysql')
    expect(JSON.stringify(agent)).not.toContain('hunter2')
  })

  it.each([
    'Bash(echo ":)" && deploy --token hunter2)',
    'Bash(echo :) hunter2)',
    'Bash(echo :) TOKEN=hunter2 deploy)',
    'Bash(echo :) password hunter2 now)',
    'Bash(curl -H "a) password hunter2 b")',
    'Bash(curl -H "a) password hunter2',
    'Bash(deploy --token hunter2'
  ])('hides what follows a rule whose parentheses it cannot follow: %s', (rule) => {
    const agent = parseAgentFile(
      file('name: a', 'description: ok', 'tools:', '  - Read', `  - ${JSON.stringify(rule)}`)
    )
    expect(agent?.tools).toEqual(['Read', 'Bash(…)'])
    expect(JSON.stringify(agent)).not.toContain('hunter2')
  })

  it('puts a rule back together that a YAML list cut at its comma', () => {
    const agent = parseAgentFile(
      file(
        'name: a',
        'description: ok',
        'tools: [Read, Bash(git log, git diff), Edit]',
        'disallowedTools: [Bash(deploy --login admin, hunter2 --token x)]'
      )
    )
    expect(agent?.tools).toEqual(['Read', 'Bash(git log, git diff)', 'Edit'])
    expect(agent?.disallowedTools).toHaveLength(1)
  })

  it('keeps each of many tools written with a comma and a space', () => {
    const tools = Array.from({ length: 80 }, (_, index) => `mcp__x__${index}`)
    const agent = parseAgentFile(file('name: a', 'description: ok', `tools: ${tools.join(', ')}`))
    expect(agent?.tools).toEqual(tools)
  })

  it('drops what is past its limit rather than joining it into one tool', () => {
    const tools = Array.from({ length: 150 }, (_, index) => `T${index}`)
    const agent = parseAgentFile(file('name: a', 'description: ok', `tools: ${tools.join(', ')}`))
    expect(agent?.tools).toEqual(tools.slice(0, 100))
  })

  it('takes only a plain word for a setting’s name', () => {
    const agent = parseAgentFile(
      file('name: a', 'description: ok', '? { KEY: SENTINEL }', ': x', 'futureSetting: 1')
    )
    expect(agent?.fields).toEqual(['name', 'description', 'futureSetting'])
  })

  it('tells an absent list, which inherits every tool, from an empty one', () => {
    const agent = parseAgentFile(file('name: a', 'description: ok', 'disallowedTools: []'))
    expect(agent).toMatchObject({ tools: null, disallowedTools: [] })
  })

  it('reads the model, permission mode and memory as written', () => {
    const agent = parseAgentFile(
      file('name: a', 'description: ok', 'model: opus', 'permissionMode: odd', 'memory: user')
    )
    expect(agent).toMatchObject({ model: 'opus', permissionMode: 'odd', memory: 'user' })
  })

  it('names every other setting without its value', () => {
    const agent = parseAgentFile(
      file(
        'name: a',
        'description: ok',
        'mcpServers:',
        '  - db: { env: { KEY: sk-ant-secret-value } }',
        'futureSetting: sk-ant-secret-value'
      )
    )
    expect(agent?.fields).toEqual(['name', 'description', 'mcpServers', 'futureSetting'])
    expect(JSON.stringify(agent)).not.toContain('secret-value')
  })

  it('hides a credential written inside a tool rule', () => {
    const agent = parseAgentFile(
      file('name: a', 'description: ok', 'tools:', '  - "Bash(curl --token hunter2 x.dev)"')
    )
    expect(agent?.tools).toHaveLength(1)
    expect(JSON.stringify(agent)).not.toContain('hunter2')
  })

  it('bounds how much of a file it keeps', () => {
    const agent = parseAgentFile(
      file(
        'name: a',
        `description: ${'d'.repeat(20_000)}`,
        `tools: ${Array.from({ length: 5_000 }, (_, index) => `T${index}`).join(', ')}`,
        ...Array.from({ length: 500 }, (_, index) => `key${index}: 1`)
      )
    )
    expect(JSON.stringify(agent).length).toBeLessThan(30_000)
  })
})

describe('parsePluginAgentFile', () => {
  it.each([
    ['no settings block', 'Just text'],
    ['no name', file('description: ok')],
    ['a name over 256 characters', file(`name: ${'x'.repeat(257)}`, 'description: ok')]
  ])('loads a plugin file with %s under its file name', (_case, content) => {
    expect(parsePluginAgentFile(content, 'reviewer')).toMatchObject({
      name: 'reviewer',
      status: 'loaded',
      problem: null
    })
  })

  it('loads a plugin agent without a description', () => {
    expect(parsePluginAgentFile(file('name: a'), 'b')).toMatchObject({
      name: 'a',
      description: null,
      status: 'loaded'
    })
  })

  it('says when the settings of a plugin agent are unreadable, though it still loads', () => {
    expect(parsePluginAgentFile(file('name: a', 'description: "abc'), 'reviewer')).toMatchObject({
      name: 'reviewer',
      status: 'loaded',
      problem: 'settings-unreadable'
    })
  })
})

describe('an agent’s instructions', () => {
  it('are what follows the settings, and never the settings', () => {
    const settings = 'name: a\nmcpServers: { db: { env: { KEY: secret } } }'
    expect(agentInstructions(`---\n${settings}\n---\nCheck it.\n\n---\n\nThen stop.\n`)).toBe(
      'Check it.\n\n---\n\nThen stop.\n'
    )
    expect(agentInstructions(`\uFEFF---\r\n${settings}\r\n--- \r\nCheck it.\r\n`)).toBe(
      'Check it.\n'
    )
    expect(agentInstructions(`---\n${settings}\n---`)).toBe('')
  })

  it('are the whole file when it has no settings', () => {
    expect(agentInstructions('Check it.\n')).toBe('Check it.\n')
  })

  it('can’t be told apart from settings that never end', () => {
    expect(agentInstructions('---\nname: a\nKEY: secret\n\nCheck it.')).toBeNull()
  })
})
