import { asRecord } from '../domain/json.js'
import { createRequire } from 'node:module'
import { existsSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export type SessionAppender = (
  session: unknown,
  type: string,
  data: Record<string, unknown>,
) => unknown

function isSessionAppender(value: unknown): value is SessionAppender {
  return typeof value === 'function'
}

/** 宿主在集成测试或脚本进程里也可能解析到同一模块；只在 DSH 安装目录内使用宿主追加。 */
function hostEntry(): string | undefined {
  try {
    const argvEntry = process.argv[1]
    const entry = argvEntry === undefined || argvEntry === '' ? '' : realpathSync(argvEntry)
    const installDir = process.env['DSH_INSTALL_DIR']?.trim()
    if (installDir !== undefined && installDir !== '') {
      const root = realpathSync(installDir)
      if (entry !== root && !entry.startsWith(`${root}/`)) return undefined
    }
    return entry || undefined
  } catch {
    return undefined
  }
}

export function sessionModuleCandidates(entry: string): string[] {
  try {
    const requireFromDsh = createRequire(entry)
    const root = dirname(requireFromDsh.resolve('@deepseek-ai/dsh-session-store/package.json'))
    const main = requireFromDsh.resolve('@deepseek-ai/dsh-session-store')
    const source = join(root, 'src', 'index.ts')
    const candidates = entry.endsWith('.ts') ? [source, main] : [main, source]
    return candidates.filter((path) => existsSync(path))
  } catch {
    return []
  }
}

function isBrandMismatch(error: unknown): boolean {
  return (
    error instanceof TypeError &&
    /instance of class Session|private member|#appendRecord/u.test(error.message)
  )
}

/** 懒加载候选模块；模块实例与宿主不同时换下一个候选，成功过的会被记住。 */
async function loadCandidates(paths: readonly string[]): Promise<SessionAppender[]> {
  const appenders: SessionAppender[] = []
  for (const path of paths) {
    try {
      const module: unknown = await import(pathToFileURL(path).href)
      const candidate = asRecord(module)?.['appendPluginRecord']
      if (isSessionAppender(candidate)) appenders.push(candidate)
    } catch {
      continue
    }
  }
  return appenders
}

/**
 * 解析宿主的 Session 模块。同一份 DSH 源码可能同时存在源码与构建产物两个模块实例：
 * 经 tsx 启动的宿主用 `src/index.ts`，安装包运行用 `lib/index.js`；追加私有记录时
 * 必须用与宿主 Session 实例同一个模块的那个函数，否则会抛
 * “Receiver must be an instance of class Session”。这里按进程入口选择候选并逐个尝试。
 */
export async function resolveHostSessionAppender(
  options: { readonly entry?: string; readonly appenders?: readonly SessionAppender[] } = {},
): Promise<SessionAppender | undefined> {
  const entry = options.entry ?? hostEntry()
  let appenders = options.appenders
  if (appenders === undefined) {
    appenders =
      entry === undefined || entry === ''
        ? []
        : await loadCandidates(sessionModuleCandidates(entry))
  }
  if (appenders.length === 0) return undefined
  let active: SessionAppender | undefined
  return (session, type, data) => {
    if (active !== undefined) return active(session, type, data)
    let lastError: unknown
    for (const appender of appenders) {
      try {
        const result = appender(session, type, data)
        active = appender
        return result
      } catch (error) {
        lastError = error
        if (!isBrandMismatch(error)) throw error
      }
    }
    throw lastError
  }
}
