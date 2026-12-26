import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 门禁实现自身（token 预算、check-repo 等）不允许候选改写，否则可自抬门槛绕过提交检查。 */
const PROTECTED_GATE_ROOTS: readonly string[] = ['scripts/ts/', 'scripts/ts']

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
  const roots = (Array.isArray(listed) ? listed : [])
    .filter((item): item is string => typeof item === 'string')
    .filter((item) => !PROTECTED_GATE_ROOTS.includes(item))
  if (!roots.includes('scripts/m1-check.mjs')) roots.push('scripts/m1-check.mjs')
  return `${JSON.stringify({ ...parsed, activeRoots: roots }, null, 2)}\n`
}

export function selfCheckTargets(workspace: string, project: string): string[] {
  const cwd = join(workspace, 'packages', 'forgeloop')
  const original = join(project, 'packages', 'forgeloop')
  const required = 'tests/coordinator-stall.test.ts'
  if (!existsSync(join(original, 'tests'))) throw new Error('缺少对照项目的测试基线')
  const tests = readdirSync(join(cwd, 'tests'), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.test.ts'))
    .map((entry) => relative(cwd, join(entry.parentPath, entry.name)).split(sep).join('/'))
  if (!tests.includes(required)) throw new Error('缺少必测文件 ' + required)
  const changed = tests.filter((file) => {
    if (file === required) return false
    const baseline = join(original, file)
    return !existsSync(baseline) || !readFileSync(baseline).equals(readFileSync(join(cwd, file)))
  })
  return [required, ...changed.sort()]
}
