import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { errorOf, parseJsonRecord, recordOf, requireValue } from './support/runtime.ts'

export interface HostLiveness {
  readonly exitCode: number | null
}

export interface TenantHostPaths {
  readonly project: string
  readonly dbPath: string
  readonly coordinatorLog: string
  readonly coordinatorHome: string
}

interface WebProbe {
  readonly base: string
  readonly headers: Record<string, string>
}

const TOKEN_PATTERN = /dsh web: (http:\/\/[^\s]+)/u
const POLL_MS = 500
const TOKEN_TIMEOUT_MS = 120_000
const TENANT_TIMEOUT_MS = 300_000

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms))
}

function tail(path: string, bytes = 2000): string {
  try {
    return readFileSync(path, 'utf8').slice(-bytes)
  } catch {
    return '(无日志)'
  }
}

export async function waitForDatabase(
  child: HostLiveness,
  dbPath: string,
  logPath: string,
  timeoutMs = TENANT_TIMEOUT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`协调宿主提前退出（code=${String(child.exitCode)}）：${tail(logPath)}`)
    }
    if (existsSync(dbPath)) return
    await sleep(POLL_MS)
  }
  throw new Error(`协调宿主没有提供记录库 ${dbPath}：${tail(logPath)}`)
}

function webTokenOf(logPath: string): string | undefined {
  const match = TOKEN_PATTERN.exec(readFileSync(logPath, 'utf8'))
  return match?.[1]
}

async function waitForToken(child: HostLiveness, logPath: string): Promise<string> {
  const deadline = Date.now() + TOKEN_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`协调宿主提前退出（code=${String(child.exitCode)}）：${tail(logPath)}`)
    }
    const token = existsSync(logPath) ? webTokenOf(logPath) : undefined
    if (token !== undefined && token !== '') return token
    await sleep(POLL_MS)
  }
  throw new Error(
    `协调宿主没有在 ${String(TOKEN_TIMEOUT_MS / 1000)} 秒内暴露 Web 地址：${tail(logPath)}`,
  )
}

async function webProbeOf(tokenUrl: string): Promise<WebProbe> {
  const url = new URL(tokenUrl)
  if (
    url.protocol !== 'http:' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '/' ||
    (url.searchParams.get('token') ?? '') === ''
  )
    throw new Error('需要带启动令牌的回环 Web 地址')
  const base = url.origin
  const response = await fetch(url.href, { redirect: 'manual', signal: AbortSignal.timeout(30000) })
  const cookie = response.headers
    .getSetCookie()
    .map((value) => value.split(';')[0] ?? '')
    .find((value) => /^dsh-auth-[A-Za-z0-9_-]+=[^\s;]+$/u.test(value))
  if (response.status !== 303 || cookie === undefined) throw new Error('隔离宿主未返回会话凭据')
  return {
    base,
    headers: {
      cookie,
      origin: base,
      'content-type': 'application/json',
    },
  }
}

async function webRpc(
  probe: WebProbe,
  endpoint: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const rpcId = randomUUID()
  const response = await fetch(`${probe.base}/api/${endpoint}`, {
    method: 'POST',
    redirect: 'error',
    headers: probe.headers,
    body: JSON.stringify({ type: 'client-request', rpcId, method: endpoint, payload: { args } }),
    signal: AbortSignal.timeout(30_000),
  })
  const body = parseJsonRecord(await response.text(), 'RPC 响应')
  const result = recordOf(requireValue(body['result'], 'RPC result'))
  if (response.status !== 200 || result['ok'] !== true) {
    const detail = recordOf(result['error'], 'RPC error')
    throw new Error(
      `RPC ${endpoint} 失败：HTTP ${String(response.status)} ` +
        `${String(detail['code'] ?? '')} ${String(detail['message'] ?? '')}`.trim(),
    )
  }
  return result['value']
}

async function registerWorkspace(probe: WebProbe, projectPath: string): Promise<string> {
  const value = recordOf(
    requireValue(await webRpc(probe, 'workspace/create', { request: { path: projectPath } })),
  )
  const workspace = recordOf(requireValue(value['workspace'], 'workspace'))
  const id = workspace['workspaceId']
  if (typeof id !== 'string' || id === '') {
    throw new Error(`workspace/create 没有返回工作区 id：${JSON.stringify(value)}`)
  }
  return id
}

