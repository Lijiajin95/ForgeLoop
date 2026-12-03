#!/usr/bin/env node
/**
 * 隔离 DSH 会话验证：临时 `DSH_HOME` + 派生 web profile + 候选安装包，用一条真实需求
 * 走完整的“受理 → 产品分析 → 会话事件 → 看板状态”链路，跑完销毁临时现场。
 *
 * 默认成功路径断言 `plugin:forgeloop/intake` 与 `plugin:forgeloop/analysis` 写入会话、
 * 需求状态与看板一致且只创建一条需求；`FORGELOOP_ISOLATED_FAILURE=1` 时改用缺失 provider
 * 强制分析失败，断言 `plugin:forgeloop/error`（kind=analysis）与失败原因。
 *
 * 需要显式 opt-in（`FORGELOOP_ISOLATED_E2E=1`）。模型路由属于本机配置：用
 * `FORGELOOP_ISOLATED_PATCH` 指向一个本地 patch 文件叠加到派生 profile；未指定时沿用
 * 派生模板的默认模型。成功路径需要导出所用 provider 的 `apiKeyEnv` 对应密钥。
 * 只写系统临时目录，不读写正式 `DSH_HOME`、正式记录或本机 profile。
 */
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { zstdDecompressSync } from 'node:zlib'
import { mintSessionCookie, readBrowserSecret } from './web-credential.ts'

const ROOT = resolve(import.meta.dirname, '../..')
const PROFILE = process.env['FORGELOOP_ISOLATED_PROFILE']?.trim() || 'forgeloop-isolated'
const PROJECT = 'forgeloop-isolated'
const REQUIREMENT =
  process.env['FORGELOOP_ISOLATED_REQUIREMENT']?.trim() ||
  '度量标签页的指标增加支持历史数据对比，支持使用折线图查看历史数据变化'
const FAILURE = process.env['FORGELOOP_ISOLATED_FAILURE'] === '1'
const KEEP = process.env['FORGELOOP_ISOLATED_KEEP'] === '1'
const TIMEOUT_MS = Number(process.env['FORGELOOP_ISOLATED_TIMEOUT_MS'] ?? 900_000)
const PATCH = process.env['FORGELOOP_ISOLATED_PATCH']?.trim() ?? ''
/** 派生模板兜底模型 deepseek-official/deepseek-flash 的密钥；有本地 patch 时按 patch 声明。 */
const DEFAULT_KEY_ENV = 'DEEPSEEK_API_KEY'

function requiredKeyEnvs(): string[] {
  if (PATCH === '') return [DEFAULT_KEY_ENV]
  const names = [
    ...readFileSync(resolve(PATCH), 'utf8').matchAll(/apiKeyEnv:\s*([A-Z0-9_]+)/gu),
  ].map((match) => match[1] as string)
  return [...new Set(names)]
}

interface Check {
  readonly name: string
  readonly ok: boolean
  readonly detail: string
}

function fail(message: string): never {
  throw new Error(message)
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms))
}

function freePort(): Promise<number> {
  return new Promise((done, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => done(port))
    })
  })
}

function dshCommand(args: string[]): [string, string[]] {
  const explicit = process.env['FORGELOOP_DSH_CLI']?.trim()
  if (explicit) return [process.execPath, [explicit, ...args]]
  const install = process.env['DSH_INSTALL_DIR']?.trim()
  if (install) {
    const built = join(install, 'lib', 'bin.js')
    if (existsSync(built)) return [process.execPath, [built, ...args]]
  }
  return [process.env['FORGELOOP_DSH']?.trim() || 'dsh', args]
}

function dshSync(args: string[], env: NodeJS.ProcessEnv): void {
  const [command, argv] = dshCommand(args)
  const result = spawnSync(command, argv, { cwd: ROOT, env, encoding: 'utf8', timeout: 300_000 })
  if (result.status !== 0) {
    fail(`dsh ${args.join(' ')} 失败：${(result.stderr || result.stdout).slice(-1500)}`)
  }
}

function waitForToken(child: ReturnType<typeof spawn>, timeoutMs: number): Promise<string> {
  let buffer = ''
  return new Promise((done, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`等待 web 启动超时；输出：${buffer.slice(-1200)}`)),
      timeoutMs,
    )
    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString('utf8')
      const match = /dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=\S+)/.exec(buffer)
      if (match?.[1]) {
        clearTimeout(timer)
        child.stdout?.off('data', onData)
        done(match[1])
      }
    }
    child.stdout?.on('data', onData)
    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`web 进程提前退出（code=${String(code)}）：${buffer.slice(-1500)}`))
    })
  })
}

