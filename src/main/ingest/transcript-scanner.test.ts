import Database from 'better-sqlite3'
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as permissions from '../permissions'
import { applySchema } from '../db/schema'
import { grantPath, resetGrantedPaths, revokePath } from '../permissions'
import { parseSubagentInvocations, parseTranscript, scanTranscripts } from './transcript-scanner'

let tmpDir: string

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'megatron-test-'))
  grantPath(tmpDir)
})

afterEach(() => {
  vi.restoreAllMocks()
  resetGrantedPaths()
  rmSync(tmpDir, { recursive: true, force: true })
})

function linesToJsonl(lines: unknown[]): string {
  return lines.map((line) => JSON.stringify(line)).join('\n')
}

function writeTranscriptFile(dirPath: string, sessionId: string, lines: unknown[]): string {
  mkdirSync(dirPath, { recursive: true })
  const filePath = join(dirPath, `${sessionId}.jsonl`)
  writeFileSync(filePath, linesToJsonl(lines))
  return filePath
}

function writeSubagentTranscriptFile(
  projectDir: string,
  parentSessionId: string,
  agentFileStem: string,
  lines: unknown[]
): string {
  const subagentsDir = join(projectDir, parentSessionId, 'subagents')
  mkdirSync(subagentsDir, { recursive: true })
  const filePath = join(subagentsDir, `${agentFileStem}.jsonl`)
  writeFileSync(filePath, linesToJsonl(lines))
  return filePath
}

function metaLine(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'user',
    sessionId: 'sess-1',
    cwd: '/repo',
    gitBranch: 'main',
    timestamp: '2024-01-01T00:00:00.000Z',
    uuid: 'uuid-meta',
    isSidechain: false,
    message: { content: 'hello' },
    ...overrides
  }
}

function costStateLine(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'cost-state',
    sessionId: 'sess-1',
    totalCostUSD: 2.5,
    startTime: 1704067500000,
    modelUsage: {
      'claude-sonnet-5': {
        inputTokens: 100,
        outputTokens: 200,
        thinkingTokens: 50,
        cacheReadInputTokens: 3000,
        cacheCreationInputTokens: 400,
        webSearchRequests: 0,
        costUSD: 2.5
      }
    },
    hasUnknownModelCost: false,
    ...overrides
  }
}

function skillInvocationLine(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'assistant',
    sessionId: 'sess-1',
    timestamp: '2024-01-01T00:01:00.000Z',
    uuid: 'uuid-invocation',
    isSidechain: false,
    message: {
      content: [
        {
          type: 'tool_use',
          id: 'block-id',
          name: 'Skill',
          input: { skill: 'my-skill', args: 'do it' }
        }
      ]
    },
    ...overrides
  }
}

function assistantUsageLine(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'assistant',
    sessionId: 'sess-1',
    timestamp: '2024-01-01T00:02:00.000Z',
    uuid: 'uuid-turn-1',
    requestId: 'request-1',
    isSidechain: false,
    message: {
      id: 'message-1',
      model: 'claude-sonnet-5-20260901',
      usage: { input_tokens: 10, output_tokens: 20 },
      content: [{ type: 'text', text: 'done' }]
    },
    ...overrides
  }
}

