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
import {
  credentialSourceAvailable,
  credentialsSourcePath,
  seedCredentialsInto,
} from '../../packages/forgeloop/src/runtime/credentials-seed.ts'
import {
  arrayFieldOf,
  isRecord,
  recordFieldOf,
  recordOf,
  requireValue,
  stringFieldOf,
} from './support/runtime.ts'

function envValue(name: string): string | undefined {
  const raw = process.env[name]?.trim()
  return raw === undefined || raw === '' ? undefined : raw
}

function envText(name: string, fallback: string): string {
  return envValue(name) ?? fallback
}

type Child = ReturnType<typeof spawn>
type Checker = (name: string, ok: boolean, detail: string) => void

const ROOT = resolve(import.meta.dirname, '../..')
const PROFILE = envText('FORGELOOP_ISOLATED_PROFILE', 'forgeloop-isolated')
const PROJECT = 'forgeloop-isolated'
const REQUIREMENT = envText(
  'FORGELOOP_ISOLATED_REQUIREMENT',
  '度量标签页的指标增加支持历史数据对比，支持使用折线图查看历史数据变化',
)
const FAILURE = process.env['FORGELOOP_ISOLATED_FAILURE'] === '1'
const KEEP = process.env['FORGELOOP_ISOLATED_KEEP'] === '1'
const TIMEOUT_MS = Number(process.env['FORGELOOP_ISOLATED_TIMEOUT_MS'] ?? 900_000)
const PATCH = envValue('FORGELOOP_ISOLATED_PATCH') ?? ''
const AGENT_PROVIDER = envValue('FORGELOOP_ISOLATED_AGENT_PROVIDER') ?? ''
const AGENT_MODEL = envValue('FORGELOOP_ISOLATED_AGENT_MODEL') ?? ''
/** 派生模板兜底模型 deepseek-official/deepseek-flash 的密钥；有本地 patch 时按 patch 声明。 */
const DEFAULT_KEY_ENV = 'DEEPSEEK_API_KEY'

function requiredKeyEnvs(): string[] {
  if (PATCH === '') return [DEFAULT_KEY_ENV]
  const names = [
    ...readFileSync(resolve(PATCH), 'utf8').matchAll(/apiKeyEnv:\s*([A-Z0-9_]+)/gu),
  ].map((match) => requireValue(match[1]))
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
      server.close(() => {
        done(port)
      })
    })
  })
}

function dshCommand(args: string[]): [string, string[]] {
  const explicit = envValue('FORGELOOP_DSH_CLI')
  if (explicit !== undefined) return [process.execPath, [explicit, ...args]]
  const install = envValue('DSH_INSTALL_DIR')
  if (install !== undefined) {
    const built = join(install, 'lib', 'bin.js')
    if (existsSync(built)) return [process.execPath, [built, ...args]]
  }
  return [envText('FORGELOOP_DSH', 'dsh'), args]
}

function dshSync(args: string[], env: NodeJS.ProcessEnv): void {
  const [command, argv] = dshCommand(args)
  const result = spawnSync(command, argv, { cwd: ROOT, env, encoding: 'utf8', timeout: 300_000 })
  if (result.status !== 0) {
    fail(`dsh ${args.join(' ')} 失败：${(result.stderr || result.stdout).slice(-1500)}`)
  }
}

function waitForToken(child: Child, timeoutMs: number): Promise<string> {
  let buffer = ''
  return new Promise((done, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`等待 web 启动超时；输出：${buffer.slice(-1200)}`))
    }, timeoutMs)
    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString('utf8')
      const match = /dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=\S+)/.exec(buffer)
      const token = match?.[1]
      if (token !== undefined && token !== '') {
        clearTimeout(timer)
        child.stdout?.off('data', onData)
        done(token)
      }
    }
    child.stdout?.on('data', onData)
    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`web 进程提前退出（code=${String(code)}）：${buffer.slice(-1500)}`))
    })
  })
}

