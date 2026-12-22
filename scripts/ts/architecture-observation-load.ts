import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { request, type APIRequestContext } from 'playwright-core'
import { readSession } from './web-credential.ts'
import { webRpc } from './web-rpc.ts'
import { isRecord } from './support/runtime.ts'
import type {
  ObservationBatch,
  ObservationSample,
} from '../../packages/forgeloop/src/domain/architecture-observations.js'

const origin = 'http://127.0.0.1:3080'
const deadlineMs = 250
const repetitions = 4
const plateaus = [1, 2, 4] as const

function ownedRoot(raw: unknown, expected: string): boolean {
  if (typeof raw !== 'string') return false
  try {
    return realpathSync(raw) === expected
  } catch {
    return false
  }
}

async function board(context: APIRequestContext, id: string) {
  const response = await context.post('/api/forgeloop/board', {
    data: { endpoint: 'board', limit: 1, sessionId: id },
  })
  try {
    if (response.status() !== 200) return undefined
    const raw: unknown = await response.json()
    return isRecord(raw) && raw['ok'] === true && isRecord(raw['value']) ? raw['value'] : undefined
  } finally {
    await response.dispose()
  }
}

async function route(context: APIRequestContext, root: string) {
  const response = await webRpc(context, 'session/list', { _request: {} })
  const items = isRecord(response) ? response['items'] : null
  if (!Array.isArray(items)) throw new Error('本机宿主没有返回项目会话')
  const sessions = (items satisfies unknown[])
    .filter(isRecord)
    .filter(
      (item) =>
        item['blank'] !== true &&
        item['origin'] !== 'subagent' &&
        item['origin'] !== 'side' &&
        ownedRoot(item['cwd'], root),
    )
    .sort((left, right) => Number(right['updatedAt']) - Number(left['updatedAt']))
  for (const session of sessions.slice(0, 8)) {
    const id = session['sessionId']
    if (typeof id !== 'string') continue
    const value = await board(context, id)
    const build = value?.['build']
    const client = isRecord(build) ? build['clientSha256'] : undefined
    if (typeof client === 'string' && /^[a-f0-9]{64}$/.test(client)) return { id, client }
  }
  throw new Error('在只读会话中没有找到可核验的 ForgeLoop 项目看板')
}

async function sampled(context: APIRequestContext, id: string) {
  const started = performance.now()
  try {
    const result = await board(context, id)
    return { ok: result !== undefined, elapsed: performance.now() - started }
  } catch {
    return { ok: false, elapsed: performance.now() - started }
  }
}

async function exercise(
  context: APIRequestContext,
  target: { id: string; client: string },
): Promise<ObservationBatch[]> {
  const from = new Date().toISOString()
  const load: ObservationSample[] = []
  const service: ObservationSample[] = []
  for (const concurrency of plateaus) {
    const started = performance.now()
    let successful = 0
    for (let wave = 0; wave < repetitions; wave += 1) {
      const samples = await Promise.all(
        Array.from({ length: concurrency }, () => sampled(context, target.id)),
      )
      for (const [index, sample] of samples.entries()) {
        if (sample.ok) successful += 1
        service.push({
          id: concurrency + '/' + wave + '/' + index,
          at: new Date().toISOString(),
          values: { succeeded: Number(sample.ok && sample.elapsed <= deadlineMs), eligible: 1 },
        })
      }
    }
    const elapsedSeconds = (performance.now() - started) / 1000
    load.push({
      id: String(concurrency),
      at: new Date().toISOString(),
      values: { observedRps: successful / elapsedSeconds, testedConcurrency: concurrency },
    })
  }
  const to = new Date().toISOString()
  const ref = '本机 DSH Web / 只读 board / client ' + target.client + ' / 4 轮每档 / ' + from
  return [
    {
      metric: 'scalability',
      cohort: '短时样本 / 看板并发 1、2、4',
      from,
      to,
      source: { kind: 'scenario', ref },
      completeness: 'partial',
      samples: load,
    },
    {
      metric: 'availability',
      cohort: '本机看板只读演练 / 响应上限 250 ms',
      from,
      to,
      source: { kind: 'scenario', ref },
      completeness: 'partial',
      samples: service,
    },
  ]
}

const session = readSession(process.argv[2] ?? '.cache/web-auth/session.json')
if (session.baseUrl !== origin) throw new Error('只测量本机 127.0.0.1:3080 的读看板路径')
const context = await request.newContext({
  baseURL: origin,
  timeout: 2500,
  extraHTTPHeaders: { origin, cookie: session.cookieName + '=' + session.cookieValue },
})
try {
  const target = await route(context, realpathSync(resolve(process.argv[3] ?? process.cwd())))
  const observations = await exercise(context, target)
  console.log(JSON.stringify({ schemaVersion: 1, observations }))
} finally {
  await context.dispose()
}
