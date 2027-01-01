# Megatron

A local-first desktop app that inventories, lints, and tracks usage of every Claude Code skill a user has, and manages their installed Plugins and MCP servers. Megatron never edits a Skill; Plugin and MCP server management are its only writes, and they go only through Claude Code's own `claude plugin` and `claude mcp` commands.

## Language

### Skills

**Skill**:
A named, self-contained capability Claude Code can invoke, identified by a `SKILL.md` file's frontmatter (name + description). Static — describes what exists on disk, not whether or how often it's been used. See Skill Invocation for the usage-event counterpart.
_Avoid_: Capability, tool

**Metadata**:
Any frontmatter key on a Skill's `SKILL.md` that Megatron doesn't otherwise model as a first-class field — shown as badges in the Skill Detail view.
_Avoid_: Frontmatter (that's the whole YAML header block a `SKILL.md` starts with; Metadata is the leftover keys within it Megatron doesn't model directly)

**Agent**:
A named worker Claude Code can hand part of a task to, defined by a Markdown file's frontmatter (name + description) in a user, project or plugin `agents/` folder. Static, like a Skill: what exists on disk, not whether it ran.
_Avoid_: Subagent for the definition — "Subagent" is the Trigger Type of work an Agent did

**Skill Source**:
Which of the three places a Skill lives: Global, Project, or Plugin. Determines discoverability and whether the Skill is user-editable (Plugin Skills aren't — they're silently overwritten on update).
_Avoid_: Tier, kind, type — "tier" specifically collides with Permission Tier below; use Skill Source for this axis