async function activateWorkspace(probe: WebProbe, workspaceId: string): Promise<void> {
  const session = recordOf(await webRpc(probe, 'session/create', { request: { workspaceId } }))
  const sessionId = session['sessionId']
  if (typeof sessionId !== 'string' || sessionId === '') throw new Error('缺少隔离会话身份')
  const response = await fetch(`${probe.base}/api/forgeloop/board`, {
    method: 'POST',
    redirect: 'error',
    headers: probe.headers,
    body: JSON.stringify({ endpoint: 'board', limit: 1, sessionId }),
    signal: AbortSignal.timeout(30_000),
  })
  const body = parseJsonRecord(await response.text(), '看板响应')
  if (response.status !== 200 || body['ok'] !== true) throw new Error('无法读取隔离工作区看板')
  const workspace = recordOf(recordOf(body['value'])['workspace'])
  if (workspace['id'] !== workspaceId) throw new Error('看板工作区与注册身份不一致')
}

async function registerCoordinatorWorkspace(
  child: HostLiveness,
  paths: TenantHostPaths,
): Promise<string> {
  try {
    const tokenUrl = await waitForToken(child, paths.coordinatorLog)
    const probe = await webProbeOf(tokenUrl)
    const workspaceId = await registerWorkspace(probe, paths.project)
    if (!existsSync(paths.dbPath)) await activateWorkspace(probe, workspaceId)
    return workspaceId
  } catch (error) {
    throw new Error(
      `协调宿主没有可消费的租户：注册工作区 ${paths.project} 失败：${errorOf(error).message}`,
    )
  }
}

function listNames(root: string, depth: number): string[] {
  let entries: string[]
  try {
    entries = readdirSync(root)
  } catch {
    return []
  }
  const out: string[] = []
  for (const name of entries.slice(0, 40)) {
    out.push(name)
    if (depth > 1) {
      const child = join(root, name)
      try {
        if (statSync(child).isDirectory()) {
          out.push(...listNames(child, depth - 1).map((item) => `${name}/${item}`))
        }
      } catch {
        continue
      }
    }
  }
  return out
}

function tenantAttachDiagnostics(paths: TenantHostPaths): string {
  const recordsRoot = dirname(dirname(dirname(paths.dbPath)))
  const logsDir = join(recordsRoot, 'logs')
  const logNames = listNames(logsDir, 1)
  const pluginLog = logNames
    .filter((name) => name.endsWith('.log'))
    .map((name) => {
      try {
        return readFileSync(join(logsDir, name), 'utf8').slice(-800)
      } catch {
        return ''
      }
    })
    .join(' | ')
  return [
    `coordinatorHome=[${listNames(paths.coordinatorHome, 2).join(', ')}]`,
    `recordsRoot=[${listNames(recordsRoot, 2).join(', ')}]`,
    `pluginLog=${pluginLog}`,
  ].join('；')
}

async function waitForTenantDatabase(
  child: HostLiveness,
  paths: TenantHostPaths,
  workspaceId: string,
): Promise<void> {
  try {
    await waitForDatabase(child, paths.dbPath, paths.coordinatorLog)
  } catch (error) {
    throw new Error(
      `协调宿主没有可消费的租户：工作区 ${workspaceId} 已注册但租户没有建立记录库：` +
        `${errorOf(error).message}；诊断：${tenantAttachDiagnostics(paths)}`,
    )
  }
}

/**
 * Web 宿主的运行时按工作区建立：先注册项目工作区并等对应租户建库。
 * 注册或建库失败都收口为“没有可消费的租户”，避免把租户缺失误报成库文件缺失。
 */
export async function attachCoordinatorTenant(
  child: HostLiveness,
  paths: TenantHostPaths,
): Promise<void> {
  const workspaceId = await registerCoordinatorWorkspace(child, paths)
  await waitForTenantDatabase(child, paths, workspaceId)
}
