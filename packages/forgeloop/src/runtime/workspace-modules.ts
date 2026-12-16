import { existsSync, mkdirSync, readdirSync, symlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * pnpm 把直接依赖装在 `packages/<name>/node_modules`，只链根 `node_modules`
 * 会让工作树里的 tsc/vitest 找不到这些包（例如 pino）。快照工作树与提交工作树
 * 都按同一布局镜像依赖链接。
 */
export function linkDependencyLayout(projectPath: string, targetPath: string): string {
  const shared = join(projectPath, 'node_modules')
  if (existsSync(shared) && !existsSync(join(targetPath, 'node_modules'))) {
    const error = link(shared, join(targetPath, 'node_modules'))
    if (error !== '') return error
  }
  const packagesRoot = join(projectPath, 'packages')
  if (!existsSync(packagesRoot)) return ''
  let names: string[]
  try {
    names = readdirSync(packagesRoot)
  } catch {
    return ''
  }
  for (const name of names) {
    const source = join(packagesRoot, name, 'node_modules')
    const linkPath = join(targetPath, 'packages', name, 'node_modules')
    if (!existsSync(source) || existsSync(linkPath)) continue
    mkdirSync(dirname(linkPath), { recursive: true })
    const error = link(source, linkPath)
    if (error !== '') return error
  }
  return ''
}

function link(target: string, linkPath: string): string {
  try {
    symlinkSync(target, linkPath, 'dir')
    return ''
  } catch (error) {
    if (existsSync(linkPath)) return ''
    return `无法链接共享依赖 ${target} -> ${linkPath}：${error instanceof Error ? error.message : String(error)}`
  }
}