**Permission Tier**:
Which trust bucket governs whether Megatron may read a path without asking: **Tier 1** (auto-trusted at launch — the Claude Code Folder's Skills, Plugins, and Transcripts, so both the Global and Plugin Skill Sources) or **Tier 2** (requires explicit user consent via the onboarding picker — covers only the Project Skill Source). Deliberately not the same grouping as Skill Source: Global and Plugin are different Sources but the same Tier.
_Avoid_: Skill Source — a Tier is a permission bucket, not a place a Skill lives; the two happen to overlap but aren't interchangeable

**Grant** (verb) / **Granted Path** (noun):
A user consenting, via the onboarding picker, to let Megatron read one specific repo folder for Project-Source Skills — and the resulting allow-listed path itself. Only meaningful for Tier 2; Tier 1 paths are never granted, only auto-trusted.
_Avoid_: Permission (too generic — Grant is the specific consent action that produces one)

### Scanning

**Claude Code Folder**:
The one folder of Claude Code data Megatron reads at a time: the folder chosen in Settings, else the one `CLAUDE_CONFIG_DIR` names, else `~/.claude`. Identified by its resolved location, so a link to it is the same Folder, and a moved one is a new Folder that starts with no recorded history. `~/.claude` can be read two ways, **Default** (`.claude.json` beside it in home) or **Named** (`.claude.json` inside it), and both readings are the same Folder.
_Avoid_: Config root, config folder, profile (a profile sounds like it survives a move; a Claude Code Folder doesn't), `~/.claude` (only the default location)

**Scan**:
The read-only pass that walks every trusted or granted path across the three Skill Sources and reconciles the Index to match what's currently on disk — adding Skills that appeared, removing ones that vanished. Discovers what exists; does not judge it.
_Avoid_: Sync (implies bidirectional — Megatron never writes back), Index (that's the destination of a Scan, not the act)

**Repo**:
One git repository, identified by the git dir its checkouts share. Has exactly one Canonical Checkout and any number of Worktrees; a separate clone is a separate Repo.
_Avoid_: Project (a project folder need not hold git), clone

**Canonical Checkout**:
The one checkout of a repo that Megatron treats as that repo: the source of its Project Skills and the owner of its Usage. A normal repo's own folder; for a bare repo, the Worktree on the default branch (the branch the bare repo's `HEAD` names), else the one already chosen while it is still live, else the first live Worktree by path. Exactly one per repo.
_Avoid_: Main checkout, main worktree (git's "main worktree" doesn't exist for a bare repo; ours always does), primary

**Worktree**:
Any other checkout of the same repo, proven by git's own `.git/worktrees` link or by Claude Code's `<repo>/.claude/worktrees/<name>` layout. Contributes Sessions and Skill Invocations to its Canonical Checkout, never Skills. A bare repo's container folder (the one holding the bare git dir and a `.git` file naming it) also counts as a Worktree. A separate clone is not a Worktree: nothing on disk proves the link. Submodules and their worktrees stay independent.
_Avoid_: Clone, copy, workspace (Orca's and Conductor's word for the folder, not the relationship)

**Index**:
The local database a Scan writes into — Megatron's own regenerable record of what Skills, Sessions, and Skill Invocations exist in one Claude Code Folder. Never a source of truth in its own right; deleting it and rescanning is always safe and lossless for anything still on disk.
_Avoid_: Database, cache

### Usage tracking

**Session**:
One Claude Code working conversation — has its own session id, a working directory, and optionally a git branch. The unit a Skill Invocation belongs to.
_Avoid_: Conversation, chat

**Transcript**:
The on-disk record of a Session's turns, owned and formatted by Claude Code itself. Megatron reads it to derive Sessions and Skill Invocations; never edits it.
_Avoid_: Log, history

**Project Location**:
One folder that Sessions ran in or that a Scan found, remembered under an identity that survives rediscovery at the same path.
_Avoid_: Workspace, cwd, working directory (a Session's field, not the remembered folder)

**Project Link**:
One Project Location pointing at another: _proven_ when it joins a Worktree to its Canonical Checkout, _manual_ when the user made it. Project Skills follow only proven links; Usage follows both.
_Avoid_: Link alone (also means a symlink, as under Claude Code Folder), alias

**Usage Project**:
A primary Project Location plus every Project Location linked to it, counted as one project in Usage and named after the primary.
_Avoid_: Project alone (collides with the Project Skill Source), group

**Prompt History**:
Claude Code's `history.jsonl` in the Claude Code Folder — one line per prompt the user submitted, carrying the time, project, and Session id but **no Session turns and no Skill Invocations**. A separate data source from the Transcript. Claude Code prunes it to `cleanupPeriodDays` (~30 days by default), so Megatron's `prompt_history` mirror is capped by design — it is wiped and reloaded whole on every Scan, and stores no prompt text.
_Avoid_: Transcript (that's the turn-by-turn record), Activity (that's the derived view)

**Prompt**:
One line of Prompt History that is a real request to the model — anything that is not a Bare Command. The Activity view's headline counts (prompts, sessions, active days, busiest hours, per-project split) are all over Prompts only.
_Avoid_: Message, turn

**Bare Command**:
A Prompt History line that is only a slash command with no arguments (`/clear`, `/quit`) — Claude Code tool control, not a request to the model. Detected by the `^/[a-z][\w-]*$` heuristic, which also catches a skill run typed with no arguments (`/visual-verify`); the ~1% imprecision is accepted and undercounts Prompts. Counted and shown separately, never as a Prompt.
_Avoid_: Slash command (a `/skill arg` line with arguments is a Prompt, not a Bare Command)

**Activity**:
The first section of the Usage view — a retrospective over Prompt History for a rolling 7- or 30-day window: active days, sessions, prompts, a by-day strip, an hour×weekday punchcard, and a per-project split. Derived, never stored; recomputed from `prompt_history` on each request.
_Avoid_: Usage (the whole view), Insights (Claude Code's own separate feature)

**Skill Invocation**:
One recorded event of a Skill being called during a Session. Distinct from the Skill itself: a Skill is static and either exists or doesn't; an Invocation is a historical fact — it happened once, at a specific time, in a specific Session — and is immutable once recorded.
_Avoid_: Call, usage, run

**Trigger Type**:
Whether a Skill Invocation was **User-Invoked** (the user's own words named the skill), **Autonomous** (the model chose to invoke it unprompted, matching context to the Skill's description), or **Subagent** (invoked from inside a Task/Agent fork, where no human typed anything — collapses the User-Invoked/Autonomous distinction since it doesn't apply). A property of the Invocation, never of the Skill itself — the same Skill can be triggered differently on different occasions.
_Avoid_: Manual/automatic, explicit/implicit

**Listing Tokens**:
A Skill's estimated always-resident context cost — `name` + `description`, `chars / 4`, rounded — the same figure Claude Code itself uses to decide when to truncate a description in the skill listing shown to the model. Charged whether or not the Skill ever fires. See Body Tokens for the fires-only counterpart, and Context Budget for the sum this feeds.
_Avoid_: Token count (ambiguous with Body Tokens — always specify which)

**Body Tokens**:
A Skill's estimated cost if it fires — the full `SKILL.md` content, `chars / 4`, rounded. Unlike Listing Tokens, never charged just by the Skill existing; only when Claude Code actually loads the file.
_Avoid_: Token count (ambiguous with Listing Tokens — always specify which)

**Context Budget**:
The sum of Listing Tokens across every Global and Plugin Skill, compared against a fixed estimated limit — how much of the context window the skill listing alone consumes, before any Skill has fired. Project Skills are excluded (they only load inside their own repo, so a global total including them would overstate the always-resident cost everywhere else).
_Avoid_: Token budget (loses the listing-only, global+plugin-only scope)

### Plugins

**Plugin**:
A Skill Source bundled and versioned by a Marketplace, installed read-only. Identified by the pair of its name _and_ its Marketplace — the same plugin name can be published by more than one Marketplace, and those are different Plugins.
_Avoid_: Extension, package

**Marketplace**:
The named registry a Plugin was installed from. Not itself a Skill Source — it's the thing a Plugin's identity, and its update/report path, resolve through.
_Avoid_: Registry, repo — see Marketplace Repo, which is a different, resolved fact about a Marketplace

**Marketplace Repo**:
The specific GitHub repository a Marketplace points to. Resolved independently of Plugin installation records; the deep-link target when a user wants to report a Plugin issue.
_Avoid_: Marketplace (the Marketplace is the named registry; the Repo is one resolved fact about it, and can be absent even when the Marketplace isn't)

### MCP

**MCP Server**:
One server Claude Code can connect to for tools, shown as one row however many places declare it: a configured name, a Plugin's `plugin:<plugin>:<server>`, a Connector, or an Observed Server. See `docs/mcp-servers.md`.
_Avoid_: Connector (only the claude.ai kind), integration, tool (a server offers many tools)

**Declaration**:
One place that defines an MCP Server: an entry in local, project, or user scope, or in a Plugin. Several Declarations of the same server resolve by precedence, local > project > user > plugin > Connector, and the losers are Shadowed in that project.
_Avoid_: Config, install, entry

**Connector**:
An MCP Server added to the user's claude.ai account and fetched by Claude Code at startup, named `claude.ai <Name>`. Never declared on disk, so Megatron knows one only from tool calls or a Live Check.
_Avoid_: Integration, remote server (a configured server can be remote too)

**Observed Server**:
An MCP Server known only because a Transcript records calls to its tools, with no Declaration Megatron can read: a built-in, a Connector before any Live Check, a server from an ungranted repo, or one since removed.
_Avoid_: Unknown server, orphan

**MCP Tool Call**:
One recorded call to an MCP Server's tool during a Session, kept as metadata only: which server and tool, when, whether it errored, and how large the result was. Never its input or result.
_Avoid_: Invocation (that's a Skill's event), request

**Live Check**:
An on-demand run of `claude mcp list` the user asks for, reporting each MCP Server's connection status. It starts the user's approved servers, so it never runs on its own.
_Avoid_: Health check (suggests a background poll), ping

### Linting

**Lint Finding**:
One deterministic, rule-tagged problem surfaced about a single Skill — e.g. missing frontmatter, a dead file-path reference, a name collision with another Skill. Always produced by re-reading the Skill fresh, never by trusting what a Scan cached.
_Avoid_: Warning, issue
