# Transcript ingest

Owns how `~/.claude/projects/**` transcripts become index rows: which records count, which are
skipped, how an invocation's origin is classified, and when a file is re-read. `CLAUDE.md` stays
authoritative for repo-wide decisions; the decisions below are locked here.

Implementation: `src/main/ingest/transcript-scanner.ts`; table shapes in `src/main/db/schema.sql`.

## On-disk shapes

Claude Code's own docs disclaim the transcript format as internal and versioned, so it can change
without notice: each line parses on its own and a malformed line is skipped, never fatal. Verified
against real transcripts:

- Main transcripts live at `~/.claude/projects/<project-dir>/*.jsonl`. Each subagent's conversation
  is a separate file at `<project-dir>/<sessionId>/subagents/agent-*.jsonl`, always one level deep,
  even when a subagent forks further. Its records carry the parent's `sessionId`.
- Every line carries top-level `timestamp`, `cwd`, `gitBranch`, `isSidechain`, and `sessionId`. Use
  `sessionId` (camelCase) only: a top-level `session_id` also appears and is not a duplicate.
- A Claude desktop fork can copy its parent's records **with the parent's `sessionId`**, so a
  record's `sessionId` doesn't identify the file that holds it (verified 2026-11-12: every
  user/assistant record of one fork carried its parent's id; only its own `cost-state` and title
  records carried its own).
- `cost-state.startTime` (epoch ms) usually survives resumes, rewinds, and forks and resets on `/clear`
  (exceptions: `docs/usage-analytics.md`, hazard 11); with
  the first `cwd` record's timestamp it is the fork-lineage key (`docs/usage-analytics.md`, hazard
  3).
- A `Skill` call is a `message.content[]` block with `type: "tool_use"`, `name: "Skill"`,
  `input.skill`, and `input.args`. Its `caller.type` is `"direct"` on every observed call, so nothing
  on the block distinguishes a user-explicit invocation from a model-triggered one.
- The skill then loads as a later `isMeta` user record whose text begins
  `Base directory for this skill: <folder>` and whose `sourceToolUseID` is the call's `tool_use` id
  (a slash command's is its direct child). That folder is which skill actually ran, so it is kept as
  `skill_invocations.skill_path` and attribution matches it before any name rule; only that line is
  read, never the skill body after it. `input.skill` is not enough on its own: a session started in a
  parent folder records two sibling repos' same-named skills as `<dir>:<name>` (verified
  2026-12-13, Claude Code 2.1.3xx).
- An MCP call is a `tool_use` block named `mcp__<server prefix>__<tool>` with a `toolu_` id. Its
  result is a later user record's `tool_result` block with that `tool_use_id`, `content` a string
  or an array of `text` and `image` blocks, and `is_error`. A call the user's permission rules or
  auto mode refused is also `is_error`, told apart only by the record's `toolDenialKind`
  (`permission-rule`, `automode-blocked`). Verified 2026-11-18 against 92 real transcripts:
  1,472 distinct calls, every one with an id; 31 of 110 errors were refusals. A result can reappear in a later `api-request-blob` record (the recorded request) without `toolDenialKind`, so only `user` records pair a result.
- **Agent runs.** Each subagent file has an `agent-<id>.meta.json` beside it: `agentType` (the agent's
  name), `isBuiltIn`, `toolUseId` when the Agent tool started it, and more. Its replies carry the same
  name as `attributionAgent`. A user's or project's agent is recorded by its `name`, a plugin's as
  `<plugin>:<name>` or `<plugin>:<subfolder>:<name>`, without the marketplace. Verified 2026-12-31
  with Claude Code 2.1.337 to 2.1.358: both names agreed in all 26 real runs and in a session with an
  invented project agent and two invented plugin agents.
- **A skill that forks writes the same files but isn't an agent run.** `agentType` says
  `general-purpose`, with no `toolUseId` and no `attributionAgent` (32 of 58 real files, same date).
  Counting by `agentType` alone would more than double that agent.

## Locked decisions

