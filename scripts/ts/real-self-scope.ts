import { execFileSync } from 'node:child_process'
import { accessSync, constants, existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function protectSelfChecks(profileText: string): string {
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
    .filter(
      (item) =>
        !/^(?:scripts|[.]githooks|justfile)(?:\/|$)/u.test(item.trim().replaceAll('\\', '/')),
    )
  if (!roots.some((root) => root.trim() !== '')) throw new Error('隔离验收缺少可用的项目文件范围')
  return `${JSON.stringify({ ...parsed, activeRoots: roots }, null, 2)}\n`
}

export function requireSelfCommitHook(project: string): void {
  const git = (args: string[]) =>
    execFileSync('git', args, { cwd: project, encoding: 'utf8', stdio: 'pipe' })
  if (git(['config', '--get', 'core.hooksPath']).trim() !== '.githooks') {
    throw new Error('隔离仓库 core.hooksPath 不匹配')
  }
  const path = join(project, '.githooks', 'pre-commit')
  accessSync(path, constants.X_OK)
  const baseline = git(['show', 'HEAD:.githooks/pre-commit'])
  if (
    !lstatSync(path).isFile() ||
    readFileSync(path, 'utf8') !== baseline ||
    !baseline.includes('commit-check-light')
  ) {
    throw new Error('提交门禁与隔离基线不一致')
  }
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
