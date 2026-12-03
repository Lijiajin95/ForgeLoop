export type WaitPrimitiveKind = 'setInterval' | 'sleep-loop'

export interface WaitPrimitiveSite {
  readonly file: string
  readonly kind: WaitPrimitiveKind
  readonly count: number
  readonly purpose: string
  readonly bound: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const INTERVAL = /\bsetInterval\s*\(/g
const SLEEP = /\bsleep\s*\(/

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function kindOf(value: unknown): WaitPrimitiveKind | null {
  if (value === 'setInterval') return 'setInterval'
  if (value === 'sleep-loop') return 'sleep-loop'
  return null
}

function occurrences(source: string, pattern: RegExp): number {
  return source.match(pattern)?.length ?? 0
}

function siteOf(raw: unknown, index: number, issues: string[]): WaitPrimitiveSite | undefined {
  if (!isRecord(raw)) {
    issues.push(`wait_primitives.sites[${index}] 必须是对象`)
    return undefined
  }
  const record = raw
  const file = textOf(record['file'])
  const kind = kindOf(record['kind'])
  const count =
    typeof record['count'] === 'number' && Number.isInteger(record['count']) && record['count'] >= 1
      ? record['count']
      : 0
  const purpose = textOf(record['purpose'])
  const bound = textOf(record['bound'])
  if (!file) issues.push(`wait_primitives.sites[${index}].file 不能为空`)
  if (!kind) {
    issues.push(
      `wait_primitives.sites[${index}].kind 只能是 setInterval、sleep-loop，实际 ${JSON.stringify(record['kind'])}`,
    )
  }
  if (count === 0) issues.push(`wait_primitives.sites[${index}].count 必须是正整数`)
  if (!purpose) issues.push(`wait_primitives.sites[${index}].purpose 不能为空`)
  if (!bound) issues.push(`wait_primitives.sites[${index}].bound 不能为空`)
  if (!file || !kind || count === 0 || !purpose || !bound) return undefined
  return { file, kind, count, purpose, bound }
}

function collectSites(
  rawSites: readonly unknown[],
  issues: string[],
): Map<string, WaitPrimitiveSite> | undefined {
  const sites = new Map<string, WaitPrimitiveSite>()
  let malformed = false
  for (const [index, item] of rawSites.entries()) {
    const site = siteOf(item, index, issues)
    if (!site) {
      malformed = true
      continue
    }
    const key = `${site.file}\u0000${site.kind}`
    if (sites.has(key)) {
      issues.push(`wait_primitives 重复登记：${site.file} ${site.kind}`)
      continue
    }
    sites.set(key, site)
  }
  return malformed ? undefined : sites
}

function sourceIssues(
  sites: ReadonlyMap<string, WaitPrimitiveSite>,
  sources: ReadonlyMap<string, string>,
): string[] {
  const issues: string[] = []
  for (const site of sites.values()) {
    const source = sources.get(site.file)
    if (source === undefined) {
      issues.push(`wait_primitives 登记的文件不存在：${site.file}`)
      continue
    }
    if (site.kind === 'setInterval') {
      const found = occurrences(source, INTERVAL)
      if (found !== site.count) {
        issues.push(
          `wait_primitives ${site.file} 的 setInterval 登记为 ${site.count} 个，实际 ${found} 个`,
        )
      }
    } else if (!SLEEP.test(source)) {
      issues.push(`wait_primitives ${site.file} 登记为 sleep-loop，但源码没有 sleep 调用`)
    }
  }
  return issues
}

function undeclaredIssues(
  sites: ReadonlyMap<string, WaitPrimitiveSite>,
  sources: ReadonlyMap<string, string>,
): string[] {
  const issues: string[] = []
  const declared = new Set(
    Array.from(sites.values())
      .filter((site) => site.kind === 'setInterval')
      .map((site) => site.file),
  )
  for (const [file, source] of sources) {
    if (declared.has(file)) continue
    const found = occurrences(source, INTERVAL)
    if (found > 0) {
      issues.push(`wait_primitives 未登记的轮询点：${file} 有 ${found} 个 setInterval`)
    }
  }
  return issues
}

/**
 * 架构契约 `wait_primitives` 的判定：每个轮询点必须登记用途与边界，
 * 未登记的 `setInterval` 或数量变化都视为新增无界等待。
 */
export function waitPrimitiveIssues(raw: unknown, sources: ReadonlyMap<string, string>): string[] {
  const contract = isRecord(raw) ? raw : undefined
  if (!contract) return ['wait_primitives 必须是对象']
  const issues: string[] = []
  if (!textOf(contract['scan_root'])) issues.push('wait_primitives.scan_root 不能为空')
  if (!Array.isArray(contract['sites']) || contract['sites'].length === 0) {
    issues.push('wait_primitives.sites 至少要登记一个等待点')
    return issues
  }
  const sites = collectSites(contract['sites'], issues)
  if (!sites) return issues
  issues.push(...sourceIssues(sites, sources), ...undeclaredIssues(sites, sources))
  return issues
}