| Area                    | Decision                                                                                                                                                                                                                                                                             | Why                                                                                                                                                                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Transcript double-count | Filter `isSidechain === false` on a main transcript's own lines. A `subagents/*.jsonl` file is read in full, tagged `trigger_type = 'subagent'`, under the parent's `session_id` with an `agent_id`                                                                                  | `isSidechain` marks sidechain records interleaved in a main transcript, which duplicate subagent work. A subagent file is 100% `isSidechain: true` by construction, so the flat filter would drop it entirely                                                |
| Cost is main-only       | Cost is extracted from main transcripts only, never from subagent files                                                                                                                                                                                                              | A subagent's tokens are already inside the parent session's `cost-state` total (`docs/usage-analytics.md`, double-counting hazards); pricing subagent files too double-counts                                                                                |
| Global turn identity    | `turn_usage.logical_turn_key` and `source_uuid` are unique across the whole index, never scoped to `session_id`; a collision keeps one canonical row                                                                                                                                 | A resume/continue copies prior assistant records into a new session file without `isSidechain`, and a main/subagent pair can expose the same record twice. Per-session keys store the replay twice and corrupt model/effort counts and skill-cost allocation |
| Session identity        | A transcript's filename stem is its `session_id`, for the session row and for every invocation and turn read from it and its `subagents/` files; the record `sessionId` is only a fallback                                                                                           | A fork that copied its parent's `sessionId` otherwise overwrote the parent's row and filed its turns under a session that may since have been pruned                                                                                                         |
| Per-session turns       | `session_turn` records every turn key each session's files hold, replayed copies included, alongside the one canonical `turn_usage` row                                                                                                                                              | The lineage parent check needs the turns a fork holds that its candidate source lacks, which canonical ownership alone can't answer                                                                                                                          |
| One run per file        | An agent run is a subagent file whose replies carry `attributionAgent`, or whose meta file has a `toolUseId`. Its id is the file's name, unique across the index. A missing or damaged meta file never fails the session, and one that can't be read is tried again at the next Scan | An agent that is continued goes on in its file. The meta file only adds whether the agent is built in and names one that has not answered yet                                                                                                                |
| One parser version      | `TRANSCRIPT_PARSER_VERSION` covers every consumer of the walk: invocations, MCP calls, agent runs, session meta, `cost-state`, turns. Any semantic change to any of them, `cost-parser.ts` included, bumps it; there is no separate cost version                                     | A bump forces one reindex of already-indexed history even when mtime and size are unchanged, so a newly supported format applies to old sessions, not just new writes                                                                                        |

## Scan cadence

**Decision: skip a transcript whose mtime and size are unchanged, rather than keep a byte-offset
cursor.** A session's freshness is the latest mtime across its main file and every subagent file and meta file. A
cursor would need seek logic and truncation/rotation handling for no measurable gain.

Evidence: one full read of 81 MB across 146 transcript files (17,411 lines, 41 `Skill` calls, 0.24%
signal) took 0.066 s of raw I/O. Cost scales with lifetime history, and most of that history is
closed sessions whose mtime never changes again.