function stopChild(child: Child): Promise<void> {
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
  const explicit = envValue('FORGELOOP_ISOLATED_PACKAGE')
  if (explicit !== undefined) {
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
  return requireValue(candidates[0])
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
      : AGENT_PROVIDER === ''
        ? {}
        : {
            agent: {
              provider: AGENT_PROVIDER,
              model: AGENT_MODEL,
              timeoutSeconds: 300,
            },
          }),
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

function eventField(event: RecordedEvent | undefined, key: string): unknown {
  const data = event?.data
  return data === undefined ? undefined : data[key]
}

function eventOf(value: unknown): RecordedEvent {
  const record = isRecord(value) ? value : {}
  const type = textOf(record['type'])
  const data = record['data']
  return isRecord(data) ? { type, data } : { type }
}

function parseEventLine(line: string): RecordedEvent {
  const parsed: unknown = JSON.parse(line)
  return eventOf(parsed)
}

function readEvents(file: string): RecordedEvent[] {
  const text = zstdDecompressSync(readFileSync(file)).toString('utf8')
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => parseEventLine(line))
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

interface Site {
  readonly pkg: string
  readonly root: string
  readonly home: string
  readonly recordsRoot: string
  readonly projectRealPath: string
  readonly env: NodeJS.ProcessEnv
}

interface Probe {
  readonly base: string
  readonly headers: Record<string, string>
}

interface SessionInfo {
  readonly sessionId: string
  readonly reqId: string
}

interface RequirementRow {
  readonly reqId: string
  readonly status: string
  readonly blockedReason: string
}

interface RunOutcome {
  readonly pkg: string
  readonly root: string
  readonly session: SessionInfo
  readonly events: readonly RecordedEvent[]
  readonly requirements: readonly RequirementRow[]
  readonly checks: readonly Check[]
}

function requireOptIn(): void {
  if (process.env['FORGELOOP_ISOLATED_E2E'] !== '1') {
    fail(
      '隔离会话验证需要显式 opt-in：FORGELOOP_ISOLATED_E2E=1 make isolated-session-e2e；' +
        (FAILURE
          ? '（失败路径不需要模型密钥）'
          : `成功路径还需要导出模型密钥 ${requiredKeyEnvs().join(' / ') || DEFAULT_KEY_ENV}`),
    )
  }
  if (FAILURE) return
  const names = requiredKeyEnvs()
  if (!credentialSourceAvailable(process.env, names)) {
    fail(
      `隔离 profile 需要模型认证：请导出 ${
        names.length === 1 ? requireValue(names[0]) : `${names.join(' / ')} 之一`
      }，或确保正式 DSH 凭据库 ${credentialsSourcePath()} 可用（隔离实例会复制只读副本）`,
    )
  }
}

function createSite(pkg: string): Site {
  const root = mkdtempSync(join(tmpdir(), 'forgeloop-isolated-'))
  const home = join(root, 'dsh-home')
  const projectDir = join(root, 'project')
  const recordsRoot = join(root, 'records')
  const configPath = join(root, 'forgeloop-config.json')
  mkdirSync(home, { recursive: true })
  const seeded = seedCredentialsInto({ home })
  if (seeded.copied) process.stdout.write(`[isolated-session-e2e] 已复制正式凭据副本用于隔离认证\n`)
  mkdirSync(recordsRoot, { recursive: true })
  writeProject(projectDir)
  if (PATCH !== '' && !existsSync(resolve(PATCH))) {
    fail(`本地模型 patch 不存在：${resolve(PATCH)}（FORGELOOP_ISOLATED_PATCH）`)
  }
  const projectRealPath = realpathSync(projectDir)
  writeFileSync(configPath, `${JSON.stringify(configFor(projectRealPath, recordsRoot))}\n`, {
    mode: 0o600,
  })
  return {
    pkg,
    root,
    home,
    recordsRoot,
    projectRealPath,
    env: { ...process.env, DSH_HOME: home, FORGELOOP_CONFIG: configPath },
  }
}

function makeChecker(checks: Check[]): Checker {
  return (name, ok, detail) => {
    checks.push({ name, ok, detail })
    if (!ok) fail(`${name}：${detail}`)
  }
}

async function launchWeb(site: Site): Promise<Child> {
  dshSync(['--profile', PROFILE, '--from-default-profile', 'web', '--dump-config'], site.env)
  dshSync(['plugin', '--profile', PROFILE, 'add', '--offline', site.pkg], site.env)
  const port = await freePort()
  const [command, argv] = dshCommand([
    '--profile',
    PROFILE,
    ...(PATCH === '' ? [] : ['--patch', resolve(PATCH)]),
    '--port',
    String(port),
    '--no-open',
  ])
  return spawn(command, argv, { cwd: ROOT, env: site.env, stdio: ['ignore', 'pipe', 'pipe'] })
}

async function connectWeb(site: Site, child: Child): Promise<Probe> {
  const log: string[] = []
  const appendLog = (chunk: Buffer): void => {
    log.push(chunk.toString('utf8'))
    writeFileSync(join(site.root, 'web.log'), log.join(''))
  }
  child.stdout?.on('data', appendLog)
  child.stderr?.on('data', appendLog)
  const tokenUrl = await waitForToken(child, 120_000)
  const base = new URL(tokenUrl).origin
  const credentials = join(site.home, '.credentials.yaml')
  if (!existsSync(credentials)) fail(`隔离 home 没有生成凭据文件：${credentials}`)
  const minted = mintSessionCookie({
    baseUrl: base,
    secret: readBrowserSecret(credentials),
    days: 1,
  })
  return {
    base,
    headers: {
      cookie: `${minted.cookieName}=${minted.cookieValue}`,
      origin: base,
      'content-type': 'application/json',
    },
  }
}

async function rpc(
  probe: Probe,
  endpoint: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const rpcId = randomUUID()
  const response = await fetch(`${probe.base}/api/${endpoint}`, {
    method: 'POST',
    headers: probe.headers,
    body: JSON.stringify({
      type: 'client-request',
      rpcId,
      method: endpoint,
      payload: { args },
    }),
  })
  const body = recordOf(requireValue(await response.json().catch(() => null)), 'RPC 响应')
  const result = recordOf(requireValue(body['result']), 'RPC result')
  if (response.status !== 200 || body['rpcId'] !== rpcId || result['ok'] !== true) {
    const error = recordOf(requireValue(result['error']), 'RPC error')
    fail(
      `RPC ${endpoint} 失败：HTTP ${response.status} ` +
        `${textOf(error['code'])} ${textOf(error['message'])}`.trim(),
    )
  }
  return result['value']
}

async function openSession(probe: Probe, projectRealPath: string): Promise<string> {
  const workspace = requireValue(
    await rpc(probe, 'workspace/create', { request: { path: projectRealPath } }),
  )
  const workspaceId = stringFieldOf(recordFieldOf(workspace, 'workspace'), 'workspaceId')
  if (workspaceId === '') fail('workspace/create 没有返回工作区身份')
  const created = requireValue(
    await rpc(probe, 'session/create', {
      request: { workspaceId, agentPreset: 'forgeloop' },
    }),
  )
  const sessionId = stringFieldOf(created, 'sessionId')
  if (sessionId === '') fail('session/create 没有返回会话身份')
  await rpc(probe, 'session/prompt', {
    request: {
      requestId: randomUUID(),
      sessionId,
      mode: 'queue',
      content: [{ type: 'text', text: REQUIREMENT }],
    },
  })
  return sessionId
}

function assertSessionEvents(events: readonly RecordedEvent[], check: Checker): string {
  const intake = events.find((event) => event.type === 'plugin:forgeloop/intake')
  check('intake 事件写入会话', intake !== undefined, '缺少 plugin:forgeloop/intake')
  const reqId = textOf(eventField(intake, 'reqId'))
  check('intake 事件带需求编号', reqId !== '', '事件没有 reqId')
  if (FAILURE) {
    const error = events.find((event) => event.type === 'plugin:forgeloop/error')
    const analysis = events.find((event) => event.type === 'plugin:forgeloop/analysis')
    check('分析失败写入错误事件', error !== undefined, '缺少 plugin:forgeloop/error')
    check(
      '错误事件属于分析阶段',
      eventField(error, 'kind') === 'analysis',
      `kind=${textOf(eventField(error, 'kind'))}`,
    )
    check('错误事件带同一需求编号', textOf(eventField(error, 'reqId')) === reqId, 'reqId 不一致')
    check('错误事件带真实原因', textOf(eventField(error, 'message')).trim() !== '', '原因为空')
    check('失败时不追加成功分析事件', analysis === undefined, '同时存在 analysis 事件')
  } else {
    const analysis = events.find((event) => event.type === 'plugin:forgeloop/analysis')
    check('分析事件写入会话', analysis !== undefined, '缺少 plugin:forgeloop/analysis')
    check(
      '分析事件绑定同一需求',
      textOf(eventField(analysis, 'reqId')) === reqId,
      `reqId=${textOf(eventField(analysis, 'reqId'))}`,
    )
  }
  return reqId
}

function acceptableStatuses(): readonly string[] {
  // 真实模型对隔离需求提出澄清是合法结果：分析成功但需求停在 awaiting_clarification。
  return FAILURE ? ['analysis_failed'] : ['specified', 'awaiting_clarification']
}

function expectedStatusLabel(): string {
  return acceptableStatuses().join(' 或 ')
}

function requirementRowOf(row: Record<string, unknown>): RequirementRow {
  return {
    reqId: textOf(row['req_id']),
    status: textOf(row['status']),
    blockedReason: textOf(row['blocked_reason']),
  }
}

function loadRequirements(recordsRoot: string): readonly RequirementRow[] {
  const projectsRoot = join(recordsRoot, 'projects')
  const projectDirs = existsSync(projectsRoot)
    ? readdirSync(projectsRoot).filter((name) =>
        existsSync(join(projectsRoot, name, 'records.sqlite')),
      )
    : []
  if (projectDirs.length !== 1) {
    fail(`隔离记录库应只有一个项目目录，实际：${projectDirs.join('、') || '无'}`)
  }
  const dbPath = join(projectsRoot, requireValue(projectDirs[0]), 'records.sqlite')
  const db = new DatabaseSync(dbPath, { readOnly: true })
  const rows = db
    .prepare('SELECT req_id, status, blocked_reason FROM requirements ORDER BY created_at')
    .all()
  db.close()
  return rows.map((row) => requirementRowOf(row))
}

function assertRequirement(
  requirements: readonly RequirementRow[],
  session: SessionInfo,
  check: Checker,
): void {
  check('原始输入只创建一条需求', requirements.length === 1, `实际 ${requirements.length} 条`)
  const row: RequirementRow | undefined = requirements[0]
  check(
    '需求身份与会话事件一致',
    row?.reqId === session.reqId,
    `DB=${row?.reqId ?? '无'} 事件=${session.reqId}`,
  )
  check(
    `需求状态为 ${expectedStatusLabel()}`,
    acceptableStatuses().includes(row?.status ?? ''),
    `实际 ${row?.status}`,
  )
  if (FAILURE) {
    check(
      '失败原因写入需求',
      (row?.blockedReason ?? '').includes('产品分析失败'),
      row?.blockedReason ?? '',
    )
  }
}

async function assertBoard(probe: Probe, session: SessionInfo, check: Checker): Promise<void> {
  const response = await fetch(`${probe.base}/api/forgeloop/board`, {
    method: 'POST',
    headers: probe.headers,
    body: JSON.stringify({ endpoint: 'session', sessionId: session.sessionId }),
  })
  const body = recordOf(requireValue(await response.json().catch(() => null)), '看板响应')
  if (response.status !== 200 || body['ok'] !== true) {
    const error = recordOf(requireValue(body['error']), '看板错误')
    fail(
      `看板请求失败：HTTP ${response.status} ` +
        `${textOf(error['code'])} ${textOf(error['message'])}`.trim(),
    )
  }
  const value = body['value']
  const board: Record<string, unknown> = isRecord(value) ? value : {}
  const views = arrayFieldOf(board, 'requirements')
  const view = views.length > 0 ? recordOf(views[0], '看板需求') : undefined
  check('看板返回同一需求', view?.['reqId'] === session.reqId, `看板 ${textOf(view?.['reqId'])}`)
  check(
    '看板状态与记录一致',
    acceptableStatuses().includes(textOf(view?.['status'])),
    `看板 ${textOf(view?.['status'])}`,
  )
  if (FAILURE) {
    check(
      '看板显示失败原因',
      textOf(view?.['blockedReason']).includes('产品分析失败'),
      textOf(view?.['blockedReason']),
    )
  }
}

function reportOutcome(outcome: RunOutcome): void {
  process.stdout.write(
    `${JSON.stringify(
      {
        ok: true,
        mode: FAILURE ? 'failure' : 'success',
        package: outcome.pkg,
        sessionId: outcome.session.sessionId,
        reqId: outcome.session.reqId,
        status: outcome.requirements[0]?.status,
        events: outcome.events
          .map((event) => event.type)
          .filter((type) => type.startsWith('plugin:')),
        checks: outcome.checks,
        ...(KEEP ? { root: outcome.root } : {}),
      },
      null,
      2,
    )}\n`,
  )
}

async function runIsolated(site: Site): Promise<void> {
  const child = await launchWeb(site)
  try {
    const probe = await connectWeb(site, child)
    const checks: Check[] = []
    const check = makeChecker(checks)
    const sessionId = await openSession(probe, site.projectRealPath)
    const events = await waitForTurnEnd(site.home, sessionId)
    const session: SessionInfo = { sessionId, reqId: assertSessionEvents(events, check) }
    const requirements = loadRequirements(site.recordsRoot)
    assertRequirement(requirements, session, check)
    await assertBoard(probe, session, check)
    reportOutcome({ pkg: site.pkg, root: site.root, session, events, requirements, checks })
  } finally {
    await stopChild(child)
  }
}

async function main(): Promise<void> {
  requireOptIn()
  const pkg = packagePath()
  const site = createSite(pkg)
  try {
    await runIsolated(site)
  } catch (error) {
    process.stderr.write(
      `[isolated-session-e2e] 失败：${error instanceof Error ? error.message : String(error)}\n`,
    )
    process.exitCode = 1
  } finally {
    if (KEEP) {
      process.stderr.write(`[isolated-session-e2e] 保留现场：${site.root}\n`)
    } else {
      rmSync(site.root, { recursive: true, force: true })
    }
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `[isolated-session-e2e] ${error instanceof Error ? error.message : String(error)}\n`,
  )
  process.exitCode = 1
})
