// The screens/states visual-verify captures, every run, regardless of which
// screen the current change actually touched — this is what catches a shared-
// component or token change breaking something elsewhere. The runner
// (verify.mjs) reloads the app back to its default baseline before every
// single (scenario, size) pair, so each `run` can assume it's starting fresh
// — describe how to get from the default state to the state you want to
// screenshot, nothing more. Don't rely on another scenario having run first.
//
// Implementing a UI change that adds a new screen, nav destination, or major
// state includes adding its scenario here in the same change — see SKILL.md.
//
// Every scenario carries a `screen` — one of the names in SKILL.md's "Scope
// the run" table (skill-inventory, skill-detail, skill-file-viewer, sidebar,
// command-palette, context-budget-dialog, settings-dialog, plugin-inventory,
// plugin-detail, mcp-inventory, mcp-detail, overview, projects, configuration, usage, onboarding, quit-dialog), tagged by what the screenshot is actually testing. It's what
// `npm run verify:visual -- --only <screen>` filters on. The two interaction
// guards (sidebar-filter-closes-open-detail, command-palette-skill-from-plugins-
// section) list both screens they span. A new scenario MUST have one.
//
// A few scenarios below (skill-detail-with-usage-history,
// skill-detail-with-metadata, skill-detail-without-metadata) target specific
// skills by name — grill-me, banner-design, ponytail — because they need to hit
// specific real data states (usage history present, metadata present,
// metadata absent) in this developer's own ~/.claude. Those names are
// load-bearing: renaming or removing one of those skills breaks the matching
// scenario. Disabled-skill scenarios instead find any local disabled skill and
// explicitly skip when none exists.

import { PROJECTS_CHANNELS } from './projects-fixture.mjs'

/** @typedef {{ name: string, screen: string | string[], shouldSkip?: (window: import('playwright-core').Page) => Promise<string | null>, run(window: import('playwright-core').Page, app: import('playwright-core').ElectronApplication): Promise<void> }} Scenario */

// JS-driven spring/fade motion isn't a CSS transition Playwright can
// auto-wait on — this is how long a scenario waits for one to settle before
// capturing, so the screenshot shows the resolved state, not a stuck frame.
const MOTION_SETTLE_MS = 300

// What a machine where Claude Code never ran reports; passed into app.evaluate, which runs in
// Electron's main process and can't see this module.
const NO_DATA_CHANNELS = [
  'skills:list',
  'plugins:list',
  'mcp:list',
  'usage:projects',
  'usage:overview'
]

const HOVER_ATTEMPTS = 3
const HOVER_TOOLTIP_WAIT_MS = 3_000

