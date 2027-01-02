# Performance

Owns the benchmark, its recorded baseline, the budgets, and what Megatron's resource limits mean in
practice. `docs/security-hardening.md` owns why the limits exist. `CLAUDE.md` stays authoritative for
repo-wide decisions; the decisions below are locked here.

Implementation: `scripts/bench/`; budgets in `scripts/bench/budgets.json`.

## Running it

| Command (PowerShell needs the quotes)                 | Measures                                                         | Takes                |
| ----------------------------------------------------- | ---------------------------------------------------------------- | -------------------- |
| `npm run bench`                                       | 100 and 1,000 sessions                                           | 3 min                |
| `npm run bench '--' --size large`                     | 10,000 sessions                                                  | 20 min, 5 GB of disk |
| `npm run bench '--' --size limits`                    | Each documented limit, reached on purpose                        | 2 min                |
| `npm run bench '--' --size medium --profile <folder>` | Also writes a processor profile of every scan and of the queries | 3 min                |

The results are printed as a table and saved as JSON in `.bench/`, which git ignores.

## Locked decisions

| Area         | Decision                                                                                                                                                           | Why                                                                                                                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Data         | Invented by a seeded generator, in a temporary folder removed afterwards. The measuring process gets a listed environment with an invented home                    | A benchmark must never read a real `~/.claude`, and results must be safe to publish. They hold no path, host name or user name                                                            |
| What runs    | The app's own modules, inside Electron run as Node, through the real scan worker                                                                                   | V8, SQLite and the worker's memory limit then behave as in the app. Plain Node ships other versions                                                                                       |
| Correctness  | Every scan's row counts are checked against what the generator wrote or, once transcripts were deleted, against a first scan of the rest. A mismatch stops the run | A fast scan that loses rows is not a result                                                                                                                                               |
| Old archives | A year of history is made by copying archived rows back in time, not by writing a year of transcripts                                                              | Claude Code prunes transcripts after about 30 days and the archive never does, so this is what a long-time user has. A new archive column fails the copy until `age-archive.mjs` names it |
| Budgets      | Twice the Windows baseline's median, rounded. A scan that has no baseline yet gets the 10-minute limit                                                             | The small size's median first scan moved by 50% between two runs on one computer. Twice still catches a change in how the work grows, which is what this is for                           |
| CI           | Runs the small size on both systems, reports in the job summary, and never fails the build                                                                         | A shared runner's speed varies too much for a time to block a merge                                                                                                                       |
| Renderer     | Not measured                                                                                                                                                       | There is no reliable number without a visible window. The query time behind each request is measured instead                                                                              |

## When to run it, and when to rerun

Run the default sizes before merging a change to `src/main/ingest/`, `src/main/db/` or project
discovery that adds a query, a table or work per session. Run nothing else heavy beside it.

- A measurement with a spread above 25% is repeated by itself, up to twice as many runs. If it is
  still marked unsteady, close other programs and run again.
- The report states how busy the computer was before and after. Above 20% it is not a clean baseline:
  compare rows within the run, or run both versions one after the other. A scan of 50,000 folders took
  37 s on a quiet computer and 78 s on a busy one.
- Over budget twice in a row on a quiet computer is a regression. Find the cause with `--profile`,
  then fix it or open an issue. Raise a budget only with the reason in the commit.

## Baseline

2026-12-27, Windows 11, Ryzen 7 4700U (8 cores), 15 GB, Electron 43.8.7. Medians. Other programs used
9 to 62% of the processor around the runs, but three runs of the medium size agreed within 7% on
every scan. "Old" means a year of archive: 12 times the sessions shown. At 10,000 sessions,
an earlier run took 81 s for the first scan.

The rows "Rescan, old" and "Shares rebuilt, old" and the old heap are from 2026-12-29, after #167, with
other programs using 9 to 62% of the processor. At 10,000 sessions they come from two scans under the
app's own limits: the one that first gave the old sessions their shares took 186 s, the next 61 s. The
full rebuild there was timed on its own, on an invented archive with about as many responses. "Activity by
project, old" is from 2027-01-01 (#122). "Usage calendar, old" is from the same day, after
#169. The two usage reports are from 2027-01-02 (#127).

