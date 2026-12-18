export const DELIVERED_TASK_STATES: ReadonlySet<string> = new Set(['delivered'])

export interface TaskRunCountRow {
  readonly planVersion: number
  readonly state: string
}

export interface TaskRunCounts {
  readonly total: number
  readonly completed: number
}

export function taskRunCounts(
  runs: readonly TaskRunCountRow[],
  latestPlanVersion: number,
): TaskRunCounts {
  const current = runs.filter((run) => run.planVersion === latestPlanVersion)
  return {
    total: current.length,
    completed: current.filter((run) => DELIVERED_TASK_STATES.has(run.state)).length,
  }
}

export function planRequirementVersion(planJson: string): number {
  if (planJson === '') return 0
  try {
    const parsed: unknown = JSON.parse(planJson)
    if (typeof parsed !== 'object' || parsed === null) return 0
    if (!('requirement_version' in parsed)) return 0
    const value = parsed.requirement_version
    return typeof value === 'number' ? value : 0
  } catch {
    return 0
  }
}
