# Megatron

Local-first desktop app that inventories, lints, and tracks usage of every Claude Code skill a user has (global, project, and plugin-installed), and manages installed plugins (enable/disable/update/uninstall via the `claude` CLI) and MCP servers (remove, reset project choices, logout via `claude mcp`). Skill inventory is read-only in v1; plugin and MCP server management are the scoped write capabilities, mediated entirely through the CLI's own commands.

**Real users.** Megatron has real users on macOS and Windows (no Linux build) and is built to scale to hundreds more, each with their own `~/.claude`: different plugin sets, Claude Code versions, project counts, and data volumes. This machine is one sample. Every fix, design choice, and grill-me recommendation targets that whole population: name the edge cases, handle each one, and choose the robust option over the one that only works here.

## Gotchas

- `npm test` is vitest only. Tests for the release and packaging scripts (`scripts/*.test.mjs`) run under `npm run test:package-security`; tests for the visual-verify harness and the Electron launch helpers run under `npm run test:visual-verify`, which CI does not run. End-to-end tests (`e2e/`) run under `npm run test:e2e` against the built `out/`, so build first; CI runs them on both OSes.
- `npm run db:reset` deletes only the derived index (`megatron.db`). `usage-history.db` and the folder grants in `preferences.json` survive. A `schema.sql` change rebuilds the index without it.
- `npm run dev` uses its own data folder (`megatron-dev`), not the installed app's `megatron`, so onboarding, folder grants and the usage archive start empty there.
- `src/renderer/src/components/ui/` is shadcn-vendored — don't hand-edit.
- Path alias `@/*` → `src/renderer/src/*` must be declared in **both** `tsconfig.json` (so the `shadcn` CLI resolves it) and `tsconfig.web.json` (so the renderer actually compiles).

## Locked decisions

Repo-wide. Subsystem decisions are locked in the owning doc — see the Docs table below.

| Area              | Decision                                                                                                                                                                                                                             | Why                                                                                                                                                                                                                                               |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tool scope        | Claude Code only, permanently — not "not built yet"                                                                                                                                                                                  | Megatron's identity. Multi-tool support (the shape is `references/skills-manager`'s `tool_adapters.rs`) needs an explicit, separate decision — not quiet scope creep                                                                              |
| Module system     | ESM source only — no `require`/`module.exports`/`__dirname`/`__filename`. The generated sandbox preload is the sole CJS output exception (`out/preload/index.cjs`).                                                                  | Electron sandbox preloads require bundled CJS. Main, worker, renderer, and source modules remain ESM; source lint still enforces this.                                                                                                            |
| Distribution      | macOS: own Homebrew tap (`Megatron-HQ/homebrew-tap`) + `install.sh` (curl, a release asset), ad-hoc signed until a Developer ID exists (then notarized); the app replaces its own bundle to update — no Mac App Store, no ad-hoc DMG | App Store mandates App Sandbox, which the permission model deliberately skips. Squirrel.Mac can't install ad-hoc builds and a browser-downloaded ad-hoc DMG hits Gatekeeper; `docs/releases.md` owns the details                                  |
| Generated mirrors | `AGENTS.md` (from `CLAUDE.md`) and `.agents/skills/` (from `.claude/skills/`) — never hand-edited, no symlinks                                                                                                                       | Git symlinks need Developer Mode **and** `core.symlinks=true` on Windows. Instead `.githooks/pre-commit` regenerates and re-stages both every commit; CI runs `node .githooks/pre-commit --check` as the backstop                                 |
| Schema changes    | `megatron.db` rebuilds itself when `schema.sql` changes (fingerprint in `PRAGMA user_version`) — never write a migration. `usage-history.db` is the opposite: additive-only, see `docs/data-model.md`                                | The index is a pure derived cache of `~/.claude/` (see `docs/data-model.md`); a full rescan is sub-second even at hundreds of MB of transcripts. The archive outlives Claude Code's ~30-day `history.jsonl` retention, so it can never be rebuilt |
| Renderer state    | TanStack Query for IPC-backed data, plain `useState`/Context for local UI state — no Redux/Zustand                                                                                                                                   | Every piece of real state so far is either Query-backed or genuinely local; no cross-cutting, deeply interdependent client-state graph exists yet that either library would solve                                                                 |
| Data table        | `@tanstack/react-table` backs the skills table; no virtualization for the table itself (`@tanstack/react-virtual` is only for the file viewer's file tree)                                                                           | Real `~/.claude` data is tens of skills, not thousands — the file tree's per-directory file count is the actual scaling concern                                                                                                                   |
| Table columns     | Name / Source / Description only — Path was cut                                                                                                                                                                                      | A truncated absolute path needing a tooltip to be legible was spending the table's widest column on data nobody read from the table itself; it lives in the file viewer's header instead                                                          |

## Branches and releases

Before any commit, push, PR, or release, invoke the `git-workflow` skill (`.claude/skills/git-workflow/`).

**CodeRabbit is off unless the user asks for it.** Comment `@coderabbitai review` only when the user asks for a review of a specific PR, and only on that PR. Never wait for it or hold a merge for it otherwise.

## Exploration budget

Bound exploration by default: read the requested file plus a small number of directly related files. No blind repo-wide search unless blocked.

Carve-out: any change touching `src/main/`, `src/preload/`, or `src/shared/` must first read the relevant IPC channel definitions and `isPathAllowed()` (`src/main/permissions.ts`) — **user-data reads route through it**; fixed CLI discovery, private app-cache preparation, packaged-asset serving, and the macOS self-update use separate capabilities described in `docs/security-hardening.md`; Tier 1 (`{skills,agents,plugins,projects}` of the one Claude Code config folder: the folder chosen in Settings, else `CLAUDE_CONFIG_DIR`, else `~/.claude`, resolved once at startup) is always allowed, Tier 2 repo folders come from `grantPath()`. These are the cross-process contract seams where a locally-correct change can silently break another process.

## Testing

TDD is required for new code in `src/main/`, `src/preload/`, and `src/shared/` — permissions, scanners, linters, db queries, IPC handlers, anything with a branch, loop, or transform. Before writing implementation code in that scope, invoke the `test-driven-development` skill (`.claude/skills/test-driven-development/`).

Exceptions: pure type definitions, constants, thin IPC pass-through wiring. `src/renderer/` is excluded entirely — no `.tsx`/jsdom in `vitest.config.ts`, intentionally. Existing untested code isn't retroactively in scope.

Renderer changes are verified by running the app (`npm run dev`) or the `visual-verify` skill — a rendering/regression smoke check, not an assertion suite.

Behavioral E2E tests (`npm run test:e2e`) drive the built app with invented data and a fixture `claude`. They cover onboarding, folder grants, skills, agents, plugin and MCP server actions, Usage, usage history backup and restore, the support report, and the security boundaries. **Not covered:** the live MCP check, measuring Resident tax, updates, and choosing another Claude Code folder, so don't claim a gate for them. `e2e/harness.mjs` passes the app a listed environment, never the inherited one, and fails any test in which Megatron starts an unexpected program, opens a terminal or makes a network request. Wait for app state there, never a fixed delay.

## Lint hygiene

A pre-existing lint error surfaced during verification gets fixed in the same session, not stepped around — the lint gate stays green. Generated output (`out/`, `dist/`) is excluded from ESLint config, never left to error.

This isn't cosmetic: ESLint enforces the ESM-only decision above, so a stray lint error can be masking a real architectural violation, not just style noise.

## Docs

A doc holds only what code can't say: locked decisions and cross-file invariants, facts about things outside the repo (Claude Code's on-disk formats, binary constants, empirical calibrations), non-goals with revisit triggers, and rejected alternatives. Anything an agent learns by opening the file it describes stays in that file; a _why_ that applies to one file is a comment there.

