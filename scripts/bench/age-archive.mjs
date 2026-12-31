// Gives a usage archive the history of someone who has used Claude Code for months. Claude Code
// deletes transcripts after about 30 days and the archive never does, so an old archive holds many
// times what the index does. Writing and scanning those months would take far longer than copying
// the archived rows with new ids and earlier dates.
const DAYS_PER_COPY = 30

const ID_COLUMNS = new Set([
  'session_id',
  'logical_turn_key',
  'source_uuid',
  'tool_use_id',
  'agent_id',
  'continued_in_session_id',
  'parent_session_id'
])
const TIME_COLUMNS = new Set(['started_at', 'invoked_at', 'typed_at', 'counter_start'])
const UNCHANGED_COLUMNS = new Set([
  'project',
  'cwd',
  'model',
  'effort',
  'agent_name',
  'is_built_in',
  'active_skill',
  'skill_name',
  'skill_path',
  'trigger_type',
  'qualified_name',
  'is_slash_command',
  'copies',
  'has_totals',
  'is_zeroed',
  'is_error',
  'is_denied',
  'result_chars',
  'result_images',
  'has_unknown_model_cost',
  'is_estimate',
  'is_partial'
])
const COUNT_COLUMN = /(_tokens|_usd)$/
// One row per plugin skill or time range, whatever the age of the archive.
const TABLES_WITHOUT_HISTORY = [
  'history_coverage',
  'history_transcript_coverage',
  'history_subagent_coverage',
  'history_plugin_skills'
]

// Every archive column must be named above, so a column added later can't be copied wrongly unseen.
export function copiedColumnSql(table, column) {
  if (ID_COLUMNS.has(column)) return `${column} || @suffix`
  if (TIME_COLUMNS.has(column))
    return `CASE WHEN ${column} = '' THEN '' ELSE strftime('%Y-%m-%dT%H:%M:%fZ', ${column}, @shift) END`
  if (UNCHANGED_COLUMNS.has(column) || COUNT_COLUMN.test(column)) return column
  throw new Error(`Add ${table}.${column} to scripts/bench/age-archive.mjs`)
}

// `derivedTables` are rebuilt by the next scan. Returns the number of sessions the archive now holds.
export function ageArchive(archive, copies, derivedTables) {
  const skipped = new Set([...TABLES_WITHOUT_HISTORY, ...derivedTables])
  const tables = archive
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'history_%'")
    .pluck()
    .all()
    .filter((table) => !skipped.has(table))
  archive.transaction(() => {
    for (const table of tables) {
      const columns = archive
        .prepare(`SELECT name FROM pragma_table_info('${table}')`)
        .pluck()
        .all()
      archive.exec(`CREATE TEMP TABLE original AS SELECT * FROM ${table}`)
      const copy = archive.prepare(
        `INSERT INTO ${table} (${columns.join()})
         SELECT ${columns.map((column) => copiedColumnSql(table, column)).join()} FROM original`
      )
      for (let number = 1; number <= copies; number++)
        copy.run({ suffix: `~${number}`, shift: `-${number * DAYS_PER_COPY} days` })
      archive.exec('DROP TABLE original')
    }
  })()
  return archive.prepare('SELECT COUNT(*) FROM history_sessions').pluck().get()
}
