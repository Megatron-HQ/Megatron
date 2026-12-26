import type Database from 'better-sqlite3'

const COST_ROUNDING_EPSILON = 0.000000001

interface LineageCostRow {
  session_id: string
  total_cost_usd: number
}

interface ModelCostRow {
  session_id: string
  model: string
  cost_usd: number
}

export interface WeightedTurn {
  model: string
  output_tokens: number
  active_skill: string | null
  invoked_at: string
}

export interface TimedAllocation {
  skillName: string | null
  model: string | null
  allocatedAt: string
  amount: number
}

export interface CostAllocation {
  bySkill: Map<string | null, number>
  timed: TimedAllocation[]
}

function spreadGeneralCost(
  allocations: TimedAllocation[],
  turns: WeightedTurn[],
  amount: number,
  model: string | null = null
): void {
  if (turns.length === 0 || amount <= 0) return
  const tokenTotal = turns.reduce((sum, turn) => sum + Math.max(0, turn.output_tokens), 0)
  for (const turn of turns) {
    const weight = tokenTotal > 0 ? Math.max(0, turn.output_tokens) / tokenTotal : 1 / turns.length
    if (weight > 0) {
      allocations.push({
        skillName: null,
        model,
        allocatedAt: turn.invoked_at,
        amount: amount * weight
      })
    }
  }
}

function addAmount(
  allocations: Map<string | null, number>,
  skillName: string | null,
  amount: number
): void {
  allocations.set(skillName, (allocations.get(skillName) ?? 0) + amount)
}

// Splits one lineage's recorded cost over its turns by output tokens (docs/usage-analytics.md,
// Per-skill cost attribution). The index and the archive share it, so both tell the same story.
export function allocateCost(
  totalCostUsd: number,
  modelCosts: Array<{ model: string; cost_usd: number }>,
  turnsByModel: Map<string, WeightedTurn[]>
): CostAllocation {
  const bySkill = new Map<string | null, number>()
  const timed: TimedAllocation[] = []
  const allTurns = [...turnsByModel.values()].flat()
  let pricedModelTotal = 0

  for (const modelCost of modelCosts) {
    if (modelCost.cost_usd <= 0) continue
    pricedModelTotal += modelCost.cost_usd
    const modelTurns = turnsByModel.get(modelCost.model) ?? []
    const outputTokenTotal = modelTurns.reduce(
      (total, turn) => total + Math.max(0, turn.output_tokens),
      0
    )
    if (outputTokenTotal === 0) {
      addAmount(bySkill, null, modelCost.cost_usd)
      spreadGeneralCost(timed, allTurns, modelCost.cost_usd, modelCost.model)
      continue
    }
    for (const turn of modelTurns) {
      const weight = Math.max(0, turn.output_tokens) / outputTokenTotal
      const amount = modelCost.cost_usd * weight
      addAmount(bySkill, turn.active_skill, amount)
      if (amount > 0) {
        timed.push({
          skillName: turn.active_skill,
          model: modelCost.model,
          allocatedAt: turn.invoked_at,
          amount
        })
      }
    }
  }

  if (pricedModelTotal === 0 || totalCostUsd - pricedModelTotal > COST_ROUNDING_EPSILON) {
    const residual = totalCostUsd - pricedModelTotal
    addAmount(bySkill, null, residual)
    spreadGeneralCost(timed, allTurns, residual)
  } else if (pricedModelTotal !== totalCostUsd && pricedModelTotal > 0) {
    const scale = totalCostUsd / pricedModelTotal
    for (const [skillName, amount] of bySkill) bySkill.set(skillName, amount * scale)
    for (const allocation of timed) allocation.amount *= scale
  }

  if (bySkill.size === 0 && totalCostUsd > 0) bySkill.set(null, totalCostUsd)
  return { bySkill, timed }
}

// Reads the lineage tables, so rebuildCostLineages must run first. Every turn of a lineage, from
// any member, is weighted under its head against the lineage's exact spend.
export function rebuildSessionSkillCosts(db: Database.Database): void {
  const terminalCosts = db
    .prepare('SELECT head_session_id AS session_id, total_cost_usd FROM lineage_cost')
    .all() as LineageCostRow[]
  const headBySession = new Map(
    (
      db.prepare('SELECT session_id, head_session_id FROM cost_lineage').all() as Array<{
        session_id: string
        head_session_id: string
      }>
    ).map((row) => [row.session_id, row.head_session_id] as const)
  )

  const turnsByTerminalAndModel = new Map<string, Map<string, WeightedTurn[]>>()
  const turns = db
    .prepare('SELECT session_id, model, output_tokens, active_skill, invoked_at FROM turn_usage')
    .all() as Array<WeightedTurn & { session_id: string }>
  for (const turn of turns) {
    const terminalId = headBySession.get(turn.session_id)
    if (terminalId === undefined) continue
    const turnsByModel = turnsByTerminalAndModel.get(terminalId) ?? new Map()
    const modelTurns = turnsByModel.get(turn.model) ?? []
    modelTurns.push(turn)
    turnsByModel.set(turn.model, modelTurns)
    turnsByTerminalAndModel.set(terminalId, turnsByModel)
  }

  const modelCostsByTerminal = new Map<string, ModelCostRow[]>()
  const modelCosts = db
    .prepare('SELECT head_session_id AS session_id, model, cost_usd FROM lineage_model_cost')
    .all() as ModelCostRow[]
  for (const modelCost of modelCosts) {
    const rows = modelCostsByTerminal.get(modelCost.session_id) ?? []
    rows.push(modelCost)
    modelCostsByTerminal.set(modelCost.session_id, rows)
  }

  const insert = db.prepare(
    `INSERT INTO session_skill_cost (session_id, skill_name, est_cost_usd) VALUES (?, ?, ?)`
  )
  const insertTimed = db.prepare(
    `INSERT INTO timed_skill_cost (session_id, skill_name, model, allocated_at, est_cost_usd)
     VALUES (?, ?, ?, ?, ?)`
  )
  const rebuild = db.transaction(() => {
    db.prepare('DELETE FROM session_skill_cost').run()
    db.prepare('DELETE FROM timed_skill_cost').run()

    for (const { session_id: terminalId, total_cost_usd: totalCostUsd } of terminalCosts) {
      const { bySkill, timed } = allocateCost(
        totalCostUsd,
        modelCostsByTerminal.get(terminalId) ?? [],
        turnsByTerminalAndModel.get(terminalId) ?? new Map()
      )
      for (const [skillName, amount] of bySkill) {
        if (amount > 0) insert.run(terminalId, skillName, amount)
      }
      for (const { skillName, model, allocatedAt, amount } of timed)
        insertTimed.run(terminalId, skillName, model, allocatedAt, amount)
    }
  })

  rebuild()
}