describe('parseTranscript', () => {
  it('extracts one logical usage turn from repeated physical assistant records', () => {
    const filePath = writeTranscriptFile(tmpDir, 'sess-1', [
      metaLine(),
      assistantUsageLine(),
      assistantUsageLine({
        uuid: 'uuid-turn-2',
        message: {
          id: 'message-1',
          model: 'claude-sonnet-5-20260901',
          usage: { input_tokens: 10, output_tokens: 20 },
          content: [{ type: 'tool_use', name: 'Read', input: {} }]
        }
      })
    ])

    expect(parseTranscript(filePath).turns).toEqual([
      expect.objectContaining({
        logical_turn_key: 'message:message-1',
        source_uuid: 'uuid-turn-1',
        session_id: 'sess-1',
        model: 'claude-sonnet-5',
        output_tokens: 20,
        agent_id: null
      })
    ])
  })

  it('uses a later cwd-bearing line when line 0 is a header with no cwd', () => {
    const filePath = writeTranscriptFile(tmpDir, 'sess-1', [{ type: 'mode' }, metaLine()])

    const result = parseTranscript(filePath)

    expect(result.session).toEqual({
      session_id: 'sess-1',
      cwd: '/repo',
      git_branch: 'main',
      started_at: '2024-01-01T00:00:00.000Z',
      message_count: 1,
      continued_in_session_id: null,
      title: null
    })
  })

  it('extracts continuation lineage into session metadata without requiring cost-state', () => {
    const filePath = writeTranscriptFile(tmpDir, 'sess-1', [
      metaLine(),
      {
        type: 'continued-in',
        sessionId: 'sess-1',
        continuedInSessionId: 'sess-2'
      }
    ])

    expect(parseTranscript(filePath).session).toEqual(
      expect.objectContaining({ continued_in_session_id: 'sess-2' })
    )
  })

  it('sets git_branch to NULL when gitBranch is missing', () => {
    const line = metaLine()
    delete line.gitBranch
    const filePath = writeTranscriptFile(tmpDir, 'sess-1', [line])

    expect(parseTranscript(filePath).session?.git_branch).toBeNull()
  })

  it('sets git_branch to NULL when gitBranch is empty', () => {
    const filePath = writeTranscriptFile(tmpDir, 'sess-1', [metaLine({ gitBranch: '' })])

    expect(parseTranscript(filePath).session?.git_branch).toBeNull()
  })

  it('counts only user/assistant lines toward message_count', () => {
    const filePath = writeTranscriptFile(tmpDir, 'sess-1', [
      metaLine({ type: 'user' }),
      { type: 'summary', sessionId: 'sess-1' },
      { type: 'assistant', sessionId: 'sess-1', isSidechain: false, message: { content: 'ok' } },
      { type: 'mode', sessionId: 'sess-1' }
    ])

    expect(parseTranscript(filePath).session?.message_count).toBe(2)
  })

  it('maps a Skill tool_use block to one invocation with source_uuid from the line, not the block', () => {
    const filePath = writeTranscriptFile(tmpDir, 'sess-1', [metaLine(), skillInvocationLine()])

    const result = parseTranscript(filePath)

    expect(result.invocations).toEqual([
      {
        source_uuid: 'uuid-invocation',
        session_id: 'sess-1',
        skill_name: 'my-skill',
        args_text: 'do it',
        invoked_at: '2024-01-01T00:01:00.000Z',
        trigger_type: 'autonomous',
        agent_id: null,
        preceding_user_text: 'hello',
        skill_path: null
      }
    ])
  })

  describe('recorded skill folder (#82)', () => {
    const backendSkill = 'C:\\NovaChatAI\\fanvue-backend\\.claude\\skills\\test-driven-development'

    function skillCall(toolUseId: string, skill: string): Record<string, unknown> {
      return skillInvocationLine({
        message: { content: [{ type: 'tool_use', id: toolUseId, name: 'Skill', input: { skill } }] }
      })
    }

    function baseDirectoryLine(toolUseId: string, directory: string): Record<string, unknown> {
      return {
        type: 'user',
        sessionId: 'sess-1',
        uuid: `base-${toolUseId}`,
        isSidechain: false,
        isMeta: true,
        sourceToolUseID: toolUseId,
        timestamp: '2024-01-01T00:01:01.000Z',
        message: {
          content: [
            { type: 'text', text: `Base directory for this skill: ${directory}\n\n# TDD\nBody` }
          ]
        }
      }
    }

    it('records the folder a Skill call ran from, matched by its tool_use id', () => {
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [
        metaLine({ cwd: 'C:\\NovaChatAI' }),
        skillCall('toolu_1', 'fanvue-backend:test-driven-development'),
        baseDirectoryLine('toolu_other', 'C:\\elsewhere\\.claude\\skills\\other'),
        baseDirectoryLine('toolu_1', backendSkill)
      ])

      expect(parseTranscript(filePath).invocations).toMatchObject([
        { skill_name: 'fanvue-backend:test-driven-development', skill_path: backendSkill }
      ])
    })

    it('leaves the folder unknown when no base-directory record names the call', () => {
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [
        metaLine(),
        skillCall('toolu_1', 'my-skill')
      ])

      expect(parseTranscript(filePath).invocations).toMatchObject([
        { skill_name: 'my-skill', skill_path: null }
      ])
    })

    it('stores the recorded folder on the indexed invocation', () => {
      const projectsDir = join(tmpDir, 'projects')
      writeTranscriptFile(join(projectsDir, 'project-a'), 'sess-1', [
        metaLine(),
        skillCall('toolu_1', 'fanvue-backend:test-driven-development'),
        baseDirectoryLine('toolu_1', backendSkill)
      ])
      const db = new Database(':memory:')
      applySchema(db)

      scanTranscripts(db, projectsDir)

      expect(db.prepare('SELECT skill_name, skill_path FROM skill_invocations').all()).toEqual([
        { skill_name: 'fanvue-backend:test-driven-development', skill_path: backendSkill }
      ])
    })
  })

  // attributionSkill names the skill whose instructions are active, by its bare name, on every
  // assistant record while it runs. It is an invocation only when no real call of that skill
  // exists (#83).
  describe('attributionSkill beside real calls (#83)', () => {
    function namespacedCall(skill: string, uuid = 'uuid-call'): Record<string, unknown> {
      return skillInvocationLine({
        uuid,
        message: {
          content: [{ type: 'tool_use', id: `toolu-${uuid}`, name: 'Skill', input: { skill } }]
        }
      })
    }

    function attributed(skill: string, uuid: string, timestamp: string): Record<string, unknown> {
      return assistantUsageLine({
        uuid,
        timestamp,
        requestId: `request-${uuid}`,
        attributionSkill: skill,
        message: {
          id: `message-${uuid}`,
          model: 'claude-sonnet-5-20260901',
          usage: { input_tokens: 10, output_tokens: 20 },
          content: [{ type: 'text', text: 'working' }]
        }
      })
    }

    it('does not count an attribution that repeats a namespaced call by its bare name', () => {
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [
        metaLine(),
        namespacedCall('anthropic-skills:chrome-browser'),
        attributed('chrome-browser', 'a1', '2024-01-01T00:01:05.000Z')
      ])

      expect(parseTranscript(filePath).invocations.map((row) => row.skill_name)).toEqual([
        'anthropic-skills:chrome-browser'
      ])
    })

    it('does not count an attribution carried into a later user turn', () => {
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [
        metaLine(),
        namespacedCall('grill-me'),
        metaLine({
          uuid: 'uuid-next',
          timestamp: '2024-01-01T00:05:00.000Z',
          message: { content: 'next' }
        }),
        attributed('grill-me', 'a1', '2024-01-01T00:05:05.000Z')
      ])

      expect(parseTranscript(filePath).invocations).toHaveLength(1)
    })

    it('files a turn’s bare attribution under the name the skill was called by', () => {
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [
        metaLine(),
        namespacedCall('anthropic-skills:chrome-browser'),
        attributed('chrome-browser', 'a1', '2024-01-01T00:01:05.000Z')
      ])

      expect(parseTranscript(filePath).turns.map((turn) => turn.active_skill)).toEqual([
        'anthropic-skills:chrome-browser'
      ])
    })

    it('does not count a subagent attribution inherited from its parent’s call', () => {
      const projectDir = join(tmpDir, 'projects', 'project-a')
      writeTranscriptFile(projectDir, 'sess-1', [metaLine(), namespacedCall('code-review')])
      writeSubagentTranscriptFile(projectDir, 'sess-1', 'agent-a1', [
        { ...attributed('code-review', 'sub-1', '2024-01-01T00:02:00.000Z'), isSidechain: true }
      ])
      const db = new Database(':memory:')
      applySchema(db)

      scanTranscripts(db, join(tmpDir, 'projects'))

      expect(db.prepare('SELECT skill_name, agent_id FROM skill_invocations').all()).toEqual([
        { skill_name: 'code-review', agent_id: null }
      ])
    })

    it('files a subagent turn under the name its parent called the skill by', () => {
      const projectDir = join(tmpDir, 'projects', 'project-a')
      writeTranscriptFile(projectDir, 'sess-1', [
        metaLine(),
        namespacedCall('anthropic-skills:chrome-browser')
      ])
      writeSubagentTranscriptFile(projectDir, 'sess-1', 'agent-a1', [
        { ...attributed('chrome-browser', 'sub-1', '2024-01-01T00:02:00.000Z'), isSidechain: true }
      ])
      const db = new Database(':memory:')
      applySchema(db)

      scanTranscripts(db, join(tmpDir, 'projects'))

      expect(db.prepare('SELECT active_skill FROM turn_usage').all()).toEqual([
        { active_skill: 'anthropic-skills:chrome-browser' }
      ])
    })
  })

  it('captures each automatic attributionSkill once per triggering user turn', () => {
    const automaticHumanizer = {
      type: 'assistant',
      sessionId: 'sess-1',
      timestamp: '2024-01-01T00:01:00.000Z',
      uuid: 'uuid-humanizer-first',
      isSidechain: false,
      attributionSkill: 'humanizer',
      message: { content: [{ type: 'text', text: 'I will revise this text.' }] }
    }
    const repeatedHumanizer = {
      ...automaticHumanizer,
      timestamp: '2024-01-01T00:01:01.000Z',
      uuid: 'uuid-humanizer-repeat'
    }
    const automaticAgentReach = {
      ...automaticHumanizer,
      timestamp: '2024-01-01T00:01:02.000Z',
      uuid: 'uuid-agent-reach',
      attributionSkill: 'agent-reach'
    }
    const filePath = writeTranscriptFile(tmpDir, 'sess-1', [
      metaLine({
        message: { content: 'Make this text sound more natural and research the claim.' }
      }),
      automaticHumanizer,
      repeatedHumanizer,
      automaticAgentReach
    ])

    expect(parseTranscript(filePath).invocations).toEqual([
      {
        source_uuid: 'uuid-humanizer-first',
        session_id: 'sess-1',
        skill_name: 'humanizer',
        args_text: null,
        invoked_at: '2024-01-01T00:01:00.000Z',
        trigger_type: 'autonomous',
        agent_id: null,
        preceding_user_text: 'Make this text sound more natural and research the claim.',
        skill_path: null
      },
      {
        source_uuid: 'uuid-agent-reach',
        session_id: 'sess-1',
        skill_name: 'agent-reach',
        args_text: null,
        invoked_at: '2024-01-01T00:01:02.000Z',
        trigger_type: 'autonomous',
        agent_id: null,
        preceding_user_text: 'Make this text sound more natural and research the claim.',
        skill_path: null
      }
    ])
  })

  it('normalizes whitespace around an automatic attributionSkill name', () => {
    const filePath = writeTranscriptFile(tmpDir, 'sess-1', [
      metaLine({ message: { content: 'Improve this draft.' } }),
      {
        type: 'assistant',
        sessionId: 'sess-1',
        timestamp: '2024-01-01T00:01:00.000Z',
        uuid: 'uuid-attribution',
        isSidechain: false,
        attributionSkill: '  humanizer  ',
        message: { content: [{ type: 'text', text: 'Rewriting now.' }] }
      }
    ])

    expect(parseTranscript(filePath).invocations).toEqual([
      expect.objectContaining({ skill_name: 'humanizer', trigger_type: 'autonomous' })
    ])
  })

  it('does not duplicate a slash command when later assistant records attribute the same skill', () => {
    const command = metaLine({
      uuid: 'uuid-command',
      timestamp: '2024-01-01T00:01:00.000Z',
      message: {
        content: '<command-name>/humanizer</command-name><command-args>draft</command-args>'
      }
    })
    const marker = {
      type: 'user',
      sessionId: 'sess-1',
      timestamp: '2024-01-01T00:01:00.000Z',
      uuid: 'uuid-marker',
      parentUuid: 'uuid-command',
      isSidechain: false,
      message: { content: [{ type: 'text', text: 'Base directory for this skill: C:\\skills' }] }
    }
    const automaticRecord = {
      type: 'assistant',
      sessionId: 'sess-1',
      timestamp: '2024-01-01T00:01:01.000Z',
      uuid: 'uuid-attribution',
      isSidechain: false,
      attributionSkill: 'humanizer',
      message: { content: [{ type: 'text', text: 'Rewriting now.' }] }
    }
    const filePath = writeTranscriptFile(tmpDir, 'sess-1', [command, marker, automaticRecord])

    expect(parseTranscript(filePath).invocations).toEqual([
      expect.objectContaining({
        source_uuid: 'uuid-command',
        skill_name: 'humanizer',
        args_text: 'draft',
        trigger_type: 'user_invoked'
      })
    ])
  })

  it('ignores non-Skill tool_use blocks and plain text blocks', () => {
    const line = skillInvocationLine({
      message: {
        content: [
          { type: 'text', text: 'hello' },
          { type: 'tool_use', id: 'block-id', name: 'Bash', input: { command: 'ls' } }
        ]
      }
    })
    const filePath = writeTranscriptFile(tmpDir, 'sess-1', [metaLine(), line])

    expect(parseTranscript(filePath).invocations).toEqual([])
  })

  it('excludes an invocation from an isSidechain: true line', () => {
    const line = skillInvocationLine({ isSidechain: true })
    const filePath = writeTranscriptFile(tmpDir, 'sess-1', [metaLine(), line])

    expect(parseTranscript(filePath).invocations).toEqual([])
  })

  it('skips a malformed JSON line mid-file without throwing, ingesting surrounding valid lines', () => {
    const filePath = join(tmpDir, 'sess-1.jsonl')
    mkdirSync(tmpDir, { recursive: true })
    writeFileSync(
      filePath,
      [
        JSON.stringify(metaLine()),
        'not valid json {{{',
        JSON.stringify(skillInvocationLine())
      ].join('\n')
    )

    expect(() => parseTranscript(filePath)).not.toThrow()
    const result = parseTranscript(filePath)
    expect(result.session?.session_id).toBe('sess-1')
    expect(result.invocations).toHaveLength(1)
  })

  it('skips lines with missing message, non-array content, or tool_use with no input, without throwing', () => {
    const noMessage = { ...skillInvocationLine(), message: undefined }
    delete noMessage.message
    const stringContent = skillInvocationLine({ message: { content: 'just text' } })
    const noInput = skillInvocationLine({
      message: { content: [{ type: 'tool_use', id: 'block-id', name: 'Skill' }] }
    })
    const filePath = writeTranscriptFile(tmpDir, 'sess-1', [
      metaLine(),
      noMessage,
      stringContent,
      noInput
    ])

    expect(() => parseTranscript(filePath)).not.toThrow()
    expect(parseTranscript(filePath).invocations).toEqual([])
  })

  it('keys the session and its rows on the transcript filename, not a copied record sessionId', () => {
    const filePath = writeTranscriptFile(tmpDir, 'sess-1', [
      metaLine({ sessionId: 'copied-parent' }),
      skillInvocationLine({ sessionId: 'copied-parent' }),
      assistantUsageLine({ sessionId: 'copied-parent' })
    ])

    const parsed = parseTranscript(filePath)
    expect(parsed.session?.session_id).toBe('sess-1')
    expect(parsed.invocations.map((row) => row.session_id)).toEqual(['sess-1'])
    expect(parsed.turns.map((row) => row.session_id)).toEqual(['sess-1'])
  })

  it('titles the session with its last custom title, else its last AI title', () => {
    const custom = writeTranscriptFile(join(tmpDir, 'custom'), 'sess-1', [
      { type: 'custom-title', customTitle: 'First name', sessionId: 'sess-1' },
      metaLine(),
      { type: 'custom-title', customTitle: '  Renamed  ', sessionId: 'sess-1' },
      { type: 'ai-title', aiTitle: 'Later AI guess', sessionId: 'sess-1' }
    ])
    const ai = writeTranscriptFile(join(tmpDir, 'ai'), 'sess-1', [
      metaLine(),
      { type: 'ai-title', aiTitle: 'Early guess', sessionId: 'sess-1' },
      { type: 'ai-title', aiTitle: 'Refined guess', sessionId: 'sess-1' },
      { type: 'custom-title', customTitle: '   ', sessionId: 'sess-1' }
    ])
    const untitled = writeTranscriptFile(join(tmpDir, 'none'), 'sess-1', [metaLine()])

    expect(parseTranscript(custom).session?.title).toBe('Renamed')
    expect(parseTranscript(ai).session?.title).toBe('Refined guess')
    expect(parseTranscript(untitled).session?.title).toBeNull()
  })

  it('produces no session when no line carries a cwd field', () => {
    const line = metaLine()
    delete line.cwd
    const filePath = writeTranscriptFile(tmpDir, 'sess-1', [line])

    expect(parseTranscript(filePath).session).toBeNull()
  })

  describe('trigger_type classification', () => {
    function skillLine(
      skillName: string,
      overrides: Record<string, unknown> = {}
    ): Record<string, unknown> {
      return skillInvocationLine({
        message: {
          content: [
            { type: 'tool_use', id: 'block-id', name: 'Skill', input: { skill: skillName } }
          ]
        },
        ...overrides
      })
    }

    it('classifies a harness slash-command tag as user_invoked', () => {
      const trigger = metaLine({
        message: { content: '<command-name>/my-skill</command-name><command-args></command-args>' }
      })
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [trigger, skillLine('my-skill')])

      expect(parseTranscript(filePath).invocations[0].trigger_type).toBe('user_invoked')
    })

    it('classifies a bare slash-mention in free text as user_invoked', () => {
      const trigger = metaLine({ message: { content: 'please run /my-skill for me' } })
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [trigger, skillLine('my-skill')])

      expect(parseTranscript(filePath).invocations[0].trigger_type).toBe('user_invoked')
    })

    it('classifies as autonomous when neither pattern matches', () => {
      const trigger = metaLine({ message: { content: 'do something unrelated' } })
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [trigger, skillLine('my-skill')])

      expect(parseTranscript(filePath).invocations[0].trigger_type).toBe('autonomous')
    })

    it('does not let /grill-mean false-match /grill-me (word-boundary check)', () => {
      const trigger = metaLine({ message: { content: 'please run /grill-mean now' } })
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [trigger, skillLine('grill-me')])

      expect(parseTranscript(filePath).invocations[0].trigger_type).toBe('autonomous')
    })

    it('attributes correctly across several intervening assistant/tool-result turns', () => {
      const trigger = metaLine({ message: { content: '/my-skill please' } })
      const assistantTurn = {
        type: 'assistant',
        sessionId: 'sess-1',
        isSidechain: false,
        message: { content: [{ type: 'text', text: 'working on it' }] }
      }
      const toolResultUserTurn = {
        type: 'user',
        sessionId: 'sess-1',
        isSidechain: false,
        message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: 'result' }] }
      }
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [
        trigger,
        assistantTurn,
        toolResultUserTurn,
        skillLine('my-skill')
      ])

      expect(parseTranscript(filePath).invocations[0].trigger_type).toBe('user_invoked')
    })

    it('skips a tool-result-carrying array-content user line rather than treating it as the trigger', () => {
      const trigger = metaLine({ message: { content: 'no mention of any skill here' } })
      const toolResultUserTurn = {
        type: 'user',
        sessionId: 'sess-1',
        isSidechain: false,
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'x',
              content: '/my-skill mentioned inside a tool result'
            }
          ]
        }
      }
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [
        trigger,
        toolResultUserTurn,
        skillLine('my-skill')
      ])

      expect(parseTranscript(filePath).invocations[0].trigger_type).toBe('autonomous')
    })

    it('classifies a transcript with no string-content user message at all as autonomous', () => {
      const trigger = metaLine({
        message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: 'not string' }] }
      })
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [trigger, skillLine('my-skill')])

      expect(parseTranscript(filePath).invocations[0].trigger_type).toBe('autonomous')
    })

    it('classifies multiple invocations cascading from one trigger message the same way', () => {
      // Accepted heuristic limitation, not a bug: "most recent user text before this
      // invocation" attributes every call in a cascade to the same original message, even
      // several turns later — see docs/transcript-ingest.md, Invocation trigger classification.
      const trigger = metaLine({ message: { content: '/my-skill please, twice' } })
      const assistantTurn = {
        type: 'assistant',
        sessionId: 'sess-1',
        isSidechain: false,
        message: { content: [{ type: 'text', text: 'doing it again' }] }
      }
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [
        trigger,
        skillLine('my-skill', { uuid: 'uuid-inv-1' }),
        assistantTurn,
        skillLine('my-skill', { uuid: 'uuid-inv-2' })
      ])

      const invocations = parseTranscript(filePath).invocations
      expect(invocations).toHaveLength(2)
      expect(invocations[0].trigger_type).toBe('user_invoked')
      expect(invocations[1].trigger_type).toBe('user_invoked')
    })

    it('classifies two different skills independently, without one mention bleeding into the other', () => {
      const triggerA = metaLine({ message: { content: '/skill-a mention' } })
      const triggerB = {
        type: 'user',
        sessionId: 'sess-1',
        isSidechain: false,
        message: { content: '/skill-b now please' }
      }
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [
        triggerA,
        skillLine('skill-a', { uuid: 'uuid-a' }),
        triggerB,
        skillLine('skill-b', { uuid: 'uuid-b' })
      ])

      const invocations = parseTranscript(filePath).invocations
      expect(invocations.find((inv) => inv.skill_name === 'skill-a')?.trigger_type).toBe(
        'user_invoked'
      )
      expect(invocations.find((inv) => inv.skill_name === 'skill-b')?.trigger_type).toBe(
        'user_invoked'
      )
    })

    it('does not classify skill-a as mentioned when only skill-b is named in the trigger text', () => {
      const trigger = metaLine({
        message: { content: '/skill-b mentioned here, but skill-a runs autonomously' }
      })
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [trigger, skillLine('skill-a')])

      expect(parseTranscript(filePath).invocations[0].trigger_type).toBe('autonomous')
    })
  })

  describe('harness slash-command invocations', () => {
    function commandLine(
      skillName: string,
      overrides: Record<string, unknown> = {}
    ): Record<string, unknown> {
      return {
        type: 'user',
        sessionId: 'sess-1',
        isSidechain: false,
        uuid: 'uuid-command',
        timestamp: '2024-01-01T00:01:00.000Z',
        message: {
          content: `<command-message>${skillName}</command-message>\n<command-name>/${skillName}</command-name>`
        },
        ...overrides
      }
    }

    function markerLine(
      parentUuid: string,
      overrides: Record<string, unknown> = {}
    ): Record<string, unknown> {
      return {
        type: 'user',
        sessionId: 'sess-1',
        isSidechain: false,
        isMeta: true,
        parentUuid,
        message: {
          content: [
            { type: 'text', text: 'Base directory for this skill: /Users/x/.claude/skills/foo' }
          ]
        },
        ...overrides
      }
    }

    it('records an invocation for a slash command followed by its skill base-directory marker', () => {
      const command = commandLine('domain-modeling')
      const marker = markerLine('uuid-command')
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [metaLine(), command, marker])

      const result = parseTranscript(filePath)

      expect(result.invocations).toEqual([
        {
          source_uuid: 'uuid-command',
          session_id: 'sess-1',
          skill_name: 'domain-modeling',
          args_text: null,
          invoked_at: '2024-01-01T00:01:00.000Z',
          trigger_type: 'user_invoked',
          agent_id: null,
          preceding_user_text: '/domain-modeling',
          skill_path: '/Users/x/.claude/skills/foo'
        }
      ])
    })

    it('captures non-empty command-args as args_text', () => {
      const command = commandLine('domain-modeling', {
        message: {
          content:
            '<command-message>domain-modeling</command-message>\n<command-name>/domain-modeling</command-name>\n<command-args>focus on billing</command-args>'
        }
      })
      const marker = markerLine('uuid-command')
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [metaLine(), command, marker])

      expect(parseTranscript(filePath).invocations[0].args_text).toBe('focus on billing')
    })

    it('normalizes an empty command-args tag to a NULL args_text', () => {
      const command = commandLine('domain-modeling', {
        message: {
          content:
            '<command-message>domain-modeling</command-message>\n<command-name>/domain-modeling</command-name>\n<command-args></command-args>'
        }
      })
      const marker = markerLine('uuid-command')
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [metaLine(), command, marker])

      expect(parseTranscript(filePath).invocations[0].args_text).toBeNull()
    })

    it('does not record an invocation for a slash command with no base-directory marker child', () => {
      const command = commandLine('clear')
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [metaLine(), command])

      expect(parseTranscript(filePath).invocations).toEqual([])
    })

    it('does not attribute a real skill marker to an unrelated earlier built-in command', () => {
      const clearCommand = commandLine('clear', { uuid: 'uuid-clear' })
      const systemRecord = {
        type: 'system',
        sessionId: 'sess-1',
        isSidechain: false,
        uuid: 'uuid-system',
        parentUuid: 'uuid-clear'
      }
      const realCommand = commandLine('improve-codebase-architecture', {
        uuid: 'uuid-real',
        parentUuid: 'uuid-system'
      })
      const marker = markerLine('uuid-real')
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [
        metaLine(),
        clearCommand,
        systemRecord,
        realCommand,
        marker
      ])

      const invocations = parseTranscript(filePath).invocations
      expect(invocations).toHaveLength(1)
      expect(invocations[0].skill_name).toBe('improve-codebase-architecture')
    })

    it('preserves the plugin:skill colon in a plugin-scoped slash command name', () => {
      const command = commandLine('ponytail:ponytail-review')
      const marker = markerLine('uuid-command')
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [metaLine(), command, marker])

      expect(parseTranscript(filePath).invocations[0].skill_name).toBe('ponytail:ponytail-review')
    })

    it('excludes a slash-command invocation from an isSidechain: true line', () => {
      const command = commandLine('domain-modeling', { isSidechain: true })
      const marker = markerLine('uuid-command', { isSidechain: true })
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [metaLine(), command, marker])

      expect(parseTranscript(filePath).invocations).toEqual([])
    })

    it('does not create a duplicate invocation when a command-name trigger is followed by a Skill tool_use instead of its own marker', () => {
      const trigger = metaLine({
        message: { content: '<command-name>/my-skill</command-name><command-args></command-args>' }
      })
      const skillToolUse = skillInvocationLine({
        message: {
          content: [
            { type: 'tool_use', id: 'block-id', name: 'Skill', input: { skill: 'my-skill' } }
          ]
        }
      })
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [trigger, skillToolUse])

      expect(parseTranscript(filePath).invocations).toHaveLength(1)
    })
  })

  it('sets agent_id to null on an ordinary main-session invocation', () => {
    const filePath = writeTranscriptFile(tmpDir, 'sess-1', [metaLine(), skillInvocationLine()])

    expect(parseTranscript(filePath).invocations[0].agent_id).toBeNull()
  })

  describe('cost-state extraction', () => {
    it('returns a non-null cost when the transcript carries a cost-state line', () => {
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [metaLine(), costStateLine()])

      expect(parseTranscript(filePath).cost?.totalCostUsd).toBe(2.5)
    })

    it('returns a null cost when the transcript has no cost-state line', () => {
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [metaLine(), skillInvocationLine()])

      expect(parseTranscript(filePath).cost).toBeNull()
    })

    it('returns a null cost for a path outside the allowed roots', () => {
      expect(parseTranscript('/etc/passwd').cost).toBeNull()
    })
  })

  describe('preceding_user_text capture', () => {
    it('captures the nearest preceding user message on the tool_use path', () => {
      const trigger = metaLine({ message: { content: 'please look into the flaky test' } })
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [trigger, skillInvocationLine()])

      expect(parseTranscript(filePath).invocations[0].preceding_user_text).toBe(
        'please look into the flaky test'
      )
    })

    it('captures the slash command on the slash-command path', () => {
      const priorTurn = metaLine({ message: { content: 'earlier unrelated message' } })
      const command = {
        type: 'user',
        sessionId: 'sess-1',
        isSidechain: false,
        uuid: 'uuid-command',
        timestamp: '2024-01-01T00:01:00.000Z',
        message: {
          content:
            '<command-message>domain-modeling</command-message>\n<command-name>/domain-modeling</command-name>'
        }
      }
      const marker = {
        type: 'user',
        sessionId: 'sess-1',
        isSidechain: false,
        isMeta: true,
        parentUuid: 'uuid-command',
        message: {
          content: [
            { type: 'text', text: 'Base directory for this skill: /Users/x/.claude/skills/foo' }
          ]
        }
      }
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [priorTurn, command, marker])

      expect(parseTranscript(filePath).invocations[0].preceding_user_text).toBe('/domain-modeling')
    })

    it('captures the slash command with arguments on the slash-command path', () => {
      const command = {
        type: 'user',
        sessionId: 'sess-1',
        isSidechain: false,
        uuid: 'uuid-command-args',
        timestamp: '2024-01-01T00:01:00.000Z',
        message: {
          content:
            '<command-message>domain-modeling user auth</command-message>\n<command-name>/domain-modeling</command-name>\n<command-args>user auth</command-args>'
        }
      }
      const marker = {
        type: 'user',
        sessionId: 'sess-1',
        isSidechain: false,
        isMeta: true,
        parentUuid: 'uuid-command-args',
        message: {
          content: [
            { type: 'text', text: 'Base directory for this skill: /Users/x/.claude/skills/foo' }
          ]
        }
      }
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [command, marker])

      expect(parseTranscript(filePath).invocations[0].preceding_user_text).toBe(
        '/domain-modeling user auth'
      )
    })

    it('is null when there is no preceding user message at all', () => {
      const trigger = metaLine({
        message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: 'not string' }] }
      })
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [trigger, skillInvocationLine()])

      expect(parseTranscript(filePath).invocations[0].preceding_user_text).toBeNull()
    })

    it('extracts the text block from an array-content user message carrying a real image', () => {
      const trigger = metaLine({
        message: {
          content: [
            { type: 'text', text: 'for skills icon can we use : [Image #1]' },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'xyz' } }
          ]
        }
      })
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [trigger, skillInvocationLine()])

      expect(parseTranscript(filePath).invocations[0].preceding_user_text).toBe(
        'for skills icon can we use : [Image #1]'
      )
    })

    it('treats array content with only an image block, no text, as no preceding text', () => {
      const trigger = metaLine({
        message: {
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'xyz' } }
          ]
        }
      })
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [trigger, skillInvocationLine()])

      expect(parseTranscript(filePath).invocations[0].preceding_user_text).toBeNull()
    })

    it('truncates to 2000 chars rather than storing the full message', () => {
      const longMessage = 'x'.repeat(2500)
      const trigger = metaLine({ message: { content: longMessage } })
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [trigger, skillInvocationLine()])

      const captured = parseTranscript(filePath).invocations[0].preceding_user_text
      expect(captured).toHaveLength(2000)
      expect(captured).toBe(longMessage.slice(0, 2000))
    })
  })
})

