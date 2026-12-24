# Skill scanner

Owns which directories count as skill sources, how they are walked, and how a `SKILL.md` is parsed,
token-estimated, and linted. `CLAUDE.md` stays authoritative for repo-wide decisions; the decisions
below are locked here.

Implementation: `src/main/ingest/` (`skills-scanner.ts`, `project-discovery.ts`, `git-repos.ts`,
`plugin-registry.ts`, `plugin-components.ts`, `skill-parser.ts`) and `src/main/linter/`.

## Locked decisions

| Area                            | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Skill sources                   | Three: global (`~/.claude/skills`), project (`<repo>/.claude/skills`), plugin (each `~/.claude/plugins/installed_plugins.json` entry's `installPath`, probed for both `installPath/skills/<name>/SKILL.md` and a root `installPath/SKILL.md`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Plugin skills are read-only: an update overwrites them. The two plugin shapes are a disk probe, not a manifest read, because `plugin.json`'s declared `skills` path doesn't match the installed cache: Claude Code's installer normalizes container-style plugins to a top-level `skills/`, and leaves single-skill root plugins (e.g. [blader/humanizer](https://github.com/blader/humanizer), `"skills": ["./"]`) as-is                                                                                                                    |
| `.agents/skills/`               | **Never** scanned. Permanently out of scope, not a v1 cut                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | It's a Codex convention, not a Claude Code artifact. Real repos carry both (`Portfolio/` has 11 same-named, diverged skills in each), so "Megatron missed a skill" is often the `.agents/` copy. This repo's own `.agents/skills/` mirror (`CLAUDE.md`) is unrelated housekeeping                                                                                                                                                                                                                                                            |
| Symlinked skill dirs            | A link that is part of the user's own setup is followed to wherever it points: a top-level entry of `~/.claude/skills` (or of its `synced/`), `~/.claude` itself, a Tier 1 root, `settings.json`, `history.jsonl`, `~/.claude.json`. Every other link, inside repos, plugin content, or a skill's own folder, is followed only when its canonical target is also approved. Approval is recomputed from the link's own path at each read. A project skill linked outside its repo yields a `link_unapproved` scan issue naming the target                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Orca and `npx skills` keep real files in `~/.agents/skills/` and link them into `~/.claude/skills/`; dotfiles setups link `settings.json` or all of `~/.claude`. Claude Code loads all of these, so the 2026-10-10 rule that required an approved target for every link hid them (a denied `settings.json` hid every skill). Reading through such a link is not scanning `.agents/skills/` as a source. Don't re-harden this without reading `permissions.setup-links.test.ts`. Threat model: [security-hardening.md](security-hardening.md) |
| `synced/`                       | A reserved folder name (any capitalization) at any global or project root; it is never itself a skill. A child with its own `SKILL.md` is a skill (`is_synced = 1`, `source_type 'global'`, bare name). Any other child is a claude.ai sync bucket, one per account (`synced/<organizationUuid>_<accountUuid>/` holding `manifest.json`, dot-prefixed staging folders and markers): its children are skills named `anthropic-skills:<name>`, as Claude Code calls them, also `is_synced = 1`. Only the signed-in account's bucket counts (`.claude.json` `oauthAccount`), the same rule for synced plugins; another account's folder is swept like a deleted one, and with no signed-in account every bucket counts. Claude.ai-synced Cowork plugins live in `plugins/synced/<bucket>/<plugin>~g<n>/skills/<skill>/` outside `installed_plugins.json`: plugin skills named `<plugin>:<skill>`, `plugin_name = '<plugin>@synced'`, with no registry row                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | [Claude Code docs](https://code.claude.com/docs/en/skills) describe `~/.claude/skills/synced/`. The bucket layout, the `anthropic-skills:` namespace and the synced plugin layout were verified against real `~/.claude` and transcripts 2026-12-13 (Claude Code 2.1.346); the scanner previously read one level too shallow and indexed none of them. Synced plugins get no Plugins-page row because `claude plugin` doesn't manage them                                                                                                    |
| Nested `.claude/skills/`        | Every `.claude/skills` below a granted repo counts, and shares the owning repository's `projectRoot`. A child `.git` directory, submodule, or separate-git-dir `.git` file starts an independent repository (own settings, usage scope, and collision namespace), so a grant can cover a folder of several repos. A git worktree is not a repository of its own: only its Canonical Checkout contributes skills, so a worktree found under a grant is neither listed, scanned, nor walked into (branch-only skills show once merged). A directly granted worktree stands in while its Canonical Checkout isn't inventoried, first by path when several are. A bare repository contributes skills from its Canonical Checkout. A folder its checkout's ignore rules exclude (`.gitignore` files and `info/exclude`) is not walked, unless a Claude Code session ran inside it or it is granted directly; see [Gitignored folders](#gitignored-folders). See [Usage project identity](data-model.md#usage-project-identity) for checkout selection and bare containers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | [Claude Code docs](https://code.claude.com/docs/en/skills): a monorepo package's own `.claude/skills/` loads even when the session started at the repo root. Invocation counts scope by `sessions_meta.cwd` under `project_root`, so packages must share their repo's root                                                                                                                                                                                                                                                                   |
| Nested-skill name qualification | `skills.name` holds a nested skill's bare name unless it collides with another same-named skill in the same repo; then it becomes `<posix-dir-from-repo-root>:<name>` (e.g. `apps/web:deploy`), forward-slashed on every OS. A colliding root-level skill keeps its bare name                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Verified with three headless `claude -p` invocations (nested, no collision → bare; nested, colliding → qualified; root, colliding → bare). `skill_invocations` joins on this text with no FK, so it must match what Claude Code records. Two colliding nested skills with no root-level one follow by extrapolation, not independently verified                                                                                                                                                                                              |
| Disabled skills                 | Read from `~/.claude/settings.json` and project settings. A plugin skill's `disabled_reason` comes from `enabledPlugins` at user scope. A global/project skill's `skillOverrides`: `off` → `disabled_reason = 'override'`; `user-invocable-only` → `model_invocable = 0`; `name-only` stays fully counted (a known residual: excluding it needs a name-token estimator). Project skills get the full `local > project > user` merge; global skills user scope only. A plugin skill's `model_invocable` comes from frontmatter `disable-model-invocation: true` only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Verified against [discover-plugins](https://code.claude.com/docs/en/discover-plugins.md), [skills](https://code.claude.com/docs/en/skills.md), and [settings-reference](https://code.claude.com/docs/en/settings-reference.md). User scope only for plugin/global skills is structural: those rows have `project_root = NULL`, one row total, so they can't represent "disabled in project X only"                                                                                                                                           |
| Plugin components               | Each install's agents, commands, MCP servers, hooks, and LSP servers are read from disk with Claude Code's own resolution rules, verified against [plugins-reference](https://code.claude.com/docs/en/plugins-reference.md) and [plugins/components](https://code.claude.com/docs/en/plugins/components.md) 2026-11-11. The `agents` and `commands` manifest keys **replace** their default dir; `hooks`, `mcpServers`, and `lspServers` **merge** with `hooks/hooks.json`, `.mcp.json`, and `.lsp.json`, a later server name replacing an earlier one. Default `agents/` and `commands/` scans are recursive, each subfolder a `:` name segment; a manifest-listed agent file drops its subfolders, and its frontmatter `name` (≤256 chars) replaces only the file segment. Only `.md` files load. `.mcp.json` and referenced MCP files may wrap the map in `mcpServers` or not; a hooks file needs the `hooks` wrapper, an inline manifest object doesn't. An `.mcpb`/`.dxt` bundle is named by its extracted `manifest.json` (`.mcpb-cache/<md5(declared source)[0:8]>.metadata.json` → `extractedPath`, read from the Claude Code 2.1.322 binary), else its file stem. A marketplace entry is the manifest when `plugin.json` is absent; with one, a strict entry (the default) appends `agents`/`commands`, and entry `mcpServers`/`lspServers` merge either way. Paths that escape the plugin root or don't exist are skipped. MCP rows keep only the transport plus URL host or command basename. The same resolver feeds `skills.hook_events` | `claude plugin details` is wrong: it reports vercel@claude-plugins-official as "Agents (0)" while Claude Code loads its three manifest-listed agents. Marketplace entries matter: typescript-lsp declares its LSP server only there (`strict: false`, no `plugin.json`). MCP configs in the wild inline credentials in args, env, headers, and URLs                                                                                                                                                                                          |

## Skill name precedence

Verified against [code.claude.com/docs/en/skills](https://code.claude.com/docs/en/skills) ("Where
skills live") 2026-08-16. When two skills share a name, Claude Code picks by source: enterprise,
then personal (global), then project. A personal skill wins over a same-named project skill in every
project, so the project one is unreachable while the personal one exists. A synced skill directly
under `synced/` is the exception: a non-synced project skill outranks it. A bucket skill is called
`anthropic-skills:<name>`, so like a plugin skill it can't collide with any other skill.

Plugin skills are exempt: they're namespaced `plugin-name:skill-name`, so they can't collide with any
other skill. `docs/data-model.md` builds invocation attribution on this precedence.

## Gitignored folders

Verified 2026-12-19 (Claude Code 2.1.353, headless, #92) with a repository whose `.gitignore` lists
`.qa/`, a separate git clone at `.qa/clone/` holding `ignored-probe`, and an unignored package
`pkg/` holding `pkg-probe` as a control:

- Started at the parent repository, `/context` lists neither nested skill at startup.
- Started at the parent, reading a file in each folder and then taking another turn still loads
  neither: the turn's skill listing holds only the parent's own skill. The control not loading
  means this run cannot show that the ignore rule is what decides it, only that a parent session
  never reached the ignored clone's skills.
- Started inside `.qa/clone/`, `/context` lists `ignored-probe`: a folder someone works in
  contributes its skills.

The control contradicts the "Nested `.claude/skills/`" decision's claim that a package's skills load
from a session started at the repository root; that claim was verified on an earlier build and is
not re-decided here.

**Locked (#87):** discovery does not walk into a folder the owning checkout ignores, so a clone or
backup in an ignored scratch folder no longer lists as its own repository with duplicate skills.

- Rules: each `.gitignore` the walk passes inside a checkout, and the checkout's `info/exclude`
  (through a `.git` file for a separate git dir, and in the common git dir for a linked worktree),
  with Git's precedence: a deeper file overrides a shallower one. Case follows the checkout's
  `core.ignorecase` (false when unset, the platform's default when the config can't be read). A
  nested repository starts over with its own rules; no `.gitignore` outside a checkout applies.
  Only real directories are matched, since Git treats a link as a file. A `core.worktree`
  checkout with no `.git` of its own gets no rules: it is recognized only after its walk.
- Not read: global excludes (`core.excludesFile`, `~/.config/git/ignore`), which sit outside every
  permission tier. A folder only they ignore is still listed; Hide from Megatron covers it.
- Still walked: a folder holding the working directory of a Claude Code session (the index and the
  usage archive, read after this Scan's transcript pass) or a direct grant, so a grant keeps the
  repository around it as its owner. When the session folders can't be read, nothing is left out.
  An inventory-only Scan reads the sessions already imported, so a session newer than the last full
  Scan counts from the next one.
- A repository's own `.claude/` is never matched: it is read, not walked. A worktree under an
  ignored folder keeps its link, which comes from its repository's admin dir.
- Skills already indexed inside an ignored folder leave the index as a hidden project's do, also
  a package's that its enclosing repository owns, and a cached catalog entry there isn't restored
  even when unreadable. An ignored folder counts nothing against the 50,000-directory budget.
- An unreadable or oversized (over 256 KiB) rule file counts as no rules: a wrongly hidden project
  costs more than a duplicate one.

## Scan integrity

Unreadable is not deleted. Every scanner and the discovery walk hold to this:

- An unavailable read (a skill file, a plugin's component files, settings, a project directory, an exhausted discovery budget)
  keeps the cached rows and reports a partial scan. Readable siblings still refresh.
- Cached rows are removed only when a child is confirmed missing beneath a readable parent. An
  unreadable or offline grant is no evidence about its children; an individually granted missing
  folder stays saved with its cached data.
- A malformed plugin registry entry keeps the affected identity; an unavailable marketplace or
  enablement snapshot keeps the previously known values.
- A scan never grants a location, guesses a moved project's new path, rewrites Claude's plugin
  registry, or moves historical usage to a guessed project identity.
- The repository catalog is derived metadata in the private preferences cache. It never grants
  access.

## Frontmatter parsing

The scanner and the linter both read `SKILL.md` frontmatter, for different purposes:

- **Scan time is best-effort.** A malformed `SKILL.md` still gets a `skills` row (directory name as
  `name`, `NULL` description); one bad skill never fails the scan.
- **Lint time is authoritative.** The linter re-parses each `SKILL.md` to produce rule-tagged
  findings, so the `skills` table holds no linter-only error state.
- **Parser: the `yaml` package.** A hand-rolled `key: value` splitter was rejected: it is permissive
  by construction, can't tell malformed frontmatter from simple frontmatter, and so defeats the
  "missing or malformed" rule.

## Token estimation

`est_listing_tokens` / `est_body_tokens` are `Math.round(text.length / CHARS_PER_TOKEN)` with
`CHARS_PER_TOKEN = 3`, an empirical calibration (2026-08-24): against Claude Code's own `/context`
per-skill counts across 25 skills, the binary's chars/4 averaged 74.6% of the real number
(`4 × 0.746 ≈ 3`).

Rejected: third-party tokenizers (Anthropic's token-counting docs: "Any estimate from tiktoken,
gpt-tokenizer, or similar is wrong for Claude"), and the `count_tokens` API, which would add a
network dependency and credentials to an offline, sub-second scan.

Four details any estimator must match:

- `Math.round`, not floor or ceil.
- JS string length, not UTF-8 byte length.
- A `null` description estimates `name` alone, not `name + ' '`.
- The description is capped at 1,536 chars before counting (the binary's
  `skillListingMaxDescChars`), or the estimate overstates long descriptions.

Re-checked 2026-12-15 (Claude Code 2.1.348): across the same 27 enabled global and plugin skills,
the estimate summed to 5,728 and `/context` to about 5,860 (98%).

`1536` is undocumented detail from one build of Claude Code, not a public contract.

## Skill listing budget

Claude Code budgets its skill listing (`skillListingBudgetFraction`, default `0.01`). Over budget it
keeps every skill but lists the least-used ones by name only. Verified with free `/context` runs on
2026-12-15 (Claude Code 2.1.348), passing the fraction through `--settings`:

- At `0.01`, the 8.4K-token listing (5.9K the user's, 2.5K built-in) was not stripped, on a 1M
  window and on a 400K one.
- At `0.005`, the same 4 skills were stripped on both windows; at `0.0025`, all 27. So the budget
  does not follow the session's context window, and no current model has the 200K window the
  binary's `contextWindow × 4 × fraction` chars suggested.
- Built-in skills kept their descriptions in every run.
- A stripped skill's `/context` row drops to the `< 20` bound.

**Locked:** the over/under verdict comes only from `/context` (`composeContextBudget` in
`src/main/skill-listing-budget.ts`): a scanned skill is stripped when its row shows a `< N` bound
while Megatron estimates it at 40 tokens or more, which a naturally tiny skill never reaches. A row
matches a skill by name (a synced skill is listed under its bare name) and by its Source label, and
an ambiguous row matches nothing. Without a `/context` run this launch, the sidebar shows the
estimate with no verdict.

Rejected: a predicted limit from the window and `skillListingBudgetFraction`. The formula already
changed under Megatron once, and the setting merges across managed, user and project scopes that
`/context` resolves for free.

## Linting

All rules are static; no API key.

| Rule                                  | Certainty                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Missing or malformed YAML frontmatter | Deterministic                                                                                                                                                                                                                                                                                                                                    |
| Empty or missing `description`        | Deterministic                                                                                                                                                                                                                                                                                                                                    |
| Exact-name collision                  | Deterministic                                                                                                                                                                                                                                                                                                                                    |
| Broken file path in the skill body    | Heuristic: a regex over the body; false positives and negatives are both possible                                                                                                                                                                                                                                                                |
| MCP server missing from user config   | Heuristic in finding the `mcp__<server>__` reference. The lookup is the index's MCP servers (`docs/mcp-servers.md`): user, plugin, connector, and seen servers everywhere, local and project ones for that project's skills, matched by longest prefix. A `claude_ai_` reference is never flagged: a connector lives in the account, not on disk |

Shadow detection lives outside `lint_findings`. A project skill shadowed by a same-named global
skill is dead; two same-named project skills in different repos both work and are informational
only. Shadowing is a live query (`shadowed_by_skill_id`) that the collision rule reads, rather than
a flat `GROUP BY` that can't tell the two apart.

## Not in scope

| Item                                                   | Why not                                                                                                                                                                                     | Revisit when                                                                                                            |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| In-app skill editing                                   | The only write surface on files Claude Code executes; a bug corrupts a skill. `references/skills-manager`'s `audit_log.rs` is the template if built                                         | The read-only inventory shows repeat weekly use                                                                         |
| Content-hash change detection                          | Plugin update checks are a version-string compare against the marketplace; nothing needs a "modified since last scan" signal                                                                | Same trigger as in-app editing. Reuse `references/skills-manager`'s `content_hash.rs` ignore list                       |
| Semantic linter (unclear triggers, overlapping skills) | Needs an LLM call: an API key and per-scan cost                                                                                                                                             | The deterministic linter is stable and trusted                                                                          |
| Fork-a-plugin-skill escape hatch                       | Adds a "diverged copy" model for one edge case                                                                                                                                              | Update plus Report ([#14](https://github.com/Megatron-HQ/Megatron/issues/14)) proves insufficient for abandoned plugins |
| Plugin token-cost split                                | The Plugins page lists each plugin's components (see Plugin components) but not what each one costs in context; that needs per-component token estimates Claude Code doesn't expose offline | Component lists prove insufficient for judging a plugin's real footprint                                                |
| Acting on an ungranted project/local install           | Without the folder grant the project's settings are unreadable, so status is Unknown and Enable/Disable would toggle a switch Megatron can't read                                           | Granting the folder proves to be friction users resent for an action they already confirmed                             |
| Built-in skills as a fourth source                     | **Cut**, not deferred: not user-managed state (no file, nothing to lint, no version)                                                                                                        | Not revisited                                                                                                           |
