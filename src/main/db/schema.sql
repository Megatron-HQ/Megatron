CREATE TABLE IF NOT EXISTS skills (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('global', 'project', 'plugin')),
  source_path TEXT NOT NULL UNIQUE,   -- discovered path, not realpath (docs/skill-scanner.md)
  plugin_name TEXT,                   -- 'name@marketplace' composite, plugin-tier only
  description TEXT,                   -- NULL/empty is a valid, lint-worthy state
  last_scanned_at TEXT NOT NULL,       -- ISO8601
  est_listing_tokens INTEGER NOT NULL DEFAULT 0,  -- name + description, the always-resident cost;
                                                   -- chars/CHARS_PER_TOKEN, calibrated not exact
                                                   -- (docs/skill-scanner.md, Token estimation)
  est_body_tokens INTEGER NOT NULL DEFAULT 0,     -- full SKILL.md, the cost when the skill fires
  project_root TEXT,                   -- granted repo root; NULL for global/plugin. Scopes
                                        -- invocation counts to this repo's own sessions when
                                        -- another repo has a same-named skill.
  license TEXT,                        -- frontmatter `license:`, NULL if absent
  metadata_json TEXT,                  -- frontmatter `metadata:` block, JSON-serialized as-is
  created_at TEXT,                     -- SKILL.md birthtime; NULL for plugin skills (see install_at)
  modified_at TEXT,                    -- SKILL.md mtime; NULL for plugin skills (see install_at)
  is_synced INTEGER NOT NULL DEFAULT 0, -- global skill found under a reserved synced/ dir
                                        -- (claude.ai sync) — lowest-priority source, see
                                        -- docs/skill-scanner.md
  hook_events TEXT,                    -- JSON array of the plugin's hook event names, the same set
                                        -- as its plugin_components 'hook' rows; NULL for
                                        -- global/project skills and for plugin skills whose plugin
                                        -- declares no hooks
  disabled_reason TEXT,                -- NULL when enabled. 'plugin' when the owning plugin's
                                        -- settings.json enabledPlugins entry is false (Claude Code
                                        -- unloads the whole plugin). 'override' when settings.json
                                        -- skillOverrides has this skill set to "off" (plugin skills
                                        -- can't carry this one — see docs/skill-scanner.md)
  model_invocable INTEGER NOT NULL DEFAULT 1  -- 0 when Claude Code keeps this skill's description
                                        -- out of its skill listing (user-invocable only, so it
                                        -- costs 0 listing tokens). Set by frontmatter
                                        -- 'disable-model-invocation: true' or settings.json
                                        -- skillOverrides '<name>: user-invocable-only'. Distinct
                                        -- from disabled_reason: the skill still runs via /name.
);

CREATE TABLE IF NOT EXISTS sessions_meta (
  session_id TEXT PRIMARY KEY,        -- transcript's `sessionId` (camelCase)
  cwd TEXT NOT NULL,
  git_branch TEXT,                    -- NULL when cwd isn't a git repo
  started_at TEXT NOT NULL,           -- timestamp of the first line carrying a `cwd` field
  message_count INTEGER NOT NULL,     -- count of lines where type IN ('user','assistant')
  continued_in_session_id TEXT,       -- present even when the transcript has no cost-state
  source_mtime_ms INTEGER NOT NULL,   -- transcript file's mtime at last scan (docs/transcript-ingest.md)
  source_size_bytes INTEGER NOT NULL DEFAULT -1,
                                     -- total bytes across the parent transcript and its subagents;
                                     -- pairs with mtime to detect appends that retain the same mtime
  transcript_parser_version INTEGER NOT NULL DEFAULT 0,
                                     -- bumps when parser semantics change, forcing a safe one-time reindex
  title TEXT                          -- last custom-title, else last ai-title. Index only: the archive
                                     -- copies explicit columns, so a chat's own words never outlive it
);