- **Edit in place.** Fold each change into the section it changes so the doc reads as current state. Dates belong only on empirical facts ("verified against real `~/.claude` 2026-08-16").
- **Work goes to GitHub issues, evidence to commits and CI.** A doc records what is decided.

Each doc below is authoritative for the locked decisions it owns.

| Doc                         | Covers (incl. locked decisions)                                                                                                              | Consult before                                                                                                                                                                |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/skill-scanner.md`     | The 3 skill sources; `.agents/skills/` out of scope; symlinks; scan integrity; frontmatter parsing; token estimation; linting                | Touching skill/plugin scanning in `src/main/ingest/`, `skill-parser.ts`, or `src/main/linter/`                                                                                |
| `docs/agents.md`            | Where agent definitions are found and what is not seen; how Claude Code reads and repairs a file; agent identity; what is stored; its runs   | Touching `agents-scanner.ts` or `agent-parser.ts`, or showing agents anywhere                                                                                                 |
| `docs/transcript-ingest.md` | Transcript on-disk shapes; `isSidechain`/`subagents/` double-count rule; scan cadence; `trigger_type`                                        | Touching `src/main/ingest/transcript-scanner.ts`                                                                                                                              |
| `docs/data-model.md`        | `better-sqlite3`; index rebuilds; no-FK join; plugin identity; resource contract; Usage project identity; `usage-history.db` additive-only   | Touching `src/main/db/` or plugin parsing; adding a resource type                                                                                                             |
| `docs/usage-analytics.md`   | Usage data sources; `cost-state` hazards and ingest; per-skill cost attribution; time placement; Resident tax                                | `src/main/ingest/` usage extraction, `src/main/db/` usage tables, or the Usage view                                                                                           |
| `docs/mcp-servers.md`       | MCP sources and precedence; server identity; stored-config redaction; tool-call attribution; live check; MCP writes; non-goals               | Touching MCP scanning, MCP tool-call ingest, MCP queries or lint rules, or the MCP section                                                                                    |
| `docs/instructions.md`      | Which `CLAUDE.md`, rule and `AGENTS.md` files load, in what order and when; imports; exclusions; auto-memory; what the inspector may claim                | Touching `src/main/instructions/`, or showing instruction files anywhere                                                                                                      |
| `docs/health.md`            | What counts as a health finding; grouping; when 'all clear' may be claimed; coverage; acknowledging and snoozing                             | Touching `src/main/health/`, or adding a lint rule or scan issue that should show there                                                                                       |
| `DESIGN.md`                 | Visual design system — colors, type, layout, elevation, shapes, components, app icon; the Usage chart rules and their departures             | Any `src/renderer/` UI work or app-icon change                                                                                                                                |
| `docs/releases.md`          | Publishing on macOS/Windows: unsigned-by-default signing switch, Homebrew tap, `install.sh`, updater behavior, upgrade paths to paid signing | Touching `electron-builder.yml`, `scripts/release-*.mjs`, `scripts/install.sh`, the release/tap workflows, `src/main/updater.ts` or `mac-self-update.ts`; adding code signing |
| `docs/performance.md`       | The benchmark and its invented data; baseline and budgets; when to rerun; what each resource limit means in practice                         | Adding a query, table or per-session work to a Scan or the main process; changing a scan limit; touching `scripts/bench/`                                                     |
| `docs/environment-setup.md` | M0 install quirks (npm allowlist, silent `extract-zip` no-op)                                                                                | `npm run dev` failing with `Error: Electron uninstall`                                                                                                                        |