describe('parseSubagentInvocations', () => {
  it('extracts a Skill tool_use from an isSidechain:true record, tagged subagent with agent_id from the filename', () => {
    const filePath = writeSubagentTranscriptFile(tmpDir, 'sess-1', 'agent-abc123', [
      skillInvocationLine({ sessionId: 'sess-1', isSidechain: true })
    ])

    const invocations = parseSubagentInvocations(filePath)

    expect(invocations).toEqual([
      expect.objectContaining({
        session_id: 'sess-1',
        skill_name: 'my-skill',
        trigger_type: 'subagent',
        agent_id: 'agent-abc123'
      })
    ])
  })

  it('tags a slash-command invocation inside a subagent file as subagent, not user_invoked', () => {
    const command = {
      type: 'user',
      sessionId: 'sess-1',
      isSidechain: true,
      uuid: 'uuid-command',
      timestamp: '2024-01-01T00:01:00.000Z',
      message: {
        content:
          '<command-message>domain-modeling</command-message>\n<command-name>/domain-modeling</command-name>'
      }
    }
    const marker = {
      type: 'user',
      sessionId: 'sess-1',
      isSidechain: true,
      isMeta: true,
      parentUuid: 'uuid-command',
      message: {
        content: [
          { type: 'text', text: 'Base directory for this skill: /Users/x/.claude/skills/foo' }
        ]
      }
    }
    const filePath = writeSubagentTranscriptFile(tmpDir, 'sess-1', 'agent-abc123', [
      command,
      marker
    ])

    const invocations = parseSubagentInvocations(filePath)

    expect(invocations).toEqual([
      expect.objectContaining({
        skill_name: 'domain-modeling',
        trigger_type: 'subagent',
        agent_id: 'agent-abc123'
      })
    ])
  })
})

