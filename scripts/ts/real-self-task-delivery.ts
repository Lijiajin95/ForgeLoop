import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'

type Row = Record<string, unknown>

function isRow(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function numberField(row: Row | undefined, key: string): number {
  const value = row?.[key]
  return typeof value === 'number' ? value : Number(value ?? 0)
}

/**
 * 当前任务包的全部任务是否已交付。
 *
 * 与领域契约一致：只看最新 plan_version 的 task runs（同一 plan 的任务重试覆盖同一行），
 * 任务集合以 plan.tasks 为准（缺行的任务不算交付），并且 plan 必须绑定当前需求版本。
 * `delivered` 是唯一成功终态；`completed` 不是合法任务运行状态。
 */
export function currentPlanTasksDelivered(db: DatabaseSync, reqId: string): boolean {
  const plan = db
    .prepare(
      'SELECT plan_version, plan FROM requirement_task_plans WHERE req_id = ? ORDER BY plan_version DESC LIMIT 1',
    )
    .get(reqId)
  if (plan === undefined) return false
  const planVersion = numberField(plan, 'plan_version')
  let parsed: unknown
  try {
    parsed = JSON.parse(String(plan['plan'] ?? ''))
  } catch {
    return false
  }
  if (!isRow(parsed)) return false
  const latest = db
    .prepare('SELECT MAX(version) AS version FROM requirement_versions WHERE req_id = ?')
    .get(reqId)
  if (numberField(parsed, 'requirement_version') !== numberField(latest, 'version')) return false
  const tasks = Array.isArray(parsed['tasks']) ? parsed['tasks'] : []
  const taskIds: string[] = []
  for (const task of tasks) {
    if (!isRow(task)) continue
    const taskId = task['task_id']
    if (typeof taskId === 'string' && taskId !== '') taskIds.push(taskId)
  }
  if (taskIds.length === 0) return false
  const runs = db
    .prepare(
      'SELECT task_id, state FROM requirement_task_runs WHERE req_id = ? AND plan_version = ?',
    )
    .all(reqId, planVersion)
  const delivered = new Set<string>()
  for (const run of runs) {
    if (run['state'] === 'delivered' && typeof run['task_id'] === 'string') {
      delivered.add(run['task_id'])
    }
  }
  return taskIds.every((taskId) => delivered.has(taskId))
}

/** 第二条需求的 advance 动作是否已正常收口（升级前必须等它结束，否则新宿主会按中断恢复重放）。 */
export function successorAdvanceSettled(dbPath: string, reqId: string): boolean {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const row = db
      .prepare(
        "SELECT state FROM actions WHERE task_id = ? AND node = 'advance' ORDER BY rowid DESC LIMIT 1",
      )
      .get(reqId)
    return row === undefined || (isRow(row) && row['state'] === 'done')
  } finally {
    db.close()
  }
}

export function successorTasksDelivered(dbPath: string, reqId: string): boolean {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    return currentPlanTasksDelivered(db, reqId)
  } finally {
    db.close()
  }
}

export function successorDbPath(targetDir: string, targetId: string): string {
  return join(targetDir, 'records', 'projects', targetId, 'records.sqlite')
}