function stopChild(child: ReturnType<typeof spawn>): Promise<void> {
  if (child.exitCode !== null || child.killed) return Promise.resolve()
  return new Promise((done) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      done()
    }, 10_000)
    child.once('exit', () => {
      clearTimeout(timer)
      done()
    })
    child.kill('SIGTERM')
  })
}

function packagePath(): string {
  const explicit = process.env['FORGELOOP_ISOLATED_PACKAGE']?.trim()
  if (explicit) {
    const path = resolve(explicit)
    if (!existsSync(path)) fail(`候选包不存在：${path}`)
    return path
  }
  const dir = join(ROOT, 'packages/forgeloop/dist')
  const candidates = existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => /^forgeloop-dsh-.+\.tgz$/u.test(name))
        .map((name) => join(dir, name))
        .sort((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs)
    : []
  if (candidates.length === 0) {
    fail('没有候选安装包：先运行 `make package`，或设置 FORGELOOP_ISOLATED_PACKAGE')
  }
  return candidates[0] as string
}

function writeProject(dir: string): void {
  mkdirSync(join(dir, 'docs/product'), { recursive: true })
  writeFileSync(
    join(dir, 'README.md'),
    '# 隔离验证项目\n\n本目录由 scripts/ts/isolated-session-e2e.ts 临时创建，用于验证 ForgeLoop 会话与产品分析链路。\n',
  )
  writeFileSync(
    join(dir, 'docs/product/product.md'),
    '# 产品说明\n\n隔离验证项目：只有一个用于验证的示例页面，没有真实业务约束。\n',
  )
  writeFileSync(
    join(dir, 'package.json'),
    `${JSON.stringify({ name: 'forgeloop-isolated-project', private: true }, null, 2)}\n`,
  )
}

function configFor(projectDir: string, recordsRoot: string): Record<string, unknown> {
  return {
    project: PROJECT,
    projectPath: projectDir,
    recordsRoot,
    owner: 'isolated-e2e',
    pollSeconds: 1,
    autoAdvance: false,
    autonomy: {
      enabled: true,
      allowCodeCommit: false,
      allowAnySource: true,
      requireOwner: false,
      trustedSources: ['dsh-session:'],
      commitCheckCommand: [],
    },
    ...(FAILURE
      ? { agent: { provider: 'forgeloop-isolated-missing', model: 'missing', timeoutSeconds: 60 } }
      : {}),
  }
}

function sessionFile(home: string, sessionId: string): string | undefined {
  const sessions = join(home, 'sessions')
  if (!existsSync(sessions)) return undefined
  const dirName = sessionId.startsWith('session-') ? sessionId : `session-${sessionId}`
  for (const workspace of readdirSync(sessions)) {
    const file = join(sessions, workspace, dirName, 'session.v4.jsonl.zstd')
    if (existsSync(file)) return file
  }
  return undefined
}

interface RecordedEvent {
  readonly type: string
  readonly data?: Record<string, unknown>
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function readEvents(file: string): RecordedEvent[] {
  const text = zstdDecompressSync(readFileSync(file)).toString('utf8')
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as RecordedEvent)
}

async function waitForTurnEnd(home: string, sessionId: string): Promise<RecordedEvent[]> {
  const deadline = Date.now() + TIMEOUT_MS
  let last: RecordedEvent[] = []
  while (Date.now() < deadline) {
    const file = sessionFile(home, sessionId)
    if (file !== undefined) {
      try {
        last = readEvents(file)
        if (last.some((event) => event.type === 'turn/end')) return last
      } catch {
        // 文件可能在写入中被截断，下一轮重读。
      }
    }
    await sleep(2000)
  }
  const sessions = join(home, 'sessions')
  const listed = existsSync(sessions)
    ? readdirSync(sessions).slice(0, 10).join('、')
    : '（无 sessions 目录）'
  throw new Error(
    `等待回合结束超时；已看到事件：${last.map((event) => event.type).join('、') || '无'}；` +
      `会话目录：${listed}`,
  )
}