describe('scanTranscripts', () => {
  let db: Database.Database
  let projectsDir: string

  interface SessionRow {
    session_id: string
    cwd: string
    git_branch: string | null
    started_at: string
    message_count: number
    continued_in_session_id: string | null
    source_mtime_ms: number
  }

  function getSession(sessionId: string): SessionRow | undefined {
    return db.prepare('SELECT * FROM sessions_meta WHERE session_id = ?').get(sessionId) as
      SessionRow | undefined
  }

  function allSessions(): SessionRow[] {
    return db.prepare('SELECT * FROM sessions_meta').all() as SessionRow[]
  }

  function allInvocations(): unknown[] {
    return db.prepare('SELECT * FROM skill_invocations').all()
  }

  function costRow(sessionId: string): Record<string, unknown> | undefined {
    return db.prepare('SELECT * FROM session_cost WHERE session_id = ?').get(sessionId) as
      Record<string, unknown> | undefined
  }

  function modelCostRows(sessionId: string): Record<string, unknown>[] {
    return db
      .prepare('SELECT * FROM session_model_cost WHERE session_id = ? ORDER BY model')
      .all(sessionId) as Record<string, unknown>[]
  }

  function turnRows(sessionId: string): Record<string, unknown>[] {
    return db
      .prepare('SELECT * FROM turn_usage WHERE session_id = ? ORDER BY turn_index, agent_id')
      .all(sessionId) as Record<string, unknown>[]
  }

  function count(table: string): number {
    return (db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c
  }

  beforeEach(() => {
    db = new Database(':memory:')
    applySchema(db)
    projectsDir = join(tmpDir, 'projects')
    mkdirSync(projectsDir, { recursive: true })
  })

  it('scans a transcript nested one level under a project directory', () => {
    writeTranscriptFile(join(projectsDir, 'project-a'), 'sess-1', [
      metaLine(),
      skillInvocationLine()
    ])

    scanTranscripts(db, projectsDir)

    expect(getSession('sess-1')).toBeTruthy()
    expect(allInvocations()).toHaveLength(1)
  })

  it.each(['project', 'main', 'subagent'])(
    'preserves the index after a failed %s stat',
    (source) => {
      const project = join(projectsDir, 'project-a')
      const main = writeTranscriptFile(project, 'sess-1', [
        metaLine(),
        skillInvocationLine(),
        assistantUsageLine(),
        costStateLine()
      ])
      const subagent = writeSubagentTranscriptFile(project, 'sess-1', 'child', [
        assistantUsageLine({
          uuid: 'child',
          isSidechain: true,
          message: { id: 'child-message', model: 'claude-sonnet-5', usage: { output_tokens: 10 } }
        })
      ])
      scanTranscripts(db, projectsDir)
      const before = allSessions()
      const failing = source === 'project' ? project : source === 'main' ? main : subagent
      const stat = permissions.allowedStatSync
      vi.spyOn(permissions, 'allowedStatSync').mockImplementation((path) =>
        path === failing ? null : stat(path)
      )
      expect(scanTranscripts(db, projectsDir)).toMatchObject({ status: 'partial' })
      expect(allSessions()).toEqual(before)
      expect(db.prepare('SELECT COUNT(*) AS count FROM skill_invocations').get()).toEqual({
        count: 1
      })
      expect(turnRows('sess-1')).toHaveLength(2)
    }
  )

  it('preserves a valid snapshot when a changed transcript has corrupt cost metadata', () => {
    const file = writeTranscriptFile(join(projectsDir, 'project-a'), 'sess-1', [
      metaLine(),
      costStateLine()
    ])
    scanTranscripts(db, projectsDir)
    writeFileSync(file, linesToJsonl([metaLine(), costStateLine({ totalCostUSD: -1 })]))
    expect(() => scanTranscripts(db, projectsDir)).not.toThrow()
    expect(db.prepare('SELECT total_cost_usd FROM session_cost').get()).toEqual({
      total_cost_usd: 2.5
    })
  })

  it.each(['rewritten', 'deleted'])(
    'recovers invocations from an unchanged replay after its owner is %s',
    (change) => {
      const project = join(projectsDir, 'project-a')
      const owner = writeTranscriptFile(project, 'a-owner', [
        metaLine({ sessionId: 'a-owner' }),
        skillInvocationLine({ sessionId: 'a-owner' })
      ])
      writeTranscriptFile(project, 'b-replay', [
        metaLine({ sessionId: 'b-replay' }),
        skillInvocationLine({ sessionId: 'b-replay' })
      ])
      scanTranscripts(db, projectsDir)
      if (change === 'deleted') rmSync(owner)
      else writeFileSync(owner, linesToJsonl([metaLine({ sessionId: 'a-owner' })]))
      scanTranscripts(db, projectsDir)
      expect(
        db.prepare('SELECT session_id, skill_name, args_text FROM skill_invocations').all()
      ).toEqual([{ session_id: 'b-replay', skill_name: 'my-skill', args_text: 'do it' }])
    }
  )

  it.each(['main', 'subagent'])('preserves the session index after a partial %s read', (source) => {
    const projectDir = join(projectsDir, 'project-a')
    const mainFile = writeTranscriptFile(projectDir, 'sess-1', [
      metaLine(),
      skillInvocationLine(),
      assistantUsageLine(),
      costStateLine()
    ])
    const subagentFile = writeSubagentTranscriptFile(projectDir, 'sess-1', 'agent-partial', [
      skillInvocationLine({ uuid: 'subagent-invocation', isSidechain: true })
    ])
    scanTranscripts(db, projectsDir)
    const before = {
      sessions: allSessions(),
      turns: db.prepare('SELECT * FROM turn_usage ORDER BY id').all(),
      invocations: db.prepare('SELECT * FROM skill_invocations ORDER BY id').all(),
      costs: db.prepare('SELECT * FROM session_cost').all()
    }
    const future = new Date(Date.now() + 2000)
    utimesSync(mainFile, future, future)
    const failingFile = source === 'main' ? mainFile : subagentFile
    const visitLines = permissions.visitAllowedUtf8LinesSync
    vi.spyOn(permissions, 'visitAllowedUtf8LinesSync').mockImplementation((path, visit) => {
      if (path !== failingFile) return visitLines(path, visit)
      let visited = false
      visitLines(path, (line) => {
        if (!visited) {
          visit(line)
          visited = true
        }
      })
      return 'unavailable'
    })

    scanTranscripts(db, projectsDir)

    expect(allSessions()).toEqual(before.sessions)
    expect(db.prepare('SELECT * FROM turn_usage ORDER BY id').all()).toEqual(before.turns)
    expect(db.prepare('SELECT * FROM skill_invocations ORDER BY id').all()).toEqual(
      before.invocations
    )
    expect(db.prepare('SELECT * FROM session_cost').all()).toEqual(before.costs)
  })

  it.each([
    ['rewritten', 'uuid-turn-1'],
    ['rewritten', 'replay-physical-uuid'],
    ['deleted', 'uuid-turn-1'],
    ['deleted', 'replay-physical-uuid']
  ])('recovers an unchanged replay after a %s owner change (UUID %s)', (change, replayUuid) => {
    const projectDir = join(projectsDir, 'project-a')
    const originalFile = writeTranscriptFile(projectDir, 'a-original', [
      metaLine({ sessionId: 'a-original' }),
      assistantUsageLine({ sessionId: 'a-original' })
    ])
    writeTranscriptFile(projectDir, 'b-replay', [
      metaLine({ sessionId: 'b-replay', uuid: 'replay-meta' }),
      assistantUsageLine({ sessionId: 'b-replay', uuid: replayUuid })
    ])
    scanTranscripts(db, projectsDir)
    expect(turnRows('a-original')).toHaveLength(1)
    if (change === 'deleted') {
      rmSync(originalFile)
    } else {
      writeFileSync(originalFile, linesToJsonl([metaLine({ sessionId: 'a-original' })]))
      const future = new Date(Date.now() + 2000)
      utimesSync(originalFile, future, future)
    }

    scanTranscripts(db, projectsDir)

    expect(db.prepare('SELECT session_id, output_tokens FROM turn_usage').all()).toEqual([
      { session_id: 'b-replay', output_tokens: 20 }
    ])
    scanTranscripts(db, projectsDir)
    expect(turnRows('b-replay')).toHaveLength(1)
  })

  it('rolls back replay recovery when an unchanged transcript becomes unreadable', () => {
    const projectDir = join(projectsDir, 'project-a')
    const originalFile = writeTranscriptFile(projectDir, 'a-original', [
      metaLine({ sessionId: 'a-original' }),
      assistantUsageLine({ sessionId: 'a-original' })
    ])
    const replayFile = writeTranscriptFile(projectDir, 'b-replay', [
      metaLine({ sessionId: 'b-replay' }),
      assistantUsageLine({ sessionId: 'b-replay' })
    ])
    scanTranscripts(db, projectsDir)
    const sessions = allSessions()
    const turns = db.prepare('SELECT * FROM turn_usage').all()
    rmSync(originalFile)
    const visitLines = permissions.visitAllowedUtf8LinesSync
    vi.spyOn(permissions, 'visitAllowedUtf8LinesSync').mockImplementation((path, visit) =>
      path === replayFile ? 'unavailable' : visitLines(path, visit)
    )

    expect(() => scanTranscripts(db, projectsDir)).toThrow(/Unable to reconcile/)
    expect(allSessions()).toEqual(sessions)
    expect(db.prepare('SELECT * FROM turn_usage').all()).toEqual(turns)
  })

  it('recovers a replay parsed before its canonical owner is replaced', () => {
    const projectDir = join(projectsDir, 'project-a')
    const originalFile = writeTranscriptFile(projectDir, 'z-original', [
      metaLine({ sessionId: 'z-original' }),
      assistantUsageLine({ sessionId: 'z-original' })
    ])
    const replayFile = writeTranscriptFile(projectDir, 'a-replay', [
      metaLine({ sessionId: 'a-replay' }),
      assistantUsageLine({ sessionId: 'a-replay', uuid: 'replay-uuid' })
    ])
    const readDirectory = permissions.readAllowedDirectory
    const directoryOrder = vi
      .spyOn(permissions, 'readAllowedDirectory')
      .mockImplementation((path) =>
        path === projectDir
          ? { status: 'ok', entries: ['z-original.jsonl', 'a-replay.jsonl'] }
          : readDirectory(path)
      )
    scanTranscripts(db, projectsDir)
    expect(turnRows('z-original')).toHaveLength(1)
    directoryOrder.mockRestore()
    writeFileSync(originalFile, linesToJsonl([metaLine({ sessionId: 'z-original' })]))
    appendFileSync(
      replayFile,
      `\n${JSON.stringify(
        assistantUsageLine({
          sessionId: 'a-replay',
          uuid: 'new-turn',
          message: {
            id: 'new-message',
            model: 'claude-sonnet-5',
            usage: { output_tokens: 30 },
            content: []
          }
        })
      )}`
    )

    scanTranscripts(db, projectsDir)

    expect(
      db.prepare('SELECT session_id, output_tokens FROM turn_usage ORDER BY output_tokens').all()
    ).toEqual([
      { session_id: 'a-replay', output_tokens: 20 },
      { session_id: 'a-replay', output_tokens: 30 }
    ])
  })

  it('keeps unchanged replay files cached when the canonical transcript only gains a new turn', () => {
    const projectDir = join(projectsDir, 'project-a')
    const originalFile = writeTranscriptFile(projectDir, 'a-original', [
      metaLine({ sessionId: 'a-original' }),
      assistantUsageLine({ sessionId: 'a-original' })
    ])
    const replayFile = writeTranscriptFile(projectDir, 'b-replay', [
      metaLine({ sessionId: 'b-replay' }),
      assistantUsageLine({ sessionId: 'b-replay' })
    ])
    scanTranscripts(db, projectsDir)
    appendFileSync(
      originalFile,
      `\n${JSON.stringify(
        assistantUsageLine({
          sessionId: 'a-original',
          uuid: 'new-turn',
          message: {
            id: 'new-message',
            model: 'claude-sonnet-5',
            usage: { output_tokens: 30 },
            content: []
          }
        })
      )}`
    )
    const visitLines = permissions.visitAllowedUtf8LinesSync
    vi.spyOn(permissions, 'visitAllowedUtf8LinesSync').mockImplementation((path, visit) => {
      if (path === replayFile) throw new Error('Unchanged replay should stay cached')
      return visitLines(path, visit)
    })

    scanTranscripts(db, projectsDir)

    expect(turnRows('a-original')).toHaveLength(2)
  })

  it('replaces logical turn rows on rescan instead of retaining stale usage', () => {
    const projectDir = join(projectsDir, 'project-a')
    const filePath = writeTranscriptFile(projectDir, 'sess-1', [metaLine(), assistantUsageLine()])
    scanTranscripts(db, projectsDir)
    expect(turnRows('sess-1')).toHaveLength(1)

    writeFileSync(
      filePath,
      linesToJsonl([
        metaLine(),
        assistantUsageLine({
          uuid: 'uuid-turn-new',
          requestId: 'request-new',
          message: {
            id: 'message-new',
            model: 'claude-opus-5',
            usage: { input_tokens: 30, output_tokens: 40 },
            content: []
          }
        })
      ])
    )
    const future = new Date(Date.now() + 2000)
    utimesSync(filePath, future, future)
    scanTranscripts(db, projectsDir)

    expect(turnRows('sess-1')).toEqual([
      expect.objectContaining({ source_uuid: 'uuid-turn-new', model: 'claude-opus-5' })
    ])
  })

  it('deduplicates assistant turns replayed across resumed session files without rolling back the scan', () => {
    const projectDir = join(projectsDir, 'project-a')
    writeTranscriptFile(projectDir, 'sess-original', [
      metaLine({ sessionId: 'sess-original', uuid: 'uuid-meta-original' }),
      assistantUsageLine({
        sessionId: 'sess-original',
        uuid: 'uuid-replayed',
        requestId: 'request-replayed',
        message: {
          id: 'message-replayed',
          model: 'claude-sonnet-5',
          usage: { input_tokens: 10, output_tokens: 20 },
          content: []
        }
      })
    ])
    const resumedFilePath = writeTranscriptFile(projectDir, 'sess-resumed', [
      metaLine({
        sessionId: 'sess-resumed',
        uuid: 'uuid-meta-resumed',
        timestamp: '2024-01-02T00:00:00.000Z'
      }),
      assistantUsageLine({
        sessionId: 'sess-resumed',
        uuid: 'uuid-replayed',
        requestId: 'request-replayed',
        message: {
          id: 'message-replayed',
          model: 'claude-sonnet-5',
          usage: { input_tokens: 10, output_tokens: 20 },
          content: []
        }
      }),
      assistantUsageLine({
        sessionId: 'sess-resumed',
        uuid: 'uuid-resumed-new',
        requestId: 'request-resumed-new',
        timestamp: '2024-01-02T00:02:00.000Z',
        message: {
          id: 'message-resumed-new',
          model: 'claude-opus-5',
          usage: { input_tokens: 30, output_tokens: 40 },
          content: []
        }
      })
    ])

    expect(() => scanTranscripts(db, projectsDir)).not.toThrow()
    expect(
      allSessions()
        .map((session) => session.session_id)
        .sort()
    ).toEqual(['sess-original', 'sess-resumed'])
    expect(
      db
        .prepare('SELECT source_uuid FROM turn_usage ORDER BY source_uuid')
        .all()
        .map((row) => (row as { source_uuid: string }).source_uuid)
    ).toEqual(['uuid-replayed', 'uuid-resumed-new'])

    appendFileSync(
      resumedFilePath,
      `\n${JSON.stringify(
        assistantUsageLine({
          sessionId: 'sess-resumed',
          uuid: 'uuid-resumed-later',
          requestId: 'request-resumed-later',
          timestamp: '2024-01-02T00:03:00.000Z',
          message: {
            id: 'message-resumed-later',
            model: 'claude-haiku-4-5',
            usage: { input_tokens: 5, output_tokens: 10 },
            content: []
          }
        })
      )}`
    )
    const future = new Date(Date.now() + 2000)
    utimesSync(resumedFilePath, future, future)

    expect(() => scanTranscripts(db, projectsDir)).not.toThrow()
    expect(
      db
        .prepare('SELECT source_uuid FROM turn_usage ORDER BY source_uuid')
        .all()
        .map((row) => (row as { source_uuid: string }).source_uuid)
    ).toEqual(['uuid-replayed', 'uuid-resumed-later', 'uuid-resumed-new'])
  })

  it('deduplicates replayed logical turns when their physical source UUIDs differ', () => {
    const projectDir = join(projectsDir, 'project-a')
    writeTranscriptFile(projectDir, 'sess-original', [
      metaLine({ sessionId: 'sess-original', uuid: 'uuid-meta-original' }),
      assistantUsageLine({
        sessionId: 'sess-original',
        uuid: 'uuid-physical-original',
        requestId: 'request-original',
        message: {
          id: 'message-replayed',
          model: 'claude-sonnet-5',
          usage: { output_tokens: 20 },
          content: []
        }
      })
    ])
    writeTranscriptFile(projectDir, 'sess-resumed', [
      metaLine({ sessionId: 'sess-resumed', uuid: 'uuid-meta-resumed' }),
      assistantUsageLine({
        sessionId: 'sess-resumed',
        uuid: 'uuid-physical-resumed',
        requestId: 'request-resumed',
        message: {
          id: 'message-replayed',
          model: 'claude-sonnet-5',
          usage: { output_tokens: 20 },
          content: []
        }
      })
    ])

    expect(() => scanTranscripts(db, projectsDir)).not.toThrow()
    expect(count('sessions_meta')).toBe(2)
    expect(count('turn_usage')).toBe(1)
  })

  it('deduplicates a reused source UUID when its logical turn identifiers disagree', () => {
    const projectDir = join(projectsDir, 'project-a')
    writeTranscriptFile(projectDir, 'sess-original', [
      metaLine({ sessionId: 'sess-original', uuid: 'uuid-meta-original' }),
      assistantUsageLine({
        sessionId: 'sess-original',
        uuid: 'uuid-reused',
        requestId: 'request-original',
        message: {
          id: 'message-original',
          model: 'claude-sonnet-5',
          usage: { output_tokens: 20 },
          content: []
        }
      })
    ])
    writeTranscriptFile(projectDir, 'sess-resumed', [
      metaLine({ sessionId: 'sess-resumed', uuid: 'uuid-meta-resumed' }),
      assistantUsageLine({
        sessionId: 'sess-resumed',
        uuid: 'uuid-reused',
        requestId: 'request-resumed',
        message: {
          id: 'message-resumed',
          model: 'claude-sonnet-5',
          usage: { output_tokens: 20 },
          content: []
        }
      })
    ])

    expect(() => scanTranscripts(db, projectsDir)).not.toThrow()
    expect(count('sessions_meta')).toBe(2)
    expect(count('turn_usage')).toBe(1)
  })

  it('deduplicates a logical turn repeated between a main transcript and its subagent file', () => {
    const projectDir = join(projectsDir, 'project-a')
    writeTranscriptFile(projectDir, 'sess-1', [metaLine(), assistantUsageLine()])
    writeSubagentTranscriptFile(projectDir, 'sess-1', 'agent-replay', [
      assistantUsageLine({ isSidechain: true })
    ])

    expect(() => scanTranscripts(db, projectsDir)).not.toThrow()
    expect(count('turn_usage')).toBe(1)
  })

  it('does not inflate terminal skill-cost allocation with replayed lineage turns', () => {
    const projectDir = join(projectsDir, 'project-a')
    writeTranscriptFile(projectDir, 'sess-original', [
      metaLine({ sessionId: 'sess-original', uuid: 'uuid-meta-original' }),
      assistantUsageLine({
        sessionId: 'sess-original',
        uuid: 'uuid-replayed',
        requestId: 'request-replayed',
        attributionSkill: 'skill-a',
        message: {
          id: 'message-replayed',
          model: 'claude-sonnet-5',
          usage: { output_tokens: 20 },
          content: []
        }
      }),
      { type: 'continued-in', sessionId: 'sess-original', continuedInSessionId: 'sess-resumed' },
      costStateLine({ sessionId: 'sess-original', totalCostUSD: 1 })
    ])
    writeTranscriptFile(projectDir, 'sess-resumed', [
      metaLine({
        sessionId: 'sess-resumed',
        uuid: 'uuid-meta-resumed',
        timestamp: '2024-01-02T00:00:00.000Z'
      }),
      assistantUsageLine({
        sessionId: 'sess-resumed',
        uuid: 'uuid-replayed',
        requestId: 'request-replayed',
        attributionSkill: 'skill-a',
        message: {
          id: 'message-replayed',
          model: 'claude-sonnet-5',
          usage: { output_tokens: 20 },
          content: []
        }
      }),
      assistantUsageLine({
        sessionId: 'sess-resumed',
        uuid: 'uuid-resumed-new',
        requestId: 'request-resumed-new',
        timestamp: '2024-01-02T00:02:00.000Z',
        attributionSkill: 'skill-b',
        message: {
          id: 'message-resumed-new',
          model: 'claude-sonnet-5',
          usage: { output_tokens: 40 },
          content: []
        }
      }),
      costStateLine({
        sessionId: 'sess-resumed',
        totalCostUSD: 6,
        modelUsage: {
          'claude-sonnet-5': {
            inputTokens: 0,
            outputTokens: 60,
            thinkingTokens: 0,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
            webSearchRequests: 0,
            costUSD: 6
          }
        }
      })
    ])

    expect(() => scanTranscripts(db, projectsDir)).not.toThrow()
    expect(
      db
        .prepare(
          `SELECT skill_name, est_cost_usd
           FROM session_skill_cost ORDER BY skill_name`
        )
        .all()
    ).toEqual([
      { skill_name: 'skill-a', est_cost_usd: 2 },
      { skill_name: 'skill-b', est_cost_usd: 4 }
    ])
  })

  it('ingests subagent usage under the parent session with its agent id', () => {
    const projectDir = join(projectsDir, 'project-a')
    writeTranscriptFile(projectDir, 'sess-1', [metaLine()])
    writeSubagentTranscriptFile(projectDir, 'sess-1', 'agent-abc123', [
      assistantUsageLine({
        isSidechain: true,
        uuid: 'uuid-subagent',
        requestId: 'request-subagent'
      })
    ])

    scanTranscripts(db, projectsDir)

    expect(turnRows('sess-1')).toEqual([
      expect.objectContaining({ source_uuid: 'uuid-subagent', agent_id: 'agent-abc123' })
    ])
  })

  it('rebuilds skill cost attribution after ingesting turns and cost state', () => {
    writeTranscriptFile(join(projectsDir, 'project-a'), 'sess-1', [
      metaLine(),
      skillInvocationLine(),
      assistantUsageLine({
        message: {
          id: 'message-after-skill',
          model: 'claude-sonnet-5',
          usage: { output_tokens: 200 },
          content: []
        }
      }),
      costStateLine()
    ])

    scanTranscripts(db, projectsDir)

    expect(db.prepare('SELECT skill_name, est_cost_usd FROM session_skill_cost').all()).toEqual([
      { skill_name: 'my-skill', est_cost_usd: 2.5 }
    ])
  })

  it('ignores a .jsonl file sitting flat directly under projectsDir', () => {
    writeFileSync(join(projectsDir, 'sess-1.jsonl'), linesToJsonl([metaLine()]))

    scanTranscripts(db, projectsDir)

    expect(allSessions()).toHaveLength(0)
  })

  it('ignores non-.jsonl files inside a project directory', () => {
    const projectDir = join(projectsDir, 'project-a')
    mkdirSync(projectDir, { recursive: true })
    writeFileSync(join(projectDir, 'notes.txt'), 'not a transcript')

    expect(() => scanTranscripts(db, projectsDir)).not.toThrow()
    expect(allSessions()).toHaveLength(0)
  })

  it('does not throw when projectsDir is missing', () => {
    expect(() => scanTranscripts(db, join(tmpDir, 'does-not-exist'))).not.toThrow()
    expect(allSessions()).toHaveLength(0)
  })

  it('preserves the last-known-good index when the transcripts root is unavailable', () => {
    const projectDir = join(projectsDir, 'project-a')
    writeTranscriptFile(projectDir, 'sess-1', [metaLine(), skillInvocationLine()])
    scanTranscripts(db, projectsDir)

    revokePath(tmpDir)
    scanTranscripts(db, projectsDir)

    expect(getSession('sess-1')).toBeTruthy()
    expect(allInvocations()).toHaveLength(1)
  })

  it('produces no row for a transcript with no cwd-bearing line, without affecting other files', () => {
    const line = metaLine()
    delete line.cwd
    writeTranscriptFile(join(projectsDir, 'project-a'), 'sess-broken', [line])
    writeTranscriptFile(join(projectsDir, 'project-a'), 'sess-good', [
      metaLine({ sessionId: 'sess-good' })
    ])

    // Read in full, it holds nothing to index: rescanning can never change that, so it is not a
    // partial read (#81).
    expect(scanTranscripts(db, projectsDir)).toEqual({ status: 'complete' })

    expect(getSession('sess-broken')).toBeUndefined()
    expect(getSession('sess-good')).toBeTruthy()
  })

  it('keeps the scan complete beside a title-only stub transcript', () => {
    const projectDir = join(projectsDir, 'project-a')
    writeTranscriptFile(projectDir, 'sess-stub', [
      { type: 'ai-title', aiTitle: 'Feedback', sessionId: 'sess-stub' },
      { type: 'agent-name', agentName: 'Feedback', sessionId: 'sess-stub' }
    ])
    writeTranscriptFile(projectDir, 'sess-1', [metaLine(), skillInvocationLine()])

    expect(scanTranscripts(db, projectsDir)).toEqual({ status: 'complete' })
    expect(getSession('sess-stub')).toBeUndefined()
    expect(allInvocations()).toHaveLength(1)
  })

  it('still removes a deleted session when a stub transcript sits beside it', () => {
    const projectDir = join(projectsDir, 'project-a')
    const gone = writeTranscriptFile(projectDir, 'sess-gone', [
      metaLine({ sessionId: 'sess-gone' })
    ])
    scanTranscripts(db, projectsDir)
    rmSync(gone)
    writeTranscriptFile(projectDir, 'sess-stub', [
      { type: 'ai-title', aiTitle: 'Feedback', sessionId: 'sess-stub' }
    ])

    scanTranscripts(db, projectsDir)

    expect(getSession('sess-gone')).toBeUndefined()
  })

  it('names a transcript over the work limit in a scan_limit issue', () => {
    const projectDir = join(projectsDir, 'project-a')
    const large = writeTranscriptFile(projectDir, 'sess-large', [
      metaLine({ sessionId: 'sess-large' }),
      skillInvocationLine({ sessionId: 'sess-large' }),
      assistantUsageLine({ sessionId: 'sess-large' })
    ])

    const result = scanTranscripts(db, projectsDir, { maxRecords: 2, maxRetainedBytes: 1e9 })

    expect(result).toEqual({
      status: 'partial',
      issues: [{ code: 'scan_limit', path: large }]
    })
  })

  it('names a transcript it could not stat in a source_unavailable issue', () => {
    const main = writeTranscriptFile(join(projectsDir, 'project-a'), 'sess-1', [metaLine()])
    const stat = permissions.allowedStatSync
    vi.spyOn(permissions, 'allowedStatSync').mockImplementation((path) =>
      path === main ? null : stat(path)
    )

    expect(scanTranscripts(db, projectsDir)).toEqual({
      status: 'partial',
      issues: [{ code: 'source_unavailable', path: main }]
    })
  })

  it('reads a session again until the settings file of its agent can be read', () => {
    const projectDir = join(projectsDir, 'project-a')
    writeTranscriptFile(projectDir, 'sess-1', [metaLine()])
    const agentFile = writeSubagentTranscriptFile(projectDir, 'sess-1', 'agent-1', [
      metaLine({ isSidechain: true })
    ])
    const metaFile = agentFile.replace('.jsonl', '.meta.json')
    writeFileSync(
      metaFile,
      JSON.stringify({ agentType: 'Explore', isBuiltIn: true, toolUseId: 'toolu_1' })
    )
    const readFile = permissions.readAllowedFile
    const locked = vi
      .spyOn(permissions, 'readAllowedFile')
      .mockImplementation((path, ...rest) =>
        path === metaFile ? { status: 'unavailable', contents: null } : readFile(path, ...rest)
      )
    const runs = (): unknown[] =>
      db.prepare('SELECT agent_name, is_built_in FROM subagent_runs').all()

    expect(scanTranscripts(db, projectsDir)).toEqual({ status: 'complete' })
    expect(runs()).toEqual([])
    locked.mockRestore()
    scanTranscripts(db, projectsDir)
    expect(runs()).toEqual([{ agent_name: 'Explore', is_built_in: 1 }])
  })

  it('names a transcript with corrupt cost metadata in a source_invalid issue', () => {
    const file = writeTranscriptFile(join(projectsDir, 'project-a'), 'sess-1', [
      metaLine(),
      costStateLine({ totalCostUSD: -1 })
    ])

    expect(scanTranscripts(db, projectsDir)).toEqual({
      status: 'partial',
      issues: [{ code: 'source_invalid', path: file }]
    })
  })

  it('re-reads the file when its size changes even if mtime is unchanged', () => {
    const projectDir = join(projectsDir, 'project-a')
    const filePath = writeTranscriptFile(projectDir, 'sess-1', [metaLine()])
    scanTranscripts(db, projectsDir)
    expect(getSession('sess-1')?.message_count).toBe(1)

    const originalStat = statSync(filePath)
    writeFileSync(
      filePath,
      linesToJsonl([metaLine(), { type: 'user', sessionId: 'sess-1', isSidechain: false }])
    )
    utimesSync(filePath, originalStat.atime, originalStat.mtime)

    scanTranscripts(db, projectsDir)

    expect(getSession('sess-1')?.message_count).toBe(2)
  })

  it('reindexes an unchanged transcript when the parser version changes', () => {
    const projectDir = join(projectsDir, 'project-a')
    writeTranscriptFile(projectDir, 'sess-1', [metaLine(), skillInvocationLine()])
    scanTranscripts(db, projectsDir)
    expect(allInvocations()).toHaveLength(1)

    db.prepare('DELETE FROM skill_invocations WHERE session_id = ?').run('sess-1')
    db.prepare('UPDATE sessions_meta SET transcript_parser_version = 0 WHERE session_id = ?').run(
      'sess-1'
    )

    scanTranscripts(db, projectsDir)

    expect(allInvocations()).toHaveLength(1)
  })

  it('re-reads the file and updates values when mtime has changed', () => {
    const projectDir = join(projectsDir, 'project-a')
    const filePath = writeTranscriptFile(projectDir, 'sess-1', [metaLine()])
    scanTranscripts(db, projectsDir)
    expect(getSession('sess-1')?.message_count).toBe(1)

    writeFileSync(
      filePath,
      linesToJsonl([metaLine(), { type: 'user', sessionId: 'sess-1', isSidechain: false }])
    )
    const future = new Date(Date.now() + 60000)
    utimesSync(filePath, future, future)

    scanTranscripts(db, projectsDir)

    expect(getSession('sess-1')?.message_count).toBe(2)
  })

  it('removes sessions_meta and skill_invocations rows when a transcript is deleted', () => {
    const projectDir = join(projectsDir, 'project-a')
    writeTranscriptFile(projectDir, 'sess-1', [metaLine(), skillInvocationLine()])
    scanTranscripts(db, projectsDir)
    expect(getSession('sess-1')).toBeTruthy()
    expect(allInvocations()).toHaveLength(1)

    rmSync(projectDir, { recursive: true, force: true })
    scanTranscripts(db, projectsDir)

    expect(getSession('sess-1')).toBeUndefined()
    expect(allInvocations()).toHaveLength(0)
  })

  it('performs a full cleanup with no SQL error when all transcripts are removed', () => {
    const projectDir = join(projectsDir, 'project-a')
    writeTranscriptFile(projectDir, 'sess-1', [metaLine()])
    scanTranscripts(db, projectsDir)
    expect(allSessions()).toHaveLength(1)

    rmSync(projectsDir, { recursive: true, force: true })
    mkdirSync(projectsDir, { recursive: true })

    expect(() => scanTranscripts(db, projectsDir)).not.toThrow()
    expect(allSessions()).toHaveLength(0)
    expect(allInvocations()).toHaveLength(0)
  })

  it('still inserts one invocation row after rescanning an unchanged fixture twice', () => {
    const projectDir = join(projectsDir, 'project-a')
    writeTranscriptFile(projectDir, 'sess-1', [metaLine(), skillInvocationLine()])

    const future = new Date(Date.now() + 60000)
    const filePath = join(projectDir, 'sess-1.jsonl')
    utimesSync(filePath, future, future)

    scanTranscripts(db, projectsDir)
    scanTranscripts(db, projectsDir)

    expect(allInvocations()).toHaveLength(1)
  })

  it('inserts a subagent invocation under the parent session_id, tagged trigger_type subagent', () => {
    const projectDir = join(projectsDir, 'project-a')
    writeTranscriptFile(projectDir, 'sess-1', [metaLine()])
    writeSubagentTranscriptFile(projectDir, 'sess-1', 'agent-abc123', [
      skillInvocationLine({ sessionId: 'sess-1', isSidechain: true })
    ])

    scanTranscripts(db, projectsDir)

    const invocations = allInvocations() as Array<{
      session_id: string
      trigger_type: string
      agent_id: string | null
    }>
    expect(invocations).toEqual([
      expect.objectContaining({
        session_id: 'sess-1',
        trigger_type: 'subagent',
        agent_id: 'agent-abc123'
      })
    ])
  })

  it('picks up a subagent invocation added after the parent transcript was already scanned, with the parent file untouched', () => {
    const projectDir = join(projectsDir, 'project-a')
    writeTranscriptFile(projectDir, 'sess-1', [metaLine()])
    scanTranscripts(db, projectsDir)
    expect(allInvocations()).toHaveLength(0)

    const subagentFilePath = writeSubagentTranscriptFile(projectDir, 'sess-1', 'agent-abc123', [
      skillInvocationLine({ sessionId: 'sess-1', isSidechain: true })
    ])
    const future = new Date(Date.now() + 60000)
    utimesSync(subagentFilePath, future, future)

    scanTranscripts(db, projectsDir)

    expect(allInvocations()).toHaveLength(1)
  })

  it('removes subagent invocation rows when the parent transcript is deleted', () => {
    const projectDir = join(projectsDir, 'project-a')
    writeTranscriptFile(projectDir, 'sess-1', [metaLine()])
    writeSubagentTranscriptFile(projectDir, 'sess-1', 'agent-abc123', [
      skillInvocationLine({ sessionId: 'sess-1', isSidechain: true })
    ])
    scanTranscripts(db, projectsDir)
    expect(allInvocations()).toHaveLength(1)

    rmSync(projectDir, { recursive: true, force: true })
    scanTranscripts(db, projectsDir)

    expect(getSession('sess-1')).toBeUndefined()
    expect(allInvocations()).toHaveLength(0)
  })

  describe('cost-state ingest', () => {
    it('writes one session_cost row and its session_model_cost rows from a cost-state line', () => {
      writeTranscriptFile(join(projectsDir, 'project-a'), 'sess-1', [
        metaLine(),
        costStateLine({ totalCostUSD: 3.14, hasUnknownModelCost: true })
      ])

      scanTranscripts(db, projectsDir)

      expect(costRow('sess-1')).toMatchObject({
        session_id: 'sess-1',
        total_cost_usd: 3.14,
        has_unknown_model_cost: 1,
        is_zeroed: 0
      })
      expect(modelCostRows('sess-1')).toEqual([
        expect.objectContaining({ model: 'claude-sonnet-5', cost_usd: 2.5, input_tokens: 100 })
      ])
    })

    it('stores the continued-in lineage link for a non-terminal session', () => {
      writeTranscriptFile(join(projectsDir, 'project-a'), 'sess-1', [
        metaLine(),
        { type: 'continued-in', sessionId: 'sess-1', continuedInSessionId: 'sess-2' },
        costStateLine()
      ])

      scanTranscripts(db, projectsDir)

      expect(getSession('sess-1')).toMatchObject({ continued_in_session_id: 'sess-2' })
      expect(costRow('sess-1')).not.toHaveProperty('continued_in_session_id')
    })

    it('stores the cost-state startTime that groups a fork lineage', () => {
      writeTranscriptFile(join(projectsDir, 'project-a'), 'sess-1', [metaLine(), costStateLine()])

      scanTranscripts(db, projectsDir)

      expect(costRow('sess-1')).toMatchObject({
        cost_state_start_time: '2024-01-01T00:05:00.000Z'
      })
    })

    it('keys a desktop fork that copied its parent sessionId by its own filename', () => {
      const projectDir = join(projectsDir, 'project-a')
      const parentLines = [
        metaLine({ sessionId: 'parent' }),
        skillInvocationLine({ sessionId: 'parent' }),
        assistantUsageLine({ sessionId: 'parent' }),
        costStateLine({ sessionId: 'parent', totalCostUSD: 1 })
      ]
      writeTranscriptFile(projectDir, 'parent', parentLines)
      writeTranscriptFile(projectDir, 'fork', [
        ...parentLines,
        metaLine({
          sessionId: 'parent',
          uuid: 'uuid-fork-question',
          timestamp: '2024-01-03T00:00:00.000Z'
        }),
        assistantUsageLine({
          sessionId: 'parent',
          uuid: 'uuid-fork-turn',
          requestId: 'request-fork',
          message: { id: 'message-fork', model: 'claude-opus-5', content: [] }
        }),
        costStateLine({ sessionId: 'fork', totalCostUSD: 2 })
      ])

      scanTranscripts(db, projectsDir)
      scanTranscripts(db, projectsDir)

      expect(getSession('parent')).toMatchObject({ message_count: 3 })
      expect(getSession('fork')).toMatchObject({ message_count: 5 })
      expect(costRow('parent')).toMatchObject({ total_cost_usd: 1 })
      expect(costRow('fork')).toMatchObject({ total_cost_usd: 2 })
      expect(
        db
          .prepare(
            "SELECT session_id FROM turn_usage WHERE logical_turn_key = 'message:message-fork'"
          )
          .get()
      ).toEqual({ session_id: 'fork' })
    })

    it('records every turn a session holds, replayed copies included', () => {
      const projectDir = join(projectsDir, 'project-a')
      const replayed = assistantUsageLine({ sessionId: 'sess-original' })
      writeTranscriptFile(projectDir, 'sess-original', [
        metaLine({ sessionId: 'sess-original' }),
        replayed
      ])
      writeTranscriptFile(projectDir, 'sess-resumed', [
        metaLine({ sessionId: 'sess-resumed', timestamp: '2024-01-02T00:00:00.000Z' }),
        { ...replayed, sessionId: 'sess-resumed' },
        assistantUsageLine({
          sessionId: 'sess-resumed',
          uuid: 'uuid-resumed-new',
          requestId: 'request-resumed-new',
          message: { id: 'message-resumed-new', model: 'claude-opus-5', content: [] }
        })
      ])
      writeSubagentTranscriptFile(projectDir, 'sess-resumed', 'agent-a', [
        assistantUsageLine({
          sessionId: 'sess-resumed',
          isSidechain: true,
          uuid: 'uuid-agent',
          requestId: 'request-agent',
          message: { id: 'message-agent', model: 'claude-haiku-5', content: [] }
        })
      ])

      scanTranscripts(db, projectsDir)

      expect(
        db.prepare('SELECT session_id, logical_turn_key FROM session_turn ORDER BY 1, 2').all()
      ).toEqual([
        { session_id: 'sess-original', logical_turn_key: 'message:message-1' },
        { session_id: 'sess-resumed', logical_turn_key: 'message:message-1' },
        { session_id: 'sess-resumed', logical_turn_key: 'message:message-agent' },
        { session_id: 'sess-resumed', logical_turn_key: 'message:message-resumed-new' }
      ])
    })

    it('stores an all-zeroed cost-state row flagged is_zeroed with no model rows', () => {
      writeTranscriptFile(join(projectsDir, 'project-a'), 'sess-1', [
        metaLine(),
        costStateLine({ totalCostUSD: 0, modelUsage: {} })
      ])

      scanTranscripts(db, projectsDir)

      expect(costRow('sess-1')).toMatchObject({ is_zeroed: 1, total_cost_usd: 0 })
      expect(modelCostRows('sess-1')).toHaveLength(0)
    })

    it('writes no session_cost row for a transcript with no cost-state line', () => {
      writeTranscriptFile(join(projectsDir, 'project-a'), 'sess-1', [
        metaLine(),
        skillInvocationLine()
      ])

      scanTranscripts(db, projectsDir)

      expect(costRow('sess-1')).toBeUndefined()
    })

    it('replaces cost rows on an mtime-change rescan, leaving no stale model rows', () => {
      const projectDir = join(projectsDir, 'project-a')
      const filePath = writeTranscriptFile(projectDir, 'sess-1', [
        metaLine(),
        costStateLine({ modelUsage: { 'claude-opus-5': { costUSD: 9, inputTokens: 1 } } })
      ])
      scanTranscripts(db, projectsDir)
      expect(modelCostRows('sess-1')).toEqual([expect.objectContaining({ model: 'claude-opus-5' })])

      writeFileSync(
        filePath,
        linesToJsonl([
          metaLine(),
          costStateLine({
            totalCostUSD: 1,
            modelUsage: { 'claude-sonnet-5': { costUSD: 1, inputTokens: 2 } }
          })
        ])
      )
      const future = new Date(Date.now() + 60000)
      utimesSync(filePath, future, future)
      scanTranscripts(db, projectsDir)

      expect(modelCostRows('sess-1')).toEqual([
        expect.objectContaining({ model: 'claude-sonnet-5' })
      ])
      expect(costRow('sess-1')).toMatchObject({ total_cost_usd: 1 })
    })

    it('drops session_cost and cascades session_model_cost when a transcript is deleted', () => {
      const projectDir = join(projectsDir, 'project-a')
      writeTranscriptFile(projectDir, 'sess-1', [metaLine(), costStateLine()])
      scanTranscripts(db, projectsDir)
      expect(costRow('sess-1')).toBeTruthy()
      expect(modelCostRows('sess-1')).toHaveLength(1)

      rmSync(projectDir, { recursive: true, force: true })
      scanTranscripts(db, projectsDir)

      expect(costRow('sess-1')).toBeUndefined()
      expect(count('session_model_cost')).toBe(0)
    })

    it('clears session_cost and session_model_cost in a full cleanup', () => {
      writeTranscriptFile(join(projectsDir, 'project-a'), 'sess-1', [metaLine(), costStateLine()])
      scanTranscripts(db, projectsDir)
      expect(costRow('sess-1')).toBeTruthy()

      rmSync(projectsDir, { recursive: true, force: true })
      mkdirSync(projectsDir, { recursive: true })

      expect(() => scanTranscripts(db, projectsDir)).not.toThrow()
      expect(count('session_cost')).toBe(0)
      expect(count('session_model_cost')).toBe(0)
    })

    it('does not price a cost-state line that appears inside a subagents/ file', () => {
      const projectDir = join(projectsDir, 'project-a')
      writeTranscriptFile(projectDir, 'sess-1', [metaLine()])
      writeSubagentTranscriptFile(projectDir, 'sess-1', 'agent-abc123', [
        skillInvocationLine({ sessionId: 'sess-1', isSidechain: true }),
        costStateLine({ sessionId: 'sess-1', totalCostUSD: 99 })
      ])

      scanTranscripts(db, projectsDir)

      expect(costRow('sess-1')).toBeUndefined()
    })

    it('reindexes session_cost for an unchanged transcript when the parser version changes', () => {
      writeTranscriptFile(join(projectsDir, 'project-a'), 'sess-1', [metaLine(), costStateLine()])
      scanTranscripts(db, projectsDir)
      expect(costRow('sess-1')).toBeTruthy()

      db.prepare('DELETE FROM session_cost WHERE session_id = ?').run('sess-1')
      db.prepare('UPDATE sessions_meta SET transcript_parser_version = 0 WHERE session_id = ?').run(
        'sess-1'
      )

      scanTranscripts(db, projectsDir)

      expect(costRow('sess-1')).toBeTruthy()
    })
  })
})

describe.skipIf(process.env.RUN_PR4_BENCHMARK !== '1')('PR4 ingest performance envelope', () => {
  it('scans 600 MiB including one 150 MiB session within the cold, cached, and RSS budgets', () => {
    const projectsDir = join(tmpDir, 'benchmark-projects')
    const projectDir = join(projectsDir, 'project-a')
    mkdirSync(projectDir, { recursive: true })
    const megabyteToolResult = 'x'.repeat(1024 * 1024)
    const sessionSizesMiB = [150, 50, 50, 50, 50, 50, 50, 50, 50, 50]

    sessionSizesMiB.forEach((sizeMiB, index) => {
      const sessionId = `benchmark-${index}`
      const filePath = join(projectDir, `${sessionId}.jsonl`)
      writeFileSync(filePath, `${JSON.stringify(metaLine({ sessionId, uuid: `meta-${index}` }))}\n`)
      const toolResultLine = `${JSON.stringify({
        type: 'user',
        sessionId,
        message: { content: [{ type: 'tool_result', content: megabyteToolResult }] }
      })}\n`
      for (let block = 0; block < sizeMiB; block += 1) appendFileSync(filePath, toolResultLine)
      appendFileSync(
        filePath,
        JSON.stringify(
          assistantUsageLine({
            sessionId,
            uuid: `turn-${index}`,
            requestId: `request-${index}`,
            message: {
              id: `message-${index}`,
              model: 'claude-sonnet-5',
              usage: { output_tokens: 1 },
              content: []
            }
          })
        )
      )
    })

    const database = new Database(':memory:')
    applySchema(database)
    const rssBefore = process.memoryUsage().rss
    const coldStartedAt = performance.now()
    scanTranscripts(database, projectsDir)
    const coldElapsedMs = performance.now() - coldStartedAt
    const rssDeltaBytes = process.memoryUsage().rss - rssBefore

    const cachedStartedAt = performance.now()
    scanTranscripts(database, projectsDir)
    const cachedElapsedMs = performance.now() - cachedStartedAt

    expect(countRows(database, 'sessions_meta')).toBe(10)
    expect(countRows(database, 'turn_usage')).toBe(10)
    expect(coldElapsedMs).toBeLessThanOrEqual(30_000)
    expect(rssDeltaBytes).toBeLessThan(128 * 1024 * 1024)
    expect(cachedElapsedMs).toBeLessThanOrEqual(1_000)
  }, 60_000)
})

function countRows(database: Database.Database, table: string): number {
  return (database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number })
    .count
}

