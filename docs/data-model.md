# Data model

Owns Megatron's two SQLite files: the index (`megatron.db`, a disposable derived cache) and the
usage archive (`usage-history.db`, which can never be rebuilt). Covers the driver, the invariants
the schema encodes, plugin identity, and the resource contract. `CLAUDE.md` stays authoritative for repo-wide decisions;
the decisions below are locked here.

Table shapes and per-column notes live in `src/main/db/schema.sql` and `usage-archive.ts`.

## Locked decisions

| Area                     | Decision                                                                                                                                                                                                                                                                                                                      | Why                                                                                                                                                                                                                                                                                                                                                |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Store                    | Embedded SQLite                                                                                                                                                                                                                                                                                                               | The data is relational (a skill has many invocations; an invocation belongs to a session). Single-file and serverless fits local-first and makes "delete my index" a literal `rm`. Rejected: Postgres/MySQL (need a daemon), DuckDB (solves a columnar-analytics scale this app doesn't have)                                                      |
| SQLite driver            | `better-sqlite3`, not `node:sqlite`                                                                                                                                                                                                                                                                                           | `node:sqlite` is still experimental: the wrong risk for the core data layer. `better-sqlite3` ships N-API prebuilds                                                                                                                                                                                                                                |
| `skill_invocations` join | Text `skill_name`, **no FK** to `skills.id`                                                                                                                                                                                                                                                                                   | Invocations reference skills no scan will find (built-ins, deleted skills, ungranted repos), so the join is best-effort at query time                                                                                                                                                                                                              |
| Plugin identity          | Composite `name@marketplace`, not bare name                                                                                                                                                                                                                                                                                   | `installed_plugins.json` keys plugins this way                                                                                                                                                                                                                                                                                                     |
| Plugin → install         | One-to-many, keyed by `scope` and `project_path` as well as `install_path`                                                                                                                                                                                                                                                    | `installed_plugins.json` values are arrays, and `installPath` is version-addressed, so one plugin at one version installed for two scopes or two projects shares a path                                                                                                                                                                            |
| Marketplace repo         | Read from `known_marketplaces.json`, not `installed_plugins.json`                                                                                                                                                                                                                                                             | It resolves a plugin's GitHub repo for the Report deep-link ([#14](https://github.com/Megatron-HQ/Megatron/issues/14))                                                                                                                                                                                                                             |
| Index schema changes     | `openIndex()` stamps a fingerprint of `schema.sql` and the active Claude Code config folder into `PRAGMA user_version`; on a mismatch it deletes `megatron.db` (and its `-wal`/`-shm`/`-journal`) and the startup scan repopulates it. Any edit triggers it, comments included, and so does a launch on another config folder | The index is 100% derived from `~/.claude/`, so deleting it loses nothing, and a shipped user can't be told to run `db:reset`. A false rebuild costs one sub-second rescan; a missed one ships an index that doesn't match the code. Rejected: in-place `ALTER`/rebuild migrations, ~100 lines of the riskiest data-layer code to save that rescan |
| Index open order         | Main opens the index before the scan worker does                                                                                                                                                                                                                                                                              | The worker takes its path from main, so it never sees a half-rebuilt file                                                                                                                                                                                                                                                                          |
| Folder grants            | Live in `preferences.json` (`grantedFolders`), not the index                                                                                                                                                                                                                                                                  | A rebuild must never cost a re-grant                                                                                                                                                                                                                                                                                                               |
| Hidden folders           | Live in `preferences.json` (`hiddenProjects`), not the index, and survive `db:reset`. The scan worker takes them as input, like grants, and leaves every plugin install, MCP project group, discovered project and skill root in or below a hidden folder out of the index. Usage keeps their sessions and cost               | Filtering at query time or in the renderer would leave the SQL rollups (`projectCount`, `warnings`, `disabled_reason`, findings, sidebar nodes) counting rows nobody can see; leaving them out of the derived index keeps every rollup consistent with no query change. Deleting Claude Code's records would break the CLI-only write rule         |

## External file shapes

Verified against real `~/.claude`:

- `plugins/installed_plugins.json` is a wrapper, `{ "version": 2, "plugins": { … } }`, mapping each
  `name@marketplace` key to an **array** of installs, each
  `{ scope, installPath, projectPath, version, installedAt, lastUpdated, gitCommitSha }`. `version`
  can be the literal string `"unknown"`. `scope` is `user`, `project`, or `local`; the last two carry
  `projectPath`. `installPath` is `cache/<marketplace>/<plugin>/<version>`.
- `plugins/known_marketplaces.json` maps each marketplace name to
  `{ source: { source, repo }, installLocation, lastUpdated }`. A marketplace added by its GitHub
  address has `{ source: "git", url }` and no `repo` (Claude Code 2.1.358, 2026-12-27).
- Plugin enablement (`enabledPlugins`) and `skillOverrides` resolve `local > project > user`: user is
  `~/.claude/settings.json`, project is the repo's committed `.claude/settings.json`, local is that
  developer's `.claude/settings.local.json`.
- Since Claude Code 2.1.211, `settings.local.json` lives at the repository root, and for a worktree at
  its main checkout's root. It stays in the folder the session starts in on Windows, outside a
  repository, and when the root is the home folder or belongs to another user. A file left in the
  starting folder is still read, below the root's. `settings.json` always comes from the starting
  folder. From [settings](https://code.claude.com/docs/en/settings.md) (2026-12-30), not yet seen on
  a real Mac. A main checkout that isn't granted leaves the project's own files deciding, and the
  Scan asks for that folder; a repository above a granted subfolder can't be seen at all.
- `history.jsonl` is capped by Claude Code's `cleanupPeriodDays` prune (~30 days by default).

## Index invariants

**Natural keys are the rescan strategy.** `skills` and `sessions_meta` upsert on `source_path` /
`session_id`. Deletion is scoped per root: only rows whose parent directory is a root passed to this
scan, and unseen this pass, are removed. A `source_type`-wide delete was rejected because two
project roots share a `source_type`, so rescanning one repo would sweep the other's skills. The same
reconciliation removes a deleted transcript's invocations, so `args_text` never outlives its source.
`skill_invocations` are immutable events, deduped on the transcript line's `uuid`.

**`prompt_history` is a mirror, not an accumulator.** It is wiped and reloaded from
`history.jsonl` each scan, carries no prompt text, and has no FK (its sessions outlive transcript
pruning). A failed read keeps the last good rows. Long-range history is the usage archive's job.

**Usage stats are computed live, never stored.** `total_invocations`, `last_invoked_at`,
staleness, the context budget, and every Usage aggregate are queries at read time. A stored
counter would need upkeep on every insert and delete, and could drift.

**Claude Code's own counter is a fallback, never a sum.** `claude_skill_usage` mirrors
`.claude.json` `skillUsage` (lifetime `usageCount`, `lastUsedAt`) each full Scan; Claude Code keeps it
after it prunes transcripts, so it covers uses from before Megatron's history. It is keyed by name
alone, so it speaks only for a skill row whose name no other row carries, and the UI shows it only
where Megatron has no use of its own, labeled as Claude Code's. It is never added to Megatron's
count: Claude Code dedupes uses inside a 60-second window and counts uses Megatron may also hold.

**Skill name collisions.** Two same-named skills are always two rows (`source_path` is the
identity). A use whose recorded folder (`skill_path`, `docs/transcript-ingest.md`) is a row's
`source_path` belongs to that row alone, compared with separators, trailing separators and Windows
case normalized. Only a use with no matching folder falls back to Claude Code's precedence
(`docs/skill-scanner.md`):

- A project skill shadowed by a same-named global skill can't fire now: no name-matched use counts
  for it, and `shadowed_by_skill_id` points at the global row. Uses its own folder recorded, from
  before the global one existed, still count for it.
- A claude.ai-synced global copy is the lowest priority: any same-named non-synced skill shadows
  it, and it never shadows a non-synced project skill.
- A non-shadowed project skill counts only sessions whose `cwd` is under its own `project_root`,
  matched with `substr`, not `LIKE`, because `_` and `%` are literal in real paths. With nested
  repositories, an invocation belongs to the deepest matching root. Windows comparisons normalize
  separators, casing, and trailing separators; POSIX paths stay case-sensitive.
- Nested project skills are never a shadowing relationship: both stay reachable, and
  `skills.name` already carries the name Claude Code records (bare or directory-qualified).
- Global and plugin skills are unscoped by name.
- `SKILLS_WITH_USAGE_SELECT` ("which row shadows this one") and the Usage Skills panel's
  name-to-row resolution ("which row wins this name": global > project > synced) encode the same
  precedence twice; change both together.

**Cost rows are stored as parsed; aggregates read lineages.** `session_cost` mirrors each file's
counter. After every scan `rebuildCostLineages` derives `cost_lineage` (each session's priced head),
`lineage_cost`, and `lineage_model_cost` (each head's exact lineage spend), and every dollar or
token aggregate, the skill-cost allocation, and the archive read those, never raw counters. See
`docs/usage-analytics.md`, hazard 3, for the rule.

**Plugin enablement can be unknowable.** A project/local install's settings live under a Tier 2
root, readable only once granted. The scanner never guesses: `disabled_reason` stays `NULL`, and
`enablement_known` is derived at read time through `isPathAllowed()` so it can't go stale when a
grant changes between scans. Granting or revoking a folder rescans the plugin registry too.
Management actions go through the `claude plugin` CLI; `plugin_registry` stays a read-only scan
cache.

**Plugin update availability resolves offline.** `available_version` comes from local marketplace
caches only, with zero network requests during a scan. A marketplace `installLocation` outside
`~/.claude/plugins/` stays unresolved until its folder is granted: a manifest is never an implicit
permission grant. A moving branch ref like `main` is not a version, so without a commit SHA the
result is `NULL`.

## Resource contract

What skills, agents, plugins and MCP servers share, in types and helpers rather than a framework:
`src/shared/resource.ts` (identity, scope, read status, finding), `src/main/ingest/read-status.ts`
(a read's result as a status and a `ScanIssue`) and `src/shared/navigation-target.ts` ("open this").
Each type keeps its own scanner, tables, precedence and detail page.

- **A key outlives the index.** Anything stored about a resource uses `ResourceRef.key`, never a row
  id, which a rebuild reassigns. A global or project skill's key is its folder: Windows case
  and separators don't matter, and a POSIX path is kept as it is. A plugin's is `name@marketplace`,
  and an MCP server's is the id it already has (`docs/mcp-servers.md`). An agent's follows the skill
  rules, with its file in place of the folder (`docs/agents.md`).
- **A plugin skill's key is its plugin plus its name, not its folder,** which holds the version and
  changes on every update. Two installed versions therefore share a key. Code holding a row opens it
  by that row's id; `navigationTargetFor` is for a stored key, and returns null once the resource is
  gone.
- **Missing is an answer, denied is a problem.** A file that isn't there raises no issue. A folder
  Megatron may not read is `needs-access` whether or not the file exists, since it never looked.
- **Out on purpose:** precedence, enablement and approval differ per type and stay with their owners.
  A kind or scope level is added with the scanner that needs it, not before.

To add a type, such as hooks:

1. Read its files through `permissions.ts`, and report failures with `scanIssueForRead`.
2. Add its kind to `ResourceKind`, and a `…Ref` helper whose key comes from what Claude Code calls
   the resource or where the user keeps it. Test one name in two scopes, two repositories with the
   same folder name, and Windows case. For a plugin's own agent or hook, use the plugin's identity.
3. Add a scope helper, with a new `level` only if none fits, and make its findings a
   `ResourceFinding`.
4. Add its variant to `NavigationTarget`, its case to `navigationTargetFor`, and its page to
   `openTarget` in `App.tsx`. The type check catches a missing case in the first, not the second.

## Settings inspector

`src/main/config/` answers which Claude Code setting is in effect for a project and which file it
came from. It reads the settings files when asked and stores nothing: they change at any moment, and
their contents can hold credentials.

- **An answer it can't back is `unknown`, with the reason.** That covers a key missing from
  `settings-catalog.ts`, a file that could change the answer and couldn't be read, and objects set in
  several files where Claude Code doesn't document how they combine.
- **Claude Code's rules come from its documentation** (settings, settings-reference and permissions
  pages, 2026-12-30), not from observing it. Update the catalog and its date together.
- **Not seen, so the UI must say so:** managed settings (#53), `--settings` and other flags, shell
  variables, `~/.claude.json`, and whether the folder is trusted. A local file tracked by git also
  waits for trust; the inspector doesn't check for that.
- **Permission overlaps are facts about the text of two rules**, never a verdict that a rule is
  unsafe. Claude Code checks deny, then ask, then allow, across all files, and a more specific rule
  gains nothing. Only shell patterns are compared closely enough to say one overrules another.
  A cloned repository can bring rules built to be slow, so one report compares a limited amount and
  marks the rest `not-compared`.
- **Nothing leaves the main process unredacted.** Environment values, commands, hooks and marketplace
  entries are never sent, only that they are set. Other text goes through `redact.ts`, which hides a
  word when in doubt. An unlisted key shows its name only. A comparison with the user's own value
  says "same" for text with a hidden part, or for names alone, only when both come from one file.
- **A missing Claude Code folder is `unavailable`,** never an empty report: its files would read as
  missing, which claims they set nothing.
- **The window never supplies the text or file to act on.** Copy and Reveal file name a setting, rule
  or path, and the main process looks it up in a fresh report, so only redacted text reaches the
  clipboard and only that project's own settings files can be shown.

## Hooks inspector

`hook-inspector.ts` lists the hooks that can run in a project: its settings files, the hooks of
plugins installed for it, and the frontmatter of skills and agents. The plugins, skills and agents
come from the index; the hooks themselves are read when asked and never stored, because a command can hold a credential.

- **Hooks add up across sources; none replaces another.** Only one handler repeated in several
  settings files collapses to a single run. `disableAllHooks` follows settings precedence, so a
  project's `false` overrides the user's `true`.
- **A state is a claim about switches, not about trust.** Claude Code holds back every settings hook
  until the folder is trusted, which the inspector doesn't check. A skill's hooks are `after-skill`:
  they register once the skill is used. An agent's are `with-agent`: they run only while it works. An unread file that could decide, or an HTTP allowlist, makes
  the state `unknown`.
- **A plugin's skill loads where its plugin is installed.** Its index row has no project, so
  `hook-owners.ts` takes the projects from the installs that share its folder.
- **An agent's hooks count only where Claude Code would use that agent.** A project's agent replaces
  the user's one with the same name, and hooks in a plugin's agent are ignored, so neither the
  replaced one's nor the plugin's are listed. An agent in a package's own folder replaces the user's
  only for sessions started there, so both are listed.
- **A script is `missing` only if the command certainly runs it:** the program itself, or the first
  file an interpreter is given, with nothing but flags before it. `[ -f x.sh ]` names a file that needn't exist.
- **An unfamiliar event or handler type is not an error.** The lists in `hook-rules.ts` come from the
  hooks reference (2026-12-30) and will fall behind Claude Code.
- **Only the program and script name of a command are sent**, with a flag that more is hidden. An HTTP
  hook sends its origin and header names, a prompt hook only its model. The script path stays in the
  main process, and is checked only where Megatron may read; elsewhere it is `not-checked`.
- **Not seen, so the UI must say so:** managed hooks (#53),
  plugins synced from claude.ai, and hooks added by the SDK or `--settings`.

## Usage project identity

Usage keeps a persistent registry of Project Locations in private `preferences.json`
(`usageProjects`), independent of the index and the live folder catalog. Each Project Location has
a stable ID that survives rediscovery at the same path. Terms (Repo, Project Location, Project
Link, Usage Project) are in `CONTEXT.md`.

- **One writer.** Main's owner (`src/main/project-identity.ts`) is the only code that reads or
  writes `usageProjects`, and it holds the list in memory. Every other reader (the scan worker via
  `workerData`, the renderer via the Usage catalog, main's queries) gets a plain snapshot and asks
  it two questions through `readProjectIdentity` (`src/shared/project-identity.ts`):
  `checkoutOf` for Project Skills (proven Project Links and Claude Code's worktree layout, never
  manual links) and `usageProjectOf` for Usage (every link up to the primary).
- **Reconcile at four moments only:** at startup once grants are restored, when the transcript or
  prompt usage sources finish, when main records a Scan (reconcile, apply the Scan's repo findings,
  reconcile again), and on link/unlink. Reads never write. The renderer's catalog has each
  folder's status as the last Scan's worker found it, because a live look in main freezes the app on
  a lost network drive; only a folder granted since is checked live. Main's own folder pickers still
  look live. An ungranted folder's `missing` always comes from the last Scan's existence check. Scan
  statuses are held in memory and never persisted. A reconcile that changes nothing writes nothing.
- **Persist first.** A write reaches `preferences.json` before memory and the snapshot change, so
  a failed write leaves both as they were. Scan-driven writes log the failure; link and unlink
  errors go back to the renderer.

- A working directory belongs to the deepest retained repository root. Parent-folder activity with
  no owning repository is its own Usage Project. Separate clones are separate Repos: a matching
  name never proves identity.
- **Worktrees belong to their repository's Canonical Checkout** (terms in `CONTEXT.md`). A
  checkout's `.git` file identifies its administrative directory, whose `commondir` identifies
  the shared Git directory. If the admin directory is ungranted, `worktrees/<name>` in the
  pointer is enough to infer its common directory. A repository's reverse `gitdir` pointer
  can prove a link when the checkout is ungranted. If the pointers disagree, the checkout's
  own pointer wins while the admin directory it names exists; once that directory is provably
  gone (a main checkout renamed without `git worktree repair`), the repository's list wins.
  Submodules and their worktrees stay independent regardless of their names.
- A separate Git directory's Canonical Checkout comes from a checkout's `.git` pointer, then
  `core.worktree`, then the parent of a directory named `.git`. An unknown checkout leaves
  the worktree independent. For a bare repo, a worktree on the repo's `HEAD` branch wins
  (including reftable `HEAD`). The fallback keeps the saved checkout if still live, then
  picks the first live worktree by path. A bare container whose `.git` file points to that
  repository shares the canonical worktree's Usage. Its own skills are skipped.
- A canonical transition requires positive checkout evidence from a complete Git index, carried
  separately from catalog rows (a directly granted stand-in is also a repository row). The common
  Git directory's recorded file identity proves continuity even when only one checkout survives.
  An explicit reverse link can establish continuity for older links without a repository identity.
  A former worktree path that now has its own Git repository separates from its former group.
  Genuine transitions keep retired checkouts, location IDs and manual external Usage associations.
  Skill checkout links remain direct to the new Canonical Checkout.
- A listed worktree counts as pruned unless locked when an existing granted folder above it
  shows it gone. A missing grant (an unmounted volume) proves nothing. Outside grants, the
  repository list is the available evidence. Saved Usage links survive pruning and move
  when newer evidence identifies a different checkout. A new link cannot target Git metadata
  or a provably absent checkout. Reconciliation clears saved links into Git metadata and
  removes the former target when it has neither activity nor references.
- The `<repo>/.claude/worktrees/<name>` layout supplies evidence without a filesystem read
  (verified 2026-11-15). This applies to project-local hook folders and excludes the active
  Claude Code Folder and `~/.claude`. Saved links inferred from the excluded layout are
  cleared. Git evidence takes precedence. Jujutsu workspaces and `git-new-workdir` supply
  no Git worktree evidence. Revisit Jujutsu if users report split Usage for one repository.
- Usage stores `linkedTo` in preferences; `worktree: true` marks a proven Project Link, any other
  `linkedTo` is manual. Git evidence also records `worktreeEvidence: "git"` so a proven link
  survives the layout cleanup. Project-skill scoping follows proven links to the Canonical
  Checkout. Usage grouping can also follow the checkout's manual link to another Usage Project.
  Source working directories remain intact. A worktree created and pruned between scans can leave
  no evidence.
- A manual Project Link merges Usage identity only, applied at query time. It never rewrites source
  records, changes skill or plugin ownership, or grants filesystem access, and unlinking restores
  separate totals without deleting anything. Linking has no UI yet; existing links stay intact.
- A changed path or a matching name never proves a move. Missing folders and revoked grants keep
  their identity and links; ungranted Project Locations are never probed.
- Nothing is written into user repositories.
- **Claude app chats.** A Claude desktop chat started without a folder runs in
  `<Claude app data>/scratch-workspaces/<id>/<id>/scratch-YYYY-MM-DD-<hex>`
  (`isClaudeAppScratchPath`). It stays an ordinary Project Location, but the catalog marks it as a chat at
  read time with its title and earliest known start, and grant suggestions skip it: Megatron never
  asks to read Claude's app data. Titles (`sessions_meta.title`: last custom title, else last AI
  title) live in the index only. They are never written to `preferences.json` or the archive,
  which copies explicit columns, so a chat's own words go when its transcript does.

## Projects

`src/shared/project-workspace.ts` says what belongs to one project, for the project page (#123).
`src/main/db/project-activity.ts` adds its sessions and when it was last active.

- **Picked out, never worked out again.** A project's usage is its row in the Usage page's own result,
  and its resources and findings come from the lists the window already has. A second calculation
  could disagree with the first.
- **Resources follow proven links only, usage follows manual ones too** (Usage project identity,
  above). A project the user linked to another keeps its own resources and is still listed, with no
  usage of its own, because the other project counts it.
- **A plain folder owns only what is recorded for that exact folder;** a repository owns everything
  in it down to the next repository.
- **Own or inherited.** Inherited is what the user's own setup brings to every project. What both the
  project and the user have is the project's. Another project's resources are neither.
- **A plugin's skills, agents and servers come from the copy the project uses.** Each version has its
  own folder, and two projects can have different ones. A worktree's own install doesn't replace the
  user's copy, which the main checkout still uses.
- **A hidden project, or one not fully read, has an incomplete list, and says so.** What is still
  known without reading it, such as a plugin installed for it, is listed. `HealthReport.gaps` says
  what the latest scans couldn't read. What can't be tied to another project counts against every
  one; a folder outside every project counts against none. A worktree without access counts, a
  deleted one doesn't. Neither does a link the walk couldn't follow: most lead to a file.
  `HealthReport.problemGaps` adds what the problem checks themselves missed (the lint, a project's hooks), so
  a project is said to have no problems only when nothing could hide one.
- **Its problems are the findings seen in it** (`projectPaths`, `docs/health.md`).
- **A project can turn off a plugin the user installed.** A plugin's row doesn't know that, so the
  settings inspector is asked for the one project being shown.
- **Sessions are counted as on the Usage page:** at least one typed prompt in the period. One that
  moved between two projects counts in both, so projects can add up to more than the total.
  Last active also counts slash commands and responses, so a session that a program keeps using stays
  current. Once its transcript is deleted, only each folder's 20 newest sessions are looked into.
- **Claude app chats are not projects.** Their usage stays in Usage.
- **Ids cross to the window, never a path to look up.** The request takes no argument.

## `usage-history.db`

The one deliberate exception to the derived-cache rule: a private, local-only archive beside
`megatron.db` with the same file protections. `db:reset`, source pruning, and index rebuilds never
delete it, and nothing syncs off device.

- **Metadata only.** Successful scans copy prompt multiplicities, session/project/model
  identifiers, timestamps, continuation links, numeric token and cost counters, and each response's
  effort, subagent id and active skill. A fork lineage arrives as plain continuation links: each
  member points at its head, and the head's models row holds the lineage's tokens. A link to a head
  since pruned from the index is kept. Full scans also record
  when each plugin skill was first seen, keyed by plugin identity (`name@marketplace`) and the
  namespaced skill name, never the version-addressed `source_path`. Complete transcript scans also
  copy one row per Skill Invocation (`source_uuid`) and per MCP tool call (`tool_use_id`): skill or
  raw `qualified_name`, session, the session's cwd (and the call's own), time, trigger type, agent
  id, and a call's error, refusal and result size (#51). One row per agent run (`agent_id`) holds the
  agent's name as recorded, whether it is built in, its session, folders and start (#129). Runs have their own coverage
  (`history_subagent_coverage`), because older versions covered the same time without keeping them. Never `args_text`, `preceding_user_text`,
  tool input, or result content; MCP attribution and the agent file behind a run are resolved when read, never stored. While the
  index holds a row its reading wins; a pruned row keeps what was archived. No prompt or response
  content.
  A failed or partial prompt history is not copied. A partial transcript scan is: the index holds
  each session's last good reading and every copy is an idempotent upsert, so its rows are copied
  but no transcript coverage is recorded for the span. Otherwise one unreadable transcript froze the
  archive on every scan. Archive writes and the recomputed token shares commit in one transaction. Plugin sightings are the exception: they are recorded from whatever
  plugin rows the index holds, because a late sighting only delays the stale signal
  (`docs/usage-analytics.md`, Stale skills).
- **Cost is kept per session, not per lineage** (`archived-lineages.ts`, `cost-history.ts`). A
  lineage's total can't be worked out again once Claude Code deletes its source, so each session
  keeps its own counter and what that counter started from. Counter minus start is what the session
  itself used, and every total (cost and tokens) is a sum of those, which deleting, resuming or
  restoring a member can't shrink or count twice. Rejected: archiving lineage totals, where a
  pruned source lowered an exact total to the index's estimate.
  - A start is learned while the index can read the source, and then stands. Once the source goes on,
    restarts or is deleted, or the fork itself grows without a reply, the index can name another
    relative. Only a session read for the first time, which explains more of the start, replaces it.
    A fork first read after its source was deleted finds that source here: the largest deleted session
    with the same start whose archived replies the fork all holds, if the fork's own replies fit in
    what its counter recorded beyond it.
  - A counter that restarts (`docs/usage-analytics.md`, hazard 11) is another row for the same
    session, and both count. Of two readings of one counter the larger is the later one.
  - Forks whose source was never read have an unknown start. The largest counts whole and the others
    add only what it can't hold: a low estimate (`is_estimate`) that another fork can't lower.
  - Two counters that include the same replies count them once (`docs/usage-analytics.md`, hazard 3).
    Megatron v0.7.1 kept both as exact, so its total could be too high. Each Scan corrects such rows
    while a transcript still shows what the forks share. Afterwards nothing does, so the total stays
    and is only called an estimate: when a fork whose transcript is gone claims more output than the
    replies filed under it explain. That can also mark a correct total, whose extra output came from
    background requests, so the mark is calculated with the lineage totals and never stored with a
    counter. It goes once the transcript is read again.
  - `is_partial` means the figure is a floor: responses came before the counter began, or a
    session was archived by a version that kept no cost. Such a version's token totals are never
    lowered. Cost it didn't keep is unknown, never zero.
  - `history_lineage_costs` and `history_cost_shares` are calculated from the rest, like the token
    shares. The Usage panels read them (Read back through an attachment, below).
- **A scan renews only the shares whose inputs changed** (`usage-shares.ts`, #167). The archive only
  grows, so renewing all of them slowed every scan for as long as Megatron was used, and a very old
  archive didn't fit the worker's memory. `history_share_state` holds a signature of what each
  lineage's shares were calculated from, except its responses: copying those reports which sessions
  they changed for. The result always equals a full rebuild, which a restore, an undo and an archive
  without signatures still get.
  - Raise `SHARE_VERSION` with any change to how shares are calculated, or finished lineages keep
    their old ones.
  - An older Megatron rewrites the share tables without the signatures. The last row's number, saved
    beside them, no longer matches then, and the next scan rebuilds everything.
  - The table stays out of backups: a restore makes it anew, and an older Megatron would warn about a
    table it doesn't know.
- **Idempotent identity.** A prompt is identified by session, project, timestamp, and slash
  classification, keeping the maximum observed multiplicity, so rescans neither inflate counts nor
  collapse distinct same-timestamp entries. Responses reuse the scanner's global turn identities.
- **Coverage is explicit.** Only successfully observed `history.jsonl` ranges are recorded. Dates
  outside them are unavailable, incomplete days are partial, and history pruned before Megatron's
  first observation is gone. Transcripts have their own ranges (`history_transcript_coverage`),
  from the oldest retained transcript's mtime to the scan: Claude Code prunes transcripts by
  mtime, so everything after that point is still on disk whatever `cleanupPeriodDays` is, while
  rows before it may be partial. Hidden projects are left out of the index, so their calls are
  archived only while visible. The archive grows only when Megatron scans; there is no
  background collector.
- **Read back through an attachment.** Main and the usage read worker attach the archive to their
  index connections (`known-calls.ts`), so Uses, Last used, a skill's trigger and project breakdown, its
  invocation log, the Usage section's Skills windows and invocation lists, and MCP call counts
  (server list and Usage panel) read every archived row plus any index row a partial scan hasn't
  archived yet, each once. A row only the archive holds is marked pruned: its args, prompt and
  branch went with the transcript. These counts are complete from the start of the latest unbroken
  transcript coverage, which the UI names. Without the attachment (the scan worker, a damaged
  archive) every reader falls back to the index.
- **The window's slow reads run in a worker** (`usage-read-worker.ts`, #169): the skills list, the
  Usage overview, calendar, day and MCP panels, and the MCP server list. It keeps read-only
  connections of its own. A new read that scans the archive belongs there too.
  - It must be closed before the archive file is replaced: Windows won't rename a file that is open.
    `archive-read-gate.ts` keeps reads out until a restore or a fresh start is done.
  - Main answers a read the worker can't, so a crashed worker costs a short freeze, never the data.
  - What the reply says about the scan is taken before the read. Taken after it, a scan that ended
    meanwhile would mark older rows as final.
- **Cost and responses are read back the same way** (`known-costs.ts`, `knownResponsesSql`), so the
  Cost, Models and Skills panels show the same figures after Claude Code deletes a transcript. Each
  cost counts once: an archived lineage as archived, an index lineage the archive holds nothing of as
  the index has it, and for one it holds in part only what each counter grew by since, at the replies
  the archive hasn't seen. Rejected: taking the larger of the two totals, because an index that lost a
  fork's source can explain less of its start and so report more than was used. Rows of a session that
  `history_sessions` no longer holds are ignored, and an effort level this build doesn't know reads as
  not recorded.
- **One archive per Claude Code config folder.** `~/.claude` keeps `usage-history.db`; any other
  `CLAUDE_CONFIG_DIR` folder gets `usage-history-<first 16 hex of sha256(canonical path)>.db`
  (`usageArchiveFilename()`). Coverage ranges describe one `history.jsonl`, so profiles never share
  a file, and the original name needs no migration. A folder linked to `~/.claude`, or spelled in
  another case, shares its archive; a moved or renamed folder starts a fresh one. No archive is
  ever deleted, so switching back finds the old one intact. A named folder's canonical target
  is fixed for that process. Main and the scan worker use the same archive path. A launch while
  the configured alias is unavailable uses its last known target to find the cached data. A
  restart on a new target rebuilds the derived index even if the configured alias was unchanged.

### Backup and restore

One SQLite file holds a backup (`usage-backup.ts`): the archive's known tables plus a
`backup_manifest` table that never exists in the live archive (format version, app version, time,
canonical Claude Code folder, row count per table).

- **Combine, never replace.** A restore adds the backup to the current archive, so restoring an old
  backup can't drop the time since. It can't remove wrong rows; undoing a restore covers that.
  Rejected: swapping files at the next launch, which needs a relaunch and crash recovery between
  two renames. One transaction on the live file needs neither, and open connections see the result.
- **Rules** (`db/archive-merge.ts`). The current archive wins where both hold a record, except:
  larger prompt multiplicity and response token counts, the earliest plugin sighting, blanks filled
  in a call, Skill Invocation or response's effort, agent and skill, and joined coverage, clamped to
  now. Counters combine one by one: the later reading, and a known start over an unknown one; a
  circle of starts is cut at its smallest counter. A reading without a start time, of a session with
  several counters, is taken for the largest: the least it can add. A response's effort, agent and
  skill follow the key the current archive gave it. A session and its model totals are one unit
  where no counter was kept. Token and cost shares are recalculated, never copied.
- **Forks stay counted once.** If the current archive lost a session's link to its head, the
  backup's link is kept. If only the backup holds a session and the current archive files its
  responses under another, it is linked to that one. Neither applies when the link would form a
  circle or end at a session without usable totals. A session that went on after the backup, so the
  backup's head no longer covers its totals, becomes the head instead, at the cost of what only that
  fork used. It never stands in for another current session, which keeps its own count. Without
  these links, restoring onto a fresh archive counted a fork's shared start twice.
- **Undo to a copy older than a table** keeps that table's rows, since the copy says nothing about
  them. Cost, effort, agent and skill are the exception: those of sessions and responses the undo
  removes go with them, and the kept sessions' token totals are recounted to agree with their cost.
- **The format number decides what is too new,** not unknown tables: a real archive held tables
  from an unreleased build. An archive table or column added later needs a higher
  `BACKUP_FORMAT_VERSION` and a combining rule; `usage-backup.test.ts` and `archive-merge.test.ts`
  fail without them. Unknown tables are left out of a backup, since nothing shows they are free of
  prompts.
- **Values are checked before a restore.** SQLite stores any type in any column, and one negative
  count would make every later Scan fail to update the archive. Undo skips this check: a safety copy
  only returns values the archive already held.
- **Safety copies.** Every restore and undo first keeps the current archive as
  `<archive>.before-restore-<time>`; the two newest stay. A damaged archive is renamed to
  `<archive>.damaged-<time>` and never deleted. Only corruption counts as damage: a lock, a full
  disk or a permission problem can pass by itself.
- **Known limits.** Combining two computers' archives joins their coverage, so time only one of them
  observed reads as covered. A folder at the same path on two computers looks like the same folder.
  Where a lineage's total predates recorded cost, usage added by resuming one of its sessions counts
  only once it exceeds that total. A session read without a start time can count less after a restore
  if the backup continues it in a session without recorded cost, or knows it as a fork whose source
  neither archive holds. A restored v0.7.1 backup can bring back a fork total that is too high; the next
  Scan corrects or marks it. Several backups can also give another total in another order. None of 74
  local sessions with recorded cost lacked a start time (verified 2026-12-26).

### Additive-only shape

Shipped builds update in place, so every archive a user has written must open under every later
build. There is no migration framework and no downgrade guard; the shape only grows.

- **Allowed:** new tables; new nullable or defaulted columns added by a guarded
  `ALTER TABLE … ADD COLUMN` in `openUsageArchive()` after its `CREATE TABLE IF NOT EXISTS` block.
  Not on prompts, sessions, models, turns, token shares or undated tokens: shipped versions fill
  those by position, so one more column would fail every Scan of an older Megatron.
  Editing the `CREATE TABLE` text alone does nothing for an existing file.
- **Forbidden:** renaming or dropping a table or column; changing a column's type or nullability;
  changing a primary key or `CHECK`.
- **Enforced by** `src/main/db/usage-archive.test.ts`, which freezes the shipped DDL as a literal.
  That literal is the contract: change the code to satisfy it.
- **Revisit when** a forbidden change is genuinely needed: switch this file to numbered
  `PRAGMA user_version` migrations then, not before.
