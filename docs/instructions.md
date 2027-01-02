# Instructions

Owns which instruction files Claude Code loads for a folder, in what order, what an import is, when
a rule waits, and what the Instructions panel may claim.

Implementation: `src/main/instructions/`.

## What loads at the start

Verified against Claude Code 2.1.358 on Windows with invented files, 2027-01-02. Its `InstructionsLoaded`
hook names each file, and a stand-in API address shows the order they are sent in. No request left the
computer.

1. **The user's:** `CLAUDE.md` in the config folder, then its `rules/`.
2. **Each folder from the top of the drive down to the one Claude Code starts in.** In each:
   `CLAUDE.md`, `.claude/CLAUDE.md`, `.claude/rules/`, `CLAUDE.local.md`.
3. **`AGENTS.md` and `.claude/AGENTS.md`** of the same folders, by default only when none of them has a
   `CLAUDE.md`, `.claude/CLAUDE.md` or `CLAUDE.local.md` that loads. The user's own `CLAUDE.md`, any rule,
   and a file that is blank or left out don't count. The setting is `pluginConfigs` → `cc-plugin-agents-md@builtin` → `options.instructionFiles`,
   read from the user's settings and not from a project's (Claude Code's docs, 2027-01-02).

An imported file follows the file that names it. Nothing overrides anything: every file is sent.

- **A repository's root does not stop the search.** Folders above it load too, and may be outside every
  folder Megatron was given. They are shown as not readable, never as absent.
- **The config folder's `CLAUDE.md` loads once, as the user's,** also for a project below the home
  folder. With `CLAUDE_CONFIG_DIR` naming another folder, `~/.claude/CLAUDE.md` is not read at all.
- **A worktree inside its main checkout** skips the main checkout's `CLAUDE.md`, rules and `AGENTS.md` but
  still loads its `CLAUDE.local.md`.
- `.claude/CLAUDE.local.md` is never read.
- A blank file is skipped. So is one over 4 MiB (the docs' limit; 5.6 MB was skipped, 120 KB was not).
- Files in a session's own scratch folder are refused.

**Below the starting folder** the same files load when Claude first opens a file in their folder or
below it. An `AGENTS.md` there gives way to a `CLAUDE.md` at the start or in its own folder, not to one in
another folder below. Megatron
looks for them without entering installed packages, build output or links, and stops at a limit. The
report then says it is incomplete.

## Rules

- Every `.md` in `rules/` and its subfolders, dot folders included, in order of path. `.MD` is not read.
- **A rule with `paths` waits** until Claude opens a matching file. `paths` is a list, or one string split
  at commas.
- **It loads at the start anyway** when `paths` is empty, blank, holds numbers, or is exactly `**`.
  `**/*` waits, and so does `**` beside another pattern.
- **Broken YAML is repaired first,** as for an agent (`docs/agents.md`, How a file is read), which the
  docs don't say. `paths: **/*.ts` therefore works. `paths: [src` becomes the pattern `[src`, which
  matches nothing, so that rule never loads. A block that is still unreadable loads at the start.
- `paths` in a `CLAUDE.md` does nothing, nor in a rule that another file imports.
- **What a waiting rule imports doesn't wait.** It loads at the start, without the rule.

## Imports

- **`@path` counts at the start of a line or after a space,** also inside bold, italics, a heading, a
  list, a quote or an HTML tag. Not after a quotation mark or a bracket, not in a link's address, and
  not inside code or an HTML comment.
- A `#part` and a closing `.`, `,`, `:`, `;`, `!` or `?` are dropped. `\ ` is a space. Any other
  backslash ends the path, so a Windows path must use `/`.
- The path starts from the importing file's folder, or from `~` or a full path. For a linked file that is
  the real file's folder.
- An `@path` in the settings block at the top of a file is not an import.
- **Four steps deep at most.**
- **The first way a file is reached settles it,** which also ends a cycle. A waiting rule that
  `CLAUDE.local.md` imports still waits, because rules come first. A file first reached four steps deep
  brings in nothing, also when another file names it directly. An import that isn't approved settles
  nothing: a rule that loads on its own still does.
- Any text file can be imported, with or without an extension. An image can't, nor can a folder.
- **Claude Code says nothing about an import it can't find.** `@name` is also how people write a
  username or an npm package, so only a path that looks like a file may be called missing.
- **An import outside the starting folder waits for approval,** kept in `.claude.json` under the project
  as `hasClaudeMdExternalIncludesApproved`. In a git repository the key is its root, or the main checkout
  for a worktree, and an approval under a subfolder does nothing. Outside one it is the starting folder
  itself. An import in the user's own files needs none. Claude Code asks once per project and not again after
  a refusal (its docs).

## Leaving files out

`claudeMdExcludes` holds glob patterns matched against full paths, and the lists of all settings files
are joined. Matching is case-sensitive, also on Windows. A bare `CLAUDE.md` matches nothing; it needs
`**/` before it. An import can be left out too.

The patterns are picomatch's. Megatron has its own matcher, because a repository can supply a pattern
that keeps a regular expression busy for hours. For `@(a|b)`, `{1..3}` and `[[:digit:]]` it says it can't
tell.

## The panel

- **Instructions** is a Configuration panel. It groups files by when they load, in the order Claude Code
  reaches them, and says why for each.
- **Sizes are estimates** from the file's length, never a measurement. `/context` measures them.
- **Opening a file reads it again,** up to 256 KiB, and shows it as Markdown that loads nothing and runs
  nothing. The window can ask only for a file in that project's last list, and access is checked again. No text is stored.
- **It reports only what is certain:** a missing import, identical text, a pattern that matches nothing, a
  very long file. Whether two files contradict each other is a judgement it doesn't make.

## Auto-memory

Measured the same way, 2027-01-02. Claude keeps notes about a project for itself.

- **The folder** is `projects/<name>/memory/` in the config folder. The name is the repository's root, or
  the main checkout for a worktree, with every character other than an unaccented letter or digit turned
  into `-`. Past 200 characters it is cut and gets a suffix made from the whole path. For a worktree of a
  bare repository it is the shared git folder, and outside a repository the starting folder. A linked project
  folder goes by its real path, and a Windows short name stays as it is. An accent kept
  as a character of its own isn't joined to its letter first (measured on Windows only).
- **Settings:** `autoMemoryEnabled` turns it off and `autoMemoryDirectory` moves the folder. For both, a
  project's file wins over the user's. The folder must be a full path or start with `~/`. A settings file with
  broken JSON is passed over.
- **Only `MEMORY.md` is sent,** up to 200 lines or 25,000 characters. Its settings block and any comment
  that starts a line are taken out before counting. A comment inside a sentence, a list or code is sent. Its `@path`s are not imports. Claude opens the other notes when it needs them.

**Megatron doesn't look until the user chooses Show,** because the notes can be personal. The choice is
one switch for all projects, off by default, kept in `preferences.json` as `showsAutoMemory`. While it is off
the folder isn't even listed. Once on, main reads `MEMORY.md` for its size and lists up to 500 others, without hidden folders or installed packages. Text is
read only when a note is opened, and never stored.

## Not seen

Any screen listing instructions must say so.

- The organization's `CLAUDE.md` and managed settings (#53).
- Folders added with `--add-dir`, `--setting-sources`, and variables set for one session, such as
  `CLAUDE_CODE_DISABLE_AUTO_MEMORY` and `CLAUDE_CODE_PROJECT_DIR_NAME`.
- What loaded in a past session: this page says what would load now.