CREATE TABLE IF NOT EXISTS skill_invocations (
  id INTEGER PRIMARY KEY,
  source_uuid TEXT NOT NULL UNIQUE,   -- the transcript line's own `uuid` — natural dedup key
  session_id TEXT NOT NULL REFERENCES sessions_meta(session_id),
  skill_name TEXT NOT NULL,           -- no FK to skills.id — locked decision
  args_text TEXT,                     -- kept: a deleted transcript's rows go on the next scan,
                                       -- so args never outlive their source
  invoked_at TEXT NOT NULL,
  trigger_type TEXT NOT NULL CHECK (   -- see docs/transcript-ingest.md
    trigger_type IN ('user_invoked', 'autonomous', 'subagent')
  ),
  agent_id TEXT,                      -- subagent filename stem; NULL for main-session invocations
  preceding_user_text TEXT,           -- nearest preceding user message; heuristic, nullable —
                                       -- see docs/transcript-ingest.md
  skill_path TEXT                     -- the folder Claude Code ran the skill from ("Base directory
                                       -- for this skill"); NULL when the transcript names none.
                                       -- Attribution matches it to skills.source_path first
);

-- The table has no non-unique index otherwise (only the source_uuid autoindex), so every
-- skill-usage query full-scans it: SKILLS_WITH_USAGE_SELECT runs a correlated subquery per
-- skill, and getSkillStats reads by skill_name and session_id. Added with the Usage Skills section.
CREATE INDEX IF NOT EXISTS idx_skill_invocations_skill_name ON skill_invocations(skill_name);
CREATE INDEX IF NOT EXISTS idx_skill_invocations_session_id ON skill_invocations(session_id);

CREATE TABLE IF NOT EXISTS plugin_registry (
  name TEXT NOT NULL,
  marketplace TEXT NOT NULL,
  marketplace_repo TEXT,              -- resolved from known_marketplaces.json; NULL if absent
  installed_version TEXT NOT NULL,    -- can literally be the string "unknown"
  scope TEXT NOT NULL CHECK (scope IN ('user', 'project', 'local')),
                                       -- 'project' is committed to the repo (.claude/settings.json),
                                       -- 'local' is that developer's own (.claude/settings.local.json)
  install_path TEXT NOT NULL,
  last_scanned_at TEXT NOT NULL,
  installed_at TEXT,                  -- from installed_plugins.json; NULL if absent
  last_updated TEXT,                  -- from installed_plugins.json; NULL if absent
  git_commit_sha TEXT,                -- absent on semver-pinned installs
  disabled_reason TEXT,               -- NULL when enabled. 'plugin' when the enabledPlugins map
                                       -- resolved for THIS install's scope has name@marketplace
                                       -- set to false. Per-install, not per-identity: two scopes
                                       -- of one plugin can genuinely disagree.
  available_version TEXT,             -- latest version available on the marketplace; NULL if absent/unresolvable
  project_path TEXT NOT NULL DEFAULT '',
                                       -- owning project root for a project/local install, '' for
                                       -- user scope. NOT NULL with an empty-string sentinel rather
                                       -- than nullable because it is part of the primary key:
                                       -- SQLite does not enforce NOT NULL on a non-integer PK, and
                                       -- ON CONFLICT never matches a NULL, so a nullable column
                                       -- here would make every scan insert a duplicate row for
                                       -- every user-scope install. Read back as NULLIF(...,'').
  PRIMARY KEY (name, marketplace, scope, install_path, project_path)
                                       -- install_path alone can't separate installs: Claude Code's
                                       -- cache path is version-addressed
                                       -- (cache/<marketplace>/<plugin>/<version>), so the same
                                       -- plugin at the same version installed for two scopes, or
                                       -- for two different projects, shares one path.
);

-- One install's agents, commands, MCP servers, hooks, and LSP servers, resolved from disk
-- (docs/skill-scanner.md, Plugin components). Keyed by install_path, not plugin identity: installs
-- at different versions can ship different components, and installs sharing a path share them.
CREATE TABLE IF NOT EXISTS plugin_components (
  install_path TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('agent', 'command', 'mcp', 'hook', 'lsp')),
  name TEXT NOT NULL,                 -- without the plugin prefix; agents/commands keep `:` segments
  detail TEXT,                        -- description, MCP transport + host/program, LSP extensions.
                                       -- Never MCP args, env, headers, or URL path/query.
  source_path TEXT,                   -- the declaring file, for a future detail view
  PRIMARY KEY (install_path, kind, name)
);

-- One agent definition file (docs/agents.md). User and project files come from the agents scan, a
-- plugin's from the plugin scan. Never the instructions, nor a value without a column here: hooks
-- and MCP servers can hold credentials.
CREATE TABLE IF NOT EXISTS agents (
  scope TEXT NOT NULL CHECK (scope IN ('user', 'project', 'plugin')),
  source_path TEXT NOT NULL,
  project_path TEXT,                  -- project agents only
  install_path TEXT,                  -- plugin agents only, as in plugin_components
  name TEXT NOT NULL,                 -- without the plugin prefix
  description TEXT,
  status TEXT NOT NULL CHECK (status IN ('loaded', 'skipped', 'unknown')),
  problem TEXT CHECK (problem IN
    ('missing-description', 'invalid-name', 'settings-unreadable', 'over-limit')),
  model TEXT,
  tools TEXT,                         -- JSON list with credentials hidden; NULL when not declared
  disallowed_tools TEXT,              -- likewise
  skills TEXT,                        -- likewise
  permission_mode TEXT,
  memory TEXT,
  fields TEXT NOT NULL,               -- JSON list of every setting's name
  PRIMARY KEY (scope, source_path)
);

