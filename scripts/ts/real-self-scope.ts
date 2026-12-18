function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 需求声明的测试命令 scripts/m1-check.mjs 是项目基线文件，允许候选把新增行为测试纳入其中。 */
export function addCheckScriptActiveRoot(profileText: string): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(profileText)
  } catch {
    return profileText
  }
  if (!isRecord(parsed)) return profileText
  const listed = parsed['activeRoots']
  const roots = Array.isArray(listed)
    ? listed.filter((item): item is string => typeof item === 'string')
    : []
  if (!roots.includes('scripts/m1-check.mjs')) roots.push('scripts/m1-check.mjs')
  return `${JSON.stringify({ ...parsed, activeRoots: roots }, null, 2)}\n`
}
