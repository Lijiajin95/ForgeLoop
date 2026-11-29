export interface CiCheck {
  readonly name: string
  readonly status: string
  readonly conclusion: string | null
}

export interface CiVerdict {
  readonly state: 'pass' | 'fail' | 'pending'
  readonly failed: readonly string[]
  readonly pending: readonly string[]
  readonly detail: string
}

function statesOf(checks: readonly CiCheck[]): Map<string, CiCheck[]> {
  const map = new Map<string, CiCheck[]>()
  for (const check of checks) {
    const list = map.get(check.name) ?? []
    list.push(check)
    map.set(check.name, list)
  }
  return map
}

export function evaluateCiChecks(input: {
  readonly required: readonly string[]
  readonly checks: readonly CiCheck[]
}): CiVerdict {
  const byName = statesOf(input.checks)
  const failed: string[] = []
  const pending: string[] = []
  for (const name of input.required) {
    const runs = byName.get(name)
    if (!runs || runs.length === 0) {
      pending.push(name)
      continue
    }
    const state = runs.some((run) => run.status === 'completed' && run.conclusion === 'success')
      ? 'pass'
      : runs.some((run) => run.status === 'completed')
        ? 'fail'
        : 'pending'
    if (state === 'fail') failed.push(name)
    if (state === 'pending') pending.push(name)
  }
  if (failed.length > 0) {
    return {
      state: 'fail',
      failed,
      pending,
      detail: `CI 检查未通过：${failed.join('、')}`,
    }
  }
  if (pending.length > 0) {
    return {
      state: 'pending',
      failed,
      pending,
      detail: `CI 检查尚未完成：${pending.join('、')}`,
    }
  }
  return { state: 'pass', failed, pending, detail: '全部必需 CI 检查通过' }
}
