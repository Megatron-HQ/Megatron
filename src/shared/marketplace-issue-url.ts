// GitHub's own naming rules. An underscore in the owner marks an Enterprise Managed User account.
const OWNER = /^[a-z0-9][a-z0-9_-]{0,38}$/i
const REPOSITORY_NAME = /^(?!\.{1,2}$)(?!.*\.git$)[a-z0-9._-]{1,100}$/i

// `repo` comes from known_marketplaces.json, a file anything on the computer can write, so only an
// exact `owner/repo` ever becomes part of a link. The link carries nothing about the user's setup.
export function marketplaceIssueUrl(repo: string | null): string | null {
  const [owner, name, ...extra] = repo?.split('/') ?? []
  if (owner === undefined || name === undefined || extra.length > 0) return null
  if (!OWNER.test(owner) || !REPOSITORY_NAME.test(name)) return null
  return `https://github.com/${owner}/${name}/issues/new`
}