-- One call to an MCP server's tool, read from a transcript (docs/mcp-servers.md, Call data).
-- Metadata only: never the tool's input or its result.
CREATE TABLE IF NOT EXISTS mcp_tool_calls (
  tool_use_id TEXT PRIMARY KEY,       -- global, like turn_usage: a resume replays the same block
  session_id TEXT NOT NULL REFERENCES sessions_meta(session_id),
  cwd TEXT,                           -- the record's own cwd; a session can move folders
  qualified_name TEXT NOT NULL,       -- after `mcp__`: `<server prefix>__<tool>`. Split by the
                                       -- MCP queries against known servers, since a sanitized
                                       -- prefix can itself hold `__`
  invoked_at TEXT NOT NULL,
  agent_id TEXT,                      -- subagent filename stem; NULL in the main session
  is_error INTEGER,                   -- NULL when no tool_result was recorded
  is_denied INTEGER,                  -- refused by the user's permission rules or auto mode, which
                                       -- Claude Code also reports as is_error; NULL with no result
  result_chars INTEGER,               -- text characters returned; NULL with no tool_result
  result_images INTEGER               -- image blocks returned; NULL with no tool_result
);
CREATE INDEX IF NOT EXISTS idx_mcp_tool_calls_session_id ON mcp_tool_calls(session_id);

