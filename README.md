# Megatron

**A local-first desktop control center for Claude Code skills, agents, plugins, MCP servers, settings,
and usage.**

Megatron inventories your skills, agents, plugins, MCP servers, and hooks, checks them for problems,
and shows how they are used across local Claude Code sessions. It also shows which settings and
permission rules apply in each project, and manages plugins and MCP servers through the Claude CLI.

**[Download Megatron for macOS and Windows →](https://www.getmegatron.app/)**

[![Node.js Version](https://img.shields.io/badge/node-22.x-339933?logo=node.js&logoColor=white)](package.json)
[![Electron](https://img.shields.io/badge/Electron-43-47848F?logo=electron&logoColor=white)](package.json)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)](package.json)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-v4-06B6D4?logo=tailwindcss&logoColor=white)](package.json)
[![License](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

## Current scope

- **Claude Code only.** Skills belonging to Codex or other tools, including `.agents/skills/`,
  are outside the product's inventory scope.
- **Read-only inspection and analytics.** Megatron does not edit skills, agents, settings, or hooks,
  or execute their scripts. Plugin and MCP configuration changes use Claude Code's own CLI.
- **macOS (Apple silicon) and Windows (x64).** macOS ships an ad-hoc signed, unnotarized app via
  Homebrew and a one-line installer. Windows ships an unsigned, per-user NSIS installer. Both
  platforms run development checks in CI. Linux is outside the distribution scope. On Windows,
  Megatron reads Claude Code installed on Windows itself. Claude Code running inside WSL is
  unsupported. See [Install](#install).

## Features

### Overview

- See what needs attention across skills, agents, plugins, MCP servers, hooks, and project folders in
  one list, split into problems and suggestions. Each finding opens the screen that shows its subject.
- Findings come from earlier scans and the hooks in your files. Opening Overview never starts a scan,
  runs `claude`, or uses the network.
- Acknowledge a finding, or snooze it for a while. It returns if something new is found.
- Megatron says everything is fine only when every source was checked. Otherwise it says what it
  could not check.

See [Health](docs/health.md) for what counts as a finding.

### Skill inventory and inspection

- Discover global skills in `~/.claude/skills/`, project skills in explicitly granted repository
  folders, and installed plugin skills from `~/.claude/plugins/`.
- Recognize Claude.ai-synced skills under `~/.claude/skills/synced/` and nested project skills in
  monorepos. Colliding nested names are directory-qualified, such as `apps/web:deploy`.
- Filter by source, project, plugin, disabled state, or user-invocable-only state. Sort the
  inventory by name, lint status, source, description, estimated listing tokens, and uses.
- Surface shadowed project skills, synced copies, declared plugin hook events, disabled skills,
  and skills that Claude cannot invoke automatically.
- Inspect Markdown, frontmatter metadata, paths, listing/body token estimates, recent invocations,
  trigger types, project usage, and the full retained invocation history.
- Explore bundled files in a resizable, searchable, virtualized file tree with Markdown rendering
  and plain-text code previews. Binary or unreadable files and preview limits have explicit states.

### Deterministic skill linting

Five local rules check `SKILL.md` without network requests or LLM calls:

| Rule                  | Checks                                                                   |
| --------------------- | ------------------------------------------------------------------------ |
| `yaml-frontmatter`    | Missing or malformed YAML frontmatter, including unserializable metadata |
| `missing-description` | Missing or empty descriptions                                            |
| `broken-file-paths`   | Broken local Markdown links and bundled script/reference paths           |
| `missing-mcp-server`  | Referenced MCP servers absent from global or project configuration       |
| `name-collision`      | Project skills shadowed by a global skill of the same name               |

Findings appear in skill detail and file views with severity, explanation, and line numbers where
available. Scans rerun linting; unreadable documents or failed rule evaluations retain prior findings.

### Agents

- Find your own agents in `~/.claude/agents/`, project agents in granted repository folders, and the
  agents that plugins bring. Built-in agents that ran are listed too.
- See how often each agent ran, when it last ran, in which projects, and the tokens its runs used.
  Those tokens are part of each session's total, and there is no cost per agent because Claude Code
  records cost only for a session.
- Read an agent's settings, instructions, and findings on its own page. Megatron tells you when
  Claude Code skips an agent, when two share a name, or when a setting has a problem.
- A run that could belong to more than one file is reported as ambiguous, never guessed.

Agents managed by an organization, or given to a single session with `--agents` or `--add-dir`, are
not seen. See [Agents](docs/agents.md).

### Plugin inventory and management

- Group plugins by their full `name@marketplace` identity and inspect each **user**, **project**,
  or **local** install separately.
- Show installed and locally cached marketplace versions, mixed install versions, available
  updates, scope, project paths, enablement, skill counts, usage, and lint totals.
- Enable, disable, update, or uninstall an install through `claude plugin`, with an explicit scope.
  Project/local actions run from the recorded project directory and require a folder grant and
  known settings. Unreadable settings display an Unknown state; installs without a recorded
  project cannot be changed from Megatron.
- Confirm uninstall actions, report CLI errors, prevent overlapping actions on the same install,
  and refresh the inventory after success. Update feedback distinguishes a changed version from
  one already current. Updates take effect after Claude Code restarts.

Marketplace version indicators come from local marketplace data; they do not perform an online
update check. Installing new plugins and managing marketplaces are outside the current UI.

### MCP server inventory and management

- Find servers declared in user, local, and granted project configuration, servers supplied by
  plugins, and servers and claude.ai connectors observed in tool calls.
- Inspect declarations, effective scope, configuration findings, and tool-call history. Megatron
  flags missing commands and shows shadowed declarations without storing credential values.
- Add a server from a form or pasted JSON, remove a declaration, and reset project approvals through
  Claude Code. Sign in to supported remote servers and claude.ai connectors in a terminal, or sign
  out of supported configured remote servers.
- Run an on-demand connection check. Claude Code can start approved local servers and contact remote
  servers during the check, so Megatron asks for consent before the first run.

See [MCP servers](docs/mcp-servers.md) for configuration sources and scope rules.

### Configuration

- **Settings:** see which Claude Code setting is in effect in each project and which file it came
  from. When Megatron can't be sure, it says so and gives the reason.
- **Permissions:** read the rules in the order Claude Code checks them: deny, then ask, then allow.
- **Hooks:** see what Claude Code runs by itself, from your settings, plugins, skills, and agents, and
  which hooks are off. Overview reports hooks that need fixing, such as one whose script is missing.

Configuration is read-only. Files are read when you open it and nothing is stored, because they can
hold credentials. Environment values are never shown, and a hook command shows only its program and
script name. Settings managed by an organization are not seen. See
[Settings and hooks](docs/data-model.md#settings-inspector).

### Usage analytics

The Usage section has eight panels. Activity, Tokens, Cost, Models, Skills, and MCP servers each
have independent rolling **24-hour**, **7-day**, and **30-day** windows. History uses a calendar year.

| Panel            | Current insights                                                                                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Activity**     | Prompts, sessions, active days, slash commands, chronological hourly/daily charts, weekday-by-hour punchcard, and project rankings                                        |
| **History**      | An annual prompt contribution calendar, year-in-review readouts (active days, longest streak, busiest day), a project-by-month timeline, and day details                  |
| **Tokens**       | Total tokens processed, input/output/cache-read/cache-write readouts, an hourly or daily trend, and model and project rankings                                            |
| **Cost**         | Estimated API-equivalent spend, model-family/version breakdown, hourly/daily trends, time-of-day punchcard, project rankings, and clickable hour/day cost details         |
| **Models**       | Logical turns, distinct models, output tokens, model and reasoning-effort rankings, and a model-by-effort matrix                                                          |
| **Skills**       | Invocations, unique skills, active sessions, trend drilldowns, top skills, trigger distribution, and proportional estimated cost attribution with a General work bucket   |
| **MCP servers**  | Calls over time, server and project rankings, errors, estimated result tokens, and links to server details                                                                |
| **Resident tax** | Claude Code's own `/context` for your global setup: used / window, every category, and drill-ins down to every skill, MCP tool, system-prompt block, and tool JSON schema |

Invocation dialogs show timestamps, project context, trigger types, and preceding prompts. The
Usage invocation dialog supports text search and trigger filtering. Skills with an unambiguous
identity open directly; ambiguous names open a filtered invocation list.

Skill invocations, agent runs, MCP calls, tokens, and recorded cost continue to count after Claude Code
prunes their original transcripts. Megatron shows where its retained coverage begins. Settings can
back up this history to one file and restore it. A restore adds to the current history instead of
replacing it, and can be undone. Worktree usage rolls up under the repository's canonical checkout.

Costs use Claude Code's recorded cumulative `cost-state`, with continuation lineages and subagent
accounting handled to avoid double-counting. Recorded cost is distributed over activity timestamps
and skills proportionally using output tokens. These breakdowns are approximate API-equivalent
estimates, not subscription charges or actual invoices. Sessions without usable cost or timestamps
are reported as coverage gaps rather than silently treated as zero spend.

Skill invocation detection covers `Skill` tool calls, harness-native skill slash commands, and
`attributionSkill` records. Triggers are classified as user-invoked, autonomous, or subagent;
user-versus-autonomous attribution is a preceding-message heuristic.

### Context budget and navigation

- Estimate skill listing and full-document tokens using the calibrated `characters / 3` heuristic.
- Show the enabled, model-invocable **global and plugin** listing budget in the Skills sidebar.
  Its reference limit is 2,666 estimated tokens, derived from an 8,000-character budget; project
  skills are excluded. The budget dialog accounts for disabled/user-invocable-only exclusions
  and surfaces heavy, unused skills.
- Open the command palette with **Cmd+K / Ctrl+K** to find skills, agents, plugins, and MCP
  servers.
- Collapse or pin the sidebar from the brand row or with **Cmd+B / Ctrl+B**. While collapsed, hover a
  section icon to peek at its sidebar, or select a filter or Usage panel to switch to that section.
- Open Settings with **Cmd+, / Ctrl+,** to select Light, Dark, or System appearance, manage
  repository grants, rescan, reveal the data folder, and see the app version.
- Persist appearance and the last active section. Inventory and file-tree navigation support
  keyboard controls, and the file-tree divider supports both pointer and keyboard resizing.

The listing budget is an estimate for a reference context window. Resident tax instead runs
Claude Code's `/context` headless (`claude -p "/context" --no-session-persistence`, no API call)
from an empty folder, so it shows the measured global baseline. Its per-item detail comes from your
newest interactive session's recorded request (Claude Code 2.1.300+).

## Install

The [Megatron website](https://www.getmegatron.app/) lists the Homebrew cask and one-line installer
for macOS and links the latest Windows installer.

### macOS (Apple silicon)

Install with Homebrew:

```sh
brew install --cask megatron-hq/tap/megatron
```

Without Homebrew, run the installer in Terminal. It puts Megatron in `/Applications` (or
`~/Applications` if you can't write there) and running it again updates an existing copy:

```sh
curl -fsSL https://github.com/Megatron-HQ/Megatron/releases/latest/download/install.sh | bash
```

Megatron isn't notarized yet. Both routes install it without the "Apple could not verify" warning.
If you download the zip from [Releases](https://github.com/Megatron-HQ/Megatron/releases/latest) in
a browser instead, macOS blocks the first launch: open **System Settings > Privacy & Security** and
click **Open Anyway**. To uninstall, drag Megatron from Applications to the Trash (or
`brew uninstall --cask megatron`).

### Windows (x64)

Download `megatron-<version>-setup.exe` from
[Releases](https://github.com/Megatron-HQ/Megatron/releases/latest) and run it. It installs for
your user only, with no administrator prompt. The installer isn't code-signed yet, so SmartScreen
may warn about it: click **More info > Run anyway**.

### Updates

Megatron checks GitHub for a newer release 10 seconds after launch and every 6 hours. Turn this off
in **Settings > Updates**; **Check now** works either way.

Megatron downloads the update in the background on both platforms. A dot on the Settings gear
means it's ready: choose **Restart to update**, or quit Megatron and it installs then. Homebrew
leaves Megatron to update itself, so `brew upgrade` skips it unless you name it.

If a Mac copy can't replace itself (for example, it's running from Downloads, or another account
installed it), Settings says why and shows the install command to run instead.

Each check is one request to github.com, which sees your IP address and which platform's update
feed is fetched. No skills, usage data, or paths are sent.

## Run locally

Requires Node.js 22 (`.nvmrc`) and npm. Plugin actions, MCP actions, and Resident tax require
access to the `claude` executable from the desktop app.

```sh
git clone https://github.com/Megatron-HQ/Megatron.git
cd Megatron
npm ci
npm run dev
```

On first launch, Megatron scans its allowed Claude Code locations and opens a short welcome. It
covers what Megatron reads, what it found, and which folders Claude Code has run in, so you can
grant the repositories that hold project skills, plugin settings, or MCP configuration. Replay it from
**Settings > About > Show welcome**. Grants can be changed later in **Settings > Claude Code >
Project folders**. If startup reports `Error: Electron uninstall`, see
[Environment setup](docs/environment-setup.md).

Scripts live in `package.json`; `CLAUDE.md` notes the ones with a gotcha. Design and architecture
decisions live in `docs/` (see [Development documentation](#development-documentation)).

## Privacy

- **Analysis stays on your machine.** Megatron has no telemetry and makes no LLM calls. Nothing it
  indexes is uploaded.
- **Update checks reach github.com.** Installed builds ask GitHub for new releases (see
  [Updates](#updates)); no skills, usage data, or paths are sent.
- **The Claude CLI may use the network.** Plugin and MCP actions use Claude Code's own CLI. Resident
  tax's `/context` is computed locally and can start MCP servers and SessionStart hooks, so the
  panel asks once before its first run.
- **The local index holds some prompt text.** It stores skill invocation arguments and excerpts of
  the prompt that preceded each invocation. Resident tax results stay in memory.
- **The usage archive keeps metadata only.** `usage-history.db` retains prompt counts, session and
  project identifiers, timestamps, token counters, recorded cost, and metadata for skill
  invocations, agent runs, and MCP tool calls. Prompt and response text, skill arguments, and MCP tool
  inputs and results stay out of the archive.
- **Support reports stay with you.** **Settings > About > Support report** collects app, scan, and
  update details for a bug report, without names, paths, or prompts. You read it first, then copy or
  save it; Megatron sends nothing.

## Index location and recovery

The database is `megatron.db` under Electron's user data directory. The installed app and
`npm run dev` each have their own:

| Platform | Installed app                             | `npm run dev`                                 |
| -------- | ----------------------------------------- | --------------------------------------------- |
| macOS    | `~/Library/Application Support/megatron/` | `~/Library/Application Support/megatron-dev/` |
| Windows  | `%APPDATA%\megatron\`                     | `%APPDATA%\megatron-dev\`                     |

Use **Settings > About > Data folder** to locate the active profile. Preferences are stored
separately in that folder.

The index rebuilds itself whenever a new version changes its schema, so updates never need a
manual reset. To rebuild it by hand, close Megatron, run `npm run db:reset`, and relaunch; the
command removes the database and its WAL, SHM, and journal sidecars. Source skills, plugins,
transcripts, and repository folder grants (stored in `preferences.json`) remain intact, and
scanned data rebuilds from the Claude files still present. The usage archive, `usage-history.db`,
is never deleted by either.

## Development documentation

| Document                                                  | Covers                                                                                  |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [CLAUDE.md](CLAUDE.md)                                    | Repository rules, the docs rule, and locked decisions; source for generated `AGENTS.md` |
| [Design system](DESIGN.md)                                | Visual language, components, Usage chart rules, layouts, and app icons                  |
| [Skill scanner](docs/skill-scanner.md)                    | Skill sources, scan integrity, frontmatter parsing, token estimates, and linting        |
| [Transcript ingestion](docs/transcript-ingest.md)         | Transcript formats, invocation detection, trigger classification, and scan cadence      |
| [Data model](docs/data-model.md)                          | Index and usage-archive invariants, plugin identity, and Usage project identity         |
| [Agents](docs/agents.md)                                  | Agent sources, how Claude Code reads a file, identity, and run attribution              |
| [Health](docs/health.md)                                  | What counts as a finding, grouping, coverage, acknowledging, and snoozing               |
| [MCP servers](docs/mcp-servers.md)                        | Server sources, configuration precedence, call attribution, and CLI actions             |
| [Usage analytics](docs/usage-analytics.md)                | Data sources, double-counting hazards, cost attribution, and Resident tax               |
| [Security and scan integrity](docs/security-hardening.md) | Security boundaries and threats, cache preservation, and resource bounds                |
| [Performance](docs/performance.md)                        | The benchmark, its invented data, baselines, and resource limits                        |
| [Releases](docs/releases.md)                              | Signing switch, Homebrew tap, updater behavior, and upgrade paths                       |
| [Environment setup](docs/environment-setup.md)            | Electron installation troubleshooting                                                   |

## Founders

- **Vijay Sai Chigullapally** — Co-founder
- **Sairithik Komuravelly** — Co-founder

## License

[MIT](LICENSE).
