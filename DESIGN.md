# Design System: Megatron

## Overview

**Creative North Star: "The Inventory Ledger"**

Megatron reads like a well-kept ledger, not a dashboard performing busyness. Every skill gets one flat, neutral-ink row: global, project, and plugin sources sit in the same visual register, told apart by an icon and a word, never by color. Density is the feature. A page of quiet rows means nothing needs you.

Two surfaces depart from the ledger, each user-authorised and scoped to itself: **Usage**, a retrospective rather than an inventory (the Usage Stat numeral under Typography, hand-rolled animated charts under Components), and **Onboarding**, the first-run dialog (under Components). Usage's chart colors are not departures; they belong to the one color system below.

## Colors

Warm ledger ink on warm paper, with four color roles on top, each on its own channel: the lime stamp for "this is the active line," five status tones for state, four entity hues for what a thing is, and four model hues for Usage chart series. Nothing else carries color. Fourteen hues can't all stay colorblind-distinct from each other, so roles never share a surface: channel separation, not hue distance, keeps them apart (see Validation and the Channel Rule). Built on shadcn's `new-york`/`neutral` base. Every token is defined in `src/renderer/src/assets/main.css`, light values in `:root` and dark in `.dark`.

### Primary

- **Acid Lime** (`--accent-lime`, text on it `--accent-lime-foreground`; the same literal value in both themes): the ledger's one stamp of color. Marks the active sidebar filter and the fill of a primary CTA. Never body text, never a link: lime text on a light background reads poorly, and its rarity is the point. shadcn's own `--accent` is a neutral hover fill, not the stamp.

### Neutral (Warm Paper)

Every neutral carries one warm tint: OKLCH C≈0.011 at h82 in light, C≈0.008 at h75 in dark. Surfaces take the full tint; text and ink fills take half, so ink stays sharp; light cards and popovers stay pure white so they lift off the paper.

The window is a flat frame around one raised content sheet (see Layout). The two read apart on lightness alone (sheet:frame 1.10:1 light, 1.09:1 dark), so the sheet's edge never depends on its shadow rendering.

- **Frame** (`--frame`): the titlebar strip, rail, sidebars, and the gutter around the sheet. One step darker than the sheet in both themes.
- **Ledger Paper** (`--background`): the content sheet. Off pure white/black in both themes.
- **Card** (`--card`, `--popover`): panels, popovers, and dialogs.
- **Ledger Ink** (`--foreground`): primary text and icons.
- **Primary Stamp** (`--primary`): the default button fill.
- **Ink, Muted** (`--muted-foreground`): secondary text, column headers, captions, placeholders.
- **Surface Muted** (`--muted`, `--secondary`, `--accent`): hover fills, the status-pill fill, secondary buttons.
- **Frame Muted** (`--frame-muted`): the same fills on the frame. `--muted` and `--accent` nearly vanish on the light frame (1.05:1), so the `frame-surface` utility on the rail-and-sidebar wrapper rescopes both to this step (1.09:1), the darkest that keeps `--muted-foreground` count-pill text at 4.5:1. Dark reuses `--muted`.
- **Rule Line** (`--border`, `--input`): the 1px borders that do the elevation system's work. A solid warm step, never alpha white, so a rule reads the same over every surface it crosses.
- **Focus Ring** (`--ring`): the one keyboard-focus indicator everywhere, at least 3:1 on every surface it lands on.

### Status tones (functional, not decorative)

Five tones carry every state. States share tones rather than each taking a hue, so a new state picks the closest tone and gets its own icon. A sixth tone is a design decision.

- **Danger** (`--destructive`): lint errors, the context-budget dot once /context shows stripped descriptions, inline errors, destructive actions (plugin uninstall).
- **Warning** (`--warning`): lint warnings, Usage data-quality caveats, the Settings nav's Claude Code mark. On the frame it takes a darker step, `--frame-warning`, because the sheet's step is 2.85:1 on the light frame. `frame-surface` swaps it in, so it's the same tone rather than a sixth, and the dot still writes `bg-warning`.
- **Success** (`--success`): passing lint, up to date, the budget dot once /context shows every description intact, a granted folder in onboarding. Before /context has run, the dot is muted ink: the estimate alone gives no verdict.
- **Info** (`--info`): update available, and nothing else: the plugin update pill, PluginDetail's Update button, onboarding's update count, the rail gear's dot and its twin on Settings' Updates tab. Neutral notices (e.g. a folder already covered by a grant) stay muted ink even when they use the `Info` icon.
- **Dormant** (`--dormant`): present but inactive: a skill disabled via `skillOverrides` or a disabled plugin (`Power`), and a stale skill that hasn't run in the last 30 days of recorded sessions (`Clock`). A muted violet rather than a quieter red, so "turned off" never reads as "broken"; a skill can be both, since lint status and disabled state are independent.

### Chart ink (Usage)

- **`--usage-bar`**: the default bar fill. Every bar full ink, kept thin, with air between.
- **`--usage-bar-quiet`**: opt-in per chart, only where one value must be named and bar height doesn't carry it; the emphasized bar stays full ink and the rest go quiet. Also the "Other" fold for an unmapped model family.
- **Ordinal scales are ink ramps, never hue:** the punchcard's quantile opacity steps of `--usage-bar`, the contribution calendar's `--contribution-1..4` (usage ink mixed into the paper), and the effort mix's `color-mix` steps, with "not recorded" off the scale as `.usage-fill-unrecorded` stripes.

### Model series (functional, not decorative)

Four categorical hues, `--usage-series-1/2/3/4` (Sonnet, Opus, Haiku, Fable), carry series identity in the Usage view only, and only where a chart splits by model: ≤4 family hues, ever. Assigned by family in a fixed order, never by rank. Versions within a family are tints of its hue, newest full and older stepped toward the paper. Always direct-labeled: the hue rides a legend dot or a mark beside its own text label. A fifth family folds to `--usage-bar-quiet` ("Other"), never a generated hue. Lime is excluded: it's the stamp, and a near-yellow fails CVD beside the Opus orange.

### Entity identity