**Decision: save new sessions in batches of about 32 MiB, and settle everything else in one
transaction at the end.** In one transaction for all of it, a first scan that was stopped kept nothing
and every later scan started over (#168). A new session only adds rows, so a stopped scan leaves
whole sessions behind and the next one goes on from there; their fork lineages and per-skill costs
follow when a scan ends. A changed or deleted session takes away rows that another session may have
to give back, so those are never committed halfway.

## Invocation trigger classification

Origin (`user_invoked` vs `autonomous`) is recovered from the **nearest preceding user-role message
with string content**: the most recent such record while walking the transcript in order, which can
be several turns before the `Skill` call. User records whose `message.content` is an array carry
tool results, not typed text, and are skipped.

Three detection paths:

1. **`Skill` tool_use block.** `user_invoked` if the preceding message contains `/<skill-name>` as a
   word-boundary match (so `/grill-mean` doesn't match `/grill-me`); otherwise `autonomous`.
2. **Harness slash command.** A plain `user` record of the form
   `<command-message>…</command-message><command-name>/skill-name</command-name><command-args>…</command-args>`
   produces no `Skill` block at all. It is a real skill, not a built-in like `/clear`, only when its
   **direct child** (`parentUuid` match) contains `Base directory for this skill:`; no built-in ever
   produces that child. Verified across all local transcripts: 21 skill commands, 71 built-ins, 0
   false positives. Proximity instead of `parentUuid` misclassifies `/clear` whenever an unrelated
   record sits between. Always `user_invoked`.
3. **Automatic attribution.** Root-level `attributionSkill` on an `assistant` record names the skill
   whose instructions are active, by its **bare** name (`chrome-browser` for a call of
   `anthropic-skills:chrome-browser`), on every record while it runs, across later user turns, and in
   the subagents it starts. Against real transcripts (2026-12-13) it never appeared without a real
   call, so it counts only for a skill with no `Skill` or slash-command record anywhere in the session
   or its parent, compared by bare name, once per user turn. A turn's `active_skill` (cost
   attribution) resolves the bare name to the name the skill was last called by, so one skill's cost
   is never split across two names. Accepted: a skill the model really re-runs without a new call is
   counted once.

`preceding_user_text` keeps the text classification used. It recovers most `NULL` `args_text`
rows: the model omits `args` entirely when it self-triggers, which caused every observed `NULL`.

Accepted, not engineered around:

- **Cascade attribution.** One message can precede several `Skill` calls, so they share its text and
  its classification.
- **Image-caption stubs.** When the preceding message was an image, the text is a placeholder like
  `[Image: original 2438x1460...]`. Storage stays raw.
- **No time-window dedup.** Invocations dedupe on the transcript line's `uuid`. Claude Code's own
  `skillUsage` counter in `~/.claude.json` applies a 60-second window, so the two can differ by
  design.

## Integrity

- A changed session's main transcript and every subagent file must read and parse completely before
  any of its cached metadata, invocations, costs, or turns are replaced. An incomplete or unavailable
  read leaves the previous rows and freshness markers intact and makes the scan partial, with a scan
  issue naming the file (`source_unavailable`, `scan_limit`, or `source_invalid`).
- A transcript read in full that holds nothing to index is empty, not unreadable: Claude Code writes
  title-only stubs (`ai-title` and `agent-name` records, no `cwd`; seen 2026-12-04). It gets no
  session row and leaves the scan complete, since rescanning can never change it. Treating it as
  unreadable kept every later scan partial and froze the usage archive.
- Corrupt recorded costs reject that session's snapshot rather than overwrite valid prior costs.
- When a rescan or retention cleanup removes a canonical turn or invocation, a replay of it (parsed
  this scan, or read from an unchanged transcript) takes its place. Only matching replays are
  restored, so a turn removed from its sole source stays deleted, and a failure reading replay
  evidence rolls back the whole scan. `session_turn` and `session_call` record every key a session's
  files hold, so only the files of a session holding a replay are read again: Claude Code deletes an expired
  session often, and searching the others for replays took longer than a first scan (#101).

## New Claude Code version

The format changes without notice, so its known shapes are pinned by a corpus of synthetic
transcripts, `src/main/ingest/fixtures/transcripts/`, that `transcript-corpus.test.ts` runs through
the real scan and usage archive as part of `npm test`.

When a Claude Code release changes something, or before a Megatron release that touches this walk:

1. Compare record types, assistant and `cost-state` field names, and `effort` values in fresh local
   transcripts with the shapes above. Look at names and counts only.
2. Add a case for each new shape, labelled with the versions it was seen in. Keep the old cases: users'
   transcripts span versions. Mark a case `verified` only if the shape was seen in a real transcript or
   CLI run, and name where; anything guessed at is `hypothetical`.
3. If the parser reads any existing transcript differently, bump `TRANSCRIPT_PARSER_VERSION`.
4. A value Megatron doesn't know must read as unknown or not recorded, never as zero.

To turn a user's report into a case, rebuild its shape with the builders in `build.ts`. Never commit
lines from a real transcript, even edited ones: write invented text, ids, paths and numbers, and work
out the expected values by hand. A case that exposes a bug left for later carries a `knownGap` with
today's wrong value, so fixing the bug fails the test until the gap is removed.

## Not in scope

| Item                              | Why not                                                               | Revisit when                                                                      |
| --------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Recursive walk below `subagents/` | `subagents/` is verified flat                                         | A transcript nests subagent files deeper                                          |
| Full session content indexing     | It would create a second copy of every prompt and tool call ever made | A feature (replay, journal) needs message-level bodies, with its own privacy pass |
| Session replay / repo profile UI  | Deliberately cut even though the index makes it near-free             | The skills-first app proves it earns repeat opens                                 |