// docs/mcp-servers.md, Call data: metadata only, never a tool's input or result.
describe('MCP tool calls', () => {
  function mcpCallLine(
    id: string,
    name: string,
    overrides: Record<string, unknown> = {}
  ): Record<string, unknown> {
    return {
      type: 'assistant',
      sessionId: 'sess-1',
      cwd: '/repo/pkg',
      timestamp: '2024-01-01T00:03:00.000Z',
      uuid: `uuid-${id}`,
      isSidechain: false,
      message: {
        content: [{ type: 'tool_use', id, name, input: { query: 'SELECT secret_input' } }]
      },
      ...overrides
    }
  }

  function resultLine(
    id: string,
    content: unknown,
    overrides: Record<string, unknown> = {}
  ): Record<string, unknown> {
    return {
      type: 'user',
      sessionId: 'sess-1',
      timestamp: '2024-01-01T00:03:05.000Z',
      uuid: `uuid-result-${id}`,
      isSidechain: false,
      message: { content: [{ type: 'tool_result', tool_use_id: id, content, ...overrides }] }
    }
  }

  describe('parseTranscript', () => {
    it('reads each call with its paired result size, never its input or output', () => {
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [
        metaLine(),
        mcpCallLine('toolu_1', 'mcp__claude_ai_Gmail__search_threads'),
        resultLine('toolu_1', 'secret result text'),
        mcpCallLine('toolu_2', 'mcp__plugin_playwright_playwright__browser_take_screenshot', {
          timestamp: '2024-01-01T00:04:00.000Z'
        }),
        resultLine('toolu_2', [
          { type: 'text', text: 'abc' },
          { type: 'image', source: { type: 'base64', data: 'iVBORw0KGgo' } },
          { type: 'text', text: 'de' }
        ])
      ])

      const { mcpCalls } = parseTranscript(filePath)

      expect(mcpCalls).toEqual([
        {
          tool_use_id: 'toolu_1',
          session_id: 'sess-1',
          cwd: '/repo/pkg',
          qualified_name: 'claude_ai_Gmail__search_threads',
          invoked_at: '2024-01-01T00:03:00.000Z',
          agent_id: null,
          is_error: 0,
          is_denied: 0,
          result_chars: 18,
          result_images: 0
        },
        {
          tool_use_id: 'toolu_2',
          session_id: 'sess-1',
          cwd: '/repo/pkg',
          qualified_name: 'plugin_playwright_playwright__browser_take_screenshot',
          invoked_at: '2024-01-01T00:04:00.000Z',
          agent_id: null,
          is_error: 0,
          is_denied: 0,
          result_chars: 5,
          result_images: 1
        }
      ])
      expect(JSON.stringify(mcpCalls)).not.toMatch(/secret|iVBOR/)
    })

    it('records an error result', () => {
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [
        metaLine(),
        mcpCallLine('toolu_1', 'mcp__github__create_issue'),
        resultLine('toolu_1', 'Error: 401', { is_error: true })
      ])

      expect(parseTranscript(filePath).mcpCalls[0]).toMatchObject({
        is_error: 1,
        result_chars: 10
      })
    })

    // 31 of 110 MCP errors in real transcripts (2026-11-18) were the user's own permission rules.
    it('tells a permission refusal apart from a server error', () => {
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [
        metaLine(),
        mcpCallLine('toolu_1', 'mcp__github__create_issue'),
        {
          ...resultLine('toolu_1', 'Permission denied', { is_error: true }),
          toolDenialKind: 'permission-rule'
        },
        // The recorded API request repeats earlier results without the refusal marker.
        {
          type: 'api-request-blob',
          sessionId: 'sess-1',
          hash: 'h',
          message: resultLine('toolu_1', 'Permission denied', { is_error: true }).message
        },
        mcpCallLine('toolu_2', 'mcp__github__create_issue'),
        resultLine('toolu_2', 'Error: 500', { is_error: true })
      ])

      expect(
        parseTranscript(filePath).mcpCalls.map(({ is_error, is_denied }) => [is_error, is_denied])
      ).toEqual([
        [1, 1],
        [1, 0]
      ])
    })

    it('leaves result fields empty when no result was recorded', () => {
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [
        metaLine(),
        mcpCallLine('toolu_1', 'mcp__github__create_issue')
      ])

      expect(parseTranscript(filePath).mcpCalls[0]).toMatchObject({
        is_error: null,
        is_denied: null,
        result_chars: null,
        result_images: null
      })
    })

    it.each([
      ['a built-in tool', 'Bash'],
      ['a Skill call', 'Skill'],
      ['a bare prefix', 'mcp__'],
      ['a server with no tool', 'mcp__github'],
      ['an empty server', 'mcp____tool'],
      ['an empty tool', 'mcp__github__']
    ])('ignores %s', (_label, name) => {
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [
        metaLine(),
        mcpCallLine('toolu_1', name)
      ])

      expect(parseTranscript(filePath).mcpCalls).toEqual([])
    })

    it('keeps double underscores inside the qualified name for later resolution', () => {
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [
        metaLine(),
        mcpCallLine('toolu_1', 'mcp__my__server__do_thing')
      ])

      expect(parseTranscript(filePath).mcpCalls[0].qualified_name).toBe('my__server__do_thing')
    })

    it('skips a call without an id', () => {
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [
        metaLine(),
        {
          ...mcpCallLine('x', 'mcp__github__list'),
          message: { content: [{ type: 'tool_use', name: 'mcp__github__list', input: {} }] }
        }
      ])

      expect(parseTranscript(filePath).mcpCalls).toEqual([])
    })

    it('skips sidechain records interleaved in a main transcript', () => {
      const filePath = writeTranscriptFile(tmpDir, 'sess-1', [
        metaLine(),
        mcpCallLine('toolu_1', 'mcp__github__list', { isSidechain: true })
      ])

      expect(parseTranscript(filePath).mcpCalls).toEqual([])
    })

    it('files every call under the transcript file name, not a copied sessionId', () => {
      const filePath = writeTranscriptFile(tmpDir, 'fork', [
        metaLine({ sessionId: 'parent' }),
        mcpCallLine('toolu_1', 'mcp__github__list', { sessionId: 'parent' })
      ])

      expect(parseTranscript(filePath).mcpCalls[0].session_id).toBe('fork')
    })
  })

  describe('scanTranscripts', () => {
    let db: Database.Database
    let projectsDir: string
    let projectDir: string

    beforeEach(() => {
      db = new Database(':memory:')
      applySchema(db)
      projectsDir = join(tmpDir, 'projects')
      projectDir = join(projectsDir, 'project-a')
      mkdirSync(projectDir, { recursive: true })
    })

    afterEach(() => db.close())

    interface CallRow {
      tool_use_id: string
      session_id: string
      agent_id: string | null
    }

    function calls(): CallRow[] {
      return db
        .prepare(
          'SELECT tool_use_id, session_id, agent_id FROM mcp_tool_calls ORDER BY tool_use_id'
        )
        .all() as CallRow[]
    }

    it('stores a call replayed into a resumed session once', () => {
      writeTranscriptFile(projectDir, 'a-original', [
        metaLine({ sessionId: 'a-original' }),
        mcpCallLine('toolu_1', 'mcp__github__list', { sessionId: 'a-original' })
      ])
      writeTranscriptFile(projectDir, 'b-resumed', [
        metaLine({ sessionId: 'b-resumed' }),
        mcpCallLine('toolu_1', 'mcp__github__list', { sessionId: 'b-resumed' }),
        mcpCallLine('toolu_2', 'mcp__github__get', { sessionId: 'b-resumed' })
      ])

      scanTranscripts(db, projectsDir)

      expect(calls().map((row) => row.tool_use_id)).toEqual(['toolu_1', 'toolu_2'])
    })

    it('stores a subagent call under the parent session with its agent id', () => {
      writeTranscriptFile(projectDir, 'sess-1', [metaLine()])
      writeSubagentTranscriptFile(projectDir, 'sess-1', 'agent-abc', [
        mcpCallLine('toolu_9', 'mcp__github__list', { isSidechain: true })
      ])

      scanTranscripts(db, projectsDir)

      expect(calls()).toEqual([
        { tool_use_id: 'toolu_9', session_id: 'sess-1', agent_id: 'agent-abc' }
      ])
    })

    it('removes the calls of a deleted transcript', () => {
      const filePath = writeTranscriptFile(projectDir, 'sess-1', [
        metaLine(),
        mcpCallLine('toolu_1', 'mcp__github__list')
      ])
      scanTranscripts(db, projectsDir)
      rmSync(filePath)

      scanTranscripts(db, projectsDir)

      expect(calls()).toEqual([])
    })

    it('drops a call removed from a rewritten transcript', () => {
      const filePath = writeTranscriptFile(projectDir, 'sess-1', [
        metaLine(),
        mcpCallLine('toolu_1', 'mcp__github__list'),
        mcpCallLine('toolu_2', 'mcp__github__get')
      ])
      scanTranscripts(db, projectsDir)
      writeFileSync(
        filePath,
        linesToJsonl([metaLine(), mcpCallLine('toolu_2', 'mcp__github__get')])
      )

      scanTranscripts(db, projectsDir)

      expect(calls().map((row) => row.tool_use_id)).toEqual(['toolu_2'])
    })

    // Claude Code deletes expired transcripts all the time, so this has to stay cheap (#101).
    it.each(['rewritten', 'deleted'])(
      'reads only transcripts that hold a replay after another is %s',
      (change) => {
        const project = join(projectsDir, 'project-a')
        const everyKind = (sessionId: string, suffix: string): Record<string, unknown>[] => [
          metaLine({ sessionId }),
          skillInvocationLine({ sessionId, uuid: `skill-${suffix}` }),
          mcpCallLine(`toolu-${suffix}`, 'mcp__github__list', { sessionId, uuid: `mcp-${suffix}` }),
          assistantUsageLine({
            sessionId,
            uuid: `turn-${suffix}`,
            requestId: `request-${suffix}`,
            message: { ...(assistantUsageLine().message as object), id: `message-${suffix}` }
          })
        ]
        const owner = writeTranscriptFile(project, 'a-owner', everyKind('a-owner', 'shared'))
        writeTranscriptFile(project, 'b-unrelated', everyKind('b-unrelated', 'other'))
        const replay = writeTranscriptFile(project, 'c-replay', everyKind('c-replay', 'shared'))
        writeSubagentTranscriptFile(project, 'b-unrelated', 'agent-other', [
          assistantUsageLine({ sessionId: 'b-unrelated', isSidechain: true, uuid: 'agent-turn' })
        ])
        scanTranscripts(db, projectsDir)
        if (change === 'deleted') rmSync(owner)
        else writeFileSync(owner, linesToJsonl([metaLine({ sessionId: 'a-owner' })]))
        const reads = vi.spyOn(permissions, 'visitAllowedUtf8LinesSync')

        scanTranscripts(db, projectsDir)

        const unchangedReads = reads.mock.calls
          .map(([path]) => path)
          .filter((path) => path !== owner)
        expect([...new Set(unchangedReads)]).toEqual([replay])
        const owners = (table: string): unknown[] =>
          db.prepare(`SELECT DISTINCT session_id FROM ${table} ORDER BY 1`).pluck().all()
        for (const table of ['skill_invocations', 'mcp_tool_calls', 'turn_usage'])
          expect(owners(table)).toEqual(['b-unrelated', 'c-replay'])
      }
    )

    it.each([
      ['skill use', 'MCP call', 'skill_invocations'],
      ['MCP call', 'skill use', 'mcp_tool_calls']
    ] as const)('restores a replayed %s when a kept %s has the same id', (lost, kept, table) => {
      const project = join(projectsDir, 'project-a')
      const lines = {
        'skill use': (sessionId: string) => skillInvocationLine({ sessionId, uuid: 'same-id' }),
        'MCP call': (sessionId: string) =>
          mcpCallLine('same-id', 'mcp__github__list', { sessionId, uuid: `record-${sessionId}` })
      }
      const transcript = (sessionId: string, kind: keyof typeof lines): string =>
        writeTranscriptFile(project, sessionId, [metaLine({ sessionId }), lines[kind](sessionId)])
      const owner = transcript('a-owner', lost)
      transcript('b-other', kept)
      transcript('c-replay', lost)
      scanTranscripts(db, projectsDir)
      rmSync(owner)

      scanTranscripts(db, projectsDir)

      expect(db.prepare(`SELECT session_id FROM ${table}`).pluck().all()).toEqual(['c-replay'])
    })

    it('recovers a replayed call when its first owner no longer holds it', () => {
      const originalFile = writeTranscriptFile(projectDir, 'z-original', [
        metaLine({ sessionId: 'z-original' }),
        mcpCallLine('toolu_1', 'mcp__github__list', { sessionId: 'z-original' })
      ])
      writeTranscriptFile(projectDir, 'a-replay', [
        metaLine({ sessionId: 'a-replay' }),
        mcpCallLine('toolu_1', 'mcp__github__list', { sessionId: 'a-replay' })
      ])
      const readDirectory = permissions.readAllowedDirectory
      const directoryOrder = vi
        .spyOn(permissions, 'readAllowedDirectory')
        .mockImplementation((path) =>
          path === projectDir
            ? { status: 'ok', entries: ['z-original.jsonl', 'a-replay.jsonl'] }
            : readDirectory(path)
        )
      scanTranscripts(db, projectsDir)
      expect(calls()).toEqual([
        { tool_use_id: 'toolu_1', session_id: 'z-original', agent_id: null }
      ])
      directoryOrder.mockRestore()
      writeFileSync(originalFile, linesToJsonl([metaLine({ sessionId: 'z-original' })]))

      scanTranscripts(db, projectsDir)

      expect(calls()).toEqual([{ tool_use_id: 'toolu_1', session_id: 'a-replay', agent_id: null }])
    })
  })
})