Four fixed hues name what a thing is: `--entity-skills` (violet), `--entity-mcp` (cyan), `--entity-memory` (magenta), `--entity-agents` (orange). Plugins, hooks, commands, and LSP servers stay neutral. Glyph tiles read `--entity-*-glyph` steps: light MCP and Agents are darkened there (`#0a86aa`, `#c26402`) because their base hues fall under 3:1 on their own tint; dark maps every step to its base, and the base hues stay for Resident Tax. Today the hues mark the entity glyph (Components) and Resident Tax's composition bar and ledger dots, where MCP tools and MCP server instructions share the MCP hue, deferred items use an outlined dot, and system overhead, unknown categories, the autocompact buffer, and free space stay neutral. Entity hues never color text, numbers, row backgrounds, selection, drill-in dialogs, or section icons, never change with rank or refresh, and never appear on the frame.

### Validation

Verified 2026-11-11 with the `dataviz` skill's `validate_palette.js`, against each theme's `--background` sheet, against `--frame` for the tones and neutrals the frame carries, and against `--popover` and the `--accent` selected-row fill for the entity glyph tiles.

- **Entities, all pairs** (marks can sit side by side in any order): worst colorblind ΔE 13.9 light / 11.8 dark; worst normal-vision ΔE 18.2 / 15.2. Dark steps run up to L 0.70 so marks clear 3:1; MCP's dark step (L 0.701) sits just past the validator's dark lightness band on purpose, its one flagged check.
- **Entity glyph tiles** (the glyph against a 10% tint of its own hue, over the surface beneath): Skills 5.15 on the popover / 5.06 on the sheet / 4.39 on a selected row light, 3.48 / 3.81 / 3.24 dark; Memory 5.19 / 5.14 / 4.44 light, 3.42 / 3.73 / 3.16 dark. The base light Agents dropped to 2.69 on a selected row and light MCP to 2.93 / 2.88 / 2.51, so each renders a darker glyph step: MCP `#0a86aa` (L 0.639→0.579) 3.71 / 3.65 / 3.18, Agents `#c26402` (L 0.641→0.601) 3.64 / 3.58 / 3.10. The light glyph set, all pairs: worst colorblind ΔE 9.4 (MCP ↔ Memory, deutan), worst normal-vision ΔE 16.8. Dark tiles use the base steps. A stronger tint costs contrast: at 16%, dark Skills on a selected row falls to 3.02.
- **Tones on the paper** (icons clear 3:1): light danger 5.77, warning 3.13, success 3.36, info 4.75, dormant 4.02; dark 5.66, 10.0, 9.68, 7.27, 6.90.
- **Tones on the frame:** light danger 5.25, warning 3.14 (the `--frame-warning` step), success 3.06, info 4.33, dormant 3.66; dark 6.17, 10.9, 10.6, 7.93, 7.52. The frame step keeps its neighbors apart: warning ↔ danger ΔE 10.9 colorblind (deutan) / 16.0 normal, warning ↔ success 8.8 (protan) / 21.6.
- **Frame and sheet:** sheet:frame 1.10:1 light / 1.09:1 dark. Light `--frame-muted` on the frame 1.09:1; `--muted-foreground` on `--frame-muted` 4.53:1 and on the frame 4.96:1.
- **Focus ring**, solid: light 3.88 on the sheet, 3.54 on the frame, 3.23 on `--frame-muted`, 3.20 on lime; dark 3.73, 4.07, 3.18, 3.84. WCAG asks for 3:1.
- **Model series, all pairs** (legend order isn't chart order): worst colorblind ΔE 9.2 light / 8.2 dark; worst normal-vision ΔE 16.3 / 16.9. Haiku green is 2.77:1 on the light paper, below 3:1; the required direct labels are its relief.
- **Across roles:** the closest pair is Agents ↔ warning: ΔE 2.2 deutan / 3.4 normal against the sheet's step (light), and ΔE 0.3 deutan / 0.9 protan / 2.3 normal against `--frame-warning`, which deuteranopes can't tell apart at all. Only the Channel Rule keeps them from meeting. The light Agents glyph step sits further off: ΔE 6.2 deutan / 6.5 normal against warning, 3.7 / 4.1 against `--frame-warning`; the MCP glyph step against info is 9.5 protan / 9.6 normal.

### Named Rules

**The One Stamp Rule.** Acid lime marks exactly one thing at a time (the active sidebar filter or a single primary CTA) and never appears as body text, a link, or a decorative fill. The rail's active section, the Settings pane nav, and its segmented control use ink-fill instead: they switch what's showing, they don't select an item. The app logo retains its fixed lime caps and sparkle as branding; those never signal selection or status.
**The Tones-Aren't-The-Stamp Rule.** Tones report state only and never substitute for lime. A status is never color alone: it pairs with an icon, and with a label wherever it renders as a pill. The narrow exceptions are the icon-only dormant `Power` and `Clock` in the table's icon tray and three ambient dots with no icon: the context-budget dot in the sidebar footer and the update dot on the rail gear, each labeled by a tooltip, and the gear dot's twin on Settings' Updates tab, labeled by the tab's screen-reader text.
**The Channel Rule.** Each color role keeps its hues in its own channel. Entity hues: entity marks only, never on the frame (rail and sidebars), where `--frame-warning` is indistinguishable from Agents for deuteranopes. Model hues: Usage chart marks that split by model, direct-labeled, only inside `components/usage/`. Tones: status pills and icons, the ambient dots, inline alerts and caveats, destructive actions. No hue ever means "active" (that's the stamp), a source tier, or a UI accent.
**The Monochrome-Chart-Ink Rule.** Usage charts draw magnitude and emphasis in `--usage-bar` ink alone. Color in a chart only ever means identity (model or entity), never a category. A tinted "data" color was considered and rejected: it would be the second accent the ledger forbids.
**The Every-Hue-Has-A-Role Rule.** A new hue joins exactly one role. Before it ships, re-run the validator against that role's hues (all pairs, `--pairs all`), check its closest pair in every other role, and record the numbers under Validation.

## Typography

**UI:** Geist Sans (`ui-sans-serif, system-ui, sans-serif` fallback). **Mono:** Geist Mono (`ui-monospace, monospace` fallback), for tabular and code-like data: paths, version strings, plugin IDs, token counts. Hierarchy comes from position and ink-vs-muted contrast, never a scale jump.

- **Title** (600, 16px, 1.3 line-height): the file viewer's detail title, the largest text in the product.
- **Label, App** (600, 14px): the header wordmark.
- **Body** (400, 13px): table cells, descriptions, general UI.
- **Label, Column** (500, 11px, uppercase, ink-muted, 0.04em tracking): column headers and chart labels.
- **Mono Data** (400, 12px Geist Mono, tabular-nums).
- **Section Header** (600, 13px, ledger ink): Usage panel and section headers; charts inside take Label, Column.
- **Usage Stat** (`.text-usage-stat`: 500, 30px Geist Mono, tabular-nums, −0.01em tracking): the three or four primary stat numerals in a Usage panel, and nothing else.

Rendered markdown in the file viewer has its own scale: h1 20px, h2 16px, h3 14px (all 600), h4–h6 at Body; code stays at Mono Data. Prose caps at `72ch`.

### Named Rules

**The No-Hero-Type Rule.** Nothing in the ledger exceeds 16px/600; to make something stand out, move it up in position or contrast, never in size. The Usage Stat is one exception: a retrospective's headline figures are a different surface class, and Geist Mono keeps it inside "Mono for data", so only size departs. Onboarding's step headlines are the other.

## Layout

A dense, Linear-style sidebar + list/detail shell, not a spacious admin dashboard. The window is a flat **frame** holding one raised **content sheet**. A persistent 56px icon rail switches sections (Overview, Skills, Agents, Plugins, MCP servers, Configuration, Usage), with the logo at its head, Settings at its foot, and a project/filter sidebar inside each section. The wordmark and the sidebar toggle sit above the sidebar filters, and the sidebar can collapse to leave the rail alone (see Sidebar collapse). A full-width top strip provides the macOS `hiddenInset` drag region and space for its traffic lights; Windows keeps its native titlebar above a thin gutter. The sheet fills the rest with the `xl` radius, a rule-line border, and `--sheet-shadow`; its top edge is the visible content edge. The scan banner, when shown, is the sheet's first row. The file viewer replaces the table when a row opens rather than layering over it. Usage renders one panel at a time in the same shell.

Content is fluid width everywhere except rendered markdown prose (`72ch`). The command palette (`⌘K`) is a modal overlay, not primary navigation, and doesn't reopen the decision against a sidebar search box.

## Elevation & Depth

**The Ledger-Lies-Flat Rule.** The frame is flat, and so is everything on the sheet: every on-page seam (scan banner, the file viewer's header and tree) is a 1px rule-line. The content sheet is the one at-rest surface with a shadow, and `--sheet-shadow` is its alone. Anything else casts a shadow only if it floats above the page (dropdowns, popovers, tooltips, dialogs, toasts, ⌘K), using shadcn's default scale unmodified. No gradients anywhere.

## Shapes

One radius scale rooted at `--radius: 0.625rem`, the same for every skill source (no tier gets its own geometry): `sm` for the tightest inner controls, `md` (the default) for buttons, inputs, and nav items, `lg` for cards and dialogs, `xl` for the content sheet, `full` for pills (badges, status chips, the budget track).

## Components

**Lucide** (`lucide-react`) for every icon. No status or identity signal is ever carried by color alone (the Tones-Aren't-The-Stamp Rule).

### Buttons

- Primary is `--primary`. A primary CTA that must stand out swaps in acid lime on the button itself, a targeted override rather than a new variant, per the One Stamp Rule. Destructive (plugin uninstall) is the danger tone; outline, ghost, and secondary are stock shadcn.
- Every hover dims to 90% of its own fill, never a separate token. Focus is the shared `--ring` on every interactive element, inputs included. shadcn's controls draw it as a solid 1px border inside a 3px, 50% halo; anything without that border draws the ring solid, because the halo alone is under 2:1.

### Text links

- **`TextLink`** is the one treatment for every inline "View X" / "Reveal X" affordance: an in-app `<button>` whose underline sweeps in on hover and focus-visible, drawn in ink, never lime.
- **Two registers.** The underline shows only on hover/focus, so a link leans on context. Sentence-embedded links and list-tail disclosure ("View all N") stay caption-quiet: 11px uppercase ink-muted. A standalone navigation link, alone under a paragraph where the eye expects the next section caption, takes 13px sentence-case ledger ink plus a leading context icon (e.g. `FileText` for "View SKILL.md"), because no section caption carries an icon.

### Badges / Chips

- **Source badges** (`SourceBadge`): outline, icon + label always paired (`Globe` global, `FolderGit2` project, `Blocks` plugin). No per-tier color; a trailing `Lock` marks plugin skills read-only.
- **Status pills** (`LintStatusBadge`): only the icon takes the tone; the label stays ledger ink, so status is legible to someone who can't tell the tones apart.
- **Plugin update pill** (`PluginBadges`): `ArrowUpCircle` + "Update" in the info tone.
- **Disabled** (`Power`): the dormant tone, icon-only with a tooltip in the table's icon tray, icon + "Disabled" in the plugin status pill.
- **Stale** (`Clock`): the dormant tone, icon-only with a tooltip in the icon tray. Never alongside `Power` or the shadow warning, which already explain why a skill doesn't run (`docs/usage-analytics.md`, Stale skills).

### Entity glyph

- **`EntityGlyph`** is the entity mark outside Resident Tax: a `rounded-lg` tile tinted with the entity's hue at 10%, holding the glyph in the full hue. The tile is part of the mark, not a row background.
- **Where:** the leading slot of ⌘K skill, agent and MCP server rows, the SkillDetail, AgentDetail and McpDetail headers, and PluginDetail's MCP server and agent rows. Memory renders once it has a surface of its own; plugins can't ship it. Plugins aren't an entity and get no tile; their ⌘K rows keep a muted `Blocks` in a slot of the same width so text lines up.
- **PluginDetail components** sit between the stats card and Installs, each under an 11px uppercase caption with its count (`Agents · 3`). MCP servers and agents are two-line rows led by the tile; commands and LSP servers are dense one-line mono rows on a `--muted` panel; hooks are outline chips, one per event. Names read as the user types them, with the plugin prefix dimmed (`/vercel:deploy`, `vercel:ai-architect`). A list over five shows five and a caption-quiet "Show all N" that expands in place. Rows are static: no hover, selection, or focus stop.
- Always beside text that names the entity, so the glyph is `aria-hidden` and identity is never color alone. Disabled skills, and the components of a plugin disabled in every scoped install, get a neutral tile (`--muted` fill, muted glyph); the header status pill names that state.
- Never on the frame and never as a section icon: the rail, onboarding's overview cards, and the Usage panel list keep an ink `BrainCircuit`.

### Table (the ledger's spine)

- Fixed row height and `table-fixed` columns, with Description filling the remainder: no horizontal scroll, no variable row height.
- Hover and selection share one absolutely-positioned highlight box that glides between rows on a spring instead of each row repainting; full-bleed and unrounded, matching the flat elevation.

### Projects section

- `FolderGit2` on the rail, right after Overview. A project isn't an entity, so it has no tile: its page's header carries the same icon in muted ink, `Folder` when it isn't a Git repository.
- **Sidebar:** All projects, then each state that has any: Ready, Needs access, Not found, Can't be read, Hidden. Hidden projects show only under Hidden and never count under All.
- **Table:** Project, State, Problems, Last active, latest active first. Problems leaves out suggestions and what the user hid in Overview; a dash means nobody can say, which isn't "None".
- **State pill:** `CircleCheck` success for Ready; `FolderLock`, `FolderX` and `CircleAlert` in the warning tone for Needs access, Not found and Can't be read; `EyeOff` muted for Hidden. "Not found" covers a folder that was deleted, moved, or is on a drive that isn't connected, since Megatron can't tell them apart; the notice names all three.
- **Detail:** the folder notice, Problems and suggestions, **In this project**, **From your setup**, Usage with its own period, Worktrees, then links to this project's Settings, Permissions and Hooks. Each resource list shows eight rows, then "Show all N".
- **An empty list is never left to speak for itself.** A line says that the project has nothing of its own only when everything was read; otherwise it says what Megatron couldn't read.
- **Off in this project** (`Power` dormant) marks a plugin the user has on that this project's settings turn off, and everything that plugin brings. Disabled means off for the user too; Unknown (`CircleHelp`) means a settings file couldn't be read.
- Back from a resource returns to the project and to the row that opened it. Nothing here changes a project: Add folder and Hide are the same as everywhere else.
- **See usage for this project** opens Activity for the same project and period. The table keeps prompts, tokens and estimated API-equivalent cost together by hour or local day. A dash means no figure was recorded. Back returns to the link with the selected period. All projects or a sidebar choice returns to ordinary Usage.

### Agents section

- An ink `Workflow` on the rail, between Skills and Plugins; the orange tile stays on the agent itself (AgentDetail header, ⌘K rows).
- **Sidebar:** All agents, User, the shared Projects tree, then Plugins, each with a count pill.
- **Table:** Name, Description, Source (User, the project, or the plugin), Runs, Last run, on the ledger table's fixed rows and gliding highlight. Description goes below 1000px. A status pill follows the name only when something is wrong: `Power` dormant for Disabled (no copy of its plugin that is on has it), `CircleX` destructive for Skipped, `TriangleAlert` warning for "Settings not read", `CircleHelp` muted for "Not checked".
- **Also ran**, under All agents only: runs of built-in agents and of names without one file, on a `--muted` panel with the reason in words. Its rows are static, since there is nothing to open. The line on which agents Megatron can't see always follows.
- **Detail:** the description, Findings, a stats card (Runs, Sessions, Last run, Tokens), Projects and Latest runs side by side, Settings, File, then Instructions as rendered Markdown in an outline card. Tokens always carry the line that they are part of the session totals.

### MCP section

- The rail's MCP entry is an ink `Plug`, like every section icon; the tinted tile stays on the server itself (McpDetail header, ⌘K rows).
- **Sidebar:** All servers, User, the shared Projects tree, then Plugins, claude.ai, and Observed, each with a count pill. Project rows count servers with a local or project Declaration; plugin servers live under Plugins only.
- **Table:** Name, Source (scopes in precedence order, `Local · User`), Transport, Calls, Status, on the ledger table's fixed rows and gliding highlight. The header names the date the call counts are complete from, the start of Megatron's unbroken transcript coverage ("Calls since Oct 16"); calls whose transcripts Claude Code has since pruned stay counted.
- **Connection column:** "Not checked" in muted ink with `CircleDashed` until the user runs **Check connections** (an outline header button with `RefreshCw`, `Loader2` while running, and "Checked 2 minutes ago" beside it). Then one pill per status: `CircleCheck` success for Connected; `TriangleAlert` and `KeyRound` in the warning tone for tools failing and sign-in needed; `CircleX` destructive for Failed; `Clock` muted for pending approval; `Ban` and `Power` dormant for rejected and disabled. The first check opens a one-time confirmation, since it starts the user's servers. The detail's Connection section shows the general result and a "Check in this project" text link per granted project.
- **Status pill:** `TriangleAlert` in the warning tone with a warning count; notices use `Info` in muted ink, since the info tone is reserved for updates; a plugin off everywhere shows `Power` and "Disabled"; otherwise `CircleCheck` and "OK". Live connection status replaces none of this; it arrives as its own column.
- **Usage panel:** "MCP servers" in the Usage sidebar, with the rail's ink `Plug`. Rolling stat numerals (Calls, Servers used, Errors, Result tokens), a single-series calls trend in chart ink, Top servers as a ranked list, an Errors and result weight table, and By project. Server names are text links into the MCP detail, and Back returns to this panel. No per-server hues: the split lives in the list and table, never the trend.
- **Actions:** each configured Declaration card ends in a row of `xs` outline buttons: Remove (destructive ink, `Trash2`), Log out for a remote one (`LogOut`), and "Reset this project's choices" on a project one (`RotateCcw`). Every one opens a confirm dialog first, with Remove's confirm in the destructive variant, and a project Remove warning in the warning tone that it edits a shared `.mcp.json`. While one runs, its button reads "Removing…" with `Loader2` and every MCP action button disables, since main runs one at a time. A failure is a destructive alert under that card; a command that ran but couldn't be confirmed is a warning-tone note with `TriangleAlert`, because nothing failed; success is a toast. An ungranted project's buttons disable beside a "Grant this folder to change it" text link to Settings › Project folders; a granted folder that is missing or unreadable reads "Folder missing" or "Can't read this folder right now" instead, since another grant can't help it. A plugin Declaration reads "Managed by plugin _name_", linking to the Plugin; a connector gets a Changes line, "Managed in claude.ai", linking out to its settings; an Observed server shows nothing.
- **Detail:** a stats card (Calls, Errors, Refused, Last used, Definitions), then Findings, Declarations, Switched off, and Tools used. Declarations are outline cards: scope and project, transport and host in mono, env and header key chips with a warning-tone "literal" mark, and a "Reveal file" text link. Definition tokens read "Not measured" until Resident tax has run this launch.

### Usage project lists

Claude app chats (folderless Claude desktop chats) fold into one "Claude app chats (N)" row in every project ranked list and the Project timeline, including the day and hour detail dialogs. It ranks and takes a share like any project, from the sum of its chats. A chevron toggle opens the chats beneath it, indented, as a nested ranked list with its own show-more; each chat's share stays of the whole window. Chats show their title, else "Claude app chat · <local start date>", in plain text (a title can hold `/`), and never their folder path.

### Usage reports

- **Period** in the header: This month, Last month, This year, Custom. Custom opens two native date fields, and a range that can't be used says why instead of showing the last report.
- **Summary:** the dates, three Usage Stats, and under each how it compares with the period before. Missing data is named in muted text below, never in the warning tone: an incomplete month is normal, not a fault.
- **Chart:** one bar for each day, or each month when the range is long, in chart ink. A time that wasn't recorded has a hatched floor (`usage-fill-unrecorded`), a time without use has no bar, and the running one is an outline. **Table** shows the same bars as rows.
- **Breakdown** by project, model or effort is a table, because each row has several figures. A project's name narrows the whole report to it. Claude app chats are one row that doesn't open.

### Overview (health findings)

- First on the rail (`LayoutDashboard`), and never where a new user lands: the app opens on the section last used, Skills until then.
- **Summary**, on the unfiltered page only: one headline with an icon, what wasn't checked under it, then quiet counts that link to their sections and the last scan's age. No score, no charts and no cards: the list is the page.
- **Headline tones:** success is only for "Nothing needs attention", which needs every source fully read (`docs/health.md`). Findings, "Nothing found in what was checked" and "Checking…" stay ink.
- **Finding rows** are ledger rows: a disclosure (chevron, severity icon, title, then kind · name · project) with an `xs` outline **Open** beside it. Errors are danger, warnings are warning, and suggestions are ink-muted `Info`, because the info tone means an update and nothing else.
- Open, a row shows what was found, what to do, when it was checked, then **Acknowledge** (outline) and three **Snooze** lengths (ghost), visible rather than in a menu. Hiding a finding moves focus to the next row and shows a toast with Undo. Back from what a finding opened returns to its row, open and focused.
- **Sidebar:** Needs attention, then only the types and projects that have findings, then Hidden while something is. A filter whose last finding goes falls back to Needs attention.

### Configuration (settings inspector)

- `SlidersHorizontal` on the rail, between MCP servers and Usage. The gear stays Megatron's own Settings.
- **Sidebar:** four panels, Settings, Permissions, Hooks and Instructions, under the lime stamp. Below them, "Show settings for" lists Every project (the user's own file), then each project. The chosen one takes ledger ink and a trailing `Check`, never lime, because the panel already holds the one stamp.
- **Settings files** head Settings and Permissions: scope badge, path in mono, status, then "Reveal file", highest precedence first. A missing file is muted; one that can't be read takes the warning tone. The line on what Megatron doesn't read is always there.
- **Setting rows** are ledger rows: key, value in effect, and the files it comes from. Values are mono; words of Megatron's own ("Unknown", "No effect", "Set, value hidden") are muted sans, so they never pass for a value. Open, a row shows every file that sets it as In effect, Overridden, No effect or Undecided. **Compare** adds a column with the value every other project gets.
- **Permission rows** group under Deny, Ask and Allow, the order Claude Code checks them. A pill carries at most one note, always muted: this page explains rules and never judges them, so nothing here is a warning or a success.
- **Hook rows** group under their event, in the order a session reaches them, with an event Megatron doesn't know last. A row shows the matcher, what runs, one pill and where it comes from; a `…` after the command means arguments are hidden. The pill says that the hook is off, else its worst mistake, else a note. Only a mistake the user can fix takes the warning tone. A filter by source shows when there is more than one.
- **Instruction rows** group by when a file loads: At the start, Later, Can't tell, Not loaded. A row shows its path within the project, why it waits or is left out, one pill, its scope and an estimated size. Only a broken import or pattern takes the warning tone. Open, a row explains itself and shows the file's text in a scrolling, focusable box. **Auto-memory** comes last, closed behind a Show button that becomes Hide; "Cut short" is its only warning.
- **Read-only:** no edit controls. Copy sits beside "Reveal file" on each value and rule, and copies the redacted text shown; a hidden value has no Copy, and neither does a hook.

### Rail (section switcher)

- Section level, one step larger than the sidebar's item level: 40px buttons holding 20px icons on a 56px rail, where sidebar rows stay 32px with 16px icons. The logo holds a fixed 56px slot at the rail's head, level with the sidebar's 56px brand row, so the section icons never move when the sidebar collapses.
- Icon-only, tooltip-labeled buttons sit on the frame behind one rule-line, with no shadow. The active section is ink-fill (`--frame-muted` + ledger ink), never lime: the rail switches which section shows, while selecting within a section is the sidebar's lime filter. Hover uses the shared vertical glide highlight; keyboard focus remains visible and reduced motion removes the glide travel.
- The Settings gear sits at the bottom of the rail. Settings also opens with `Cmd+,` / `Ctrl+,`. When an update is ready, an info-tone dot sits on the gear and its label reads "Settings · Update ready". A macOS install that requires a manual update uses the same dot with "Settings · Update available". While the dot shows, the gear opens Settings on Updates.

### Sidebar collapse

- The brand row reads "Megatron" with an icon-only toggle on its right (`PanelLeftClose`, "Collapse sidebar"); `Cmd+B` / `Ctrl+B` does the same and the tooltip names it. The shortcut is ignored while a dialog is open or focus is in a text field. The choice persists in `preferences.json`; a missing value means pinned. Megatron never collapses the sidebar on its own, at any window width.
- **Collapsed**, only the rail remains and the sheet takes the width. The rail's logo is the way back: on hover or keyboard focus it turns into `PanelLeftOpen`, "Pin sidebar", with its tooltip naming the shortcut.
- **Peek:** resting on a section icon for 150ms slides out **that section's** sidebar, pushing the sheet aside, never covering it, so it stays flat like the pinned sidebar (Ledger-Lies-Flat). Once it is out, another icon swaps it at once. The main page changes only on a click: the icon itself, or a pick in that sidebar (a filter, a Usage panel), which switches to its section first; expanding a project in the tree is not a pick. The rail's hover highlight stays on the previewed icon while the pointer is in its sidebar; the ink fill stays on the current page. It hides 300ms after the pointer leaves the rail and sidebar, or reaches the Settings gear, and at once on Escape (focus returns to the rail logo) or a click on the sheet. Its toggle reads "Pin sidebar"; pinning a previewed sidebar keeps it, switching to its section.
- **Only the section icons reveal it.** The logo, the rail's empty space and the gear never do, so the gear and logo keep their tooltips; the section icons' tooltips stay hidden while collapsed, since the sidebar slides out where they open. Keyboard focus never reveals it: the panel follows the whole rail in tab order, so tabbing would swap or close it before reaching it. Keyboard users pin it instead.
- One panel serves both states, so its scroll position and tree survive collapsing. Pinning, collapsing and peeking animate the width and the slide together over 200ms; reduced motion makes all three instant.
- What's new rings the brand-row toggle; on a collapsed sidebar, Show me holds it out until the ring fades.

### Settings (dialog)

- A modal dialog opened by the rail gear or `Cmd+,`, not a navigation section. It has a fixed size, `min(820px, 100vw−4rem)` wide by `min(600px, 100vh−4rem)` tall, so switching panes never resizes it; each pane scrolls inside and keeps its own scroll position.
- A left nav on the frame tone (`frame-surface`) lists four panes: **General** (appearance, usage history), **Claude Code** (the Claude Code folder, project folders, the index and its rescan), **Updates**, and **About** (version, support report, What's new, Show welcome, Reveal data folder). The active pane is ink-fill, like the rail, never lime, and hover uses the rail's glide highlight. A pane fades in on arrival (opacity only, so reduced motion keeps it).
- Rows sit in grouped panels: a Section Header caption over one flat `lg` rule-line panel, rule-lines between rows, label and description on the left, the control on the right. No fill, no shadow. Project folders are managed in place in Claude Code; there is no separate folders dialog. The group ends with **Not readable yet · N**: folders Claude Code has run in that no grant covers and the user hasn't hidden, built by onboarding's own rule (`lib/detected-folders.ts`), the first 5 then "Show all N", path on hover, hidden at 0. Each row (`FolderAccessRow`) ends in an `xs` outline **Add…** (`FolderPlus`) that opens the picker inside that folder, and an `xs` ghost **Hide** (`EyeOff`); results land inline under the row. It's a list, never a banner or a count to clear: main can't look inside an ungranted folder, so a deleted one stays listed until the user hides it. Below it, **Hidden · N** lists hidden folders muted with `EyeOff`, each with an `xs` ghost **Show** (`Eye`), same first-5 pattern, hidden at 0. It's the only undo for Hide; there's no Undo on the toast, since a timed undo is weak for accessibility.
- Status marks on the nav: the Updates tab carries the gear's info dot while an update is ready or available. The Claude Code tab carries a warning `TriangleAlert` while the folder is paused or the latest scan needs attention, the same condition that shows those notices on its pane, so the mark always points at something visible.
- Landing: Settings reopens on the last pane used this session (General after launch); the gear opens Updates while its dot shows. Deep links land on a pane and focus a group's caption, which scrolls it into view: the scan banner's Scan details → Index, the Claude Code folder banner's "Choose another…" → Claude Code folder, every "Manage folders" → Project folders. A What's new **Show me** names its pane.
- The Light/Dark/System segmented control marks the active option with ink-fill, never lime.
- **Usage history** (General): one row each for Back up, Restore, and every safety copy ("Undo a restore"), with `sm` outline buttons ending in "…". A damaged archive adds a first row with a warning `TriangleAlert` and **Start fresh…**, and disables Back up and Undo. Results land inline at the panel's foot, never as a toast.
- **Usage history confirmation** (`UsageRestoreDialog`, shared with the Usage view): Restore uses the default button; Undo and Start fresh use the destructive variant, because both can remove history. A backup from another or unknown Claude Code folder adds a warning-tone note with a checkbox, and Restore stays disabled until it is ticked. The dialog can't be closed while a change runs.
- **Support report** (`SupportReportRow`, in About): a dialog over Settings with the whole report in a scrolling Mono Data preview on `--muted`, then **Copy** (outline) and **Save…** (default). The preview is exactly what is copied or saved. Its height is fixed, so the dialog doesn't resize when the report arrives, and results land inline at the footer's left, never as a toast.
- A damaged archive replaces the Usage view's "Could not load usage data." with a warning-tone notice offering **Restore…** and **Start fresh…**, since Retry can't repair a file. Resident tax doesn't read the archive and never shows it.

### Quit wait (dialog)

- `QuitDialog` shows only while a quit waits for a running plugin or MCP change. It opens as "Finishing plugin update…" with `Loader2` and no buttons, and the app closes by itself when the change ends. After 10 seconds it becomes "A change is still running", with **Keep waiting** (default button, focused) and **Quit anyway** (destructive). After Keep waiting it goes back to "Finishing…" and keeps **Quit anyway**, so a long command never traps the user. Escape means Keep waiting. Quitting again after Keep waiting only brings the window forward. With no usable window (macOS with it closed, or a crash), the same question is a native dialog.

### Onboarding (dialog)

- A three-step modal over the live app (`components/onboarding/`): what Megatron does and doesn't do, an overview of Skills / Plugins / MCP servers / Usage with the user's own counts (a two-by-two grid of cards, in the rail's order), and folder access. It shows when no folder is granted and the `preferences.json` flag is unset; every exit sets the flag; Settings › About › "Show welcome" replays it.
- **Departs from the ledger, user-authorised and scoped to this dialog:** 24px/600 step headlines, and motion-led steps: direction-aware spring slides, the dialog's height animating to each step, staggered entries, counts ticking up as the scan reports, a check popping on granted rows, progress dots stretching into a pill.
- **Everything else holds:** lime on exactly one CTA at a time (Next, then "Choose folders…" until something is granted, then "Open Megatron"); tones per the Tones-Aren't-The-Stamp Rule; overview card icons stay ink like the rail's; no gradients, glows, or animated backgrounds. With reduced motion, steps are opacity-only and counts show their final value.

### What's new (corner card)

- A non-blocking card in the bottom-right corner (`components/whats-new/`), shown on the first launch after an upgrade to a release with a `whats-new.json` entry, once the launch scan has settled. Fresh installs get onboarding instead. It never takes focus on its own (`F6` moves focus into it) and hides while onboarding, Settings, ⌘K, another dialog, or a plugin toast is up. Settings › About › "What's new" replays the latest release.
- One highlight per step, newest release first, with skipped releases following. Step dots stretch into a pill like onboarding's progress, in ink rather than lime. Lime marks one CTA only: "Next", then "Got it". "Show me" is a ghost button.
- **Previews are live miniatures, not screenshots.** Each one draws the real feature at card size from the user's own data in the existing Query cache. With no data, it shows labelled sample data. Previews are `inert` and `aria-hidden`; the highlight's text is what assistive technology reads.
- **Show me** opens the section (and Usage panel) the highlight names and rings its anchor with a `--ring` border overlay that pulses twice and fades. Under reduced motion it holds and fades, opacity only. The ring is drawn over the anchor, never as a class on it, so the anchor's own hover and glide stay untouched. After the card, a 6px `--ring` dot follows the label of each new control until it is first used, for 30 days at most.
- Holds the ledger: a floating card with shadcn's shadow (Ledger-Lies-Flat), `lg` radius, the dialog's scale-and-fade entrance, no gradients.

### Sidebar Navigation

- Items are icon + label; the active item is the One Stamp Rule's lime fill, one at a time. Nested sublists indent under a border-left rule-line rather than a background change.
- Skills and Plugins share a Projects tree that mirrors the folder structure, nested at Git repository boundaries, with runs of shared folders compacted into one row as in VS Code's compact folders. The grouping, folding, and selection rules are pinned by `lib/project-tree.test.ts`.
- **Project names** everywhere (sidebar, headings, tables, details, search, Usage, activity) are name first: parent folders are added only to names that clash, ignoring case, one at a time, falling back to the full path. Casing is preserved and separators are `/`. The parent prefix is dimmed and truncates before the name: muted ink on the frame, paper, and cards, lime-foreground at 70% on the selected fill, both at least 4.5:1. Full paths show on hover.
- Unavailable repositories keep cached counts and pair an alert icon with a tooltip and a notice in the selected view.
- **Folder access notice:** while something on screen needs a project grant, one muted band sits above the header bar (outside the table, so the row glide's offset is unchanged). It says what the grant unlocks there and ends in an `xs` outline **Add folder…** (`FolderPlus`) that opens the native picker; the result lands inline below it: "Adding folders…", an already-covered pick in muted ink with `Info`, a failure in destructive ink. When the band names one project, the picker opens inside that folder and an `xs` ghost **Hide** (`EyeOff`) sits before Add folder…. When it names several, one picker can't be aimed at all of them, so the button is **Review…** instead: a small dialog, "Folders that need access", with one `FolderAccessRow` per project, closing itself when the last row leaves. A "folder missing" band naming one project ends in Hide alone. Hiding shows the plugin toast: "Hid <name>. Show it again from Settings › Project folders." The label is Hide, never Remove: nothing is deleted. It shows on Plugins for the visible rows (a count of plugins and projects, or the project's name when there's one), on Plugin and MCP detail for the projects on that page, and on Skills and MCP for a selected project. Plugins copy never implies Megatron scans repositories to find plugins: they're listed from Claude Code's plugin records. Per-row grant text is a text link to Settings › Project folders and shows only for a missing grant. A plugin install row needing a grant or naming a missing folder, and an MCP detail Connection row for an ungranted or missing project, add a `TextLink` to hide that folder.
- **Hide from Megatron:** right-clicking (or the keyboard Menu key on) a discovered repository's row in any Projects tree opens a shadcn context menu with one item, `EyeOff` + "Hide from Megatron", which hides it like the notice's Hide, same toast. Only discovered repositories get it: a granted folder leaves through Remove in Settings, and a generated group isn't a folder Megatron recorded. It's how a clone, backup, or old checkout under a granted folder leaves the tree. The row itself is the menu trigger, so its glide highlight, click, and chevron are unchanged. The menu floats with shadcn's shadow (Ledger-Lies-Flat). It works from the collapsed sidebar's hover panel too; choosing the item puts the panel away, like any click outside it.
- Every Projects filter (Skills, Plugins, MCP) carries **Manage Folders** in its header bar: an outline `FolderOpen` button, icon-only below 1000px, that opens Settings › Project folders.
- Plugin rows are one plugin identity per repository (project and local installs combined), with User entries separate. Aggregate tables show Repository; scoped details and actions use only the selected repository. Global usage totals are labeled "Uses (all projects)."
- **Reporting a plugin:** Plugin detail ends in a "Problems" section with an `sm` outline **Report on GitHub** (`ExternalLink`). Visible text beside it, not a tooltip, names the marketplace's repository and says the plugin's author may use another. With no valid GitHub repository the section is absent, never disabled.
- **Not built, with revisit triggers:** OS-localized folder names and iCloud Drive display names (need a native addon and break path search; revisit if users report raw `Mobile Documents` rows). A sidebar search box (revisit when real trees routinely run past a few screens). Virtualizing the tree (revisit when a real tree passes about 1,000 rows). Persisting expansion across launches (revisit if users report re-expanding the same rows every launch).

### Loading, Empty & Error States

- **Loading:** skeletons in the final table/panel shape, never a generic spinner.
- **Empty:** one large ink-muted icon above a short heading and one line of body text; a single lime CTA when the state is actionable.
- **Error:** inline, near the affected row or section, never a full-page state.

### Transitions

Timings live in `lib/transitions.ts`; dialog tuning lives in `main.css`.

- **Arrival only.** No exit animations on screens or dialogs: the old screen leaves in the same commit the new one mounts.
- **Screens** (`ScreenTransition`): a section switch rises slightly; going deeper (list → detail → files) enters from the right, and Back from the left. The first paint never animates.
- **Title glide** (`GlideTitle`): the name glides from a Skills or Plugins row into its detail, and between detail and files. Position only, so the size snaps and the text never distorts. Destination headers render from the list row, so the glide can start before the query returns. Back to a list doesn't glide: the table's scroll container would clip the title, and it would cross other rows' names. Back still focuses the opened row and scrolls it into view.
- **Data settle:** an opacity settle on pending → data only, never on a refetch or poll; cached data shows at once. Rows present when a list mounts arrive with it; rows added later fade and rise.
- **Dialogs and ⌘K** scale and fade in (tw-animate-css) and close instantly. **Tooltips** keep shadcn's stock fade, in and out.
- **Reduced motion:** opacity only. Screens fade without travel, titles don't glide, dialogs and tooltips keep their fades, the settle is unchanged, and spinners and skeletons hold still.

### File Tree (signature component)

The file viewer's tree uses more motion than most surfaces: icon rotation on expand/collapse, a glide highlight like the table's (inset and pill-shaped rather than full-bleed), and a fade-in for rows that mount after the viewer opens, since virtualization rules out animating a whole subtree's `height: auto`.

### Charts (Usage)

- Hand-rolled in `components/usage/`, in chart ink per the Monochrome-Chart-Ink Rule. A part-to-whole bar has no track: the whole bar is data.
- Bars rise from the baseline, staggered, on enter. A window switch is the signature moment: bars interpolate to their new heights and stat numerals roll to the new value, on a switch only, never on mount. Panel switches arrive without waiting for an exit. Hover dims siblings and never recolors.
- History keeps a left-to-right calendar entrance and the timeline's fill sweep, shortened to 140ms with at most 80ms of stagger. Calendar weeks rise together so the dense grid needs about 53 animations instead of 365. These are CSS opacity/transform entrances so returning to the loaded year replays the motion without rebuilding the calendar or reconnecting hundreds of tooltip or animation controllers. Project search and expansion survive panel switches. Hidden History makes no calendar requests; calendar data still refreshes on return. Reduced motion shows the final values immediately.

### Accessibility

Check a new screen, dialog or chart against this list. `e2e/accessibility.test.mjs` holds what a test can assert, so extend it there; it reads what Chromium exposes, and only a pass with VoiceOver and Narrator shows how it sounds.

- **Keyboard:** everything the pointer can do works from the keyboard, in reading order. A set of like items (rows, tree, chart marks, segmented control) is one tab stop that arrow keys walk: `useRovingFocus`, `SegmentedControl`. Plain text is never a tab stop, unless its tooltip holds something shown nowhere else.
- **Focus:** always visible, in `--ring`. A new screen focuses its title (`SCREEN_TITLE_PROPS`) and Back focuses the row it left. `useScreenFocus` sends a dialog opened without a `DialogTrigger` back to its opener, or to the screen it led to.
- **Names:** every control has one, and it contains the visible text. Buttons repeated per row sit in a labelled group or point at their row with `aria-describedby`. Tables have a name, `scope`, and `aria-sort` where they sort.
- **State:** selected is `aria-current` or a checked radio, open is `aria-expanded`. Color never carries a state alone.
- **Announcements:** a failure is `role="alert"` beside what failed. A result away from focus goes to a polite region that was already on screen before its text: the toasts, or `Announcements`. Announce what the user started or waits for, never a background refresh.
- **Charts:** a `ChartBlock` heading, a `ChartSummary` in words, and a name on every mark. Marks whose focus can scroll them use `FocusTooltip`.
- **Sight and motion:** text clears 4.5:1, icons and focus 3:1, in both themes. Nothing is cut off at 860x500, or at 200% zoom in a large window. Reduced motion keeps opacity only and stops spinners, so say in text what is running.

### Named Rules

**The Hand-Rolled-Charts Rule.** No charting library. Recharts, visx, and Chart.js ship visual opinions (tooltip chrome, axis styling, entrance animations) that cost as much to override as clean bars cost to build, and add bundle weight to an Electron app. Reopen only if a line chart ships, and then evaluate `d3-shape` alone or `uPlot`, never a full framework.
**The Motion-Earns-Its-Keep Rule.** `motion` is for state changes that need feedback CSS can't express, on any surface that earns it, and is never decorative. CSS stays the default; dialogs and tooltips are CSS keyframes. Every `motion` use guards `useReducedMotion()` explicitly, since JS-driven animation doesn't get `prefers-reduced-motion` for free. The one exception is an opacity-only fade (the data settle), which reduced motion keeps.

## App Icon

A white (`#f5f5f5`) magnet with acid-lime pole caps pulling in a lime 12-ray sparkle, on a `#111111` tile. The magnet is Megatron, the collector; the sparkle is the skill being pulled in.

- **Master:** `build/icon-source/icon.svg` supplies the full magnet-and-sparkle art for the rail's logo and every Windows icon size. `npm run build:icons` generates `build/icon.ico`, `resources/icon.ico`, `resources/icon.png`, and the Icon Composer layers in `build/icon-source/layers/`. Rebuild `build/icon.icon` from the new layers (below) only when the master artwork changes.
- **Hand nudges:** the committed `.icon` carries per-layer nudges made in Icon Composer (`translation-in-points` in its `icon.json`) that set the macOS magnet about 2.5% left and lower than the master and the `.ico`. That shipped version is the approved one; a rebuild from fresh layers drops the nudges unless they're reapplied.
- **Color:** the caps and sparkle use `--accent-lime` (`#e4f222`) itself. A brighter icon-only lime would hurt the app's light mode.
- **macOS:** Liquid Glass off or at minimum on every layer; the Ledger-Lies-Flat Rule applies to the icon too. electron-builder generates the `.icns` fallback for macOS before 26 from the `.icon`.
- **Windows:** the dark tile is nearly full-bleed, because Windows adds no mask or padding. Every ICO frame retains the full artwork, including the small sizes used by the native titlebar and taskbar.

### Building the `.icon` (Xcode 26+)

1. In Icon Composer, start a new document and set Fill to solid `#111111`. The tile is the fill, not a layer.
2. Drag in `layers/1-magnet.svg`, `2-caps.svg` and `3-sparkle.svg`. They're numbered in z-order, with the sparkle on top. Icon Composer puts all three in one group. Keep the single group: the layers don't overlap, and separate groups would bring back per-group depth shadows.
3. Turn Liquid Glass off on all three layers. On the group, set Shadow to None and turn off Specular and Translucency.
4. Check the Default, Dark, Clear and Tinted previews. The gap between the caps and the magnet must stay visible in all four.
5. Save as `build/icon.icon`.

### Named Rules

**The Equal-Gap Rule.** The sparkle sits exactly as far from one pole cap as from the other: 60 units each. If it moves or grows, both gaps move together. Rays keep their 13.3 stroke, because thicker rays fuse into a gear or a splat.

**The Complete-Mark Rule.** The magnet and sparkle stay together at every size, including the rail's logo and the smallest Windows ICO frames. Preserve the cap gap in the master: in Clear and Tinted modes on macOS, the white and the lime collapse toward one color, so that gap keeps the poles readable.