The slow requests run in a worker (`usage-read-worker.ts`, #169), so their time is how long a panel
waits, not how long the window freezes. With 120,000 archived sessions, a main
thread that only waited for the worker was never blocked for more than 54 ms, while the overview
itself took 5 to 26 s, depending on what else the computer was doing.

| Measured                      | Key                                | 100 sessions | 1,000 sessions | 10,000 sessions   |
| ----------------------------- | ---------------------------------- | ------------ | -------------- | ----------------- |
| First scan                    | `scan.first`                       | 1.8 s        | 7.3 s          | 105 s             |
| Rescan, nothing changed       | `scan.unchanged`                   | 1.0 s        | 4.6 s          | 37 s              |
| Rescan, one file changed      | `scan.oneChanged`                  | 0.9 s        | 4.6 s          | 35 s              |
| Rescan, one file deleted      | `scan.oneDeleted`                  | 1.0 s        | 4.7 s          | 42 s              |
| Rescan, old                   | `scan.unchangedOldArchive`         | 1.0 s        | 5.2 s          | 61 s              |
| Project discovery             | `query.new.projectDiscovery`       | 180 ms       | 1.4 s          | 6.6 s             |
| Shares rebuilt, old           | `query.oldArchive.shareRebuild`    | 393 ms       | 6.0 s          | 86 s              |
| Skills list, old              | `query.oldArchive.skillsList`      | 12 ms        | 129 ms         | 2.6 s             |
| Usage overview, old           | `query.oldArchive.usageOverview`   | 69 ms        | 841 ms         | 13.4 s            |
| Usage calendar, old           | `query.oldArchive.usageCalendar`   | 22 ms        | 179 ms         | 2.1 s             |
| Usage report of a year, old   | `query.oldArchive.usageReport`     | 60 ms        | 752 ms         |                   |
| The same by effort, old       | `query.oldArchive.effortReport`    | 126 ms       | 1.9 s          |                   |
| Usage of MCP servers, old     | `query.oldArchive.usageMcp`        | 10 ms        | 131 ms         | 2.3 s             |
| MCP servers list, old         | `query.oldArchive.mcpList`         | 11 ms        | 176 ms         | 2.6 s             |
| Project matching, old         | `query.oldArchive.projectMatching` | 3 ms         | 35 ms          | 551 ms            |
| Activity by project, old      | `query.oldArchive.projectActivity` | 10 ms        | 103 ms         |                   |
| Scan worker heap, new and old |                                    | 17 and 17 MB | 39 and 50 MB   | 86 and 202 MB     |
| Archive file, new and old     |                                    | 2 and 22 MB  | 16 and 199 MB  | 165 MB and 2.0 GB |

### Mac

2026-12-27, **GitHub Actions runner**, a virtual Apple M1 with 3 cores and 7 GB. The runner was over
90% busy and under 500 MB of memory was free, so read this as "a Mac stays well inside the budgets",
not as what a Mac can do. The 10,000-session size has not been run on a Mac, and "Rescan, old" and
"Usage calendar, old" are from before #167 and #169.

| Measured            | 100 sessions | 1,000 sessions |
| ------------------- | ------------ | -------------- |
| First scan          | 410 ms       | 2.3 s          |
| Rescan, one changed | 272 ms       | 1.3 s          |
| Rescan, one deleted | 309 ms       | 1.5 s          |
| Rescan, old         | 478 ms       | 4.2 s          |
| Project discovery   | 32 ms        | 221 ms         |
| Skills list, old    | 8 ms         | 83 ms          |
| Usage overview, old | 45 ms        | 531 ms         |
| Usage calendar, old | 36 ms        | 401 ms         |
| Scan worker heap    | 15 to 28 MB  | 39 to 85 MB    |

## Budgets

In milliseconds. `scripts/bench/bench.test.mjs` fails when this table and `budgets.json` differ.

| Key                                | 100 sessions | 1,000 sessions | 10,000 sessions |
| ---------------------------------- | ------------ | -------------- | --------------- |
| `scan.first`                       | 3,000        | 15,000         | 210,000         |
| `scan.unchanged`                   | 2,000        | 9,500          | 75,000          |
| `scan.oneChanged`                  | 2,000        | 9,500          | 70,000          |
| `scan.oneDeleted`                  | 2,000        | 9,500          | 85,000          |
| `scan.unchangedOldArchive`         | 2,000        | 11,000         | 130,000         |
| `query.new.projectDiscovery`       | 500          | 3,000          |                 |
| `query.oldArchive.shareRebuild`    | 500          | 9,000          |                 |
| `query.oldArchive.skillsList`      | 30           | 260            |                 |
| `query.oldArchive.usageOverview`   | 150          | 1,700          |                 |
| `query.oldArchive.usageCalendar`   | 50           | 360            |                 |
| `query.oldArchive.usageReport`     | 120          | 1,500          |                 |
| `query.oldArchive.effortReport`    | 250          | 3,900          |                 |
| `query.oldArchive.usageMcp`        | 25           | 280            |                 |
| `query.oldArchive.mcpList`         | 25           | 350            |                 |
| `query.oldArchive.projectMatching` | 10           | 70             |                 |
| `query.oldArchive.projectActivity` | 20           | 210            |                 |

## What the limits mean

| Limit                                               | Measured                                                                                                                                                                            |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 60 s without progress, 10 minutes in all            | A first scan of 10,000 sessions takes 108 s and finishes. Stopped at 25 s, one kept 5,330 sessions and the next scan read the rest                                                  |
| 384 MiB of worker heap                              | Enough for a rescan with 10,000 sessions and 120,000 archived ones, which peaks at 202 MB: shares are calculated one lineage at a time                                              |
| 200,000 records or 128 MiB kept from one transcript | A transcript at 95% of either is read in under 2 s, with at most 139 MB of heap                                                                                                     |
| 20,000 entries in one folder                        | A project folder with 20,001 transcripts is left out whole and reported as unavailable. Its earlier rows stay. Accepted: Claude Code's 30-day prune keeps real folders far below it |
| 50,000 folders searched for projects                | Takes 28 s, and every folder counts as progress. The skills part reports itself as partial, and folders past the limit are not searched                                             |
