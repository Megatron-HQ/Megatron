import { describe, expect, it } from 'vitest'
import { marketplaceIssueUrl } from './marketplace-issue-url'

describe('marketplaceIssueUrl', () => {
  it.each([
    'acme/plugins',
    'Acme-Corp/claude.plugins_v2',
    // Enterprise Managed User accounts carry an underscore and their company's short code.
    'octocat_acme/plugins',
    'a/b',
    'acme/.github',
    `${'o'.repeat(39)}/${'r'.repeat(100)}`
  ])('opens a new, blank issue in %s', (repo) => {
    expect(marketplaceIssueUrl(repo)).toBe(`https://github.com/${repo}/issues/new`)
  })

  it.each([
    ['no repository', null],
    ['an empty string', ''],
    ['an owner alone', 'acme'],
    ['a missing owner', '/plugins'],
    ['a missing name', 'acme/'],
    ['an extra segment', 'acme/plugins/settings'],
    ['a full URL', 'https://github.com/acme/plugins'],
    ['an SSH address', 'git@github.com:acme/plugins'],
    ['a parent-folder name', 'acme/..'],
    ['a current-folder name', 'acme/.'],
    ['a parent-folder owner', '../plugins'],
    ['a query', 'acme/plugins?title=x'],
    ['a fragment', 'acme/plugins#x'],
    ['an encoded slash', 'acme/plugins%2Fx'],
    ['a backslash', 'acme\\plugins'],
    ['surrounding spaces', ' acme/plugins '],
    ['a trailing newline', 'acme/plugins\n'],
    ['a letter outside ASCII', 'аcme/plugins'],
    // GitHub never lets a repository name end this way, so the page would not exist.
    ['a .git suffix', 'acme/plugins.git'],
    ['an owner starting with a hyphen', '-acme/plugins'],
    ['an owner over 39 characters', `${'o'.repeat(40)}/plugins`],
    ['a name over 100 characters', `acme/${'r'.repeat(101)}`]
  ])('gives no URL for %s', (_label, repo) => {
    expect(marketplaceIssueUrl(repo)).toBeNull()
  })
})