async function main(): Promise<void> {
  if (process.env['FORGELOOP_ISOLATED_E2E'] !== '1') {
    fail(
      '隔离会话验证需要显式 opt-in：FORGELOOP_ISOLATED_E2E=1 make isolated-session-e2e；' +
        (FAILURE
          ? '（失败路径不需要模型密钥）'
          : `成功路径还需要导出模型密钥 ${requiredKeyEnvs().join(' / ') || DEFAULT_KEY_ENV}`),
    )
  }
  if (!FAILURE) {
    const names = requiredKeyEnvs()
    if (names.length > 0 && !names.some((name) => (process.env[name] ?? '').trim() !== '')) {
      fail(
        `隔离 profile 需要模型密钥：请导出 ${
          names.length === 1 ? (names[0] as string) : `${names.join(' / ')} 之一`
        }（派生模板或本地 patch 声明的 apiKeyEnv；只用于临时宿主进程，不写入配置或记录）`,
      )
    }
  }
  const pkg = packagePath()
  const root = mkdtempSync(join(tmpdir(), 'forgeloop-isolated-'))
  const home = join(root, 'dsh-home')
  const projectDir = join(root, 'project')
  const recordsRoot = join(root, 'records')
  const configPath = join(root, 'forgeloop-config.json')
  mkdirSync(home, { recursive: true })
  mkdirSync(recordsRoot, { recursive: true })
  writeProject(projectDir)
  if (PATCH !== '' && !existsSync(resolve(PATCH))) {
    fail(`本地模型 patch 不存在：${resolve(PATCH)}（FORGELOOP_ISOLATED_PATCH）`)
  }
  const projectRealPath = realpathSync(projectDir)
  writeFileSync(configPath, `${JSON.stringify(configFor(projectRealPath, recordsRoot))}\n`, {
    mode: 0o600,
  })
  const env = { ...process.env, DSH_HOME: home, FORGELOOP_CONFIG: configPath }
  let child: ReturnType<typeof spawn> | undefined
  const checks: Check[] = []
  const check = (name: string, ok: boolean, detail: string): void => {
    checks.push({ name, ok, detail })
    if (!ok) fail(`${name}：${detail}`)
  }
  try {
    dshSync(['--profile', PROFILE, '--from-default-profile', 'web', '--dump-config'], env)
    dshSync(['plugin', '--profile', PROFILE, 'add', '--offline', pkg], env)
    const port = await freePort()
    const [command, argv] = dshCommand([
      '--profile',
      PROFILE,
      ...(PATCH === '' ? [] : ['--patch', resolve(PATCH)]),
      '--port',
      String(port),
      '--no-open',
    ])
    child = spawn(command, argv, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] })
    const log: string[] = []
    const appendLog = (chunk: Buffer): void => {
      log.push(chunk.toString('utf8'))
      writeFileSync(join(root, 'web.log'), log.join(''))
    }
    child.stdout?.on('data', appendLog)
    child.stderr?.on('data', appendLog)
    const tokenUrl = await waitForToken(child, 120_000)
    const base = new URL(tokenUrl).origin
    const credentials = join(home, '.credentials.yaml')
    if (!existsSync(credentials)) fail(`隔离 home 没有生成凭据文件：${credentials}`)
    const minted = mintSessionCookie({
      baseUrl: base,
      secret: readBrowserSecret(credentials),
      days: 1,
    })
    const headers = {
      cookie: `${minted.cookieName}=${minted.cookieValue}`,
      origin: base,
      'content-type': 'application/json',
    }
    const rpc = async (endpoint: string, args: Record<string, unknown>): Promise<unknown> => {
      const rpcId = randomUUID()
      const response = await fetch(`${base}/api/${endpoint}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          type: 'client-request',
          rpcId,
          method: endpoint,
          payload: { args },
        }),
      })
      const body = (await response.json().catch(() => null)) as {
        rpcId?: string
        result?: { ok?: boolean; value?: unknown; error?: { code?: string; message?: string } }
      } | null
      if (response.status !== 200 || body?.rpcId !== rpcId || body.result?.ok !== true) {
        fail(
          `RPC ${endpoint} 失败：HTTP ${response.status} ` +
            `${body?.result?.error?.code ?? ''} ${body?.result?.error?.message ?? ''}`.trim(),
        )
      }
      return body.result.value
    }
    const workspace = (await rpc('workspace/create', { request: { path: projectRealPath } })) as {
      workspace?: { workspaceId?: string }
    }
    const workspaceId = workspace.workspace?.workspaceId
    if (!workspaceId) fail('workspace/create 没有返回工作区身份')
    const created = (await rpc('session/create', {
      request: { workspaceId, agentPreset: 'forgeloop' },
    })) as { sessionId?: string }
    const sessionId = created.sessionId
    if (!sessionId) fail('session/create 没有返回会话身份')
    await rpc('session/prompt', {
      request: {
        requestId: randomUUID(),
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: REQUIREMENT }],
      },
    })
    const events = await waitForTurnEnd(home, sessionId)
    const intake = events.find((event) => event.type === 'plugin:forgeloop/intake')
    check('intake 事件写入会话', intake !== undefined, '缺少 plugin:forgeloop/intake')
    const reqId = textOf(intake?.data?.['reqId'])
    check('intake 事件带需求编号', reqId !== '', '事件没有 reqId')
    if (FAILURE) {
      const error = events.find((event) => event.type === 'plugin:forgeloop/error')
      const analysis = events.find((event) => event.type === 'plugin:forgeloop/analysis')
      check('分析失败写入错误事件', error !== undefined, '缺少 plugin:forgeloop/error')
      check(
        '错误事件属于分析阶段',
        error?.data?.['kind'] === 'analysis',
        `kind=${String(error?.data?.['kind'])}`,
      )
      check('错误事件带同一需求编号', textOf(error?.data?.['reqId']) === reqId, 'reqId 不一致')
      check('错误事件带真实原因', textOf(error?.data?.['message']).trim() !== '', '原因为空')
      check('失败时不追加成功分析事件', analysis === undefined, '同时存在 analysis 事件')
    } else {
      const analysis = events.find((event) => event.type === 'plugin:forgeloop/analysis')
      check('分析事件写入会话', analysis !== undefined, '缺少 plugin:forgeloop/analysis')
      check(
        '分析事件绑定同一需求',
        textOf(analysis?.data?.['reqId']) === reqId,
        `reqId=${String(analysis?.data?.['reqId'])}`,
      )
    }
    const projectsRoot = join(recordsRoot, 'projects')
    const projectDirs = existsSync(projectsRoot)
      ? readdirSync(projectsRoot).filter((name) =>
          existsSync(join(projectsRoot, name, 'records.sqlite')),
        )
      : []
    if (projectDirs.length !== 1) {
      fail(`隔离记录库应只有一个项目目录，实际：${projectDirs.join('、') || '无'}`)
    }
    const dbPath = join(projectsRoot, projectDirs[0] as string, 'records.sqlite')
    const db = new DatabaseSync(dbPath, { readOnly: true })
    const requirements = db
      .prepare('SELECT req_id, status, blocked_reason FROM requirements ORDER BY created_at')
      .all() as Array<{ req_id: string; status: string; blocked_reason: string }>
    db.close()
    check('原始输入只创建一条需求', requirements.length === 1, `实际 ${requirements.length} 条`)
    check(
      '需求身份与会话事件一致',
      requirements[0]?.req_id === reqId,
      `DB=${requirements[0]?.req_id ?? '无'} 事件=${reqId}`,
    )
    const expected = FAILURE ? 'analysis_failed' : 'specified'
    check(
      `需求状态为 ${expected}`,
      requirements[0]?.status === expected,
      `实际 ${requirements[0]?.status}`,
    )
    if (FAILURE) {
      check(
        '失败原因写入需求',
        (requirements[0]?.blocked_reason ?? '').includes('产品分析失败'),
        requirements[0]?.blocked_reason ?? '',
      )
    }
    const boardResponse = await fetch(`${base}/api/forgeloop/board`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ endpoint: 'session', sessionId }),
    })
    const boardBody = (await boardResponse.json().catch(() => null)) as {
      ok?: boolean
      value?: { requirements?: Array<{ reqId?: string; status?: string; blockedReason?: string }> }
      error?: { code?: string; message?: string }
    } | null
    if (boardResponse.status !== 200 || boardBody?.ok !== true) {
      fail(
        `看板请求失败：HTTP ${boardResponse.status} ` +
          `${boardBody?.error?.code ?? ''} ${boardBody?.error?.message ?? ''}`.trim(),
      )
    }
    const board = boardBody.value ?? {}
    const view = board.requirements?.[0]
    check('看板返回同一需求', view?.reqId === reqId, `看板 ${String(view?.reqId)}`)
    check('看板状态与记录一致', view?.status === expected, `看板 ${String(view?.status)}`)
    if (FAILURE) {
      check(
        '看板显示失败原因',
        (view?.blockedReason ?? '').includes('产品分析失败'),
        view?.blockedReason ?? '',
      )
    }
    process.stdout.write(
      `${JSON.stringify(
        {
          ok: true,
          mode: FAILURE ? 'failure' : 'success',
          package: pkg,
          sessionId,
          reqId,
          status: requirements[0]?.status,
          events: events.map((event) => event.type).filter((type) => type.startsWith('plugin:')),
          checks,
          ...(KEEP ? { root } : {}),
        },
        null,
        2,
      )}\n`,
    )
  } catch (error) {
    process.stderr.write(
      `[isolated-session-e2e] 失败：${error instanceof Error ? error.message : String(error)}\n`,
    )
    process.exitCode = 1
  } finally {
    if (child) await stopChild(child)
    if (KEEP) {
      process.stderr.write(`[isolated-session-e2e] 保留现场：${root}\n`)
    } else {
      rmSync(root, { recursive: true, force: true })
    }
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `[isolated-session-e2e] ${error instanceof Error ? error.message : String(error)}\n`,
  )
  process.exitCode = 1
})
