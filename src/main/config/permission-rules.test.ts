import { describe, expect, it } from 'vitest'
import type { PermissionList, SettingsScope } from '../../shared/config-inspector'
import { permissionRows, type PermissionInput } from './permission-rules'

function rule(
  list: PermissionList,
  value: unknown,
  scope: SettingsScope = 'user'
): PermissionInput {
  return { list, value, scope, path: `/${scope}` }
}

describe('permissionRows', () => {
  it('lists rules in the order Claude Code checks them, whichever file holds them', () => {
    const rows = permissionRows([
      rule('allow', 'Read', 'local'),
      rule('ask', 'Edit', 'project'),
      rule('deny', 'WebFetch', 'user')
    ])
    expect(rows.map((row) => [row.list, row.rule, row.path])).toEqual([
      ['deny', 'WebFetch', '/user'],
      ['ask', 'Edit', '/project'],
      ['allow', 'Read', '/local']
    ])
  })

  it.each([
    ['the same rule', 'Bash(git push)', 'Bash(git push)'],
    ['the whole tool', 'Bash', 'Bash(git push)'],
    ['the whole tool with a star', 'Bash(*)', 'Bash(git push)'],
    ['a prefix', 'Bash(git *)', 'Bash(git push)'],
    ['the older prefix form', 'Bash(git:*)', 'Bash(git push)'],
    ['every tool', '*', 'Bash(git push)'],
    ['every MCP tool', 'mcp__*', 'mcp__github__create_issue'],
    ['a whole MCP server', 'mcp__github', 'mcp__github__create_issue']
  ])('marks an allow rule overruled by a deny of %s', (_case, deny, allow) => {
    const row = permissionRows([rule('deny', deny, 'user'), rule('allow', allow, 'local')])[1]
    expect(row.overlaps).toEqual([{ list: 'deny', path: '/user', rule: deny, extent: 'overruled' }])
  })

  it('says only "possible" where the earlier rule matches part of it', () => {
    const [, row] = permissionRows([rule('deny', 'Bash(git push *)'), rule('allow', 'Bash(git *)')])
    expect(row.overlaps.map((overlap) => overlap.extent)).toEqual(['possible'])
  })

  it('reports no overlap between unrelated commands or tools, or with a later list', () => {
    const rows = permissionRows([
      rule('deny', 'Bash(rm *)'),
      rule('deny', 'Read(./.env)'),
      rule('allow', 'Bash(npm test)'),
      rule('allow', 'Bash(rmdir x)')
    ])
    expect(rows.flatMap((row) => row.overlaps)).toEqual([])
  })

  it('points out a shell tool allowed with no command, and only there', () => {
    const rows = permissionRows([
      rule('deny', 'Bash'),
      rule('allow', 'PowerShell(*)'),
      rule('allow', 'Read')
    ])
    expect(rows.map((row) => row.notes)).toEqual([[], ['allows-every-command'], []])
  })

  it('says a project allow rule waits for trust, and a project deny does not', () => {
    const rows = permissionRows([
      rule('deny', 'Read', 'project'),
      rule('allow', 'Edit', 'project'),
      rule('allow', 'Edit', 'user')
    ])
    expect(rows.map((row) => row.notes)).toEqual([[], ['waits-for-trust'], []])
  })

  it.each([['Bash(ls) x'], ['Bash(ls'], [''], [7], [{ tool: 'Bash' }]])(
    'keeps %j as a rule it cannot read, and claims nothing about it',
    (value) => {
      const rows = permissionRows([rule('deny', 'Bash'), rule('allow', value)])
      expect(rows[1]).toMatchObject({ notes: ['unrecognized'], overlaps: [] })
    }
  )

  it('never repeats a secret held in a rule, its own or the one it overlaps', () => {
    const secret = 'Bash(deploy --token SENTINEL)'
    const rows = permissionRows([rule('deny', secret), rule('allow', secret)])
    expect(rows[1].overlaps).toHaveLength(1)
    expect(JSON.stringify(rows)).not.toContain('SENTINEL')
  })
})