-- One agent Claude Code started, read from its own transcript file (docs/transcript-ingest.md, Agent
-- runs). Never what it was asked. Which definition ran is worked out when read (agent-activity.ts).
CREATE TABLE IF NOT EXISTS subagent_runs (
  agent_id TEXT PRIMARY KEY,          -- subagent filename stem, as in turn_usage.agent_id
  session_id TEXT NOT NULL REFERENCES sessions_meta(session_id),
  cwd TEXT,                           -- its own records' cwd: a session can move folders
  agent_name TEXT NOT NULL,           -- as Claude Code names it: a plugin's carries `<plugin>:`
  is_built_in INTEGER,                -- NULL when Claude Code didn't record it
  started_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_subagent_runs_session_id ON subagent_runs(session_id);

-- One MCP server Declaration in local, project, or user scope (docs/mcp-servers.md, Sources).
-- Plugin Declarations stay in plugin_components. Never a config value: see Stored config there.
CREATE TABLE IF NOT EXISTS mcp_declarations (
  scope TEXT NOT NULL CHECK (scope IN ('local', 'project', 'user')),
  project_path TEXT NOT NULL,         -- '' for user scope, for the reason plugin_registry gives
  name TEXT NOT NULL,
  transport TEXT CHECK (transport IN ('stdio', 'http', 'sse', 'ws')),
  problem TEXT CHECK (problem IN ('url_without_type', 'unknown_type', 'no_endpoint')),
  location TEXT,                      -- URL host or command basename
  env_keys TEXT NOT NULL,             -- JSON [{name, literal}]; never a value
  header_keys TEXT NOT NULL,          -- JSON [{name, literal}]; never a value
  arg_count INTEGER NOT NULL,
  has_literal_credential INTEGER NOT NULL,
  approval TEXT CHECK (approval IN ('approved', 'rejected', 'pending')), -- project scope only
  source_path TEXT NOT NULL,          -- the declaring file
  command_is_bare INTEGER,            -- stdio with a command: 1 when it is a bare program name looked
                                       -- up on PATH; NULL for remote servers (mcp-command-not-found)
  PRIMARY KEY (scope, project_path, name)
);

-- Per-project MCP facts outside any Declaration. project_path '' holds the user-level values.
CREATE TABLE IF NOT EXISTS mcp_project_state (
  project_path TEXT PRIMARY KEY,
  mcp_json TEXT CHECK (mcp_json IN ('read', 'missing', 'ungranted', 'unavailable', 'invalid')),
  connectors_disabled INTEGER NOT NULL -- disableClaudeAiConnectors, any settings source true
);

-- The /mcp per-project switches, by the name Claude Code wrote: a configured name,
-- plugin:<plugin>:<server>, or a Connector's display name ('claude.ai Slack').
CREATE TABLE IF NOT EXISTS mcp_server_toggles (
  project_path TEXT NOT NULL,
  server_name TEXT NOT NULL,
  toggle TEXT NOT NULL CHECK (toggle IN ('disabled', 'enabled')),
  PRIMARY KEY (project_path, server_name, toggle)
);

-- A plugin MCP server whose endpoint equals a Declaration's (docs/mcp-servers.md, Precedence).
-- Only the outcome of comparing the two: the endpoint itself carries credentials. Whether the
-- Declaration is enabled, and so wins, is decided per project when read.
CREATE TABLE IF NOT EXISTS mcp_endpoint_duplicates (
  install_path TEXT NOT NULL,
  server_name TEXT NOT NULL,          -- the plugin's server key, as in plugin_components.name
  scope TEXT NOT NULL,
  project_path TEXT NOT NULL,
  name TEXT NOT NULL,                 -- with scope and project_path, the mcp_declarations row
  PRIMARY KEY (install_path, server_name, scope, project_path, name)
);

-- Claude Code's own lifetime per-skill counter, mirrored from .claude.json `skillUsage` each Scan
-- (#85). Keyed by the name Claude Code called the skill by; it outlives transcript pruning, so it
-- stands in where Megatron's own record of a skill is empty. Claude Code dedupes it in a 60-second
-- window (docs/transcript-ingest.md), so it is never added to Megatron's own counts.
CREATE TABLE IF NOT EXISTS claude_skill_usage (
  skill_name TEXT PRIMARY KEY,
  usage_count INTEGER NOT NULL,
  last_used_at TEXT                   -- ISO 8601; NULL when Claude Code recorded no time
);

CREATE TABLE IF NOT EXISTS prompt_history (
  session_id TEXT NOT NULL,          -- history.jsonl sessionId; NO FK — spans pruned sessions
  project TEXT NOT NULL,             -- raw cwd string, matches sessions_meta.cwd
  typed_at TEXT NOT NULL,            -- history.jsonl timestamp (epoch ms) -> ISO 8601 UTC
  is_slash_command INTEGER NOT NULL  -- 1 = bare ^/[a-z][\w-]*$ line (/clear, /quit); heuristic,
                                     -- conflates tool control with a bare skill run (~1%) — see
                                     -- prompt-history-scanner.ts. Wiped and reloaded each Scan;
                                     -- mirrors history.jsonl, itself capped at Claude Code's
                                     -- cleanupPeriodDays prune (~30d default). No prompt text.
);
CREATE INDEX IF NOT EXISTS idx_prompt_history_typed_at ON prompt_history(typed_at);

CREATE TABLE IF NOT EXISTS lint_findings (
  id INTEGER PRIMARY KEY,
  skill_id INTEGER NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  rule_id TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('error', 'warning')),
  message TEXT NOT NULL,
  detail TEXT,
  file_path TEXT,
  line_number INTEGER,
  detected_at TEXT NOT NULL           -- ISO8601
);

CREATE INDEX IF NOT EXISTS idx_lint_findings_skill_id ON lint_findings(skill_id);

-- Cost-state mirror for the Usage view's Cost section (docs/usage-analytics.md). Read
-- verbatim from Claude Code's `cost-state` line — no bottom-up token pricing. Derived cache like
-- every table here: no scan-cache columns, freshness rides sessions_meta's mtime/size/parser-version
-- gate. Rows are stored as parsed; cost_lineage below resolves which counters to count.
CREATE TABLE IF NOT EXISTS session_cost (
  session_id TEXT PRIMARY KEY REFERENCES sessions_meta(session_id),
  total_cost_usd REAL NOT NULL,
  has_unknown_model_cost INTEGER NOT NULL DEFAULT 0,  -- CC couldn't price a model — total is a low estimate
  is_zeroed INTEGER NOT NULL DEFAULT 0,               -- cost-state present but 0/empty (CC v2.1.241-246 artifact)
  cost_state_start_time TEXT                          -- cost-state.startTime as ISO 8601; NULL when absent.
                                                      -- With sessions_meta.started_at it groups fork lineages
);

CREATE TABLE IF NOT EXISTS session_model_cost (
  session_id TEXT NOT NULL REFERENCES session_cost(session_id) ON DELETE CASCADE,
  model TEXT NOT NULL,                    -- normalized (normalizeModelKey); date suffix stripped
  cost_usd REAL NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  thinking_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL,
  cache_creation_tokens INTEGER NOT NULL,
  web_search_requests INTEGER NOT NULL,
  PRIMARY KEY (session_id, model)
);

-- One row per logical assistant response. Claude Code may write several physical JSONL
-- records for one response (thinking/text/tool blocks); logical_turn_key collapses those
-- records without summing the repeated usage payload.
CREATE TABLE IF NOT EXISTS turn_usage (
  id INTEGER PRIMARY KEY,
  logical_turn_key TEXT NOT NULL UNIQUE,
  source_uuid TEXT NOT NULL UNIQUE,
  session_id TEXT NOT NULL REFERENCES sessions_meta(session_id) ON DELETE CASCADE,
  request_id TEXT,
  message_id TEXT,
  turn_index INTEGER NOT NULL,
  model TEXT NOT NULL,
  effort TEXT CHECK (effort IS NULL OR effort IN ('max', 'xhigh', 'high', 'medium', 'low')),
  input_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL,
  cache_creation_tokens INTEGER NOT NULL,
  cache_creation_5m_tokens INTEGER NOT NULL,
  cache_creation_1h_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  thinking_tokens INTEGER NOT NULL DEFAULT 0,
  web_search_requests INTEGER NOT NULL DEFAULT 0,
  agent_id TEXT,
  active_skill TEXT,
  invoked_at TEXT NOT NULL
);

-- Every turn each session's files hold, replayed copies included. turn_usage keeps one canonical
-- owner per turn, so this is the only record of which turns a fork shares with its source.
CREATE TABLE IF NOT EXISTS session_turn (
  session_id TEXT NOT NULL REFERENCES sessions_meta(session_id) ON DELETE CASCADE,
  logical_turn_key TEXT NOT NULL,
  PRIMARY KEY (session_id, logical_turn_key)
) WITHOUT ROWID;

-- The same for skill invocations (source_uuid), MCP calls (tool_use_id) and agent runs (agent_id). A key held here with no
-- row of its own is a replay whose owner is gone, so only its session is read again. Nothing stops
-- two kinds from having the same key, so each is looked up by its own kind.
CREATE TABLE IF NOT EXISTS session_call (
  session_id TEXT NOT NULL REFERENCES sessions_meta(session_id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('skill', 'mcp', 'agent')),
  call_key TEXT NOT NULL,
  PRIMARY KEY (session_id, kind, call_key)
) WITHOUT ROWID;

-- Fork lineages (src/main/ingest/cost-lineage.ts, docs/usage-analytics.md hazard 3), rebuilt after
-- every scan. One row per session whose cost resolves to a priced head; the head carries the
-- lineage's exact spend in lineage_cost, so cost consumers read heads, never raw session_cost.
CREATE TABLE IF NOT EXISTS cost_lineage (
  session_id TEXT PRIMARY KEY,
  head_session_id TEXT NOT NULL,
  parent_session_id TEXT              -- the member whose counter this one started from; NULL for a
                                       -- root and for sessions linked only by continued-in
);

CREATE TABLE IF NOT EXISTS lineage_cost (
  head_session_id TEXT PRIMARY KEY REFERENCES session_cost(session_id) ON DELETE CASCADE,
  total_cost_usd REAL NOT NULL,
  has_unknown_model_cost INTEGER NOT NULL,
  is_estimate INTEGER NOT NULL        -- a shared ancestor was pruned; total is the head's own counter
);

CREATE TABLE IF NOT EXISTS lineage_model_cost (
  head_session_id TEXT NOT NULL REFERENCES lineage_cost(head_session_id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  cost_usd REAL NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  thinking_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL,
  cache_creation_tokens INTEGER NOT NULL,
  web_search_requests INTEGER NOT NULL,
  PRIMARY KEY (head_session_id, model)
);

CREATE INDEX IF NOT EXISTS idx_turn_usage_session_id ON turn_usage(session_id);
CREATE INDEX IF NOT EXISTS idx_turn_usage_invoked_at ON turn_usage(invoked_at);
CREATE INDEX IF NOT EXISTS idx_turn_usage_active_skill ON turn_usage(active_skill);

-- Materialized attribution for priced terminal sessions. A NULL skill_name is the
-- explicit General work bucket; partial indexes make that nullable identity unique.
CREATE TABLE IF NOT EXISTS session_skill_cost (
  session_id TEXT NOT NULL REFERENCES session_cost(session_id) ON DELETE CASCADE,
  skill_name TEXT,
  est_cost_usd REAL NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_session_skill_cost_named
  ON session_skill_cost(session_id, skill_name)
  WHERE skill_name IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_session_skill_cost_general
  ON session_skill_cost(session_id)
  WHERE skill_name IS NULL;

-- Time-stamped shares of the same priced terminal cost, for rolling Skills windows.
CREATE TABLE IF NOT EXISTS timed_skill_cost (
  id INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES session_cost(session_id) ON DELETE CASCADE,
  skill_name TEXT,
  model TEXT,
  allocated_at TEXT NOT NULL,
  est_cost_usd REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_timed_skill_cost_allocated_at
  ON timed_skill_cost(allocated_at);
