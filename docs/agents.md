# Agents

Owns where Megatron finds agent definitions (Claude Code calls them subagents), how it reads one,
how one is identified, what is stored about it, which one a recorded run belongs to, and what its
page may claim.

Implementation: `src/main/ingest/agent-parser.ts` (one file), `agents-scanner.ts` (user and project
folders), `plugin-components.ts` (a plugin's), `src/main/db/agents.ts`, `agent-activity.ts` (runs),
`src/main/agent-instructions.ts`, and the views `AgentInventory.tsx` and `AgentDetail.tsx`.

## Sources

| Source       | Where                                                           | How Megatron reads it                                                 |
| ------------ | --------------------------------------------------------------- | --------------------------------------------------------------------- |
| Project      | Every `.claude/agents/` in a repository, subfolders included    | Granted folders only, found by the same walk as projects              |
| User         | `~/.claude/agents/`, subfolders included                        | Tier 1                                                                |
| Plugin       | The plugin's `agents/`, or the files its manifest lists instead | With the plugin's other components, so a plugin change refreshes both |
| Managed      | `.claude/agents/` in the organization's system folder           | **Not read** (#53)                                                    |
| Command line | `--agents`, and folders added with `--add-dir`                  | **Not seen:** they exist only for that session                        |
| Built in     | `general-purpose`, `Explore`, `Plan` and others                 | **Not seen:** they are inside Claude Code                             |

Any screen listing agents must say what is not seen.

## How a file is read

Verified against Claude Code 2.1.358 with invented files, 2026-12-31: its session start message
names the agents it loaded, and `--debug-file` says why it left a file out.

- **A user or project file with no `name` is a note, not a mistake.** So is one with no settings
  block, with a blank line before it, or with a number for a name. Megatron leaves these out.
- **Broken YAML is repaired before it is refused.** When the block isn't valid YAML, Claude Code puts
  each unindented one-line value holding `{}[]*&#!|>%@` or a backtick, or a colon and a space, in
  quotes, and tries again. `description: Use this: when needed` therefore loads. Calling every
  invalid block a mistake would flag files that work.
- **Refused:** a block still unreadable after that (an unclosed quote, a stray line, a colon on a
  continued line), a missing `description`, and a name with `:`, a leading `-`, or over 256
  characters. A number or a list for a description counts as missing.
- **Accepted, unlike in strict YAML:** a repeated key (the last one counts) and a tab as indentation.
- **An unusable `model`, `permissionMode` or `memory` is ignored and the agent still loads.** The
  valid values change with Claude Code, so they are stored as written.
- **A tool list is split at commas and spaces** outside parentheses, whether written on one line or as
  a YAML list. `tools:` with nothing after it means no tools; `*`, or no `tools` at all, means every
  tool. Checked by starting a session as each agent and counting its tools.
- **A plugin's agent always loads,** under its file name when the file gives no usable name.
- **A plugin's agent can't use `hooks`, `mcpServers`, `permissionMode` or `initialPrompt`;** Claude Code
  ignores them there (its docs, 2026-12-31).
- Folders whose name starts with a dot and linked folders are read. `.MD` is not.

## Activity

A transcript records the name an agent ran under, never its file (`docs/transcript-ingest.md`, Agent
runs). `agent-activity.ts` finds the file each time it is asked, because files are renamed, moved and
deleted after they ran.

- **Claude Code's word comes first.** A run it recorded as built in is never credited to a file of the
  same name.
- **Then its precedence:** the closest project folder around the session's folder (for a worktree, also
  its main checkout), then the user's. A session can move to another folder, and which of the two
  its agents came from isn't recorded, so when each gives another file the run is ambiguous. A name with `:` can only be a plugin's.
- **A file Claude Code loads comes before one it skips,** but a skipped one keeps the runs from when it
  worked.
- **Never guessed.** Two files that fit equally, or one plugin name from two marketplaces, read as
  ambiguous and name both. A run with no file left reads as that, and as
  unknown when Claude Code didn't record whether the agent was built in.
- **Accepted:** a file created after a run of the same name gets that run. Nothing recorded tells them
  apart.
- **Skills that fork are not agent runs.** They count as uses of the skill.
- **Tokens are part of the session's total,** and the page says so. They are never added to it, and
  there is no cost per agent: Claude Code records cost only for a session.
- **Runs that belong to no single file have no page.** They are listed below the agents, with the reason.

## Locked decisions

- **A folder whose only Claude Code content is agents is a project,** but unlike one with skills or
  settings it doesn't take over the folders inside it: shared agents in a folder of projects must
  not hide those projects.
- **An agent's key is its file; a plugin agent's is the plugin and its name.** Two files can give one
  name, and a plugin's file moves with every update (`docs/data-model.md`, Resource contract).
- **The same name in two scopes is not a problem.** The closest project folder wins, then the user's,
  and a plugin's name carries the plugin's. Two files with one name in one folder are: one loads, and
  Claude Code doesn't say which. Precedence is worked out when asked, never stored.
- **Only names are kept of settings without a column of their own.** `hooks` and `mcpServers` can hold
  credentials, and a setting Claude Code adds later could too. A tool rule goes through `redact.ts`, and
  what follows a rule whose parentheses can't be followed is dropped.
  The instructions are never stored. An agent's page reads them when it opens, without the settings
  above them; when those settings have no closing line, nothing is shown.
- **A plugin's agent is one line and one page,** however many copies of the plugin are installed. Claude
  Code records only its name, so the copies' runs can't be told apart. The page shows the copy in use,
  the one Overview judges.
- **An unfamiliar setting is never called a mistake.** The list would fall behind Claude Code.
- **Rows survive only what couldn't be read.** A file or folder that fails to read, or a project a
  cut-short walk didn't reach, or one on a drive that is offline, keeps its last rows and makes the
  scan partial. A deleted, hidden, revoked or refused one loses them at once. A granted folder that is
  missing counts as deleted while the folder around it is still there.
- **A linked folder or file inside `agents/` needs its target allowed,** and is otherwise reported,
  even in the user's own folder. Only `~/.claude/agents` itself may point anywhere. This is stricter
  than for a skill, where each top-level entry may (`docs/security-hardening.md`). Revisit if people
  who link single agent files ask for it.
