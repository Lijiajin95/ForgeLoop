import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { errorMessage } from '../domain/errors.ts'

/**
 * pnpm 把直接依赖装在 `packages/<name>/node_modules`，且 `pnpm run` 拒绝把符号链接
 * 当作任务状态目录。工作树里的依赖镜像因此用「真实目录 + 逐项符号链接」：
 * 根依赖取自 `<project>/node_modules` 的真实目标，包级依赖优先取项目内的目录，
 * 其次取共享安装根下的同名包目录。
 */
export function linkDependencyLayout(projectPath: string, targetPath: string): string {
  const rootSource = realpathOf(join(projectPath, 'node_modules'))
  if (rootSource !== '' && existsSync(rootSource)) {
    const error = mirrorEntries(rootSource, join(targetPath, 'node_modules'))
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
  const sharedPackages = rootSource === '' ? undefined : dirname(rootSource)
  for (const name of names) {
    const source = packageSource(projectPath, sharedPackages, name)
    if (source === '') continue
    const error = mirrorEntries(source, join(targetPath, 'packages', name, 'node_modules'))
    if (error !== '') return error
  }
  return ''
}

function packageSource(
  projectPath: string,
  sharedPackages: string | undefined,
  name: string,
): string {
  const local = join(projectPath, 'packages', name, 'node_modules')
  if (existsSync(local)) return realpathOf(local)
  if (sharedPackages === undefined) return ''
  const shared = join(sharedPackages, 'packages', name, 'node_modules')
  if (existsSync(shared)) return realpathOf(shared)
  return ''
}

function isPnpmInternal(entry: string): boolean {
  return (
    entry === '.pnpm' || entry === '.modules.yaml' || entry === '.bin' || entry.startsWith('.pnpm-')
  )
}

function mirrorEntries(source: string, target: string): string {
  let linked: boolean
  try {
    linked = lstatSync(target).isSymbolicLink()
  } catch {
    linked = false
  }
  if (linked) rmSync(target, { force: true })
  mkdirSync(target, { recursive: true })
  let entries: string[]
  try {
    entries = readdirSync(source)
  } catch {
    return ''
  }
  for (const entry of entries) {
    if (isPnpmInternal(entry)) continue
    const linkPath = join(target, entry)
    if (existsSync(linkPath)) continue
    try {
      symlinkSync(join(source, entry), linkPath, 'dir')
    } catch (error) {
      if (existsSync(linkPath)) continue
      return `无法链接依赖 ${entry}：${errorMessage(error)}`
    }
  }
  return ''
}

function realpathOf(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return ''
  }
}