// A hover that lands while a table row is still settling can miss its target, and a tooltip
// only opens on a fresh pointer entry, so each retry first moves the pointer off to a corner.
async function hoverUntilVisible(window, target, tooltip) {
  for (let attempt = 1; ; attempt += 1) {
    await target.hover()
    try {
      await tooltip.waitFor({ timeout: HOVER_TOOLTIP_WAIT_MS })
      return
    } catch (error) {
      if (attempt >= HOVER_ATTEMPTS) throw error
      await window.mouse.move(0, 0)
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  }
}

// Collapses from the brand row's toggle, then parks the pointer on the sheet: the click leaves it
// over the rail, which must be left once before a hover may reveal the sidebar again.
async function collapseSidebar(window) {
  await window.getByRole('button', { name: 'Collapse sidebar', exact: true }).click()
  await window.getByRole('button', { name: 'Pin sidebar', exact: true }).first().waitFor()
  const viewport = window.viewportSize()
  await window.mouse.move((viewport?.width ?? 1200) - 40, (viewport?.height ?? 720) / 2)
  await window.waitForTimeout(MOTION_SETTLE_MS)
}

// The sidebar's Projects heading. The rail has a Projects button too.
const projectsGroup = (window) =>
  window
    .getByRole('button', { name: 'Projects', exact: true })
    .and(window.locator(':not([aria-label="Main navigation"] *)'))

async function enableProjectHierarchy(window, app, mode = 'project-tree') {
  await app.evaluate((_, selectedMode) => {
    for (const channel of [
      'folders:list',
      'projects:list',
      'plugins:list',
      'skills:list',
      'plugins:detail',
      'mcp:list'
    ])
      globalThis.megatronVisualFixtures.set(channel, selectedMode)
  }, mode)
  await window.reload()
  await window.getByRole('button', { name: 'Skills', exact: true }).click()
  await projectsGroup(window).waitFor()
}

// Megatron's installs are listed but ungranted, and Megatron-site is granted
// (project-tree-fixture.mjs). Add folder… returns a pick already covered, so its notice stays up.
async function enableUngrantedProjects(window, app) {
  await app.evaluate(() => {
    for (const channel of ['folders:pickAndAdd', 'usage:projects'])
      globalThis.megatronVisualFixtures.set(channel, 'project-tree-ungranted')
  })
  await enableProjectHierarchy(window, app, 'project-tree-ungranted')
}

const UNGRANTED_PLUGINS_NOTICE = /^3 plugins in Megatron need folder access/
const SKIPPED_PICK = 'web is already included in Megatron-site.'

// Settings remembers its pane only for the session, and every scenario starts from a reload, so
// the gear lands on General unless an update notice sends it to Updates. Inactive panes stay
// mounted but hidden, so a control on another pane can't be clicked until its tab is.
async function openSettingsPane(window, pane) {
  await window.getByRole('button', { name: 'Settings', exact: true }).click()
  await window.getByRole('tab', { name: pane }).click()
}

async function openManageFolders(window) {
  await openSettingsPane(window, 'Claude Code')
  await window.getByRole('heading', { name: 'Project folders', exact: true }).waitFor()
}

// Revoking is two-step: the trash button opens an inline confirm in that row.
async function revokeFirstFolder(window) {
  await window
    .getByRole('button', { name: /^Revoke access to/ })
    .first()
    .click()
  await window.getByRole('button', { name: 'Revoke', exact: true }).click()
}

async function removeSelectedFixtureProject(window, app, section) {
  await app.evaluate(({ BrowserWindow }) => {
    for (const channel of [
      'folders:list',
      'projects:list',
      'plugins:list',
      'skills:list',
      'plugins:detail'
    ]) {
      globalThis.megatronVisualFixtures.set(channel, 'project-tree-live-removed')
    }
    BrowserWindow.getAllWindows()[0].webContents.send('scan:complete', {
      id: 900001,
      summary: { outcome: 'complete', completedAt: new Date().toISOString(), sources: [] }
    })
  })
  const label = section === 'Skills' ? 'Project' : 'Projects'
  await window.getByText(`${label} / Megatron HQ ${section}`).waitFor()
}

/** Row click → SkillDetail, the common opening move for several scenarios below. */
async function openFirstSkillDetail(window) {
  await window.locator('tbody tr').first().click()
  await window.getByRole('button', { name: 'Back to skills' }).waitFor()
}

async function skipWithoutSkillUsage(window) {
  const result = await window.evaluate(() => window.api.listSkills())
  return result.skills.some((skill) => skill.total_invocations > 0)
    ? null
    : 'no skill invocation history available locally'
}

async function openSkillActivity(window, app, mode) {
  const skill = await window.evaluate(async () =>
    (await window.api.listSkills()).skills.find((entry) => entry.total_invocations > 0)
  )
  const modifier = await window.evaluate(() =>
    window.api.platform === 'darwin' ? 'Meta' : 'Control'
  )
  await window.keyboard.press(`${modifier}+k`)
  await window.getByPlaceholder(/search skills/i).fill(skill.name)
  await window.getByRole('option').filter({ hasText: skill.name }).first().click()
  await app.evaluate(
    (_, value) => globalThis.megatronVisualFixtures.set('skills:openHistory', value),
    mode
  )
  await window
    .getByRole('button', { name: /^\d+ (Manual|Auto|Subagent) invocations?$/ })
    .first()
    .click()
}

/** Row click → SkillDetail → "View files", landing on the trimmed file tree/content page. */
async function openFirstSkillFileView(window) {
  await window.locator('tbody tr').first().click()
  await window.getByRole('button', { name: 'View files' }).click()
  await window.getByRole('button', { name: 'Back to skill details' }).waitFor()
}

/** Command palette → search by name → open the matching skill's detail page. */
async function openSkillViaCommandPalette(window, searchTerm, optionNamePattern) {
  await window.keyboard.press('Meta+k')
  await window.getByPlaceholder(/search skills/i).fill(searchTerm)
  await window.getByRole('option', { name: optionNamePattern }).first().click()
  await window.getByRole('button', { name: 'Back to skills' }).waitFor()
}

/** Expand the first Recent-activity row so a screenshot carries the accordion's open state
 *  (full prompt + Project / When / Subagent) alongside its still-collapsed siblings. */
async function expandFirstRecentTrigger(window) {
  await window.getByText('Recent activity', { exact: true }).waitFor()
  // Each recent-activity row is the only kind of button on this page that wraps a <time>.
  await window.locator('button:has(time)').first().click()
  await window.locator('button:has(time)[aria-expanded="true"]').first().waitFor()
}

/** Expand the first collapsed image-run summary row (InvocationGroupRow) so a screenshot
 *  carries its per-screenshot timestamp/dimensions breakdown. Matched by its "N screenshots ·
 *  <range>" text rather than "first row" — unlike expandFirstRecentTrigger, a plain single
 *  InvocationRow also wraps a <time> and could sort first. */
async function expandFirstInvocationGroup(window) {
  const groupRow = window.getByRole('button', { name: /screenshots ·/ }).first()
  await groupRow.waitFor()
  await groupRow.click()
  await window
    .getByRole('button', { name: /screenshots ·/, expanded: true })
    .first()
    .waitFor()
}

/** Rail click → Plugins section, landing on the inventory table. */
async function openPluginsSection(window) {
  // `exact` matters: the section's own sidebar has an "All Plugins" row, and after a scenario
  // leaves the app on Plugins the reload-to-baseline lands there with that row already rendered.
  await window.getByRole('button', { name: 'Plugins', exact: true }).click()
  await window.locator('tbody tr').first().waitFor()
}

/** Plugins table row click → PluginDetail, the common opening move below. */
async function openFirstPluginDetail(window) {
  await openPluginsSection(window)
  await window.locator('tbody tr').first().click()
  await window.getByRole('button', { name: 'Back to plugins' }).waitFor()
}

/**
 * PluginDetail for one named plugin. Scope now changes what the detail page offers — a
 * project/local install's actions need a granted folder (see plugin-actions.ts) — so scenarios that
 * depend on an action being clickable can't take whichever row happens to sort first.
 */
async function openPluginDetailByName(window, pluginName) {
  await openPluginsSection(window)
  await window.locator(`tbody tr:has-text("${pluginName}")`).first().click()
  await window.getByRole('button', { name: 'Back to plugins' }).waitFor()
}

async function skipWithoutScopedPlugin(window, scopeLabel) {
  await openPluginsSection(window)
  const count = await window.locator(`tbody tr:has-text("${scopeLabel}")`).count()
  return count === 0 ? `no ${scopeLabel.toLowerCase()}-scope plugin installed locally` : null
}

async function skipWithoutDisabledSkills(window) {
  const disabledSkillCount = await window.locator('tbody tr svg.lucide-power').count()
  return disabledSkillCount === 0 ? 'no disabled skills found locally' : null
}

async function skipWithoutUserInvocableOnlySkills(window) {
  const count = await window.locator('tbody tr svg.lucide-bot-off').count()
  return count === 0 ? 'no user-invocable-only skills found locally' : null
}

/** Rail click → Usage section, landing on the Activity retrospective. */
async function openUsageSection(window) {
  await window.getByRole('button', { name: 'Usage', exact: true }).click()
  await window
    .getByRole('navigation', { name: 'Usage panels' })
    .getByRole('button', { name: 'Activity', exact: true })
    .click()
  await window.locator('header').getByText('Activity', { exact: true }).waitFor()
}

async function openUsagePanel(window, panelName) {
  await openUsageSection(window)
  await window
    .getByRole('navigation', { name: 'Usage panels' })
    .getByRole('button', { name: panelName, exact: true })
    .click()
  await window.locator('header').getByText(panelName, { exact: true }).waitFor()
}

async function openReports(window, app, mode) {
  await app.evaluate(
    (_, selected) => globalThis.megatronVisualFixtures.set('usage:report', selected),
    mode
  )
  await openUsagePanel(window, 'Reports')
  await window.getByRole('table', { name: 'Usage by project', exact: true }).waitFor()
  await window.waitForTimeout(MOTION_SETTLE_MS)
}

async function openTokenDetails(window, app, { hourly = false, theme = 'light' } = {}) {
  await app.evaluate(() =>
    globalThis.megatronVisualFixtures.set('usage:overview', 'usage-history-token-details')
  )
  await openSettingsPane(window, 'General')
  await window
    .getByRole('radio', { name: theme === 'dark' ? 'Dark' : 'Light', exact: true })
    .click()
  await window.keyboard.press('Escape')
  await openUsagePanel(window, 'Tokens')
  await window
    .getByRole('radiogroup', { name: 'Token usage window' })
    .getByRole('radio', { name: hourly ? '24 hours' : '30 days', exact: true })
    .click()
  const chart = window.getByRole('group', {
    name: hourly ? 'Token usage by hour' : 'Token usage by day'
  })
  await chart.locator('button[aria-haspopup="dialog"]').last().click()
  const dialog = window.getByRole('dialog', { name: /Token details/ })
  await dialog.waitFor()
  return { chart, dialog }
}

// Radix restores focus to the opener in a deferred setTimeout after the dialog unmounts
// (react-focus-scope), so a key pressed as soon as the dialog hides can land on <body> and never
// reopen it. Waiting for the opener itself, not a fixed delay, closes that race under any load.
async function closeDialogAndRefocus(window, opener) {
  await window.keyboard.press('Escape')
  await window.getByRole('dialog').waitFor({ state: 'hidden' })
  await window.waitForFunction((element) => document.activeElement === element, opener)
}

// Activity's chart columns, scoped by their ChartBlock label so Cost's columns never match.
// Nonzero day columns carry aria-haspopup; hour columns (InvocationTrend) are named "<time>: N prompts".
function activityChart(window, label) {
  return window.getByText(label, { exact: true }).first().locator('..')
}

function activityDayColumns(window) {
  return activityChart(window, 'By day').locator('button[aria-haspopup="dialog"]')
}

async function openHourlyActivity(window) {
  await openUsageSection(window)
  await window
    .getByRole('radiogroup', { name: 'Activity window' })
    .getByRole('radio', { name: '24 hours' })
    .click()
  await window.getByText('By hour', { exact: true }).waitFor()
}

function activityHourColumns(window) {
  return activityChart(window, 'By hour').getByRole('button', { name: /: [1-9][\d,]* prompts?$/ })
}

async function skipWithoutActivityDay(window) {
  await openUsageSection(window)
  return (await activityDayColumns(window).count()) > 0
    ? null
    : 'no prompt history in the last 30 days'
}

async function skipWithoutActivityHour(window) {
  await openHourlyActivity(window)
  return (await activityHourColumns(window).count()) > 0 ? null : 'no prompts in the last 24 hours'
}

/**
 * The Cost section renders one of two shapes depending on whether this machine has any priced
 * `cost-state` history — the SpendBar/RankedList/DayStrip body, or the inline "No cost data yet."
 * empty state. Its two scenarios each skip the case they don't cover.
 */
async function costDataPresent(window) {
  await openUsagePanel(window, 'Cost')
  return (await window.getByText('No cost data yet.').count()) === 0
}

async function skipWithoutCostDay(window) {
  await openUsagePanel(window, 'Cost')
  await window
    .getByRole('radiogroup', { name: 'Cost window' })
    .getByRole('radio', { name: '30 days' })
    .click()
  return (await window.locator('button[aria-haspopup="dialog"]').count()) > 0
    ? null
    : 'no timestamped cost days in the last 30 days'
}

async function openHourlyCost(window) {
  await openUsagePanel(window, 'Cost')
  await window
    .getByRole('radiogroup', { name: 'Cost window' })
    .getByRole('radio', { name: '24 hours' })
    .click()
}

const showPartialCost = (app) =>
  app.evaluate(() =>
    globalThis.megatronVisualFixtures.set('usage:overview', 'usage-history-partial-cost')
  )

async function skipWithoutCostHour(window) {
  await openHourlyCost(window)
  return (await window.locator('button[aria-haspopup="dialog"]').count()) > 0
    ? null
    : 'no timestamped cost hours in the last 24 hours'
}

// Resident tax always runs on the fixture: the real handler spawns `claude -p /context`, which
// starts MCP servers and SessionStart hooks. Drill-ins into the recorded request still read real
// transcripts, like every other scenario reads real ~/.claude data.
async function openResidentTax(window, app, mode = 'context-baseline') {
  await app.evaluate(
    (_electron, fixtureMode) =>
      globalThis.megatronVisualFixtures.set('usage:contextBaseline', fixtureMode),
    mode
  )
  await openUsagePanel(window, 'Resident tax')
}

// A Models Turns segment's label: "Opus 5.5, 14,163 turns · 100%, …" or "Sonnet 5.5, 1 turn · <1%, …".
// The trailing " ·" keeps "tokens per turn", later in every label, from matching on its own.
const TURNS_SEGMENT_LABEL = /\bturns? ·/

async function setDarkTheme(window) {
  const isDark = await window.evaluate(() => document.documentElement.classList.contains('dark'))
  if (isDark) return
  await openSettingsPane(window, 'General')
  await window.getByRole('radio', { name: 'Dark' }).click()
  await window.keyboard.press('Escape')
  await window.getByRole('dialog').waitFor({ state: 'detached' })
}

/**
 * Scenarios pinned to a skill by name (see the header note above) hard-fail the whole run when
 * that skill is no longer installed, taking every later scenario down with them. Skipping is the
 * same trade already made for disabled-skill scenarios: visible, and scoped to the one scenario.
 */
function skipWithoutNamedSkill(skillName) {
  return async (window) => {
    const count = await window.locator(`tbody tr:has-text("${skillName}")`).count()
    return count === 0 ? `no skill named "${skillName}" installed locally` : null
  }
}

async function skipWithoutAutoInvocationData(window) {
  await openSkillViaCommandPalette(window, 'grill-me', /^grill-me/)
  return (await window.getByRole('button', { name: /Auto invocations/ }).count()) === 0
    ? 'grill-me has no autonomous invocation data in the local index'
    : null
}

async function skipWithoutGroupedImageRun(window) {
  await openSkillViaCommandPalette(window, 'grill-me', /^grill-me/)
  const viewAll = window.getByRole('button', { name: /View all/ })
  if ((await viewAll.count()) === 0) return 'grill-me has no full activity log in the local index'
  await viewAll.click()
  return (await window.getByRole('button', { name: /screenshots ·/ }).count()) === 0
    ? 'grill-me has no grouped image run in the local index'
    : null
}

/** @type {Scenario[]} */
export const scenarios = [
  ...['light', 'dark'].flatMap((theme) => [
    {
      name: `overview-findings-${theme}`,
      screen: 'overview',
      async run(window, app) {
        await openOverview(window, app, 'health-findings', theme)
        await window.getByRole('button', { name: /^Warning: Refers to files/ }).click()
      }
    },
    {
      name: `overview-agents-${theme}`,
      screen: 'overview',
      async run(window, app) {
        await openOverview(window, app, 'health-findings', theme)
        await window
          .getByLabel('Overview filters')
          .getByRole('button', { name: /^Agents/ })
          .click()
        await window.getByRole('button', { name: /^Error: Claude Code skips/ }).click()
        await window.getByRole('button', { name: /^Suggestion: Lists a skill/ }).click()
      }
    },
    {
      name: `overview-hidden-${theme}`,
      screen: 'overview',
      async run(window, app) {
        await openOverview(window, app, 'health-findings', theme)
        await window
          .getByLabel('Overview filters')
          .getByRole('button', { name: /^Hidden/ })
          .click()
        await window.getByRole('button', { name: /^Suggestion: Folders Megatron/ }).click()
      }
    },
    {
      name: `overview-clear-${theme}`,
      screen: 'overview',
      run: (window, app) => openOverview(window, app, 'health-clear', theme)
    },
    {
      name: `overview-incomplete-${theme}`,
      screen: 'overview',
      run: (window, app) => openOverview(window, app, 'health-incomplete', theme)
    }
  ]),
  {
    name: 'overview-collapsed',
    screen: 'overview',
    async run(window, app) {
      await openOverview(window, app, 'health-findings', 'light')
      await window.getByRole('button', { name: /^Suggestion: Skills not used/ }).click()
      await collapseSidebar(window)
    }
  },
  {
    name: 'overview-loading',
    screen: 'overview',
    run: (window, app) => openOverview(window, app, 'pending', 'light')
  },
  {
    // The queries retry three times before the page gives up.
    name: 'overview-load-error',
    screen: 'overview',
    async run(window, app) {
      await openOverview(window, app, 'error', 'light')
      await window.getByText('Could not load the overview.').waitFor()
    }
  },
  ...['light', 'dark'].flatMap((theme) => [
    {
      name: `configuration-settings-${theme}`,
      screen: 'configuration',
      async run(window, app) {
        await openConfiguration(window, app, 'config-populated', { theme })
        await window.getByRole('button', { name: /^claudeMdExcludes/ }).click()
        await window.getByRole('button', { name: /^model/ }).click()
      }
    },
    {
      name: `configuration-permissions-${theme}`,
      screen: 'configuration',
      async run(window, app) {
        await openConfiguration(window, app, 'config-populated', { theme })
        await openPermissionRules(window)
        await window.getByRole('button', { name: /^Bash\(git push origin main\)/ }).click()
        await window.getByRole('button', { name: /^PowerShell/ }).click()
        await window.getByRole('button', { name: /^Bash\(make/ }).click()
        await window.getByText('There are too many rules here').scrollIntoViewIfNeeded()
      }
    },
    {
      name: `configuration-broken-${theme}`,
      screen: 'configuration',
      async run(window, app) {
        await openConfiguration(window, app, 'config-broken', { theme })
        await window.getByRole('button', { name: /^model/ }).click()
      }
    },
    {
      name: `configuration-hooks-${theme}`,
      screen: 'configuration',
      async run(window, app) {
        await openConfiguration(window, app, 'config-populated', { theme })
        await openHooks(window)
        await window.getByRole('button', { name: /^Bash.*guard\.py/ }).click()
        await window.getByRole('button', { name: /Script missing/ }).click()
      }
    },
    {
      name: `configuration-hooks-broken-${theme}`,
      screen: 'configuration',
      async run(window, app) {
        await openConfiguration(window, app, 'config-broken', { theme })
        await openHooks(window)
      }
    },
    {
      name: `configuration-instructions-${theme}`,
      screen: 'configuration',
      async run(window, app) {
        await openConfiguration(window, app, 'config-populated', { theme })
        await openInstructions(window)
      }
    },
    {
      name: `configuration-instructions-open-${theme}`,
      screen: 'configuration',
      async run(window, app) {
        await openConfiguration(window, app, 'config-populated', { theme })
        await openInstructions(window)
        await window.getByRole('button', { name: /^CLAUDE\.md/ }).click()
        await window.getByRole('heading', { name: 'Team app' }).waitFor()
      }
    },
    {
      name: `configuration-instructions-memory-${theme}`,
      screen: 'configuration',
      async run(window, app) {
        await openConfiguration(window, app, 'config-memory', { theme })
        await openInstructions(window)
        await window.getByRole('button', { name: /^user_role\.md/ }).click()
        await window.getByRole('heading', { name: 'Team app' }).scrollIntoViewIfNeeded()
      }
    },
    {
      name: `configuration-instructions-broken-${theme}`,
      screen: 'configuration',
      async run(window, app) {
        await openConfiguration(window, app, 'config-broken', { theme })
        await openInstructions(window)
      }
    }
  ]),
  {
    name: 'configuration-compare',
    screen: 'configuration',
    async run(window, app) {
      await openConfiguration(window, app, 'config-populated')
      await window.getByRole('button', { name: 'Compare', exact: true }).click()
      await window.getByText('Different file').first().waitFor({ state: 'attached' })
    }
  },
  {
    name: 'configuration-every-project',
    screen: 'configuration',
    run: (window, app) => openConfiguration(window, app, 'config-populated', { project: null })
  },
  {
    name: 'configuration-collapsed',
    screen: 'configuration',
    async run(window, app) {
      await openConfiguration(window, app, 'config-populated')
      await collapseSidebar(window)
    }
  },
  {
    name: 'configuration-hooks-one-source',
    screen: 'configuration',
    async run(window, app) {
      await openConfiguration(window, app, 'config-populated')
      await openHooks(window)
      await window.getByRole('radio', { name: 'Skills' }).click()
    }
  },
  {
    name: 'configuration-hooks-agents',
    screen: 'configuration',
    async run(window, app) {
      await openConfiguration(window, app, 'config-populated')
      await openHooks(window)
      await window.getByRole('radio', { name: 'Agents' }).click()
      await window.getByRole('button', { name: /With its agent/ }).click()
    }
  },
  {
    name: 'configuration-hooks-empty',
    screen: 'configuration',
    async run(window, app) {
      await openConfiguration(window, app, 'config-empty')
      await openHooks(window)
    }
  },
  {
    name: 'configuration-instructions-empty',
    screen: 'configuration',
    async run(window, app) {
      await openConfiguration(window, app, 'config-empty')
      await openInstructions(window)
    }
  },
  {
    name: 'configuration-hooks-needs-access',
    screen: 'configuration',
    async run(window, app) {
      await openConfiguration(window, app, 'config-needs-access')
      await openHooks(window)
    }
  },
  {
    name: 'configuration-empty',
    screen: 'configuration',
    run: (window, app) => openConfiguration(window, app, 'config-empty')
  },
  {
    name: 'configuration-needs-access',
    screen: 'configuration',
    run: (window, app) => openConfiguration(window, app, 'config-needs-access')
  },
  {
    name: 'configuration-unavailable',
    screen: 'configuration',
    run: (window, app) => openConfiguration(window, app, 'config-unavailable', { project: null })
  },
  {
    name: 'configuration-loading',
    screen: 'configuration',
    run: (window, app) => openConfiguration(window, app, 'pending', { project: null })
  },
  {
    // The query retries three times before the page gives up.
    name: 'configuration-load-error',
    screen: 'configuration',
    async run(window, app) {
      await openConfiguration(window, app, 'error', { project: null })
      await window.getByText('Could not read the settings.').waitFor()
    }
  },
  {
    name: 'skill-activity-first-page',
    screen: 'skill-detail',
    shouldSkip: skipWithoutSkillUsage,
    async run(window, app) {
      await openSkillActivity(window, app, 'history-pages')
      await window.getByRole('dialog').getByRole('radio', { name: 'All', exact: true }).click()
      await window.getByRole('button', { name: 'Load more activity' }).scrollIntoViewIfNeeded()
    }
  },
  {
    name: 'skill-activity-next-page',
    screen: 'skill-detail',
    shouldSkip: skipWithoutSkillUsage,
    async run(window, app) {
      await openSkillActivity(window, app, 'history-pages')
      await window.getByRole('dialog').getByRole('radio', { name: 'All', exact: true }).click()
      await window.getByRole('button', { name: 'Load more activity' }).click()
      await window.getByText('203 invocations', { exact: true }).waitFor()
      await window.getByRole('dialog').evaluate((element) => {
        element.scrollTop = 0
      })
    }
  },
  {
    name: 'inventory-load-error',
    screen: 'skill-inventory',
    async run(window, app) {
      await app.evaluate(() => globalThis.megatronVisualFixtures.set('skills:list', 'error'))
      await window.reload()
      await window.getByText('Could not load skills.', { exact: true }).waitFor()
    }
  },
  {
    name: 'plugins-load-error',
    screen: 'plugin-inventory',
    async run(window, app) {
      await app.evaluate(() => globalThis.megatronVisualFixtures.set('plugins:list', 'error'))
      await window.reload()
      await window.getByRole('button', { name: 'Plugins', exact: true }).click()
      await window.getByText('Could not load plugins.', { exact: true }).waitFor()
    }
  },
  {
    name: 'skill-activity-load-error',
    screen: 'skill-detail',
    shouldSkip: skipWithoutSkillUsage,
    async run(window, app) {
      await openSkillActivity(window, app, 'error')
      await window
        .getByText('Could not load activity. Close and reopen this dialog to retry.', {
          exact: true
        })
        .waitFor()
    }
  },
  {
    name: 'skill-activity-loading',
    screen: 'skill-detail',
    shouldSkip: skipWithoutSkillUsage,
    async run(window, app) {
      await openSkillActivity(window, app, 'pending')
      await window.getByRole('status').filter({ hasText: 'Loading activity' }).waitFor()
    }
  },
  {
    name: 'plugins-parent-six',
    screen: 'plugin-inventory',
    async run(window, app) {
      await enableProjectHierarchy(window, app)
      await openPluginsSection(window)
      await window.getByRole('button', { name: /^Megatron HQ\s*6$/ }).click()
      await window.getByText('Projects / Megatron HQ Plugins').waitFor()
    }
  },
  {
    name: 'plugins-child-three',
    screen: 'plugin-inventory',
    async run(window, app) {
      await enableProjectHierarchy(window, app)
      await openPluginsSection(window)
      await window.getByRole('button', { name: /^Megatron HQ\s*6$/ }).click()
      await window.getByRole('button', { name: /^Megatron\s*3$/ }).click()
      await window.getByText('Projects / Megatron Plugins').waitFor()
    }
  },
  {
    name: 'plugins-context-details',
    screen: 'plugin-detail',
    async run(window, app) {
      await enableProjectHierarchy(window, app)
      await openPluginsSection(window)
      await window.getByRole('button', { name: /^Megatron HQ\s*6$/ }).click()
      await window.getByRole('button', { name: /^Megatron\s*3$/ }).click()
      await window.locator('tbody tr').first().click()
      await window.getByRole('button', { name: 'Back to plugins' }).waitFor()
    }
  },
  {
    name: 'plugins-parent-own-items',
    screen: 'plugin-inventory',
    async run(window, app) {
      await enableProjectHierarchy(window, app, 'project-tree-own')
      await openPluginsSection(window)
      await window.getByRole('button', { name: /^Megatron HQ\s*7$/ }).click()
      await window.getByRole('button', { name: /^This repo\s*1$/ }).click()
    }
  },
  {
    name: 'plugins-unavailable-cached',
    screen: 'plugin-inventory',
    async run(window, app) {
      await enableProjectHierarchy(window, app, 'project-tree-unavailable')
      await openPluginsSection(window)
      await window.getByRole('button', { name: /Megatron HQ.*6/ }).click()
      await window.getByRole('button', { name: /^Megatron(?:\s|Unavailable)*3$/ }).click()
      await window.getByText(/This project folder is missing/).waitFor()
    }
  },
  // Folder access where it's needed (#5): the notice counts the rows that need a grant, and its
  // Add folder… opens the picker and reports the result in place.
  {
    name: 'plugins-grant-notice',
    screen: 'plugin-inventory',
    async run(window, app) {
      await enableUngrantedProjects(window, app)
      await openPluginsSection(window)
      await window.getByText(UNGRANTED_PLUGINS_NOTICE).waitFor()
    }
  },
  {
    name: 'plugins-grant-notice-skipped',
    screen: 'plugin-inventory',
    async run(window, app) {
      await enableUngrantedProjects(window, app)
      await openPluginsSection(window)
      await window.getByRole('button', { name: 'Add folder…', exact: true }).click()
      await window.getByText(SKIPPED_PICK, { exact: true }).waitFor()
    }
  },
  {
    // The Projects filter's Manage Folders lands on Settings' Project folders, Not readable yet
    // collapsed to its first five.
    name: 'plugins-manage-folders',
    screen: ['plugin-inventory', 'settings-dialog'],
    async run(window, app) {
      await enableUngrantedProjects(window, app)
      await openPluginsSection(window)
      await projectsGroup(window).click()
      await window.getByText('Project Plugins').waitFor()
      await window.getByRole('button', { name: 'Manage Folders', exact: true }).click()
      await window.waitForFunction(() => document.activeElement?.id === 'settings-project-folders')
      await window.getByRole('list', { name: 'Folders not readable yet' }).waitFor()
    }
  },
  {
    name: 'plugin-detail-grant-notice',
    screen: 'plugin-detail',
    async run(window, app) {
      await enableUngrantedProjects(window, app)
      await openPluginsSection(window)
      await window
        .locator('tbody tr')
        .filter({ hasText: 'build-tools' })
        .filter({ hasNotText: 'Megatron-site' })
        .click()
      await window
        .getByText('Megatron needs folder access to show whether this plugin is enabled', {
          exact: false
        })
        .waitFor()
    }
  },
  {
    name: 'mcp-inventory-grant-notice',
    screen: ['mcp-inventory', 'sidebar'],
    async run(window, app) {
      await enableUngrantedProjects(window, app)
      await openMcpSection(window)
      await projectsGroup(window).click()
      await window.getByRole('button', { name: /^Megatron(?:\s|Needs folder access)*1$/ }).click()
      await window
        .getByText('Megatron needs folder access to read its .mcp.json', { exact: false })
        .waitFor()
    }
  },
  {
    name: 'settings-not-readable-list',
    screen: 'settings-dialog',
    async run(window, app) {
      await enableUngrantedProjects(window, app)
      await openManageFolders(window)
      await window.getByRole('button', { name: 'Show all 7', exact: true }).click()
      await window
        .getByRole('list', { name: 'Folders not readable yet' })
        .getByText('Megatron', { exact: true })
        .waitFor()
    }
  },
  // Hide and the aimed Add… (#5 follow-up): every place that names a folder can open the picker
  // inside it or hide it from Megatron. The fixture's pick is already covered and its hide is
  // stateless, so each action's inline result or toast stays up to be captured.
  {
    name: 'settings-not-readable-actions',
    screen: 'settings-dialog',
    async run(window, app) {
      await enableUngrantedProjects(window, app)
      await openManageFolders(window)
      await window.getByRole('button', { name: 'Add Atlas…', exact: true }).click()
      await window.getByText(SKIPPED_PICK, { exact: true }).waitFor()
    }
  },
  {
    name: 'settings-hidden-list',
    screen: 'settings-dialog',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('folders:listHidden', 'project-tree-ungranted')
      )
      await enableUngrantedProjects(window, app)
      await openManageFolders(window)
      const hidden = window.getByRole('list', { name: 'Hidden folders' })
      await hidden.scrollIntoViewIfNeeded()
      await hidden.getByText('Staghorn', { exact: true }).waitFor()
    }
  },
  {
    name: 'plugins-grant-dialog',
    screen: 'plugin-inventory',
    async run(window, app) {
      await app.evaluate(() => {
        for (const channel of ['folders:pickAndAdd', 'usage:projects'])
          globalThis.megatronVisualFixtures.set(channel, 'project-tree-ungranted-multi')
      })
      await enableProjectHierarchy(window, app, 'project-tree-ungranted-multi')
      await openPluginsSection(window)
      await window.getByRole('button', { name: 'Review…', exact: true }).click()
      await window
        .getByRole('list', { name: 'Folders that need access' })
        .getByText('Atlas', { exact: true })
        .waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'plugins-hide-notice',
    screen: ['plugin-inventory', 'sidebar'],
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('folders:hide', 'project-tree-ungranted')
      )
      await enableUngrantedProjects(window, app)
      await openPluginsSection(window)
      await projectsGroup(window).click()
      await window.getByRole('button', { name: /^Megatron(?:\s|Needs folder access)*\d+$/ }).click()
      await window.getByRole('button', { name: 'Hide', exact: true }).click()
      await window.getByText(/^Hid Megatron\. Show it again from Settings/).waitFor()
    }
  },
  {
    name: 'plugin-detail-hide-row',
    screen: 'plugin-detail',
    async run(window, app) {
      await enableUngrantedProjects(window, app)
      await openPluginsSection(window)
      await window
        .locator('tbody tr')
        .filter({ hasText: 'build-tools' })
        .filter({ hasNotText: 'Megatron-site' })
        .click()
      await window.getByRole('button', { name: 'Hide this folder' }).first().waitFor()
    }
  },
  {
    name: 'skills-empty-grant-skipped',
    screen: 'skill-inventory',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('folders:pickAndAdd', 'project-tree-ungranted')
      )
      await projectsGroup(window).click()
      await window
        .getByRole('button', { name: 'Grant a folder to scan for skills', exact: true })
        .click()
      await window.getByText(SKIPPED_PICK, { exact: true }).waitFor()
    }
  },
  ...['Skills', 'Plugins'].flatMap((section) =>
    ['pending', 'discovered', 'failed-retry'].map((state) => ({
      name: `${section.toLowerCase()}-added-folder-${state}`,
      screen: [section === 'Skills' ? 'skill-inventory' : 'plugin-inventory', 'sidebar'],
      async run(window, app) {
        await enableProjectHierarchy(window, app, 'project-tree-pending')
        if (section === 'Plugins') await openPluginsSection(window)
        await window.getByRole('button', { name: /Megatron HQ.*6/ }).click()
        const label = section === 'Skills' ? 'Project' : 'Projects'
        await window.getByText(`${label} / Megatron HQ ${section}`).waitFor()
        if (state !== 'pending') {
          await app.evaluate(({ BrowserWindow }, failed) => {
            for (const channel of ['folders:list', 'projects:list', 'plugins:list', 'skills:list'])
              globalThis.megatronVisualFixtures.set(
                channel,
                failed ? 'project-tree-unavailable' : 'project-tree'
              )
            const contents = BrowserWindow.getAllWindows()[0].webContents
            contents.send('scan:complete', {
              id: 9001,
              summary: {
                outcome: failed ? 'partial' : 'complete',
                completedAt: new Date().toISOString(),
                sources: [{ name: 'scanSkills', status: failed ? 'partial' : 'complete' }]
              }
            })
          }, state === 'failed-retry')
          if (state === 'failed-retry') {
            await window.getByText(/This folder could not be refreshed/).waitFor()
            await app.evaluate(({ BrowserWindow }) => {
              BrowserWindow.getAllWindows()[0].webContents.send('scan:started', {
                id: 9002,
                startedAt: Date.now() - 60_000,
                isStartup: false,
                revealMs: 500
              })
            })
          } else {
            await window.waitForFunction(async () => (await window.api.listProjects()).length > 0)
          }
        }
        await window.getByText(/This folder could not be refreshed/).waitFor({
          state: state === 'failed-retry' ? 'visible' : 'hidden',
          timeout: 5_000
        })
      }
    }))
  ),
  {
    name: 'skills-unreadable-child',
    screen: ['skill-inventory', 'sidebar'],
    async run(window, app) {
      await enableProjectHierarchy(window, app, 'project-tree-child-unavailable')
      await window.getByRole('button', { name: /^Megatron HQ\s*6$/ }).click()
      await window.getByRole('button', { name: /^Megatron(?:\s|Unavailable)*3$/ }).click()
      await window.getByText(/Megatron will retry automatically/).waitFor()
    }
  },
  {
    name: 'plugins-healthy-parent-with-unreadable-child',
    screen: ['plugin-inventory', 'sidebar'],
    async run(window, app) {
      await enableProjectHierarchy(window, app, 'project-tree-child-unavailable')
      await openPluginsSection(window)
      await window.getByRole('button', { name: /^Megatron HQ\s*6$/ }).click()
      await window.getByText('Projects / Megatron HQ Plugins').waitFor()
    }
  },
  {
    name: 'skills-selected-child-removed',
    screen: ['skill-inventory', 'sidebar'],
    async run(window, app) {
      await enableProjectHierarchy(window, app, 'project-tree-live')
      await window.getByRole('button', { name: /^Megatron HQ\s*6$/ }).click()
      await window.getByRole('button', { name: /^Megatron\s*3$/ }).click()
      await removeSelectedFixtureProject(window, app, 'Skills')
    }
  },
  {
    name: 'plugins-selected-child-detail-removed',
    screen: ['plugin-inventory', 'plugin-detail', 'sidebar'],
    async run(window, app) {
      await enableProjectHierarchy(window, app, 'project-tree-live')
      await openPluginsSection(window)
      await window.getByRole('button', { name: /^Megatron HQ\s*6$/ }).click()
      await window.getByRole('button', { name: /^Megatron\s*3$/ }).click()
      await window.locator('tbody tr').first().click()
      await window.getByRole('button', { name: 'Back to plugins' }).waitFor()
      await removeSelectedFixtureProject(window, app, 'Plugins')
    }
  },
  {
    name: 'plugin-detail-missing-project',
    screen: 'plugin-detail',
    async run(window, app) {
      await enableProjectHierarchy(window, app, 'project-tree-unavailable')
      await openPluginsSection(window)
      await window.getByRole('button', { name: /Megatron HQ.*6/ }).click()
      await window.getByRole('button', { name: /^Megatron(?:\s|Unavailable)*3$/ }).click()
      await window.locator('tbody tr').first().click()
      await window
        .getByText(/that folder is missing/)
        .first()
        .waitFor()
    }
  },
  {
    name: 'plugins-duplicate-repository-names',
    screen: 'plugin-inventory',
    async run(window, app) {
      await enableProjectHierarchy(window, app, 'project-tree-duplicates')
      await openPluginsSection(window)
      await window.getByRole('button', { name: /^Megatron HQ\s*6$/ }).click()
    }
  },
  {
    name: 'skills-nested-repositories',
    screen: ['skill-inventory', 'sidebar'],
    async run(window, app) {
      await enableProjectHierarchy(window, app, 'project-tree-nested')
      await window.getByRole('button', { name: /^Megatron HQ\s*9$/ }).click()
      await window.getByRole('button', { name: /^Megatron\s*6$/ }).click()
      await window.getByRole('button', { name: /^references\/child-a\s*2$/ }).click()
      await window
        .getByRole('button', {
          name: /^grandchild\s*1$/
        })
        .waitFor()
    }
  },
  {
    name: 'skills-nested-repository-own',
    screen: ['skill-inventory', 'sidebar'],
    async run(window, app) {
      await enableProjectHierarchy(window, app, 'project-tree-nested')
      await window.getByRole('button', { name: /^Megatron HQ\s*9$/ }).click()
      await window.getByRole('button', { name: /^Megatron\s*6$/ }).click()
      await window.getByRole('button', { name: /^references\/child-a\s*2$/ }).click()
      await window.getByRole('button', { name: /^This repo\s*1$/ }).click()
    }
  },
  {
    name: 'plugins-nested-repositories',
    screen: ['plugin-inventory', 'sidebar'],
    async run(window, app) {
      await enableProjectHierarchy(window, app, 'project-tree-nested')
      await openPluginsSection(window)
      await window.getByRole('button', { name: /^Megatron HQ\s*9$/ }).click()
      await window.getByRole('button', { name: /^Megatron\s*6$/ }).click()
      await window.getByRole('button', { name: /^references\/child-a\s*2$/ }).click()
      await window
        .getByRole('button', {
          name: /^grandchild\s*1$/
        })
        .waitFor()
    }
  },
  {
    name: 'skills-parent-six',
    screen: 'skill-inventory',
    async run(window, app) {
      await enableProjectHierarchy(window, app)
      await window.getByRole('button', { name: /^Megatron HQ\s*6$/ }).click()
    }
  },
  {
    name: 'skills-child-three',
    screen: 'skill-inventory',
    async run(window, app) {
      await enableProjectHierarchy(window, app)
      await window.getByRole('button', { name: /^Megatron HQ\s*6$/ }).click()
      await window.getByRole('button', { name: /^Megatron\s*3$/ }).click()
    }
  },
  {
    name: 'skills-empty-repository',
    screen: 'skill-inventory',
    async run(window, app) {
      await enableProjectHierarchy(window, app)
      await window.getByRole('button', { name: /^Megatron HQ\s*6$/ }).click()
      await window.getByRole('button', { name: '1 without skills', exact: true }).click()
      await window.getByRole('button', { name: /^Empty-repo\s*0$/ }).click()
    }
  },
  {
    name: 'skills-grouped-grants',
    screen: 'sidebar',
    async run(window, app) {
      await enableProjectHierarchy(window, app, 'project-tree-grouped')
      await window.getByRole('button', { name: /^Megatron-site\s*3$/ }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'skills-folded-empty-repositories',
    screen: 'sidebar',
    async run(window, app) {
      await enableProjectHierarchy(window, app)
      await window.getByRole('button', { name: /^Megatron HQ\s*6$/ }).click()
      await window.getByRole('button', { name: '1 without skills', exact: true }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'settings-rescan-outcome',
    screen: 'settings-dialog',
    async run(window) {
      await openSettingsPane(window, 'Claude Code')
      await window.getByRole('button', { name: 'Rescan now', exact: true }).click()
      await window
        .getByRole('status')
        .filter({ hasText: /^(Scan complete|Some sources could not|The scan could not)/ })
        .waitFor()
    }
  },
  {
    name: 'scan-updating-banner',
    screen: 'skill-inventory',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('skills:list', 'scan-updating')
      )
      await window.reload()
      await window.getByText(/Refreshing Claude Code data|Scanning Claude Code data/).waitFor()
    }
  },
  {
    name: 'settings-manual-result-survives-background-refresh',
    screen: 'settings-dialog',
    async run(window, app) {
      await app.evaluate(() => {
        globalThis.megatronVisualFixtures.set('skills:list', 'scan-missing')
        globalThis.megatronVisualFixtures.set('app:rescan', 'scan-missing')
      })
      await window.reload()
      await openSettingsPane(window, 'Claude Code')
      await window.getByRole('button', { name: 'Rescan now', exact: true }).click()
      await window.getByText('Scan complete.', { exact: true }).waitFor()
      for (const [index, full] of [false, true].entries()) {
        const path = `C:\\Projects\\Temporarily unreadable ${full ? 'full' : 'inventory'}\\.claude\\settings.json`
        await app.evaluate(
          ({ BrowserWindow }, { index, full, path }) => {
            const contents = BrowserWindow.getAllWindows()[0].webContents
            contents.send('scan:started', {
              id: 9003 + index,
              startedAt: Date.now(),
              isStartup: false,
              revealMs: 8000
            })
            contents.send('scan:complete', {
              id: 9003 + index,
              summary: {
                outcome: 'partial',
                isStartup: false,
                completedAt: new Date().toISOString(),
                sources: [
                  ...(full ? [{ name: 'scanTranscripts', status: 'complete' }] : []),
                  { name: 'scanSkills', status: 'complete' },
                  {
                    name: 'scanPluginRegistry',
                    status: 'partial',
                    issues: [
                      {
                        code: 'source_unavailable',
                        path
                      }
                    ]
                  },
                  { name: 'runLinter', status: 'complete' }
                ]
              }
            })
          },
          { index, full, path }
        )
        await window.getByText(path, { exact: true }).waitFor()
        await window.getByText('Scan complete.', { exact: true }).waitFor()
      }
    }
  },
  {
    name: 'scan-retrying-hides-old-failure',
    screen: 'skill-inventory',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('skills:list', 'scan-retrying')
      )
      await window.reload()
      await window.getByText(/Refreshing Claude Code data|Scanning Claude Code data/).waitFor()
      await window
        .getByRole('status')
        .filter({ hasText: /could not finish/ })
        .waitFor({ state: 'hidden' })
    }
  },
  {
    name: 'settings-manual-partial-without-top-banner',
    screen: 'settings-dialog',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('skills:list', 'scan-manual-partial')
      )
      await window.reload()
      await openSettingsPane(window, 'Claude Code')
      await window.getByRole('button', { name: 'Manage folder access', exact: true }).waitFor()
    }
  },
  {
    name: 'settings-scan-newer-run-finishes-before-snapshot',
    screen: 'settings-dialog',
    async run(window, app) {
      await app.evaluate(() => globalThis.megatronVisualFixtures.set('skills:list', 'scan-manual'))
      await window.reload()
      await openSettingsPane(window, 'Claude Code')
      await window.getByText('Scanning Claude Code data…', { exact: true }).waitFor()
      await app.evaluate(({ BrowserWindow }) => {
        const contents = BrowserWindow.getAllWindows()[0].webContents
        contents.send('scan:started', {
          id: 9002,
          startedAt: Date.now(),
          isStartup: false,
          revealMs: 500
        })
        contents.send('scan:complete', {
          id: 9002,
          summary: {
            outcome: 'complete',
            isStartup: false,
            completedAt: new Date().toISOString(),
            sources: []
          }
        })
      })
      await window
        .getByText('Scanning Claude Code data…', { exact: true })
        .waitFor({ state: 'hidden' })
    }
  },
  {
    name: 'settings-timeout-retains-usage',
    screen: 'settings-dialog',
    async run(window, app) {
      await app.evaluate(() => {
        globalThis.megatronVisualFixtures.set('skills:list', 'scan-timeout')
        globalThis.megatronVisualFixtures.set('app:rescan', 'scan-timeout')
      })
      await window.reload()
      await openSettingsPane(window, 'Claude Code')
      await window.getByRole('button', { name: 'Rescan now', exact: true }).click()
      await window.getByText('This stage exceeded its time limit. Try rescanning.').waitFor()
    }
  },
  {
    name: 'scan-background-silent',
    screen: 'skill-inventory',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('skills:list', 'scan-background')
      )
      await window.reload()
      await window.getByRole('button', { name: 'Settings', exact: true }).waitFor()
      await window
        .getByRole('status')
        .filter({ hasText: /Refreshing Claude Code data|Scanning Claude Code data/ })
        .waitFor({ state: 'hidden' })
    }
  },
  {
    name: 'settings-rescan-local-progress',
    screen: 'settings-dialog',
    async run(window, app) {
      await app.evaluate(() => {
        globalThis.megatronVisualFixtures.set('skills:list', 'scan-manual')
        globalThis.megatronVisualFixtures.set('app:rescan', 'pending')
      })
      await window.reload()
      await openSettingsPane(window, 'Claude Code')
      await window.getByRole('button', { name: 'Rescan now', exact: true }).click()
      await window.getByRole('button', { name: 'Rescanning…', exact: true }).waitFor()
    }
  },
  {
    name: 'scan-access-banner',
    screen: 'settings-dialog',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('skills:list', 'scan-permission')
      )
      await window.reload()
      await window.getByRole('button', { name: 'Scan details', exact: true }).waitFor()
    }
  },
  {
    name: 'settings-scan-access-details',
    screen: 'settings-dialog',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('skills:list', 'scan-permission')
      )
      await window.reload()
      await window.getByRole('button', { name: 'Scan details', exact: true }).click()
      await window.getByRole('button', { name: 'Manage folder access', exact: true }).waitFor()
    }
  },
  {
    name: 'scan-missing-project-without-top-warning',
    screen: 'skill-inventory',
    async run(window, app) {
      await app.evaluate(() => globalThis.megatronVisualFixtures.set('skills:list', 'scan-missing'))
      await window.reload()
      await window.getByRole('button', { name: 'Settings', exact: true }).waitFor()
      await window
        .getByRole('button', { name: 'Scan details', exact: true })
        .waitFor({ state: 'hidden' })
    }
  },
  {
    name: 'settings-moved-project-details',
    screen: 'settings-dialog',
    async run(window, app) {
      await app.evaluate(() => globalThis.megatronVisualFixtures.set('skills:list', 'scan-missing'))
      await window.reload()
      await openSettingsPane(window, 'Claude Code')
      await window.getByText('Missing project folders', { exact: true }).waitFor()
      await window.getByText('C:\\Old Projects\\Megatron', { exact: true }).waitFor()
    }
  },
  {
    name: 'settings-missing-project-rescan',
    screen: 'settings-dialog',
    async run(window, app) {
      await app.evaluate(() => {
        globalThis.megatronVisualFixtures.set('skills:list', 'scan-missing')
        globalThis.megatronVisualFixtures.set('app:rescan', 'scan-missing')
      })
      await window.reload()
      await openSettingsPane(window, 'Claude Code')
      await window.getByRole('button', { name: 'Rescan now', exact: true }).click()
      await window.getByText('Scan complete.', { exact: true }).waitFor()
      await window.getByText('Missing project folders', { exact: true }).waitFor()
    }
  },
  {
    name: 'settings-missing-project-rescan-dark',
    screen: 'settings-dialog',
    async run(window, app) {
      await app.evaluate(() => {
        globalThis.megatronVisualFixtures.set('skills:list', 'scan-missing')
        globalThis.megatronVisualFixtures.set('app:rescan', 'scan-missing')
      })
      await window.reload()
      await openSettingsPane(window, 'General')
      await window.getByRole('radio', { name: 'Dark', exact: true }).click()
      await window.getByRole('tab', { name: 'Claude Code' }).click()
      await window.getByRole('button', { name: 'Rescan now', exact: true }).click()
      await window.getByText('Scan complete.', { exact: true }).waitFor()
      await window.getByText('Missing project folders', { exact: true }).waitFor()
    }
  },
  {
    name: 'settings-missing-project-and-read-failure',
    screen: 'settings-dialog',
    async run(window, app) {
      await app.evaluate(() => globalThis.megatronVisualFixtures.set('skills:list', 'scan-mixed'))
      await window.reload()
      await window.getByRole('button', { name: 'Scan details', exact: true }).click()
      await window.getByText('Scan needs attention', { exact: true }).waitFor()
      await window
        .getByText('The source could not be read. Check file access and try rescanning.')
        .waitFor()
    }
  },
  {
    name: 'manage-parent-folder-access',
    screen: 'settings-dialog',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('skills:list', 'scan-permission')
      )
      await window.reload()
      await window.getByRole('button', { name: 'Scan details', exact: true }).click()
      await window.getByRole('button', { name: 'Manage folder access', exact: true }).click()
      await window.getByRole('button', { name: 'Add folder…', exact: true }).waitFor()
    }
  },
  {
    name: 'manage-folders-revoking',
    screen: 'settings-dialog',
    async run(window, app) {
      await enableProjectHierarchy(window, app)
      await app.evaluate(() => globalThis.megatronVisualFixtures.set('folders:revoke', 'pending'))
      await openManageFolders(window)
      await revokeFirstFolder(window)
      await window.getByRole('status').filter({ hasText: 'Revoking folder access' }).waitFor()
    }
  },
  {
    name: 'manage-folders-revoke-error',
    screen: 'settings-dialog',
    async run(window, app) {
      await enableProjectHierarchy(window, app)
      await app.evaluate(() => globalThis.megatronVisualFixtures.set('folders:revoke', 'error'))
      await openManageFolders(window)
      await revokeFirstFolder(window)
      await window
        .getByRole('alert')
        .filter({ hasText: 'Could not revoke folder access' })
        .waitFor()
    }
  },
  {
    name: 'manage-folders-revoked-before-refetch',
    screen: 'settings-dialog',
    async run(window, app) {
      await enableProjectHierarchy(window, app)
      await openManageFolders(window)
      await app.evaluate(() => {
        globalThis.megatronVisualFixtures.set('folders:revoke', 'empty-folders')
        globalThis.megatronVisualFixtures.set('folders:list', 'pending')
      })
      await revokeFirstFolder(window)
      await window.getByText('No project folders granted', { exact: true }).waitFor()
    }
  },
  {
    name: 'manage-folders-revoke-confirm',
    screen: 'settings-dialog',
    async run(window, app) {
      await enableProjectHierarchy(window, app)
      await openManageFolders(window)
      await window
        .getByRole('button', { name: 'Revoke access to Megatron HQ', exact: true })
        .click()
      await window.getByRole('button', { name: 'Keep some folders…', exact: true }).waitFor()
    }
  },
  {
    name: 'manage-folders-skipped-notice',
    screen: 'settings-dialog',
    async run(window, app) {
      await enableProjectHierarchy(window, app)
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('folders:pickAndAdd', 'project-tree')
      )
      await openManageFolders(window)
      await window.getByRole('button', { name: 'Add folder…', exact: true }).click()
      await window.getByText('Megatron-site is already included in Megatron HQ.').waitFor()
    }
  },
  {
    name: 'manage-folders-adding',
    screen: 'settings-dialog',
    async run(window, app) {
      await enableProjectHierarchy(window, app)
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('folders:pickAndAdd', 'pending')
      )
      await openManageFolders(window)
      await window.getByRole('button', { name: 'Add folder…', exact: true }).click()
      await window.getByRole('status').filter({ hasText: 'Adding folders' }).waitFor()
    }
  },
  {
    name: 'manage-folders-add-error',
    screen: 'settings-dialog',
    async run(window, app) {
      await enableProjectHierarchy(window, app)
      await app.evaluate(() => globalThis.megatronVisualFixtures.set('folders:pickAndAdd', 'error'))
      await openManageFolders(window)
      await window.getByRole('button', { name: 'Add folder…', exact: true }).click()
      await window.getByRole('alert').filter({ hasText: 'Could not add folders' }).waitFor()
    }
  },
  {
    name: 'usage-load-error',
    screen: 'usage',
    async run(window, app) {
      await app.evaluate(() => globalThis.megatronVisualFixtures.set('usage:overview', 'error'))
      await window.getByRole('button', { name: 'Usage', exact: true }).click()
      await window.getByText('Could not load usage data.', { exact: true }).waitFor()
    }
  },
  {
    name: 'skill-detail-load-error',
    screen: 'skill-detail',
    async run(window, app) {
      await app.evaluate(() => globalThis.megatronVisualFixtures.set('skills:openMeta', 'error'))
      await window.locator('tbody tr').first().click()
      await window.getByText('Could not load this skill.', { exact: true }).waitFor()
    }
  },
  ...[
    { phase: 'marketplace', label: 'Refreshing marketplace…' },
    { phase: 'verify', label: 'Verifying…' }
  ].map(({ phase, label }) => ({
    name: `plugin-update-${phase}`,
    screen: 'plugin-detail',
    async run(window, app) {
      await openPluginsSection(window)
      await window.getByRole('button', { name: 'User', exact: true }).click()
      await app.evaluate(
        (_electron, phase) =>
          globalThis.megatronVisualFixtures.set('plugins:update', `update-phase-${phase}`),
        phase
      )
      await window.locator('tbody tr').first().click()
      await window.getByRole('button', { name: 'Update', exact: true }).first().click()
      await window.getByRole('button', { name: label, exact: true }).waitFor()
    }
  })),
  ...[
    { verb: 'disable', state: 'plugin-enabled', button: 'Disable', pending: 'Disabling\u2026' },
    { verb: 'enable', state: 'plugin-disabled', button: 'Enable', pending: 'Enabling\u2026' }
  ].map(({ verb, state, button, pending }) => ({
    name: `plugin-${verb}-pending-after-navigation`,
    screen: 'plugin-detail',
    async run(window, app) {
      await openPluginsSection(window)
      await window.getByRole('button', { name: 'User', exact: true }).click()
      await app.evaluate(
        (_electron, { verb, state }) => {
          globalThis.megatronVisualFixtures.set('plugins:detail', state)
          globalThis.megatronVisualFixtures.set(`plugins:${verb}`, 'pending')
        },
        { verb, state }
      )
      await window.locator('tbody tr').first().click()
      await window.getByRole('button', { name: button, exact: true }).first().click()
      await window.getByRole('button', { name: pending, exact: true }).waitFor()
      await window.getByRole('button', { name: 'Back to plugins', exact: true }).click()
      await window.locator('tbody tr').first().click()
      await window.getByRole('button', { name: pending, exact: true }).waitFor()
    }
  })),
  {
    name: 'plugin-disabled-state',
    screen: 'plugin-detail',
    async run(window, app) {
      await openPluginsSection(window)
      await window.getByRole('button', { name: 'User', exact: true }).click()
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('plugins:detail', 'plugin-disabled')
      )
      await window.locator('tbody tr').first().click()
      await window.getByRole('button', { name: 'Enable', exact: true }).first().waitFor()
    }
  },
  {
    name: 'plugin-detail-report',
    screen: 'plugin-detail',
    async run(window, app) {
      await openPluginsSection(window)
      await window.getByRole('button', { name: 'User', exact: true }).click()
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('plugins:detail', 'plugin-report')
      )
      await window.locator('tbody tr').first().click()
      await window.getByRole('button', { name: 'Report on GitHub', exact: true }).waitFor()
      await window.getByText(/author may use a different repository/).scrollIntoViewIfNeeded()
    }
  },
  {
    name: 'plugin-update-pending-after-navigation',
    screen: 'plugin-detail',
    async run(window, app) {
      await openPluginsSection(window)
      await window.getByRole('button', { name: 'User', exact: true }).click()
      await app.evaluate(() => globalThis.megatronVisualFixtures.set('plugins:update', 'pending'))
      await window.locator('tbody tr').first().click()
      await window.getByRole('button', { name: 'Update', exact: true }).first().click()
      await window.getByRole('button', { name: 'Updating…', exact: true }).waitFor()
      await window.getByRole('button', { name: 'Back to plugins', exact: true }).click()
      await window.locator('tbody tr').first().click()
      await window.getByRole('button', { name: 'Updating…', exact: true }).waitFor()
    }
  },
  {
    name: 'plugin-action-error',
    screen: 'plugin-detail',
    async run(window, app) {
      await openPluginsSection(window)
      await window.getByRole('button', { name: 'User', exact: true }).click()
      await app.evaluate(() => globalThis.megatronVisualFixtures.set('plugins:update', 'error'))
      await window.locator('tbody tr').first().click()
      await window.getByRole('button', { name: 'Update', exact: true }).first().click()
      await window
        .getByRole('alert')
        .filter({ hasText: 'Visual fixture: unavailable source' })
        .waitFor()
    }
  },
  {
    name: 'plugin-detail-load-error',
    screen: 'plugin-detail',
    async run(window, app) {
      await openPluginsSection(window)
      await app.evaluate(() => globalThis.megatronVisualFixtures.set('plugins:detail', 'error'))
      await window.locator('tbody tr').first().click()
      await window.getByText('Could not load this plugin.', { exact: true }).waitFor()
    }
  },
  {
    name: 'skill-files-load-error',
    screen: 'skill-file-viewer',
    async run(window, app) {
      await openFirstSkillDetail(window)
      await app.evaluate(() => globalThis.megatronVisualFixtures.set('skills:open', 'error'))
      await window.getByRole('button', { name: 'View files', exact: true }).click()
      await window.getByText('Could not load these files.', { exact: true }).waitFor()
    }
  },
  {
    name: 'skill-files-preview-limit',
    screen: 'skill-file-viewer',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('skills:open', 'preview-limit')
      )
      await openFirstSkillFileView(window)
      await window.getByText('Preview limit reached.', { exact: false }).waitFor()
    }
  },
  {
    name: 'inventory-default-theme',
    screen: 'skill-inventory',
    async run() {
      // Nothing to do — the reloaded baseline itself is what we want to capture.
    }
  },
  {
    // The inventory in the opposite theme, toggled via the Settings dialog.
    name: 'inventory-other-theme',
    screen: 'skill-inventory',
    async run(window) {
      const usesDarkTheme = await window
        .locator('html')
        .evaluate((element) => element.classList.contains('dark'))
      await window.getByRole('button', { name: 'Settings' }).click()
      await window.getByRole('radio', { name: usesDarkTheme ? 'Light' : 'Dark' }).click()
      await window.keyboard.press('Escape')
      await window.getByRole('dialog').waitFor({ state: 'detached' })
    }
  },
  {
    // The Cmd+, / rail-gear Settings dialog on its General pane: the three-way appearance choice
    // (segmented control, ink-fill active) beside the frame-toned pane nav.
    name: 'settings-dialog-open',
    screen: 'settings-dialog',
    async run(window) {
      await window.getByRole('button', { name: 'Settings' }).click()
      await window.getByRole('radio', { name: 'System' }).waitFor()
    }
  },
  // Each Settings pane through its nav tab; Claude Code's folder rows are this machine's grants.
  ...[
    ['general', 'General', 'Theme'],
    ['claude-code', 'Claude Code', 'Project folders'],
    ['updates', 'Updates', 'Check for updates automatically'],
    ['about', 'About', 'Data folder']
  ].map(([slug, tab, landmark]) => ({
    name: `settings-pane-${slug}`,
    screen: 'settings-dialog',
    async run(window) {
      await openSettingsPane(window, tab)
      await window.getByText(landmark, { exact: true }).waitFor()
    }
  })),
  {
    name: 'settings-support-report',
    screen: 'settings-dialog',
    async run(window) {
      await openSettingsPane(window, 'About')
      await window.getByRole('button', { name: 'Create…', exact: true }).click()
      await window.getByRole('region', { name: 'Report preview' }).waitFor()
    }
  },
  {
    // Claude Code's tab carries a warning mark while its pane shows a scan needing attention.
    name: 'settings-nav-warning-mark',
    screen: 'settings-dialog',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('skills:list', 'scan-permission')
      )
      await window.reload()
      await window.getByRole('button', { name: 'Settings', exact: true }).click()
      await window
        .getByRole('tab', { name: 'Claude Code · Needs attention', exact: true })
        .waitFor()
    }
  },
  {
    // A project filter's Manage Folders opens Settings on Claude Code, Project folders focused.
    name: 'skills-manage-folders-deep-link',
    screen: ['skill-inventory', 'settings-dialog'],
    async run(window, app) {
      await enableProjectHierarchy(window, app)
      await window.getByRole('button', { name: /Megatron HQ.*6/ }).click()
      await window.getByText('Project / Megatron HQ Skills').waitFor()
      await window.getByRole('button', { name: 'Manage Folders', exact: true }).click()
      await window.waitForFunction(() => document.activeElement?.id === 'settings-project-folders')
    }
  },
  {
    // The rail gear's info-tone update dot plus its tooltip label. Dev builds report 'unsupported',
    // so the fixture supplies a state; 'manual' is the one labeled "Update available".
    name: 'rail-update-dot-tooltip',
    screen: 'settings-dialog',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('updates:getState', 'update-manual')
      )
      await window.reload()
      await window.getByRole('button', { name: 'Settings · Update available' }).hover()
      await window.getByRole('tooltip', { name: 'Settings · Update available' }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // Settings' Updates section when this install can't replace itself: the reason plus the
    // select-all install command, which also redirects Homebrew installs to brew upgrade.
    name: 'settings-update-manual',
    screen: 'settings-dialog',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('updates:getState', 'update-manual')
      )
      await window.reload()
      await window.getByRole('button', { name: 'Settings · Update available' }).click()
      await window
        .getByText(/Version 0\.1\.1 is available\. Megatron can't update itself here/)
        .waitFor()
      await window.getByText(/releases\/latest\/download\/install\.sh \| bash/).waitFor()
    }
  },
  {
    // A staged update: "Restart to update" on both platforms now that macOS installs itself.
    name: 'settings-update-ready',
    screen: 'settings-dialog',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('updates:getState', 'update-ready')
      )
      await window.reload()
      await window.getByRole('button', { name: 'Settings · Update ready' }).click()
      await window.getByRole('button', { name: 'Restart to update' }).waitFor()
    }
  },
  // The Claude Code folder section: the saved profile active, ~/.claude and a home profile
  // suggested, tags beside each path; then ~/.claude named by CLAUDE_CONFIG_DIR beside the default.
  ...['options', 'missing', 'named'].map((state) => ({
    name: `settings-claude-folder-${state}`,
    screen: 'settings-dialog',
    async run(window, app) {
      await app.evaluate(
        (_, mode) => globalThis.megatronVisualFixtures.set('claudeFolder:get', mode),
        `claude-folder-${state}`
      )
      await window.reload()
      await openSettingsPane(window, 'Claude Code')
      await window.getByRole('list', { name: 'Claude Code folders' }).waitFor()
      await window.getByText('Switching restarts Megatron.', { exact: true }).waitFor()
    }
  })),
  // Each banner the Claude Code folder can raise: gone, back but unusable, a refused choice
  // falling back, and the wait before a switch relaunches.
  ...['missing', 'failing', 'fallback', 'switching'].map((state) => ({
    name: `claude-folder-banner-${state}`,
    screen: 'skill-inventory',
    async run(window, app) {
      await app.evaluate(
        (_, mode) => globalThis.megatronVisualFixtures.set('claudeFolder:get', mode),
        `claude-folder-${state}`
      )
      await window.reload()
      await window
        .getByText(/is missing\.|is back, but|Couldn’t use|Switching Claude Code folders/)
        .waitFor()
    }
  })),
  {
    name: 'plugins-settings-dialog-open',
    screen: 'settings-dialog',
    async run(window) {
      await openPluginsSection(window)
      await window.getByRole('button', { name: 'Settings' }).click()
      await window.getByRole('radio', { name: 'System' }).waitFor()
    }
  },
  {
    // Clicking a row now lands on the SkillDetail page (metadata only) — the file
    // tree/content view is a separate page, one click further via "View files".
    name: 'skill-detail-open',
    screen: 'skill-detail',
    async run(window) {
      await openFirstSkillDetail(window)
    }
  },
  {
    name: 'project-filter-empty-state',
    screen: 'skill-inventory',
    async run(window) {
      await projectsGroup(window).click()
    }
  },
  {
    name: 'sidebar-filter-closes-open-detail',
    screen: ['sidebar', 'skill-detail'],
    async run(window) {
      await openFirstSkillDetail(window)
      await window.getByRole('button', { name: 'Global' }).click()
    }
  },
  {
    name: 'command-palette-open',
    screen: 'command-palette',
    async run(window) {
      await window.keyboard.press('Meta+k')
      await window.getByPlaceholder(/search skills/i).waitFor()
    }
  },
  {
    // The entity tile's tightest contrast is dark Skills on the selected-row fill (3.24:1, DESIGN.md
    // → Validation). cmdk selects the first item (a plugin) on open, so End selects a skill row.
    name: 'command-palette-skill-selected-dark',
    screen: 'command-palette',
    async run(window) {
      await setDarkTheme(window)
      await window.waitForFunction(() => document.documentElement.classList.contains('dark'))
      await window.keyboard.press('Meta+k')
      await window.getByPlaceholder(/search skills/i).waitFor()
      // The last skill: only the "Go to" row comes after the skills.
      await window.keyboard.press('End')
      await window.keyboard.press('ArrowUp')
    }
  },
  {
    // A disabled skill's ⌘K row: neutral entity tile, labeled by the dormant Power + "Disabled".
    name: 'command-palette-disabled-skill',
    screen: 'command-palette',
    shouldSkip: skipWithoutDisabledSkills,
    async run(window) {
      const name = await window.locator('tbody tr:has(svg.lucide-power) td').first().innerText()
      await window.keyboard.press('Meta+k')
      const input = window.getByPlaceholder(/search skills/i)
      await input.waitFor()
      await input.fill(name.trim())
      await window.getByRole('option').filter({ hasText: 'Disabled' }).first().waitFor()
    }
  },
  {
    // Keyboard path is covered by command-palette-open above — this covers the
    // visible header button separately, since it's a distinct entry point.
    name: 'command-palette-via-header-button',
    screen: 'command-palette',
    async run(window) {
      await window.getByRole('button', { name: /search skills/i }).click()
      await window.getByPlaceholder(/search skills/i).waitFor()
    }
  },
  {
    // The dedicated entry point onto the trimmed file tree/content page: Detail's
    // "View files" button. Its own back arrow returns to Detail, not the table.
    name: 'skill-files-open',
    screen: 'skill-file-viewer',
    async run(window) {
      await openFirstSkillFileView(window)
    }
  },
  {
    // skill-files-open above already captures the tree's default (all-collapsed)
    // state — this one exercises expand, the direct fix for the crowded-tree bug.
    name: 'file-viewer-tree-expanded',
    screen: 'skill-file-viewer',
    async run(window) {
      await openFirstSkillFileView(window)
      await window.locator('[role="treeitem"][aria-expanded]').first().click()
      await window.locator('[role="treeitem"][aria-expanded="true"]').first().waitFor()
      // The tree's expand/collapse and row-entrance effects are motion (JS-driven)
      // springs/fades, not CSS transitions Playwright can auto-wait on — settle
      // before capturing so the screenshot shows the resolved state, not a frame
      // mid-animation.
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'file-viewer-tree-search',
    screen: 'skill-file-viewer',
    async run(window) {
      await openFirstSkillFileView(window)
      // Every skill has a SKILL.md, so this is guaranteed to match regardless
      // of which skill the first table row happens to be.
      await window.getByPlaceholder(/filter files/i).fill('skill')
    }
  },
  {
    // The sidebar nav's hover-glide pill (motion, mirrors the file tree's).
    name: 'sidebar-nav-hover',
    screen: 'sidebar',
    async run(window) {
      await window.getByRole('button', { name: 'Global' }).hover()
      // JS-driven spring, not a CSS transition Playwright can auto-wait on.
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // Collapsed: only the rail remains, its logo slot shows the logo, and the sheet takes the
    // sidebar's width. The pointer is parked on the sheet so the sidebar stays hidden.
    name: 'sidebar-collapsed',
    screen: 'sidebar',
    async run(window) {
      await collapseSidebar(window)
    }
  },
  {
    // Collapsed on Skills, then Plugins hovered on the rail: the Plugins sidebar is out, pushing
    // the Skills table aside (flat, no shadow), its toggle reads "Pin sidebar", the rail's ink
    // fill stays on Skills, and the hover highlight stays on Plugins with the pointer in its
    // sidebar.
    name: 'sidebar-collapsed-preview',
    screen: 'sidebar',
    async run(window) {
      await collapseSidebar(window)
      await window.getByRole('button', { name: 'Plugins', exact: true }).hover()
      await window.getByText('All Plugins', { exact: true }).waitFor()
      await window.getByText('All Plugins', { exact: true }).hover()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // A discovered repository's row offers Hide from Megatron on right-click; a granted folder's
    // row (Megatron, in project-tree-fixture.mjs) leaves through Manage Folders and has no menu.
    name: 'sidebar-project-hide-menu',
    screen: 'sidebar',
    async run(window, app) {
      await enableProjectHierarchy(window, app)
      await window.getByRole('button', { name: /^Megatron HQ\s*6$/ }).click()
      await window.getByRole('button', { name: /^Megatron\s*3$/ }).click({ button: 'right' })
      await window.waitForTimeout(MOTION_SETTLE_MS)
      if ((await window.getByRole('menu').count()) > 0)
        throw new Error('A granted folder offered Hide from Megatron')
      await window.getByRole('button', { name: /^Megatron-site\s*3$/ }).click({ button: 'right' })
      await window.getByRole('menuitem', { name: 'Hide from Megatron' }).waitFor()
    }
  },
  {
    // The menu opens in a portal outside the collapsed sidebar's panel; choosing its item must
    // still hide the folder rather than just put the panel away. The toast proves the hide ran.
    name: 'sidebar-collapsed-hide-from-peek',
    screen: 'sidebar',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('folders:hide', 'project-tree-ungranted')
      )
      await enableProjectHierarchy(window, app)
      await window.getByRole('button', { name: /^Megatron HQ\s*6$/ }).click()
      await collapseSidebar(window)
      await window.getByRole('button', { name: 'Skills', exact: true }).hover()
      const row = window.getByRole('button', { name: /^Megatron-site\s*3$/ })
      await row.waitFor()
      await row.click({ button: 'right' })
      await window.getByRole('menuitem', { name: 'Hide from Megatron' }).click()
      await window.getByText(/^Hid Megatron-site\./).waitFor()
    }
  },
  {
    // A pick in a previewed sidebar switches the page: User in the Plugins preview, from Skills.
    name: 'sidebar-collapsed-preview-pick',
    screen: ['sidebar', 'plugin-inventory'],
    async run(window) {
      await collapseSidebar(window)
      await window.getByRole('button', { name: 'Plugins', exact: true }).hover()
      await window.getByText('All Plugins', { exact: true }).waitFor()
      await window.getByRole('button', { name: /^User\b/ }).click()
      await window.locator('[aria-label="Plugins"][aria-current="page"]').waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // The Settings gear never reveals a collapsed sidebar, and keeps its tooltip.
    name: 'sidebar-collapsed-gear-hover',
    screen: 'sidebar',
    async run(window) {
      await collapseSidebar(window)
      await window.getByRole('button', { name: 'Settings', exact: true }).hover()
      await window.getByRole('tooltip').getByText('Settings', { exact: true }).waitFor()
      // Long enough for a reveal to have happened, had the gear triggered one.
      await window.waitForTimeout(MOTION_SETTLE_MS * 2)
    }
  },
  {
    // The skills table's hover-glide pill (motion, mirrors the file tree's).
    name: 'table-row-hover',
    screen: 'skill-inventory',
    async run(window) {
      await window.locator('tbody tr').nth(1).hover()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // TextLink's underline sweep (CSS `before:` transform). The whole point of the
    // component is the hover reveal — an at-rest capture shows nothing — so this is the
    // one screenshot that proves it. finishTransitions() snaps the transform to its end
    // state after the hover, so no wait is needed.
    name: 'text-link-hover',
    screen: 'skill-detail',
    async run(window) {
      await openFirstSkillDetail(window)
      await window.getByRole('button', { name: 'View skill.md' }).hover()
    }
  },
  {
    // M5 usage stats: a skill with real invocation history, rendering the always-expanded
    // trigger-type/per-project/recent-trigger breakdown (no disclosure toggle anymore — the
    // Detail page has room to just show it). Named skill rather than "first row" because this
    // depends on real usage existing — same real-~/.claude-data assumption every other scenario
    // here already makes (e.g. project-filter-empty-state assumes zero grants). Also exercises
    // the command-palette entry point landing on Detail, same as a table-row click would.
    // Left unexpanded so this capture keeps covering the monochrome pattern-fill trigger bar
    // and the non-clickable by-project rows near the top of the section; the accordion's open
    // state has its own scenario below.
    name: 'skill-detail-with-usage-history',
    screen: 'skill-detail',
    async run(window) {
      await openSkillViaCommandPalette(window, 'grill-me', /^grill-me/)
    }
  },
  {
    // #51: a use only the usage archive still holds reads "Transcript pruned" in muted italic,
    // and its expanded details keep the project and time but no branch. Expanded so both the
    // label and the details are in frame.
    name: 'skill-detail-recent-activity-pruned',
    screen: 'skill-detail',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('skills:openMeta', 'skill-pruned-use')
      )
      await openSkillViaCommandPalette(window, 'grill-me', /^grill-me/)
      await window.getByText('Transcript pruned', { exact: true }).click()
      await window.locator('button:has(time)[aria-expanded="true"]').first().waitFor()
    }
  },
  {
    // PR 1, item 5: a Recent-activity row expanded — full (unclamped) prompt plus the
    // Project / When / Subagent detail list. Expanding scrolls the trigger bar out of frame,
    // which is why it's a separate scenario from skill-detail-with-usage-history rather than
    // a step added to it.
    name: 'skill-detail-recent-activity-expanded',
    screen: 'skill-detail',
    async run(window) {
      await openSkillViaCommandPalette(window, 'grill-me', /^grill-me/)
      await expandFirstRecentTrigger(window)
    }
  },
  {
    // Each usage-bar segment is a button that opens SkillActivityDialog pre-filtered to that
    // trigger type, with its search box cleared (the dialog stays mounted across closes, so
    // that reset — not just the filter being settable at all — is the actual behavior under
    // test). Clicking "Auto" and asserting its filter radio comes up checked is the signal
    // that the click reached the right initial filter, not just that a dialog opened.
    name: 'skill-detail-usage-bar-filtered-activity',
    screen: 'skill-detail',
    shouldSkip: skipWithoutAutoInvocationData,
    async run(window) {
      await openSkillViaCommandPalette(window, 'grill-me', /^grill-me/)
      await window.getByRole('button', { name: /Auto invocations/ }).click()
      await window.getByRole('radio', { name: 'Auto', checked: true }).waitFor()
      // The radio checks synchronously off the click (it's driven by the initialTriggerFilter
      // prop, not the query), but the row list depends on openSkillHistory's IPC round trip —
      // wait for an actual row so the capture doesn't land on the query's pre-resolve "0 of 0".
      await window.locator('[role="dialog"] button:has(time)').first().waitFor()
    }
  },
  {
    // groupInvocationEntries (invocation-grouping.ts) collapses a run of 2+ consecutive
    // image-only rows — Claude Code's own coordinate-mapping placeholder, with no distinguishing
    // signal between them — into one "N screenshots · <range>" summary row. grill-me's own
    // history has a real five-screenshot run from a single past session (2026-08-21, all within
    // ~2.5 minutes) buried in its full log by now — append-only data, so it's permanent, unlike
    // the Detail page's capped 5-row preview, which newer non-image activity has since pushed it
    // out of. scrollIntoViewIfNeeded rather than an ordering assumption is what makes finding it
    // robust to that drift. Left unexpanded so this capture covers the collapsed state.
    name: 'skill-detail-activity-dialog-grouped',
    screen: 'skill-detail',
    shouldSkip: skipWithoutGroupedImageRun,
    async run(window) {
      await openSkillViaCommandPalette(window, 'grill-me', /^grill-me/)
      await window.getByRole('button', { name: /View all/ }).click()
      const groupRow = window.getByRole('button', { name: /screenshots ·/ }).first()
      await groupRow.scrollIntoViewIfNeeded()
      await groupRow.waitFor()
    }
  },
  {
    // The inverse of skill-detail-activity-dialog-grouped: the group's own accordion open,
    // showing the per-screenshot timestamp/dimensions list that justifies the summary above it.
    name: 'skill-detail-activity-dialog-group-expanded',
    screen: 'skill-detail',
    shouldSkip: skipWithoutGroupedImageRun,
    async run(window) {
      await openSkillViaCommandPalette(window, 'grill-me', /^grill-me/)
      await window.getByRole('button', { name: /View all/ }).click()
      await expandFirstInvocationGroup(window)
    }
  },
  {
    // The trigger bar is monochrome by design (DESIGN.md forbids color-as-category), so the
    // three trigger types are told apart by texture — solid / faint hatch / faint dot grid.
    // This confirms the texture stays resolvable at h-3 in dark mode, where the old ink-shade
    // treatment went nearly invisible. Left unexpanded so the bar stays in frame.
    name: 'skill-detail-usage-history-dark',
    screen: 'skill-detail',
    async run(window) {
      // Runner resets theme to 'system' before each scenario; check the class rather than
      // trust the toggle's label so this holds on a dark-mode host too.
      const isDark = () =>
        window.evaluate(() => document.documentElement.classList.contains('dark'))
      if (!(await isDark())) {
        await window.getByRole('button', { name: 'Settings' }).click()
        await window.getByRole('radio', { name: 'Dark' }).click()
        await window.keyboard.press('Escape')
        await window.getByRole('dialog').waitFor({ state: 'detached' })
      }
      await window.waitForFunction(() => document.documentElement.classList.contains('dark'))
      await window.waitForTimeout(MOTION_SETTLE_MS)
      await openSkillViaCommandPalette(window, 'grill-me', /^grill-me/)
    }
  },
  {
    // Named skill rather than "first row", same reasoning as skill-detail-with-usage-history:
    // this depends on real data — a skill whose frontmatter has a `metadata:` block and a
    // populated `modified_at`, to exercise the Modified stat + Metadata badge section.
    name: 'skill-detail-with-metadata',
    shouldSkip: skipWithoutNamedSkill('banner-design'),
    screen: 'skill-detail',
    async run(window) {
      await openSkillViaCommandPalette(window, 'banner-design', /^banner-design/)
    }
  },
  {
    // The inverse of skill-detail-with-metadata: a plugin-sourced skill, where
    // metadata_json/modified_at are always NULL (plugin skills use install-time
    // provenance instead — see schema.sql). Confirms the Modified stat and
    // Metadata section are both correctly omitted, not rendered empty/broken.
    name: 'skill-detail-without-metadata',
    screen: 'skill-detail',
    async shouldSkip(window) {
      const rows = window
        .locator('tbody tr')
        .filter({ has: window.getByText('ponytail', { exact: true }) })
      return (await rows.count()) === 0 ? 'no Ponytail skill installed locally' : null
    },
    async run(window) {
      // Canonical names remain namespaced, but the table displays the shorter skill name.
      await window
        .locator('tbody tr')
        .filter({ has: window.getByText('ponytail', { exact: true }) })
        .first()
        .click()
      await window.getByRole('button', { name: 'Back to skills' }).waitFor()
    }
  },
  {
    // A skill whose frontmatter carries `disable-model-invocation: true` — Detail
    // shows the neutral BotOff icon in the header and an "Invocation" stat reading
    // "User-invocable only · via SKILL.md frontmatter", with the token stat relabeled
    // "Est. listing tokens if listed". Named skill, same real-~/.claude-data assumption
    // as skill-detail-with-metadata: `handoff` is one of this developer's user-invocable-only
    // command skills.
    name: 'skill-detail-model-invocable-no',
    shouldSkip: skipWithoutNamedSkill('handoff'),
    screen: 'skill-detail',
    async run(window) {
      await openSkillViaCommandPalette(window, 'handoff', /^handoff/)
    }
  },
  {
    name: 'sidebar-projects-expanded',
    screen: 'sidebar',
    async run(window) {
      await projectsGroup(window).click()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'sidebar-plugins-expanded',
    screen: 'sidebar',
    async run(window) {
      await window.getByRole('button', { name: 'Plugin', exact: true }).click()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // The chevron is a separate hit target from the row label (polish pass fixing
    // the P0 filter/expand click-coupling finding) — this proves the sublist can
    // open while the active filter stays put, rather than jumping to Project.
    name: 'sidebar-projects-expanded-via-chevron',
    screen: 'sidebar',
    async run(window) {
      await window.getByRole('button', { name: 'Global' }).click()
      await window.getByRole('button', { name: 'Collapse project list' }).click()
      await window.getByRole('button', { name: 'Expand project list' }).click()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // SourceBadge's tooltip moved from native `title` to Radix Tooltip, matching
    // the name column's icon-affordance tooltips (LintStatusBadge, synced/lock/hook).
    // Targeted by data-variant="outline" rather than data-slot="badge" — wrapping
    // Badge in TooltipTrigger asChild has Radix's Slot overwrite data-slot to
    // "tooltip-trigger" on the merged element (harmless: nothing else in the app
    // selects on data-slot="badge"), but data-variant survives untouched.
    name: 'source-badge-tooltip',
    screen: 'skill-inventory',
    async run(window) {
      await window.locator('tbody tr').first().locator('[data-variant="outline"]').hover()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // The table Name column's hook-driven-skill indicator (Webhook icon, next to the
    // existing synced/plugin-managed/shadowed icons) — filters to the ponytail plugin
    // via the sidebar so the icon's row is guaranteed on-screen, then hovers it to
    // reveal the tooltip's real event-name list (skills.hook_events, not a placeholder).
    name: 'table-hook-driven-icon-tooltip',
    screen: 'skill-inventory',
    async shouldSkip(window) {
      const rows = window
        .locator('tbody tr')
        .filter({ has: window.getByText('ponytail', { exact: true }) })
      return (await rows.locator('svg.lucide-webhook').count()) === 0
        ? 'no Ponytail hook-driven skill installed locally'
        : null
    },
    async run(window) {
      await window.getByRole('button', { name: 'Plugin', exact: true }).click()
      await window.getByRole('button', { name: /^ponytail/ }).click()
      await window
        .locator('tbody tr')
        .filter({ has: window.getByText('ponytail', { exact: true }) })
        .first()
        .locator('svg.lucide-webhook')
        .hover()
      await window.getByText(/Also runs via hooks:/).waitFor()
    }
  },
  {
    // The table Name column's disabled-skill indicator: a Power icon in the dormant
    // tone (see DESIGN.md's Status tones, Dormant). Real local data may have no
    // disabled skills, in which case this
    // scenario is visibly skipped rather than failing the rest of verification.
    name: 'table-disabled-icon-tooltip',
    screen: 'skill-inventory',
    shouldSkip: skipWithoutDisabledSkills,
    async run(window) {
      // The table focuses its first row and starts the glide highlight on mount; hovering into
      // that still-moving layout intermittently lands outside the icon and no tooltip opens.
      await window.waitForTimeout(MOTION_SETTLE_MS)
      // Matches both tooltip variants — the icon carries "Plugin is disabled" for a
      // disabled plugin's skill and "Disabled via /skills" for a skillOverrides "off".
      // Waiting on the latter alone breaks on a machine whose only disabled skills are
      // plugin-disabled, which skipWithoutDisabledSkills above still counts as present.
      await hoverUntilVisible(
        window,
        window.locator('tbody tr:has(svg.lucide-power) svg.lucide-power').first(),
        window.getByText(/not loaded into context/).first()
      )
    }
  },
  // The table Name column's stale indicator: a Clock in the dormant tone (DESIGN.md's Status
  // tones, Dormant). Which skills are really stale depends on local history, so the fixture marks
  // the first enabled, non-shadowed row instead.
  ...['light', 'dark'].map((theme) => ({
    name: `skill-inventory-stale-tooltip${theme === 'dark' ? '-dark' : ''}`,
    screen: 'skill-inventory',
    async run(window, app) {
      await app.evaluate(() => globalThis.megatronVisualFixtures.set('skills:list', 'skills-stale'))
      await window.evaluate((selected) => window.api.setTheme(selected), theme)
      await window.reload()
      const clock = window.locator('tbody tr svg.lucide-clock').first()
      await clock.waitFor()
      // Same glide-highlight settle as table-disabled-icon-tooltip above.
      await window.waitForTimeout(MOTION_SETTLE_MS)
      await clock.hover()
      await window
        .getByText('Not run in the last 30 days of recorded sessions.', { exact: true })
        .waitFor()
    }
  })),
  {
    // The table Name column's user-invocable-only indicator: a neutral (muted-ink, NOT
    // flag-colored) BotOff icon, reading as a deliberate config beside the flag-colored
    // Power. Real local data may have none, in which case this scenario is skipped.
    name: 'table-user-invocable-only-icon-tooltip',
    screen: 'skill-inventory',
    shouldSkip: skipWithoutUserInvocableOnlySkills,
    async run(window) {
      await window.locator('tbody tr svg.lucide-bot-off').first().hover()
      await window.getByText(/User-invocable only/).waitFor()
    }
  },
  {
    // "View user-invocable skills" in the budget dialog closes it and filters the table
    // down to exactly the user-invocable-only global/plugin skills behind the sentence
    // above it — the row count must match budget.userInvocableOnlyCount.
    name: 'context-budget-dialog-view-user-invocable-only',
    screen: 'context-budget-dialog',
    shouldSkip: skipWithoutUserInvocableOnlySkills,
    async run(window) {
      await window.getByRole('button', { name: /EST\. tokens$/i }).click()
      await window.getByRole('button', { name: 'View user-invocable skills' }).click()
      await window.getByText('User-Invocable Only Skills').waitFor()
    }
  },
  {
    // Disabled-skill detail header: same red Power icon as the table row, next to
    // the skill name. Confirms it renders there too, while the "Disabled" Stat
    // further down the page stays plain text (deliberately left unchanged).
    name: 'skill-detail-disabled',
    screen: 'skill-detail',
    shouldSkip: skipWithoutDisabledSkills,
    async run(window) {
      await window.locator('tbody tr:has(svg.lucide-power)').first().click()
      await window.getByRole('button', { name: 'Back to skills' }).waitFor()
    }
  },
  {
    name: 'skill-detail-lint-panel-expanded',
    screen: 'skill-detail',
    async run(window) {
      await openFirstSkillDetail(window)
      await window.getByRole('button', { name: /Lint Status:/i }).click()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // Sidebar's "N EST. tokens" readout button → the explainer modal before /context has run:
    // the estimate, no verdict, and its button: "Run /context" with the first-run explanation, or
    // "Check with /context" once an earlier Resident tax scenario confirmed in this profile.
    name: 'context-budget-dialog-open',
    screen: 'context-budget-dialog',
    async run(window) {
      await window.getByRole('button', { name: /EST\. tokens$/i }).click()
      await window.getByText('Never used, heaviest first').waitFor()
      await window.getByRole('button', { name: /^(Run|Check with) \/context$/ }).waitFor()
    }
  },
  {
    // After /context: the measured total, its built-in share, and no description stripped.
    name: 'context-budget-dialog-intact',
    screen: 'context-budget-dialog',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('skills:list', 'context-budget-intact')
      )
      await window.reload()
      await window.getByRole('button', { name: /8\.4K tokens$/ }).click()
      await window.getByText('All descriptions are intact').waitFor()
    }
  },
  {
    // /context listed two skills by name only: they're named, with the ways to fix it.
    name: 'context-budget-dialog-stripped',
    screen: 'context-budget-dialog',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('skills:list', 'context-budget-stripped')
      )
      await window.reload()
      await window.getByRole('button', { name: /8\.4K tokens$/ }).click()
      await window.getByText('2 skills listed by name only').waitFor()
    }
  },
  {
    // The readout's danger dot and its tooltip once /context shows stripped descriptions.
    name: 'sidebar-budget-stripped-tooltip',
    screen: 'sidebar',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('skills:list', 'context-budget-stripped')
      )
      await window.reload()
      await window.getByRole('button', { name: /8\.4K tokens$/ }).hover()
      await window.getByRole('tooltip', { name: 'Some descriptions stripped' }).waitFor()
    }
  },
  {
    // "View disabled skills" link in the dialog closes it and filters the table down to
    // exactly the disabled global/plugin skills behind the excludedCount sentence above it.
    name: 'context-budget-dialog-view-disabled',
    screen: 'context-budget-dialog',
    shouldSkip: skipWithoutDisabledSkills,
    async run(window) {
      await window.getByRole('button', { name: /EST\. tokens$/i }).click()
      await window.getByRole('button', { name: 'View disabled skills' }).click()
      await window.getByText('Disabled Skills').waitFor()
    }
  },
  {
    // The AppRail's Plugins destination: PluginSidebar (All / User / Projects) beside
    // the inventory table. Real ~/.claude data on this machine has plugins at all three
    // scopes, so this is never the empty state.
    name: 'plugins-inventory-open',
    screen: 'plugin-inventory',
    async run(window) {
      await openPluginsSection(window)
    }
  },
  {
    // Project group expanded: one child row per project root holding a project-scope install,
    // with its plugin count. Confirms the group both filters and expands on one click.
    name: 'plugins-sidebar-project-expanded',
    screen: 'plugin-inventory',
    async run(window) {
      await openPluginsSection(window)
      await projectsGroup(window).click()
      await window.getByText('Project Plugins').waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // A single project selected under Local. The Scope column is deliberately dropped once a
    // scope is chosen — the sidebar already states it, and the table needs the width.
    name: 'plugins-sidebar-repository-selected',
    screen: 'plugin-inventory',
    shouldSkip: (window) => skipWithoutScopedPlugin(window, 'Local'),
    async run(window) {
      await openPluginsSection(window)
      await projectsGroup(window).click()
      await window.waitForTimeout(MOTION_SETTLE_MS)
      await window.locator('nav button').filter({ hasText: 'Megatron' }).first().click()
      // Unanchored: the header renders the title followed by a " · N" count span.
      await window.getByText(/Projects \/ .+ Plugins/).waitFor()
    }
  },
  {
    // User scope: no expander, since a user install isn't anchored to a project. Also the
    // narrowest the table gets — five columns beside a 220px sidebar.
    name: 'plugins-sidebar-user-selected',
    screen: 'plugin-inventory',
    async run(window) {
      await openPluginsSection(window)
      await window.getByRole('button', { name: 'User', exact: true }).click()
      await window.getByText('User Plugins').waitFor()
    }
  },
  {
    name: 'plugin-detail-open',
    screen: 'plugin-detail',
    async run(window) {
      await openFirstPluginDetail(window)
    }
  },
  {
    // The uninstall confirmation Dialog, opened but not confirmed — proves the
    // destructive action is gated and names the plugin/scope before it runs.
    // Pinned to a user-scope plugin: project/local installs have Uninstall disabled.
    name: 'plugin-detail-uninstall-confirm',
    screen: 'plugin-detail',
    async run(window) {
      await openPluginDetailByName(window, 'ponytail')
      await window.getByRole('button', { name: 'Uninstall' }).first().click()
      await window.getByText(/^Uninstall .+\?$/).waitFor()
    }
  },
  {
    // A project-scope install: the Scope cell carries the owning project, the status
    // reads Unknown because verify runs in a throwaway profile with no folder grants,
    // and the three actions are disabled pending the CLI-cwd follow-up.
    name: 'plugin-detail-project-scope',
    screen: 'plugin-detail',
    shouldSkip: (window) => skipWithoutScopedPlugin(window, 'Project'),
    async run(window) {
      await openPluginsSection(window)
      await window.locator('tbody tr:has-text("Project")').first().click()
      await window.getByRole('button', { name: 'Back to plugins' }).waitFor()
    }
  },
  {
    // Command palette now lists a Plugins group alongside Skills — same modal, no
    // new UI surface.
    name: 'command-palette-plugin-search',
    screen: 'command-palette',
    async run(window) {
      await window.keyboard.press('Meta+k')
      await window.getByPlaceholder(/search skills, agents/i).fill('ponytail')
      await window
        .getByRole('option', { name: /^ponytail/ })
        .first()
        .waitFor()
    }
  },
  {
    // Regression guard: picking a skill from the command palette while the Plugins
    // section is active must switch back to Skills and render the detail.
    // openDetail() used to set the view without the section, so the palette closed
    // and nothing appeared. openSkillViaCommandPalette's wait for "Back to skills"
    // is the assertion — it times out if the section switch is missing.
    name: 'command-palette-skill-from-plugins-section',
    screen: ['command-palette', 'plugin-inventory'],
    async run(window) {
      await openPluginsSection(window)
      await openSkillViaCommandPalette(window, 'grill-me', /^grill-me/)
    }
  },
  {
    // The AppRail's third destination: the Usage retrospective. Default (30-day) window —
    // stat cells, the by-day strip, the punchcard, and the by-project bar list, all reduced
    // from this developer's real ~/.claude/history.jsonl.
    name: 'usage-activity-default',
    screen: 'usage',
    async run(window) {
      await openUsageSection(window)
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'usage-reports',
    screen: 'usage',
    run: (window, app) => openReports(window, app, 'reports-full')
  },
  {
    name: 'usage-reports-dark',
    screen: 'usage',
    async run(window, app) {
      await setDarkTheme(window)
      await openReports(window, app, 'reports-partial')
    }
  },
  {
    // The longest notes, days that weren't recorded, and cost that is only a floor.
    name: 'usage-reports-partial',
    screen: 'usage',
    run: (window, app) => openReports(window, app, 'reports-partial')
  },
  {
    name: 'usage-reports-breakdown',
    screen: 'usage',
    async run(window, app) {
      await openReports(window, app, 'reports-full')
      await window.getByRole('button', { name: 'Show all 112', exact: true }).click()
      await window.getByText('100 more', { exact: true }).scrollIntoViewIfNeeded()
    }
  },
  {
    name: 'usage-reports-table',
    screen: 'usage',
    async run(window, app) {
      await openReports(window, app, 'reports-partial')
      await window.getByRole('radio', { name: 'Table', exact: true }).click()
      await window.getByRole('table', { name: 'Usage by day', exact: true }).waitFor()
      await window.getByRole('radio', { name: 'Table', exact: true }).scrollIntoViewIfNeeded()
    }
  },
  {
    name: 'usage-reports-custom-dark',
    screen: 'usage',
    async run(window, app) {
      await setDarkTheme(window)
      await openReports(window, app, 'reports-full')
      await window.getByRole('radio', { name: 'Custom', exact: true }).click()
      await window.getByLabel('From', { exact: true }).fill('2026-11-02')
      await window.getByLabel('To', { exact: true }).fill('2026-11-20')
      await window.getByRole('table', { name: 'Usage by project', exact: true }).waitFor()
    }
  },
  {
    name: 'usage-reports-custom-problem',
    screen: 'usage',
    async run(window, app) {
      await openReports(window, app, 'reports-full')
      await window.getByRole('radio', { name: 'Custom', exact: true }).click()
      await window.getByLabel('From', { exact: true }).fill('2026-11-20')
      await window.getByLabel('To', { exact: true }).fill('2026-11-02')
      await window.getByText('The first date is after the last.', { exact: true }).waitFor()
    }
  },
  {
    name: 'usage-project-search-collapsed',
    screen: 'usage',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('usage:overview', 'usage-history-format')
      )
      await openUsagePanel(window, 'Tokens')
      await window.getByRole('searchbox', { name: 'Search projects', exact: true }).fill('repo-10')
      await window.getByText('repo-10', { exact: true }).scrollIntoViewIfNeeded()
    }
  },
  {
    // Folderless Claude app chats fold into one ranked row, collapsed by default.
    name: 'usage-claude-app-chats-collapsed',
    screen: 'usage',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('usage:overview', 'usage-history-chats')
      )
      await openUsagePanel(window, 'Tokens')
      await window.getByRole('button', { name: 'Claude app chats (12)', exact: true }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // Opened: the chats rank beneath it by title, with the date fallback for an untitled chat
    // and the group's own show-more.
    name: 'usage-claude-app-chats-expanded',
    screen: 'usage',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('usage:overview', 'usage-history-chats')
      )
      await openUsagePanel(window, 'Tokens')
      await window.getByRole('button', { name: 'Claude app chats (12)', exact: true }).click()
      await window.getByRole('button', { name: /more chats/ }).scrollIntoViewIfNeeded()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'usage-claude-app-chats-expanded-dark',
    screen: 'usage',
    async run(window, app) {
      await setDarkTheme(window)
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('usage:overview', 'usage-history-chats')
      )
      await openUsagePanel(window, 'Tokens')
      await window.getByRole('button', { name: 'Claude app chats (12)', exact: true }).click()
      await window.getByRole('button', { name: /more chats/ }).scrollIntoViewIfNeeded()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'usage-history-claude-app-chats-expanded',
    screen: 'usage',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('usage:calendar', 'usage-history-chats')
      )
      await openUsagePanel(window, 'History')
      const timeline = window.getByRole('region', { name: 'Project timeline' })
      await timeline.getByRole('button', { name: /more projects/ }).click()
      await timeline.getByRole('button', { name: /^Claude app chats \(\d+\)$/ }).click()
      await timeline.getByText('Fix the CI/CD flake', { exact: true }).scrollIntoViewIfNeeded()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'usage-history-project-search',
    screen: 'usage',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('usage:calendar', 'usage-history-sample')
      )
      await openUsagePanel(window, 'History')
      await window
        .getByRole('searchbox', { name: 'Search project timeline', exact: true })
        .fill('Internal')
      await window
        .getByRole('region', { name: 'Project timeline' })
        .getByRole('rowheader')
        .scrollIntoViewIfNeeded()
    }
  },
  {
    // The page-global 7d/30d toggle switched to "7 days" — every windowed figure retunes.
    name: 'usage-activity-7-day',
    screen: 'usage',
    async run(window) {
      await openUsageSection(window)
      await window
        .getByRole('radiogroup', { name: 'Activity window' })
        .getByRole('radio', { name: '7 days' })
        .click()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'usage-activity-24-hour',
    screen: 'usage',
    async run(window) {
      await openUsageSection(window)
      await window
        .getByRole('radiogroup', { name: 'Activity window' })
        .getByRole('radio', { name: '24 hours' })
        .click()
      await window.getByText('By hour', { exact: true }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  ...['light', 'dark'].flatMap((theme) => [
    {
      name: `usage-tokens-${theme}`,
      screen: 'usage',
      async run(window, app) {
        await app.evaluate(() =>
          globalThis.megatronVisualFixtures.set('usage:overview', 'usage-history-sample')
        )
        await window.getByRole('button', { name: 'Settings', exact: true }).click()
        await window
          .getByRole('radio', { name: theme === 'dark' ? 'Dark' : 'Light', exact: true })
          .click()
        await window.keyboard.press('Escape')
        await openUsagePanel(window, 'Tokens')
        await window.getByText('Total tokens processed · estimated', { exact: true }).waitFor()
      }
    },
    {
      name: `usage-contributions-${theme}`,
      screen: 'usage',
      async run(window, app) {
        await app.evaluate(() => {
          globalThis.megatronVisualFixtures.set('usage:calendar', 'usage-history-sample')
          globalThis.megatronVisualFixtures.set('usage:day', 'usage-history-sample')
        })
        await window.getByRole('button', { name: 'Settings', exact: true }).click()
        await window
          .getByRole('radio', { name: theme === 'dark' ? 'Dark' : 'Light', exact: true })
          .click()
        await window.keyboard.press('Escape')
        await openUsagePanel(window, 'History')
        await window.getByRole('group', { name: /Daily activity calendar/ }).waitFor()
      }
    },
    ...['hover', 'details'].map((state) => ({
      name: `usage-contributions-token-only-${state}-${theme}`,
      screen: 'usage',
      async run(window, app) {
        await app.evaluate(() => {
          globalThis.megatronVisualFixtures.set('usage:calendar', 'usage-history-token-only')
          globalThis.megatronVisualFixtures.set('usage:day', 'usage-history-token-only')
        })
        await window.getByRole('button', { name: 'Settings', exact: true }).click()
        await window
          .getByRole('radio', { name: theme === 'dark' ? 'Dark' : 'Light', exact: true })
          .click()
        await window.keyboard.press('Escape')
        await openUsagePanel(window, 'History')
        const day = window
          .getByRole('group', { name: /Daily activity calendar/ })
          .getByRole('button', { name: /Prompt history unavailable/ })
          .and(window.locator('[aria-haspopup="dialog"]'))
          .first()
        await day.focus()
        if (state === 'hover') {
          // At the minimum size, focusing scrolls the day into view, which closes the tooltip it
          // just opened. A single synthetic pointermove during that exit fade doesn't reopen it.
          await window
            .locator('[role="tooltip"][data-state="closed"]')
            .waitFor({ state: 'detached' })
          await day.hover()
          await window
            .getByRole('tooltip')
            .getByText(/Tokens: .*estimated/)
            .waitFor()
        } else {
          await window.keyboard.press('Enter')
          const dialog = window.getByRole('dialog')
          await dialog.getByText(/Prompt history is unavailable for this day/).waitFor()
          await dialog.getByText(/estimated tokens processed/).waitFor()
        }
      }
    })),
    {
      name: `usage-history-prompts-and-tokens-${theme}`,
      screen: 'usage',
      async run(window, app) {
        await app.evaluate(() =>
          globalThis.megatronVisualFixtures.set('usage:calendar', 'usage-history-sample')
        )
        await window.getByRole('button', { name: 'Settings', exact: true }).click()
        await window
          .getByRole('radio', { name: theme === 'dark' ? 'Dark' : 'Light', exact: true })
          .click()
        await window.keyboard.press('Escape')
        await openUsagePanel(window, 'History')
        const day = window
          .getByRole('group', { name: /Daily activity calendar/ })
          .locator('button[aria-haspopup="dialog"]')
          .first()
        await day.hover()
        await window.getByRole('tooltip').getByText('Prompts: 10', { exact: true }).waitFor()
        await window
          .getByRole('tooltip')
          .getByText('9,120,000 exact tokens', { exact: true })
          .waitFor()
      }
    },
    ...['tokens', 'token-exact'].map((state) => ({
      name: `usage-compact-${state}-${theme}`,
      screen: 'usage',
      async run(window, app) {
        await app.evaluate(() =>
          globalThis.megatronVisualFixtures.set('usage:overview', 'usage-history-format')
        )
        await window.getByRole('button', { name: 'Settings', exact: true }).click()
        await window
          .getByRole('radio', { name: theme === 'dark' ? 'Dark' : 'Light', exact: true })
          .click()
        await window.keyboard.press('Escape')
        await openUsagePanel(window, 'Tokens')
        const headline = window.locator('p.text-usage-stat span[tabindex="0"]')
        await headline.waitFor()
        if (state === 'token-exact') {
          await headline.focus()
          await window
            .getByRole('tooltip')
            .getByText('2,501,251,250 exact tokens', { exact: true })
            .waitFor()
        }
      }
    }))
  ]),
  {
    name: 'usage-tokens-24-hour',
    screen: 'usage',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('usage:overview', 'usage-history-sample')
      )
      await openUsagePanel(window, 'Tokens')
      await window
        .getByRole('radiogroup', { name: 'Token usage window' })
        .getByRole('radio', { name: '24 hours' })
        .click()
      await window.getByText('By hour', { exact: true }).waitFor()
    }
  },
  ...['light', 'dark'].flatMap((theme) =>
    [false, true].map((hourly) => ({
      name: `usage-token-details-${hourly ? 'hour' : 'day'}-${theme}`,
      screen: 'usage',
      async run(window, app) {
        await openTokenDetails(window, app, { hourly, theme })
      }
    }))
  ),
  {
    name: 'usage-token-details-exact-count',
    screen: 'usage',
    async run(window, app) {
      const { dialog } = await openTokenDetails(window, app)
      await dialog.locator('p.text-usage-stat span[tabindex="0"]').focus()
      await window.getByRole('tooltip').waitFor()
    }
  },
  {
    name: 'usage-token-details-project-search',
    screen: 'usage',
    async run(window, app) {
      const { dialog } = await openTokenDetails(window, app)
      await dialog.getByRole('searchbox', { name: 'Search projects' }).fill('repo-10')
      await dialog.getByText('1 of 10 projects match', { exact: true }).waitFor()
      await dialog.getByRole('searchbox', { name: 'Search projects' }).press('Tab')
    }
  },
  {
    name: 'usage-token-details-projects-expanded',
    screen: 'usage',
    async run(window, app) {
      const { dialog } = await openTokenDetails(window, app)
      await dialog.getByRole('button', { name: /^Show 2 more projects/ }).click()
      await dialog.getByText('repo-10', { exact: true }).waitFor()
    }
  },
  ...[false, true].map((hourly) => ({
    name: `usage-token-details-${hourly ? 'hour' : 'day'}-keyboard-return`,
    screen: 'usage',
    async run(window, app) {
      const { chart } = await openTokenDetails(window, app, { hourly })
      await window.keyboard.press('Escape')
      await window.getByRole('dialog').waitFor({ state: 'hidden' })
      await chart.locator('button[aria-haspopup="dialog"]').last().focus()
      const opener = await window.evaluateHandle(() => document.activeElement)
      for (const key of ['Enter', 'Space']) {
        await window.keyboard.press(key)
        await window.getByRole('dialog', { name: /Token details/ }).waitFor()
        await closeDialogAndRefocus(window, opener)
      }
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  })),
  {
    name: 'usage-token-details-unavailable-and-zero',
    screen: 'usage',
    async run(window, app) {
      const { chart } = await openTokenDetails(window, app, { hourly: true })
      await window.keyboard.press('Escape')
      await window.getByRole('dialog').waitFor({ state: 'hidden' })
      const unavailable = chart.locator('button[aria-disabled="true"]').first()
      await unavailable.click({ force: true })
      await unavailable.focus()
      await window.keyboard.press('Enter')
      if (await window.getByRole('dialog').count())
        throw new Error('Unavailable token bucket opened details')
      await chart.locator('button[aria-haspopup="dialog"]').first().click()
      await window
        .getByRole('dialog', { name: /Token details/ })
        .locator('p.text-usage-stat span[aria-label="0 tokens"]')
        .waitFor()
    }
  },
  {
    name: 'usage-token-details-refresh-snapshot',
    screen: 'usage',
    async run(window, app) {
      const { chart, dialog } = await openTokenDetails(window, app, { hourly: true })
      const snapshot = await dialog.innerText()
      const oldTotal = await dialog.locator('p.text-usage-stat span').getAttribute('aria-label')
      await app.evaluate(({ BrowserWindow }) => {
        globalThis.megatronVisualFixtures.set(
          'usage:overview',
          'usage-history-token-details-refreshed'
        )
        BrowserWindow.getAllWindows()[0].webContents.send('scan:complete', {
          id: 900002,
          summary: { outcome: 'complete', completedAt: new Date().toISOString(), sources: [] }
        })
      })
      const refreshedTotal = await window.evaluate(async () => {
        const { tokens } = await window.api.getUsageOverview()
        return `${tokens.last24h.tokens.total.toLocaleString()} tokens`
      })
      await window.waitForFunction(
        (label) =>
          document.querySelector('section p.text-usage-stat span')?.getAttribute('aria-label') ===
          label,
        refreshedTotal
      )
      if ((await dialog.innerText()) !== snapshot)
        throw new Error('Open token details changed during refresh')
      await window.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
      await window.waitForFunction(
        () => document.activeElement?.getAttribute('aria-label') === 'Token usage by hour'
      )
      await chart.locator('button[aria-haspopup="dialog"]').last().click()
      await dialog.waitFor()
      if ((await dialog.locator('p.text-usage-stat span').getAttribute('aria-label')) === oldTotal)
        throw new Error('Reopened token details did not use refreshed data')
    }
  },
  {
    name: 'usage-token-details-window-reset',
    screen: 'usage',
    async run(window, app) {
      await openTokenDetails(window, app)
      await window.keyboard.press('Escape')
      await window.getByRole('dialog').waitFor({ state: 'hidden' })
      const toggle = window.getByRole('radiogroup', { name: 'Token usage window' })
      await toggle.getByRole('radio', { name: '7 days', exact: true }).click()
      await toggle.getByRole('radio', { name: '30 days', exact: true }).click()
      await window.getByRole('group', { name: 'Token usage by day' }).waitFor()
      await window
        .getByRole('navigation', { name: 'Usage panels' })
        .getByRole('button', { name: 'Cost', exact: true })
        .click()
      await window
        .getByRole('navigation', { name: 'Usage panels' })
        .getByRole('button', { name: 'Tokens', exact: true })
        .click()
      if (await window.getByRole('dialog').count())
        throw new Error('Token details reopened after changing window or panel')
    }
  },
  ...['light', 'dark'].map((theme) => ({
    name: `usage-history-project-inspection-${theme}`,
    screen: 'usage',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('usage:calendar', 'usage-history-sample')
      )
      await window.getByRole('button', { name: 'Settings', exact: true }).click()
      await window
        .getByRole('radio', { name: theme === 'dark' ? 'Dark' : 'Light', exact: true })
        .click()
      await window.keyboard.press('Escape')
      await openUsagePanel(window, 'History')
      const cell = window
        .getByRole('region', { name: 'Project timeline' })
        .getByRole('img', { name: /of this month/ })
        .first()
      await cell.focus()
      await window.keyboard.press('ArrowRight')
      // The tooltip arrowed away from is still playing its exit animation, so wait on the open one.
      await window
        .locator('[role="tooltip"]:not([data-state="closed"])')
        .getByText(/of this month/)
        .waitFor()
    }
  })),
  {
    name: 'usage-history-projects-expanded',
    screen: 'usage',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('usage:calendar', 'usage-history-sample')
      )
      await openUsagePanel(window, 'History')
      await window.getByRole('button', { name: /more projects/ }).click()
      await window.getByRole('button', { name: 'Show fewer', exact: true }).waitFor()
    }
  },
  {
    name: 'usage-history-busiest-day-keyboard-return',
    screen: 'usage',
    async run(window, app) {
      await app.evaluate(() => {
        globalThis.megatronVisualFixtures.set('usage:calendar', 'usage-history-sample')
        globalThis.megatronVisualFixtures.set('usage:day', 'usage-history-sample')
      })
      await openUsagePanel(window, 'History')
      await window.getByRole('button', { name: /^Busiest day:/ }).focus()
      const opener = await window.evaluateHandle(() => document.activeElement)
      for (const key of ['Enter', 'Space']) {
        await window.keyboard.press(key)
        await window
          .getByRole('dialog')
          .getByText(/estimated tokens processed/)
          .waitFor()
        await closeDialogAndRefocus(window, opener)
      }
    }
  },
  ...['empty', 'unavailable'].map((mode) => ({
    name: `usage-history-${mode}`,
    screen: 'usage',
    async run(window, app) {
      await app.evaluate(
        (_electron, mode) =>
          globalThis.megatronVisualFixtures.set('usage:calendar', `usage-history-${mode}`),
        mode
      )
      await openUsagePanel(window, 'History')
      await window
        .getByText(
          mode === 'empty'
            ? 'No project prompts recorded in this year.'
            : 'Project activity is unavailable for this year.',
          { exact: true }
        )
        .waitFor()
    }
  })),
  {
    name: 'usage-tokens-unavailable',
    screen: 'usage',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('usage:overview', 'usage-history-empty')
      )
      await openUsagePanel(window, 'Tokens')
      await window.getByText(/No tracked token data in this period\. Token usage/).waitFor()
    }
  },
  {
    name: 'usage-contributions-prior-year',
    screen: 'usage',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('usage:calendar', 'usage-history-sample')
      )
      await openUsagePanel(window, 'History')
      const previous = new Date().getFullYear() - 1
      await window
        .getByRole('navigation', { name: 'Contribution year' })
        .getByRole('button', { name: String(previous) })
        .click()
      await window.getByRole('group', { name: `Daily activity calendar for ${previous}` }).waitFor()
    }
  },
  {
    name: 'usage-contributions-day-details',
    screen: 'usage',
    async run(window, app) {
      await app.evaluate(() => {
        globalThis.megatronVisualFixtures.set('usage:calendar', 'usage-history-sample')
        globalThis.megatronVisualFixtures.set('usage:day', 'usage-history-sample')
      })
      await openUsagePanel(window, 'History')
      const day = window
        .getByRole('group', { name: /Daily activity calendar/ })
        .locator('button[aria-haspopup="dialog"]')
        .first()
      await day.focus()
      await window.keyboard.press('Enter')
      await window
        .getByRole('dialog')
        .getByText(/estimated tokens processed/)
        .waitFor()
    }
  },
  {
    name: 'usage-contributions-keyboard-return',
    screen: 'usage',
    async run(window, app) {
      await app.evaluate(() => {
        globalThis.megatronVisualFixtures.set('usage:calendar', 'usage-history-sample')
        globalThis.megatronVisualFixtures.set('usage:day', 'usage-history-sample')
      })
      await openUsagePanel(window, 'History')
      const day = window
        .getByRole('group', { name: /Daily activity calendar/ })
        .locator('button[aria-haspopup="dialog"]')
        .first()
      await day.focus()
      await window.keyboard.press('ArrowRight')
      const opener = await window.evaluateHandle(() => document.activeElement)
      for (const key of ['Enter', 'Space']) {
        await window.keyboard.press(key)
        await window
          .getByRole('dialog')
          .getByText(/estimated tokens processed/)
          .waitFor()
        await closeDialogAndRefocus(window, opener)
      }
    }
  },
  {
    name: 'usage-history-year-persists',
    screen: 'usage',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('usage:calendar', 'usage-history-sample')
      )
      await openUsagePanel(window, 'History')
      const previous = new Date().getFullYear() - 1
      await window
        .getByRole('navigation', { name: 'Contribution year' })
        .getByRole('button', { name: String(previous) })
        .click()
      await openUsagePanel(window, 'Tokens')
      await window
        .getByRole('radiogroup', { name: 'Token usage window' })
        .getByRole('radio', { name: '7 days' })
        .click()
      await openUsagePanel(window, 'History')
      await window.getByRole('group', { name: `Daily activity calendar for ${previous}` }).waitFor()
    }
  },
  ...['pending', 'error'].map((mode) => ({
    name: `usage-history-calendar-${mode}`,
    screen: 'usage',
    async run(window, app) {
      await app.evaluate(
        (_electron, mode) => globalThis.megatronVisualFixtures.set('usage:calendar', mode),
        mode
      )
      await openUsagePanel(window, 'History')
      if (mode === 'error') await window.getByText(/Could not load contribution history/).waitFor()
      else
        await window
          .getByRole('region', { name: 'Contribution graph' })
          .locator('[data-slot="skeleton"]')
          .last()
          .waitFor()
    }
  })),
  {
    name: 'usage-compact-rankings-expanded',
    screen: 'usage',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('usage:overview', 'usage-history-format')
      )
      await openUsagePanel(window, 'Tokens')
      await window.getByRole('button', { name: /Show 2 more projects/ }).click()
      await window.getByText('repo-10', { exact: true }).waitFor()
      await window.getByRole('button', { name: 'Show fewer', exact: true }).scrollIntoViewIfNeeded()
    }
  },
  {
    name: 'usage-window-persists-across-rail-switch',
    screen: 'usage',
    async run(window) {
      await openUsageSection(window)
      const activityWindow = window.getByRole('radiogroup', { name: 'Activity window' })
      await activityWindow.getByRole('radio', { name: '24 hours' }).click()
      await openPluginsSection(window)
      await window.getByRole('button', { name: 'Usage', exact: true }).click()
      await activityWindow.getByRole('radio', { name: '24 hours', checked: true }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // The lower half of the Activity section — the punchcard's marginal bars and the
    // By-project RankedList, both below the fold at the default window height.
    name: 'usage-activity-by-project',
    screen: 'usage',
    async run(window) {
      await openUsageSection(window)
      await window.getByText('By project', { exact: true }).first().scrollIntoViewIfNeeded()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // The first nonzero day column in the default 30-day window — often the partial cutoff day.
    name: 'usage-activity-day-dialog',
    screen: 'usage',
    shouldSkip: skipWithoutActivityDay,
    async run(window) {
      await openUsageSection(window)
      await activityDayColumns(window).first().click()
      await window.getByRole('dialog', { name: /Activity details/ }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'usage-activity-day-dialog-dark',
    screen: 'usage',
    shouldSkip: skipWithoutActivityDay,
    async run(window) {
      await window.getByRole('button', { name: 'Settings', exact: true }).click()
      await window.getByRole('radio', { name: 'Dark', exact: true }).click()
      await window.keyboard.press('Escape')
      await window.getByRole('dialog').waitFor({ state: 'hidden' })
      await openUsageSection(window)
      await activityDayColumns(window).last().click()
      await window.getByRole('dialog', { name: /Activity details/ }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'usage-activity-hour-dialog',
    screen: 'usage',
    shouldSkip: skipWithoutActivityHour,
    async run(window) {
      await openHourlyActivity(window)
      await activityHourColumns(window).first().click()
      await window.getByRole('dialog', { name: /Activity details/ }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // Enter and Space both open the hour dialog; Escape returns focus to the column (ring visible).
    name: 'usage-activity-hour-keyboard-return',
    screen: 'usage',
    shouldSkip: skipWithoutActivityHour,
    async run(window) {
      await openHourlyActivity(window)
      await activityHourColumns(window).first().focus()
      const opener = await window.evaluateHandle(() => document.activeElement)
      for (const key of ['Enter', 'Space']) {
        await window.keyboard.press(key)
        await window.getByRole('dialog', { name: /Activity details/ }).waitFor()
        await closeDialogAndRefocus(window, opener)
        await window.waitForTimeout(MOTION_SETTLE_MS)
      }
    }
  },
  {
    name: 'usage-activity-day-keyboard-return',
    screen: 'usage',
    shouldSkip: skipWithoutActivityDay,
    async run(window) {
      await openUsageSection(window)
      await activityDayColumns(window).first().focus()
      await window.keyboard.press('Enter')
      await window.getByRole('dialog', { name: /Activity details/ }).waitFor()
      await window.keyboard.press('Escape')
      await window.getByRole('dialog').waitFor({ state: 'hidden' })
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // A zero-prompt day column is inspect-only: clicking it must not open a dialog.
    name: 'usage-activity-zero-day-inert',
    screen: 'usage',
    shouldSkip: async (window) => {
      await openUsageSection(window)
      return (await activityChart(window, 'By day')
        .locator('button[aria-disabled="true"]')
        .count()) > 0
        ? null
        : 'no zero-prompt day in the last 30 days'
    },
    async run(window) {
      await openUsageSection(window)
      // Playwright treats aria-disabled as not enabled; forcing the click is the point here.
      await activityChart(window, 'By day')
        .locator('button[aria-disabled="true"]')
        .first()
        .click({ force: true })
      await window.waitForTimeout(MOTION_SETTLE_MS)
      if ((await window.getByRole('dialog').count()) > 0) {
        throw new Error('A zero-prompt Activity day opened a dialog')
      }
    }
  },
  {
    // The Cost section with real data — the merged hero-$/spend-bar, the by-project RankedList,
    // and the by-day strip, all from this machine's own priced cost-state history.
    name: 'cost-section',
    screen: 'usage',
    shouldSkip: async (window) =>
      (await costDataPresent(window)) ? null : 'no priced cost-state history on this machine',
    async run(window) {
      await openUsagePanel(window, 'Cost')
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // Version tints are color-mix()ed toward --background, so the dark surface gets its own look.
    name: 'cost-section-dark',
    screen: 'usage',
    shouldSkip: async (window) =>
      (await costDataPresent(window)) ? null : 'no priced cost-state history on this machine',
    async run(window) {
      await window.getByRole('button', { name: 'Settings', exact: true }).click()
      await window.getByRole('radio', { name: 'Dark', exact: true }).click()
      await window.keyboard.press('Escape')
      await window.getByRole('dialog').waitFor({ state: 'hidden' })
      await openUsagePanel(window, 'Cost')
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // The Cost section's inline empty state — only reachable on a machine with no priced
    // cost-state line anywhere in ~/.claude.
    name: 'cost-section-no-data',
    screen: 'usage',
    shouldSkip: async (window) =>
      (await costDataPresent(window))
        ? 'cost data present — the empty state does not render'
        : null,
    async run(window) {
      await openUsagePanel(window, 'Cost')
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  // Cost Claude Code never fully recorded: the headline, bars, notes and Skills total say "at least".
  ...['light', 'dark'].map((theme) => ({
    name: `cost-partial-${theme}`,
    screen: 'usage',
    async run(window, app) {
      await window.evaluate((selected) => window.api.setTheme(selected), theme)
      await window.reload()
      await showPartialCost(app)
      await openUsagePanel(window, 'Cost')
      await window.getByText(/^At least/).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  })),
  {
    // Cost is missing, but an estimate may be too high, so nothing says "at least".
    name: 'cost-partial-estimate',
    screen: 'usage',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('usage:overview', 'usage-history-partial-estimate')
      )
      await openUsagePanel(window, 'Cost')
      await window.getByText(/These figures leave it out/).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'cost-partial-hours',
    screen: 'usage',
    async run(window, app) {
      await showPartialCost(app)
      await openHourlyCost(window)
      await window.getByText(/^At least/).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'cost-partial-dialog',
    screen: 'usage',
    async run(window, app) {
      await showPartialCost(app)
      await openUsagePanel(window, 'Cost')
      await window.locator('button[aria-haspopup="dialog"]').last().click()
      const dialog = window.getByRole('dialog', { name: /Cost details/ })
      await dialog.getByText(/so this is a minimum/).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'skills-partial-cost',
    screen: 'usage',
    async run(window, app) {
      await showPartialCost(app)
      await openUsagePanel(window, 'Skills')
      await window.getByText(/so these estimates are a minimum/).scrollIntoViewIfNeeded()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // Hovering a spend-bar segment: the model's card (`$ · % of spend`, older-version note).
    name: 'cost-bar-tooltip',
    screen: 'usage',
    shouldSkip: async (window) =>
      (await costDataPresent(window)) ? null : 'no priced cost-state history on this machine',
    async run(window) {
      await openUsagePanel(window, 'Cost')
      await window.waitForTimeout(MOTION_SETTLE_MS)
      await window
        .getByRole('img', { name: /of spend/ })
        .first()
        .hover()
      await window.getByRole('tooltip').waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'cost-7-day',
    screen: 'usage',
    async run(window) {
      await openUsagePanel(window, 'Cost')
      await window
        .getByRole('radiogroup', { name: 'Cost window' })
        .getByRole('radio', { name: '7 days' })
        .click()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'cost-24-hour',
    screen: 'usage',
    async run(window) {
      await openUsagePanel(window, 'Cost')
      await window
        .getByRole('radiogroup', { name: 'Cost window' })
        .getByRole('radio', { name: '24 hours' })
        .click()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'cost-day-dialog',
    screen: 'usage',
    shouldSkip: skipWithoutCostDay,
    async run(window) {
      await openUsagePanel(window, 'Cost')
      await window.locator('button[aria-haspopup="dialog"]').first().click()
      await window.getByRole('dialog', { name: /Cost details/ }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'cost-hour-dialog',
    screen: 'usage',
    shouldSkip: skipWithoutCostHour,
    async run(window) {
      await openHourlyCost(window)
      await window.locator('button[aria-haspopup="dialog"]').first().click()
      await window.getByRole('dialog', { name: /Cost details/ }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'cost-hour-dialog-dark',
    screen: 'usage',
    shouldSkip: skipWithoutCostHour,
    async run(window) {
      await window.getByRole('button', { name: 'Settings', exact: true }).click()
      await window.getByRole('radio', { name: 'Dark', exact: true }).click()
      await window.keyboard.press('Escape')
      await window.getByRole('dialog').waitFor({ state: 'hidden' })
      await openHourlyCost(window)
      await window.locator('button[aria-haspopup="dialog"]').first().click()
      await window.getByRole('dialog', { name: /Cost details/ }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'cost-hour-keyboard-return',
    screen: 'usage',
    shouldSkip: skipWithoutCostHour,
    async run(window) {
      await openHourlyCost(window)
      const hour = window.locator('button[aria-haspopup="dialog"]').first()
      await hour.focus()
      const opener = await window.evaluateHandle(() => document.activeElement)
      for (const key of ['Enter', 'Space']) {
        await window.keyboard.press(key)
        await window.getByRole('dialog', { name: /Cost details/ }).waitFor()
        await closeDialogAndRefocus(window, opener)
        await window.waitForTimeout(MOTION_SETTLE_MS)
      }
    }
  },
  {
    name: 'cost-day-keyboard-return',
    screen: 'usage',
    shouldSkip: skipWithoutCostDay,
    async run(window) {
      await openUsagePanel(window, 'Cost')
      const day = window.locator('button[aria-haspopup="dialog"]').first()
      await day.focus()
      await window.keyboard.press('Enter')
      await window.getByRole('dialog', { name: /Cost details/ }).waitFor()
      await window.keyboard.press('Escape')
      await window.getByRole('dialog').waitFor({ state: 'hidden' })
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'cost-window-persists-across-rail-switch',
    screen: 'usage',
    async run(window) {
      await openUsagePanel(window, 'Cost')
      const control = window.getByRole('radiogroup', { name: 'Cost window' })
      await control.getByRole('radio', { name: '7 days' }).click()
      await openPluginsSection(window)
      await window.getByRole('button', { name: 'Usage', exact: true }).click()
      await control.getByRole('radio', { name: '7 days', checked: true }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // PR4's default 30-day Models section, scrolled to the model-by-effort matrix: per-row effort
    // bars, row/footer totals, the Output tokens column, and the effort key line.
    name: 'usage-models-default',
    screen: 'usage',
    async run(window) {
      await openUsagePanel(window, 'Models')
      await window.getByText('Model × effort', { exact: true }).scrollIntoViewIfNeeded()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'usage-models-dark',
    screen: 'usage',
    async run(window) {
      await window.getByRole('button', { name: 'Settings', exact: true }).click()
      await window.getByRole('radio', { name: 'Dark', exact: true }).click()
      await window.keyboard.press('Escape')
      await window.getByRole('dialog').waitFor({ state: 'hidden' })
      await openUsagePanel(window, 'Models')
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // Hovering a family legend entry keeps that family full in BOTH the Turns and Output bars.
    name: 'usage-models-by-model-hover',
    screen: 'usage',
    shouldSkip: async (window) => {
      await openUsagePanel(window, 'Models')
      return (await window.getByText('Opus', { exact: true }).count()) === 0
        ? 'no multi-version Opus family in the last 30 days on this machine'
        : null
    },
    async run(window) {
      await openUsagePanel(window, 'Models')
      await window.getByText('Opus', { exact: true }).hover()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // The Turns stat label explains what a turn is, reachable from the keyboard.
    name: 'usage-models-turns-hint',
    screen: 'usage',
    async run(window) {
      await openUsagePanel(window, 'Models')
      // First match is the stat label; the second is the Turns bar's gutter label.
      await window.getByText('Turns', { exact: true }).first().focus()
      await window.getByRole('tooltip').waitFor()
    }
  },
  {
    // A clicked effort dims in every row and the footer; Total reads `count / total` under
    // `XHIGH / TOTAL`. Pointer parked off the table so row hover doesn't mask the selection.
    name: 'usage-models-effort-selected',
    screen: 'usage',
    async shouldSkip(window) {
      const overview = await window.evaluate(() => window.api.getUsageOverview())
      return overview.models.last30d.byEffort.some(
        (row) => row.effort === 'xhigh' && row.turnCount > 0
      )
        ? null
        : 'no Xhigh effort recorded in local 30-day data'
    },
    async run(window) {
      await openUsagePanel(window, 'Models')
      await window.getByRole('button', { name: /Xhigh/ }).first().click()
      await window.mouse.move(0, 0)
      await window.getByText('Model × effort', { exact: true }).scrollIntoViewIfNeeded()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // Hovering an effort segment: its card, and the rest of that one row dimmed.
    name: 'usage-models-effort-tooltip',
    screen: 'usage',
    async run(window) {
      await openUsagePanel(window, 'Models')
      await window.locator('table').getByRole('button').first().hover()
      await window.getByRole('tooltip').waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // Keyboard focus on a Turns segment: the model's card, and that model full in both bars.
    name: 'usage-models-bar-tooltip',
    screen: 'usage',
    async run(window) {
      await openUsagePanel(window, 'Models')
      await window.waitForTimeout(MOTION_SETTLE_MS)
      await window.getByRole('img', { name: TURNS_SEGMENT_LABEL }).first().focus()
      await window.getByRole('tooltip').waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // Keyboard path: Tab walks every Turns segment, then skips the unfocusable Output bar straight
    // to the first effort button; Enter selects, Escape clears. Captured in the cleared state.
    name: 'usage-models-keyboard',
    screen: 'usage',
    async run(window) {
      await openUsagePanel(window, 'Models')
      // A model with one turn reads "1 turn": matching only "turns" stops the walk a segment early.
      const turns = window.getByRole('img', { name: TURNS_SEGMENT_LABEL })
      // count() doesn't wait, so on its own it reads 0 before the panel loads.
      await turns.first().waitFor()
      const count = await turns.count()
      await turns.first().focus()
      for (let i = 1; i < count; i++) await window.keyboard.press('Tab')
      await turns.last().and(window.locator(':focus')).waitFor()
      await window.keyboard.press('Tab')
      await window
        .locator('table')
        .getByRole('button')
        .first()
        .and(window.locator(':focus'))
        .waitFor()
      await window.keyboard.press('Enter')
      const readout = window.locator('th', { hasText: '/ Total' })
      await readout.waitFor()
      await window.keyboard.press('Escape')
      await readout.waitFor({ state: 'detached' })
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'usage-models-24-hour',
    screen: 'usage',
    async run(window) {
      await openUsagePanel(window, 'Models')
      await window
        .getByRole('radiogroup', { name: 'Model activity window' })
        .getByRole('radio', { name: '24 hours' })
        .click()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // Hero (used / window · %), the bar scaled to 200K with its caption (used ramp → buffer
    // stripes → free track), the in-window ledger, and the separate "Deferred, not loaded" group.
    name: 'usage-resident-tax',
    screen: 'usage',
    async run(window, app) {
      await openResidentTax(window, app)
      await window.getByText('In context before your first message', { exact: true }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'usage-resident-tax-dark',
    screen: 'usage',
    async run(window, app) {
      await setDarkTheme(window)
      await openResidentTax(window, app)
      await window.getByText('In context before your first message', { exact: true }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // Unconfirmed: the one-time intro, no Refresh. `pending` backs the gate: were it broken, the
    // skeleton would show instead of Run /context and this wait would fail, with no CLI spawned.
    name: 'usage-resident-tax-intro',
    screen: 'usage',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set(
          'usage:getInitialResidentTaxConfirmed',
          'resident-tax-unconfirmed'
        )
      )
      await openResidentTax(window, app, 'pending')
      await window.getByRole('button', { name: 'Run /context', exact: true }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'usage-resident-tax-intro-dark',
    screen: 'usage',
    async run(window, app) {
      await setDarkTheme(window)
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set(
          'usage:getInitialResidentTaxConfirmed',
          'resident-tax-unconfirmed'
        )
      )
      await openResidentTax(window, app, 'pending')
      await window.getByRole('button', { name: 'Run /context', exact: true }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'usage-resident-tax-loading',
    screen: 'usage',
    async run(window, app) {
      await openResidentTax(window, app, 'pending')
      await window.getByText('Running /context in Claude Code…', { exact: true }).waitFor()
    }
  },
  {
    // A /context format Megatron can't parse: the message, the raw output, and Retry.
    name: 'usage-resident-tax-unreadable',
    screen: 'usage',
    async run(window, app) {
      await openResidentTax(window, app, 'context-baseline-unreadable')
      await window.getByText("Couldn't measure resident context", { exact: true }).waitFor()
    }
  },
  {
    // A category /context itemizes itself: its own table, sorted by tokens.
    name: 'usage-resident-tax-drill-skills',
    screen: 'usage',
    async run(window, app) {
      await openResidentTax(window, app)
      await window.getByRole('button', { name: /^Skills.*tokens/ }).click()
      await window.getByRole('dialog').getByText('synthetic-review', { exact: true }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // A category explained from the newest interactive transcript's first request.
    name: 'usage-resident-tax-drill-system-prompt',
    screen: 'usage',
    async run(window, app) {
      await openResidentTax(window, app)
      await window.getByRole('button', { name: /^System prompt.*tokens/ }).click()
      const dialog = window.getByRole('dialog')
      await dialog
        .getByRole('radio', { name: 'System blocks' })
        .or(dialog.getByText(/No interactive Claude Code/))
        .first()
        .waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // PR3's default 30-day Skills section: its own window control, stat cells, trend,
    // ranked skill/trigger lists, and the session-association ledger — including the
    // restored ambient cost row-fill, per-row source tags, and skill-name links.
    name: 'usage-skills-default',
    screen: 'usage',
    async run(window) {
      await openUsagePanel(window, 'Skills')
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // Restored click-through: an installed skill's row links to its detail page (skillId
    // resolved by shadowing precedence); historical names open a filtered log. Landing on
    // SkillDetail also proves the section auto-switches to Skills and the filter is cleared.
    name: 'usage-skills-association-clickthrough',
    screen: 'usage',
    shouldSkip: async (window) => {
      await openUsagePanel(window, 'Skills')
      const links = window.getByRole('table').getByRole('button', { name: /Open .* detail/ })
      return (await links.count()) === 0
        ? 'no installed skills in the association table on this machine'
        : null
    },
    async run(window) {
      await openUsagePanel(window, 'Skills')
      const link = window
        .getByRole('table')
        .getByRole('button', { name: /Open .* detail/ })
        .first()
      await link.scrollIntoViewIfNeeded()
      await link.click()
      const backButton = window.getByRole('button', { name: 'Back to skills' })
      await backButton.waitFor()
      await backButton.click()
      await window.locator('header').getByText('Skills', { exact: true }).waitFor()
      const currentPanel = await window
        .getByRole('navigation', { name: 'Usage panels' })
        .getByRole('button', { name: 'Skills', exact: true })
        .getAttribute('aria-current')
      if (currentPanel !== 'page') throw new Error('Usage Skills panel was not restored')
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // TextLink's underline sweep must span only the skill name, not the whole (wide) table
    // cell — the link shrink-wraps its text. At-rest capture shows nothing, so hover it.
    name: 'usage-skills-association-link-hover',
    screen: 'usage',
    shouldSkip: async (window) => {
      await openUsagePanel(window, 'Skills')
      const links = window.getByRole('table').getByRole('button', { name: /Open .* detail/ })
      return (await links.count()) === 0
        ? 'no installed skills in the association table on this machine'
        : null
    },
    async run(window) {
      await openUsagePanel(window, 'Skills')
      const link = window
        .getByRole('table')
        .getByRole('button', { name: /Open .* detail/ })
        .first()
      await link.scrollIntoViewIfNeeded()
      await link.hover()
    }
  },
  {
    name: 'usage-skills-trend-dialog',
    screen: 'usage',
    shouldSkip: async (window) => {
      await openUsagePanel(window, 'Skills')
      const chart = window.getByText('Invocations over time', { exact: true }).locator('..')
      return (await chart.getByRole('button', { name: /: [1-9]/ }).count()) === 0
        ? 'no nonempty skill trend bucket on this machine'
        : null
    },
    async run(window) {
      await openUsagePanel(window, 'Skills')
      const chart = window.getByText('Invocations over time', { exact: true }).locator('..')
      await chart
        .getByRole('button', { name: /: [1-9]/ })
        .first()
        .click()
      await window.getByRole('dialog').getByText('Skill invocations', { exact: false }).waitFor()
    }
  },
  {
    name: 'usage-skills-top-skill-detail',
    screen: 'usage',
    shouldSkip: async (window) => {
      await openUsagePanel(window, 'Skills')
      const list = window.getByText('Top skills', { exact: true }).locator('..')
      return (await list.getByRole('button', { name: /Open .* detail/ }).count()) === 0
        ? 'no installed top skill in the current window'
        : null
    },
    async run(window) {
      await openUsagePanel(window, 'Skills')
      const list = window.getByText('Top skills', { exact: true }).locator('..')
      await list
        .getByRole('button', { name: /Open .* detail/ })
        .first()
        .click()
      await window.getByRole('button', { name: 'Back to skills' }).waitFor()
    }
  },
  {
    name: 'usage-skills-dialog-detail-back',
    screen: 'usage',
    shouldSkip: async (window) => {
      await openUsagePanel(window, 'Skills')
      const chart = window.getByText('Invocations over time', { exact: true }).locator('..')
      const bar = chart.getByRole('button', { name: /: [1-9]/ }).first()
      if ((await bar.count()) === 0) return 'no nonempty skill trend bucket on this machine'
      await bar.click()
      const dialog = window.getByRole('dialog')
      const links = dialog.getByRole('button', { name: /Open .* detail/ })
      const hasLink = (await links.count()) > 0
      await window.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })
      return hasLink ? null : 'no installed skill in the selected bucket'
    },
    async run(window) {
      await openUsagePanel(window, 'Skills')
      const chart = window.getByText('Invocations over time', { exact: true }).locator('..')
      await chart
        .getByRole('button', { name: /: [1-9]/ })
        .first()
        .click()
      await window
        .getByRole('dialog')
        .getByRole('button', { name: /Open .* detail/ })
        .first()
        .click()
      await window.getByRole('button', { name: 'Back to skills' }).click()
      await window.getByRole('dialog').getByText('Skill invocations', { exact: false }).waitFor()
    }
  },
  {
    // Skills owns a separate 24h/7d/30d control; changing it must leave Activity's
    // page-global control alone while retuning the Skills stats and hourly trend.
    name: 'usage-skills-24-hour',
    screen: 'usage',
    async run(window) {
      await openUsagePanel(window, 'Skills')
      await window
        .getByRole('radiogroup', { name: 'Skill activity window' })
        .getByRole('radio', { name: '24 hours' })
        .click()
      await window.getByText('Invocations over time', { exact: true }).scrollIntoViewIfNeeded()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // The Tier-3 table must keep the association-not-attribution disclosure, the skill-less
    // sessions caption, the ambient cost row-fill, and all numeric columns readable at both
    // window sizes and in dark mode.
    name: 'usage-skills-association-dark',
    screen: 'usage',
    async run(window) {
      const isDark = () =>
        window.evaluate(() => document.documentElement.classList.contains('dark'))
      if (!(await isDark())) {
        await window.getByRole('button', { name: 'Settings' }).click()
        await window.getByRole('radio', { name: 'Dark' }).click()
        await window.keyboard.press('Escape')
        await window.getByRole('dialog').waitFor({ state: 'detached' })
      }
      await window.waitForFunction(() => document.documentElement.classList.contains('dark'))
      await openUsagePanel(window, 'Skills')
      await window
        .getByText('Estimated API-equivalent cost is attributed', { exact: false })
        .scrollIntoViewIfNeeded()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  // Usage → MCP servers (#46). This machine's real MCP calls, so the data scenarios skip without.
  {
    name: 'usage-mcp-default',
    screen: 'usage',
    shouldSkip: skipWithoutMcpCalls,
    async run(window) {
      await openUsageMcpPanel(window)
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // The lower half: the errors-and-weight table and By project, in dark mode.
    name: 'usage-mcp-table-dark',
    screen: 'usage',
    shouldSkip: skipWithoutMcpCalls,
    async run(window) {
      await window.evaluate(() => window.api.setTheme('dark'))
      await window.reload()
      await window.waitForFunction(() => document.documentElement.classList.contains('dark'))
      await openUsageMcpPanel(window)
      await window.getByText('Errors and result weight', { exact: true }).scrollIntoViewIfNeeded()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // The panel's own window control; the 24-hour trend buckets by hour.
    name: 'usage-mcp-24-hour',
    screen: 'usage',
    shouldSkip: skipWithoutMcpCalls,
    async run(window) {
      await openUsageMcpPanel(window)
      await window
        .getByRole('radiogroup', { name: 'MCP activity window' })
        .getByRole('radio', { name: '24 hours' })
        .click()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // A Top servers row opens the MCP detail, and Back lands on this panel again.
    name: 'usage-mcp-detail-back',
    screen: ['usage', 'mcp-detail'],
    shouldSkip: skipWithoutMcpCalls,
    async run(window) {
      await openUsageMcpPanel(window)
      const list = window.getByText('Top servers', { exact: true }).locator('..')
      await list
        .getByRole('button', { name: /^Open .* detail$/ })
        .first()
        .click()
      const back = window.getByRole('button', { name: 'Back to MCP servers' })
      await back.waitFor()
      await back.click()
      await window.getByText('Top servers', { exact: true }).waitFor()
      const current = await window
        .getByRole('navigation', { name: 'Usage panels' })
        .getByRole('button', { name: 'MCP servers', exact: true })
        .getAttribute('aria-current')
      if (current !== 'page') throw new Error('Usage MCP servers panel was not restored')
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'usage-mcp-captions',
    screen: 'usage',
    shouldSkip: skipWithoutMcpCalls,
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('usage:mcp', 'mcp-usage-captions')
      )
      await openUsageMcpPanel(window)
      await window.getByText(/^Calls since /).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'usage-mcp-empty',
    screen: 'usage',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('usage:mcp', 'mcp-usage-empty')
      )
      await openUsagePanel(window, 'MCP servers')
      await window.getByText('No MCP tool calls in the last 30 days', { exact: true }).waitFor()
    }
  },
  {
    name: 'usage-mcp-load-error',
    screen: 'usage',
    async run(window, app) {
      await app.evaluate(() => globalThis.megatronVisualFixtures.set('usage:mcp', 'error'))
      await openUsagePanel(window, 'MCP servers')
      await window.getByText('Could not load usage data.', { exact: true }).waitFor()
    }
  },
  {
    // The overview step on a machine with no Claude Code data: the active folder, the other
    // folders to choose from, and Rescan, all inside the 860×500 minimum window.
    name: 'onboarding-no-data',
    screen: 'onboarding',
    async run(window, app) {
      await app.evaluate((_, channels) => {
        for (const channel of channels) globalThis.megatronVisualFixtures.set(channel, 'no-data')
        globalThis.megatronVisualFixtures.set('claudeFolder:get', 'claude-folder-options')
      }, NO_DATA_CHANNELS)
      await window.reload()
      await openOnboarding(window)
      await window.getByRole('button', { name: 'Next', exact: true }).click()
      await window.getByText('No Claude Code data found', { exact: true }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  ...['claude-folder-many', 'claude-folder-many-paused', 'claude-folder-many-fallback'].flatMap(
    (mode) =>
      ['light', 'dark'].map((theme) => ({
        name: `onboarding-no-data-${mode}-${theme}`,
        screen: 'onboarding',
        async run(window, app) {
          await app.evaluate(
            (_, { fixture, channels }) => {
              for (const channel of channels)
                globalThis.megatronVisualFixtures.set(channel, 'no-data')
              globalThis.megatronVisualFixtures.set('claudeFolder:get', fixture)
            },
            { fixture: mode, channels: NO_DATA_CHANNELS }
          )
          await window.evaluate((value) => window.api.setTheme(value), theme)
          await window.reload()
          await openOnboarding(window)
          await window.getByRole('button', { name: 'Next', exact: true }).click()
          await window.getByText('No Claude Code data found', { exact: true }).waitFor()
          await window.waitForTimeout(MOTION_SETTLE_MS)
        }
      }))
  ),
  ...['brief', 'overview', 'folders'].map((step, index) => ({
    // Each step fits the minimum window; tall bodies scroll above the persistent footer.
    // Folder rows and counts are this machine's real Claude Code data.
    name: `onboarding-${step}`,
    screen: 'onboarding',
    async run(window) {
      await openOnboarding(window)
      for (let next = 0; next < index; next += 1)
        await window.getByRole('button', { name: 'Next', exact: true }).click()
      await window
        .getByRole('button', { name: `Step ${index + 1} of 3`, exact: true })
        .and(window.locator('[aria-current="step"]'))
        .waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  })),
  {
    // The two-by-two overview (#68) in dark: four counted cards, MCP servers among them.
    name: 'onboarding-overview-dark',
    screen: 'onboarding',
    async run(window) {
      await window.evaluate(() => window.api.setTheme('dark'))
      await window.reload()
      await window.waitForFunction(() => document.documentElement.classList.contains('dark'))
      await openOnboarding(window)
      await window.getByRole('button', { name: 'Next', exact: true }).click()
      await window.getByText('MCP servers', { exact: true }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  // MCP section (#44). Rows are this machine's real servers, so these skip when it has none.
  {
    name: 'mcp-inventory',
    screen: ['mcp-inventory', 'sidebar'],
    shouldSkip: skipWithoutMcpServers,
    async run(window) {
      await openMcpSection(window)
    }
  },
  ...['light', 'dark'].flatMap((theme) => [
    {
      name: `projects-list-${theme}`,
      screen: 'projects',
      async run(window, app) {
        await openProjects(window, app, 'projects-sample', theme)
        await window.getByText('experiments', { exact: true }).waitFor()
      }
    },
    {
      name: `projects-detail-${theme}`,
      screen: 'projects',
      async run(window, app) {
        await openProject(window, app, 'team-app', theme)
        await window.getByText('Off in this project', { exact: true }).first().waitFor()
      }
    },
    {
      name: `projects-usage-empty-${theme}`,
      screen: ['projects', 'usage'],
      async run(window, app) {
        // This fixture supplies project totals only. The populated time series uses
        // real buckets from the invented transcripts in e2e/projects.test.mjs.
        await openProject(window, app, 'fresh-clone', theme)
        await window.getByRole('button', { name: 'See usage for this project' }).click()
        await window.getByRole('table', { name: 'Usage for fresh-clone' }).waitFor()
      }
    },
    {
      name: `projects-detail-end-${theme}`,
      screen: 'projects',
      async run(window, app) {
        await openProject(window, app, 'team-app', theme)
        await window.getByRole('button', { name: /^Hooks for/ }).scrollIntoViewIfNeeded()
        await window.waitForTimeout(MOTION_SETTLE_MS)
      }
    }
  ]),
  ...[
    ['needs-access', 'clients/website'],
    ['missing', 'experiments'],
    ['linked', 'team-app-old'],
    ['folder', 'notes']
  ].map(([name, project]) => ({
    name: `projects-detail-${name}`,
    screen: 'projects',
    run: (window, app) => openProject(window, app, project, 'light')
  })),
  {
    name: 'projects-detail-hidden',
    screen: 'projects',
    async run(window, app) {
      await openProjects(window, app, 'projects-sample', 'light')
      await window
        .getByLabel('Project filters')
        .getByRole('button', { name: /^Hidden/ })
        .click()
      await window.locator('tbody tr[aria-label^="prototype,"]').click()
      await window.getByText('Prompts', { exact: true }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'projects-none',
    screen: 'projects',
    async run(window, app) {
      await openProjects(window, app, 'projects-none', 'light')
      await window.getByText('No projects yet', { exact: true }).waitFor()
    }
  },
  {
    name: 'command-palette-projects',
    screen: ['command-palette', 'projects'],
    async run(window, app) {
      await openProjects(window, app, 'projects-sample', 'light')
      await window.keyboard.press('ControlOrMeta+k')
      await window.getByRole('dialog').getByRole('combobox').fill('website project')
      await window.getByRole('option', { name: /clients\/website/ }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  ...['light', 'dark'].flatMap((theme) => [
    {
      name: `agents-list-${theme}`,
      screen: 'agents',
      async run(window, app) {
        await openAgents(window, app, 'agents-sample', theme)
        await window.getByText('old-reviewer', { exact: true }).waitFor()
      }
    },
    {
      name: `agents-detail-${theme}`,
      screen: 'agents',
      async run(window, app) {
        await openAgents(window, app, 'agents-sample', theme)
        await window.locator('tbody tr').filter({ hasText: 'reviewer' }).first().click()
        await window.getByText('Leave out anything you are not sure about.').waitFor()
        await window.getByText('Lists a skill Megatron didn’t find', { exact: true }).waitFor()
        await window.waitForTimeout(MOTION_SETTLE_MS)
      }
    }
  ]),
  {
    name: 'agents-detail-instructions',
    screen: 'agents',
    async run(window, app) {
      await openAgents(window, app, 'agents-sample', 'light')
      await window.locator('tbody tr').filter({ hasText: 'reviewer' }).first().click()
      await window.getByText('Leave out anything you are not sure about.').scrollIntoViewIfNeeded()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // Never ran, and Claude Code skips it.
    name: 'agents-detail-skipped',
    screen: 'agents',
    async run(window, app) {
      await openAgents(window, app, 'agents-sample', 'light')
      await window.locator('tbody tr').filter({ hasText: 'release-checker' }).click()
      await window.getByText('Claude Code skips this agent', { exact: true }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    // No agent of the user's own, but built-in ones ran.
    name: 'agents-none',
    screen: 'agents',
    async run(window, app) {
      await openAgents(window, app, 'agents-none', 'light')
      await window.getByText('No agents yet', { exact: true }).waitFor()
    }
  },
  {
    name: 'command-palette-agents',
    screen: ['command-palette', 'agents'],
    async run(window, app) {
      await openAgents(window, app, 'agents-sample', 'light')
      await window.keyboard.press('ControlOrMeta+k')
      await window.getByRole('dialog').getByRole('combobox').fill('agent writer')
      await window.getByRole('option', { name: /test-writer/ }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'mcp-inventory-loading',
    screen: 'mcp-inventory',
    async run(window, app) {
      await app.evaluate(() => globalThis.megatronVisualFixtures.set('mcp:list', 'pending'))
      await window.reload()
      await window.getByRole('button', { name: 'MCP servers', exact: true }).click()
      await window.getByRole('heading', { name: 'All MCP servers' }).waitFor()
    }
  },
  {
    name: 'mcp-load-error',
    screen: 'mcp-inventory',
    async run(window, app) {
      await app.evaluate(() => globalThis.megatronVisualFixtures.set('mcp:list', 'error'))
      await window.reload()
      await window.getByRole('button', { name: 'MCP servers', exact: true }).click()
      await window.getByText('Could not load MCP servers.', { exact: true }).waitFor()
    }
  },
  {
    name: 'mcp-connectors-filter',
    screen: ['mcp-inventory', 'sidebar'],
    shouldSkip: skipWithoutMcpServers,
    async run(window) {
      await openMcpSection(window)
      await window.getByRole('button', { name: /^claude\.ai\s*\d+$/ }).click()
      await window.getByRole('heading', { name: /^claude\.ai connectors/ }).waitFor()
    }
  },
  {
    name: 'mcp-detail',
    screen: 'mcp-detail',
    shouldSkip: skipWithoutMcpServers,
    async run(window) {
      await openMcpSection(window)
      await window.locator('tbody tr').first().click()
      await window.getByRole('button', { name: 'Back to MCP servers' }).waitFor()
      await window.getByText('Last used', { exact: true }).first().waitFor()
    }
  },
  {
    name: 'mcp-detail-plugin',
    screen: 'mcp-detail',
    async shouldSkip(window) {
      const servers = await window.evaluate(() => window.api.listMcpServers())
      return servers.servers.some((server) => server.kind === 'plugin')
        ? null
        : 'no plugin ships an MCP server here'
    },
    async run(window) {
      await openMcpSection(window)
      await window.getByRole('button', { name: /^Plugins\s*\d+$/ }).click()
      await window.locator('tbody tr').first().click()
      await window.getByRole('heading', { name: /^Declarations/ }).waitFor()
    }
  },
  // The harness profile never confirms, so this click opens the confirmation and runs nothing.
  // Sent as main would: no sweep holds a real quit (#152).
  ...[
    { name: 'quit-waiting', phase: 'waiting', title: 'Finishing plugin update…' },
    { name: 'quit-asking', phase: 'asking', title: 'A change is still running' },
    { name: 'quit-asking-dark', phase: 'asking', title: 'A change is still running', dark: true },
    { name: 'quit-kept', phase: 'kept', title: 'Finishing plugin update…' }
  ].map(({ name, phase, title, dark = false }) => ({
    name,
    screen: 'quit-dialog',
    async run(window, app) {
      if (dark) await window.evaluate(() => document.documentElement.classList.add('dark'))
      await app.evaluate(
        ({ BrowserWindow }, state) =>
          BrowserWindow.getAllWindows()[0].webContents.send('app:quitState', state),
        { phase, action: 'plugin update' }
      )
      await window.getByRole('dialog', { name: title }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  })),
  {
    name: 'mcp-check-confirm',
    screen: 'mcp-inventory',
    async run(window) {
      await openMcpSection(window)
      await window.getByRole('button', { name: 'Check connections', exact: true }).click()
      await window.getByRole('dialog', { name: 'Check MCP connections?' }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'mcp-add-dialog',
    screen: 'mcp-inventory',
    async run(window) {
      await openMcpSection(window)
      await window.getByRole('button', { name: 'Add server', exact: true }).click()
      await window.getByRole('dialog', { name: 'Add MCP server' }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'mcp-add-pasted-header',
    screen: 'mcp-inventory',
    async run(window) {
      await openMcpSection(window)
      await window.getByRole('button', { name: 'Add server', exact: true }).click()
      const dialog = window.getByRole('dialog', { name: 'Add MCP server' })
      await pasteMcpServer(dialog, {
        mcpServers: {
          'fixture-api': {
            type: 'http',
            url: 'https://example.test/mcp',
            headers: { Authorization: 'Bearer ${MCP_TOKEN}' }
          }
        }
      })
      await dialog.getByRole('textbox', { name: 'Variable reference' }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'mcp-add-project-confirm',
    screen: 'mcp-inventory',
    async run(window, app) {
      await enableProjectHierarchy(window, app)
      await openMcpSection(window)
      await window.getByRole('button', { name: 'Add server', exact: true }).click()
      const dialog = window.getByRole('dialog', { name: 'Add MCP server' })
      await pasteMcpServer(dialog, {
        'fixture-api': { type: 'http', url: 'https://example.test/mcp' }
      })
      await dialog.getByRole('combobox', { name: 'Scope' }).selectOption('project')
      await dialog
        .getByRole('combobox', { name: 'Granted project folder' })
        .selectOption({ index: 1 })
      await dialog.getByRole('button', { name: 'Add server', exact: true }).click()
      await window.getByRole('dialog', { name: 'Confirm server addition' }).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'mcp-inventory-checked',
    screen: 'mcp-inventory',
    shouldSkip: skipWithoutMcpServers,
    async run(window, app) {
      await app.evaluate(() => globalThis.megatronVisualFixtures.set('mcp:list', 'mcp-checked'))
      await window.reload()
      await openMcpSection(window)
      // A pill, not the "Checked …" caption, which narrow windows hide.
      await window.getByText('Connected', { exact: true }).first().waitFor()
    }
  },
  // MCP actions (#49), on the fixture server: no sweep ever runs the real `claude mcp`.
  {
    name: 'mcp-detail-actions',
    screen: 'mcp-detail',
    async run(window, app) {
      await openFixtureMcpServer(window, app)
      await window
        .getByRole('button', { name: 'Grant this folder to change it', exact: true })
        .waitFor()
    }
  },
  {
    // other-app is ungranted, so the page opens with a grant notice; its pick is already covered.
    name: 'mcp-detail-grant-notice',
    screen: 'mcp-detail',
    async run(window, app) {
      await app.evaluate(() =>
        globalThis.megatronVisualFixtures.set('folders:pickAndAdd', 'project-tree-ungranted')
      )
      await openFixtureMcpServer(window, app)
      await window.getByRole('button', { name: 'Add folder…', exact: true }).click()
      await window.getByText(SKIPPED_PICK, { exact: true }).waitFor()
    }
  },
  {
    // other-app is ungranted, so its row in Connection offers Hide beside the grant link.
    name: 'mcp-detail-hide-row',
    screen: 'mcp-detail',
    async run(window, app) {
      await openFixtureMcpServer(window, app)
      await window
        .getByRole('button', { name: 'Grant this folder to check it', exact: true })
        .waitFor()
      await window.getByRole('button', { name: 'Hide', exact: true }).last().waitFor()
    }
  },
  {
    name: 'mcp-remove-confirm-project',
    screen: 'mcp-detail',
    async run(window, app) {
      await openFixtureMcpServer(window, app)
      await requestMcpAction(window, 'Remove', 1)
      await window.getByText(/a file your team may share/).waitFor()
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'mcp-logout-confirm',
    screen: 'mcp-detail',
    async run(window, app) {
      await openFixtureMcpServer(window, app)
      await requestMcpAction(window, 'Log out')
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'mcp-reset-confirm',
    screen: 'mcp-detail',
    async run(window, app) {
      await openFixtureMcpServer(window, app)
      await requestMcpAction(window, "Reset this project's choices")
      await window.waitForTimeout(MOTION_SETTLE_MS)
    }
  },
  {
    name: 'mcp-action-pending',
    screen: 'mcp-detail',
    async run(window, app) {
      await openFixtureMcpServer(window, app, 'pending')
      await requestMcpAction(window, 'Remove')
      await window.getByRole('dialog').getByRole('button', { name: 'Remove' }).click()
      await window.getByText('Removing…', { exact: true }).waitFor()
    }
  },
  {
    name: 'mcp-action-failed',
    screen: 'mcp-detail',
    async run(window, app) {
      await openFixtureMcpServer(window, app, 'mcp-action-failed')
      await requestMcpAction(window, 'Remove')
      await window.getByRole('dialog').getByRole('button', { name: 'Remove' }).click()
      await window
        .getByRole('alert')
        .getByText(/No MCP server named/)
        .waitFor()
    }
  },
  {
    name: 'mcp-action-unconfirmed',
    screen: 'mcp-detail',
    async run(window, app) {
      await openFixtureMcpServer(window, app, 'mcp-action-unconfirmed')
      await requestMcpAction(window, 'Log out')
      await window.getByRole('dialog').getByRole('button', { name: 'Log out' }).click()
      await window
        .getByRole('alert')
        .getByText(/couldn't confirm it/)
        .waitFor()
    }
  },
  {
    name: 'mcp-action-success-toast',
    screen: 'mcp-detail',
    async run(window, app) {
      await openFixtureMcpServer(window, app, 'mcp-action-ok')
      await requestMcpAction(window, "Reset this project's choices")
      await window.getByRole('dialog').getByRole('button', { name: 'Reset' }).click()
      await window.getByText(/Reset the \.mcp\.json choices:/).waitFor()
    }
  },
  {
    name: 'mcp-detail-connector',
    screen: 'mcp-detail',
    async shouldSkip(window) {
      const servers = await window.evaluate(() => window.api.listMcpServers())
      return servers.servers.some((server) => server.kind === 'connector')
        ? null
        : 'no claude.ai connector here'
    },
    async run(window) {
      await openMcpSection(window)
      await window.getByRole('button', { name: /^claude\.ai\s*\d+$/ }).click()
      await window.locator('tbody tr').first().click()
      await window.getByText(/^Disconnect it in claude\.ai/).waitFor()
    }
  },
  {
    // #50: after Log in, the card waits for the terminal sign-in with Check sign-in. The fixture
    // layer answers mcp:login itself, so no terminal or browser ever opens during a run.
    name: 'mcp-detail-connector-sign-in-waiting',
    screen: 'mcp-detail',
    async shouldSkip(window) {
      const servers = await window.evaluate(() => window.api.listMcpServers())
      return servers.servers.some((server) => server.kind === 'connector')
        ? null
        : 'no claude.ai connector here'
    },
    async run(window) {
      await openMcpSection(window)
      await window.getByRole('button', { name: /^claude\.ai\s*\d+$/ }).click()
      await window.locator('tbody tr').first().click()
      await window.getByRole('button', { name: 'Log in', exact: true }).click()
      await window.getByRole('button', { name: 'Check sign-in', exact: true }).waitFor()
    }
  }
]

// The fixture server's detail (mcp-actions-fixture.mjs): Declarations in user scope, a granted
// project, and an ungranted one. actionMode sets every MCP action's canned result.
async function openFixtureMcpServer(window, app, actionMode = null) {
  await app.evaluate((_, mode) => {
    const fixtures = globalThis.megatronVisualFixtures
    for (const channel of ['mcp:list', 'mcp:detail', 'projects:list'])
      fixtures.set(channel, 'mcp-actions')
    if (mode)
      for (const channel of ['mcp:remove', 'mcp:logout', 'mcp:resetProjectChoices'])
        fixtures.set(channel, mode)
  }, actionMode)
  await window.reload()
  await openMcpSection(window)
  await window.locator('tbody tr:has-text("fixture-api")').click()
  await window.getByRole('heading', { name: /^Declarations/ }).waitFor()
}

// Cards run user, project, local, so the nth button of a kind is that card's.
async function requestMcpAction(window, label, index = 0) {
  await window.getByRole('button', { name: label, exact: true }).nth(index).click()
  await window.getByRole('dialog').waitFor()
}

async function pasteMcpServer(dialog, config) {
  await dialog.getByRole('button', { name: 'Paste JSON', exact: true }).click()
  await dialog.getByRole('textbox', { name: 'Server JSON' }).fill(JSON.stringify(config))
  await dialog.getByRole('button', { name: 'Fill form', exact: true }).click()
}

// The heading's "· N" count renders only once the list has loaded; skeleton rows are rows too.
async function openMcpSection(window) {
  await window.getByRole('button', { name: 'MCP servers', exact: true }).click()
  await window.getByRole('heading', { name: /^All MCP servers · \d+$/ }).waitFor()
}

async function openProjects(window, app, mode, theme) {
  await app.evaluate(
    (_, [channels, selected]) => {
      for (const channel of channels) globalThis.megatronVisualFixtures.set(channel, selected)
    },
    [PROJECTS_CHANNELS, mode]
  )
  await window.evaluate((value) => window.api.setTheme(value), theme)
  await window.reload()
  await window
    .getByLabel('Main navigation')
    .getByRole('button', { name: 'Projects', exact: true })
    .click()
  await window.getByRole('heading', { name: /^All projects/ }).waitFor()
  await window.waitForTimeout(MOTION_SETTLE_MS)
}

async function openProject(window, app, name, theme) {
  await openProjects(window, app, 'projects-sample', theme)
  await window.locator(`tbody tr[aria-label^="${name},"]`).click()
  await window
    .getByRole('region', { name: 'Usage', exact: true })
    .getByText(/Prompts|counts there/)
    .waitFor()
  await window.waitForTimeout(MOTION_SETTLE_MS)
}

async function openAgents(window, app, mode, theme) {
  await app.evaluate((_, selected) => {
    for (const name of ['list', 'activity', 'run-detail', 'instructions'])
      globalThis.megatronVisualFixtures.set(`agents:${name}`, selected)
    globalThis.megatronVisualFixtures.set('plugins:list', selected)
    globalThis.megatronVisualFixtures.set('health:get', 'health-findings')
  }, mode)
  await window.evaluate((value) => window.api.setTheme(value), theme)
  await window.reload()
  await window
    .getByLabel('Main navigation')
    .getByRole('button', { name: 'Agents', exact: true })
    .click()
  await window.getByRole('heading', { name: /^All agents/ }).waitFor()
  await window.waitForTimeout(MOTION_SETTLE_MS)
}

async function openOverview(window, app, mode, theme) {
  await app.evaluate(
    (_, selected) => globalThis.megatronVisualFixtures.set('health:get', selected),
    mode
  )
  await window.evaluate((value) => window.api.setTheme(value), theme)
  await window.reload()
  await window
    .getByLabel('Main navigation')
    .getByRole('button', { name: 'Overview', exact: true })
    .click()
  await window.getByRole('heading', { name: 'Overview', level: 2 }).waitFor()
  await window.waitForTimeout(MOTION_SETTLE_MS)
}

async function openConfiguration(
  window,
  app,
  mode,
  { theme = 'light', project = 'team-app' } = {}
) {
  await app.evaluate((_, selected) => {
    globalThis.megatronVisualFixtures.set('config:inspect', selected)
    globalThis.megatronVisualFixtures.set('config:hooks', selected)
    globalThis.megatronVisualFixtures.set('config:instructions', selected)
    globalThis.megatronVisualFixtures.set('config:read-instruction', selected)
    globalThis.megatronVisualFixtures.set('projects:list', 'config-projects')
  }, mode)
  await window.evaluate((value) => window.api.setTheme(value), theme)
  await window.reload()
  await window
    .getByLabel('Main navigation')
    .getByRole('button', { name: 'Configuration', exact: true })
    .click()
  if (project)
    await window
      .getByRole('group', { name: 'Show settings for' })
      .getByRole('button', { name: project, exact: true })
      .click()
  await window.getByRole('heading', { name: /^Settings/, level: 2 }).waitFor()
  await window.waitForTimeout(MOTION_SETTLE_MS)
}

async function openHooks(window) {
  await window.getByLabel('Configuration panels').getByRole('button', { name: 'Hooks' }).click()
  await window.getByRole('heading', { name: /^Hooks/, level: 2 }).waitFor()
}

async function openInstructions(window) {
  await window
    .getByLabel('Configuration panels')
    .getByRole('button', { name: 'Instructions' })
    .click()
  await window.getByRole('heading', { name: /^Instructions/, level: 2 }).waitFor()
}

async function openPermissionRules(window) {
  await window
    .getByLabel('Configuration panels')
    .getByRole('button', { name: 'Permissions' })
    .click()
  await window.getByRole('heading', { name: /^Permissions/, level: 2 }).waitFor()
}

async function openUsageMcpPanel(window) {
  await openUsagePanel(window, 'MCP servers')
  await window.getByText('Top servers', { exact: true }).waitFor()
}

async function skipWithoutMcpCalls(window) {
  const stats = await window.evaluate(() => window.api.getUsageMcp())
  return stats.last30d.calls > 0 ? null : 'no MCP tool calls in the last 30 days here'
}

async function skipWithoutMcpServers(window) {
  const servers = await window.evaluate(() => window.api.listMcpServers())
  return servers.servers.length > 0 ? null : 'no MCP servers in this Claude Code folder'
}

async function openOnboarding(window) {
  await openSettingsPane(window, 'About')
  await window.getByRole('button', { name: 'Show welcome', exact: true }).click()
  await window.getByRole('dialog', { name: 'Welcome to Megatron', exact: true }).waitFor()
}
