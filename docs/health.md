# Health

Owns how Megatron turns what it already knows into one list of things that need attention.

Implementation: `src/main/health/` (`findings.ts` builds the list, `hook-read.ts` reads the hooks, `dismissals.ts` stores what the
user hid, `service.ts` joins them); the page is `views/OverviewView.tsx`, with its wording and filters
in `lib/health-view.ts` (`DESIGN.md` owns the look); the database part is the `health` read in
`src/main/usage-reads.ts`; types in `src/shared/health.ts`.

## Locked decisions

| Area            | Decision                                                                                                                                                                                                                                                                            | Why                                                                                              |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Sources         | Only what a Scan, the plugin catalog on disk or an earlier `/context` run already found, plus the hooks, which are read from their files each time because nothing stores them (`data-model.md`, Hooks inspector). Asking for health never scans, runs `claude` or uses the network | Opening a page must cost nothing, and the MCP check and `/context` stay behind their own buttons |
| No score        | Findings and coverage, never a number or grade                                                                                                                                                                                                                                      | A score needs weights nobody can justify, and it moves when coverage does                        |
| All clear       | Allowed only when every source is `checked`. Otherwise say what was not checked                                                                                                                                                                                                     | "Nothing found" after a scan that couldn't read half the folders is a false claim                |
| Grouping        | One finding per rule and resource, with the details inside it. Unused skills and cut descriptions are one finding each                                                                                                                                                              | Eight rows for one rule on four skills hide the rest of the list                                 |
| `/context`      | Never measured is not a problem, and doesn't block the all clear. The report carries its date                                                                                                                                                                                       | It costs a run that only the user may start                                                      |
| Plugin updates  | Dated by the marketplace's `lastUpdated` in `known_marketplaces.json`, read when asked                                                                                                                                                                                              | The catalog can be weeks old. A column in the index would make every user rescan for it          |
| Hidden findings | In `preferences.json` (`healthDismissals`), per Claude Code folder, as hashes only                                                                                                                                                                                                  | They must survive an index rebuild, and the file must not gain paths, names or messages          |

## The projects a finding is about

One finding can be about several projects, such as a broken hook in a plugin that two of them have.
`scope` holds the first, for display; `projectPaths` holds all, and is what a project page must use.
It is empty for what is the user's own. An update counts only for the projects whose copy is out of
date, and a plugin's skill or agent only for those that use that version and have it on.

## Hiding and coming back

A finding's id is its rule and a hash of its subject. Its facts are hashes of each problem inside
it, with the severity.

- Acknowledging or snoozing remembers the facts **last sent to the window**, so a problem that
  appeared since is never hidden unseen.
- A finding stays hidden while every current fact is remembered. Fixing one of several problems
  doesn't bring it back; a new one does.
- A remembered fact is dropped once a finished scan that fully read the source no longer finds it, so
  a problem that returns later is shown. A partial, failed or running scan proves nothing and drops
  nothing.

## Opening a finding

A finding opens the screen that shows its subject. An agent's page lists its own findings, including
ones hidden on Overview.

## Coverage

- A deleted project folder is a finding, but doesn't make its source partial: there is nothing left
  to read.
- Unused skills are `not-checked` when the prompt history is too short, has gaps or lacks
  transcripts. An empty list would read as "all used".
- Hooks are `partial` when any file that can hold one couldn't be read, unless its plugin or skill is
  switched off. A mistake counts only in a hook that is switched on; an event or type Megatron
  doesn't know is never a finding. A shared hook that is off for the user is read again in each
  project, which may turn it on.
- Agents need both the agents scan and the plugin scan. A listed skill is called not found only when
  every skill was read, and only as a suggestion: built-in skills and `commands/` files aren't in the
  index. A setting Megatron doesn't know is never a finding (`agents.md`).
- A plugin's agent is judged only in a copy of the plugin that is on in at least one place.
- When the whole Claude Code folder is unavailable, that one finding replaces every other scan
  finding: they all have the same cause.
