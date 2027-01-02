import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { isRecord, recordOf } from './support/runtime.ts'
import { selectedCredentials, writeVerificationCredentials } from './verification-credentials.ts'
import { httpSubmissionKind, type SubmissionKind } from './real-self-submit.ts'

type Request = (url: string, init: RequestInit) => Promise<Response>
type Failure = Exclude<SubmissionKind, 'receipt'> | 'configuration' | 'invalid_response'
type Result =
  { ok: true; kind: 'ok'; httpStatus: 200 } | { ok: false; kind: Failure; httpStatus?: number }

const routes = new Map([
  [
    'opendesign-go',
    { base: 'https://amr-link.open-design.ai/v1', key: 'FORGELOOP_TEST_OD_API_KEY' },
  ],
  [
    'opencode-go',
    { base: 'https://opencode.ai/inference/go/openai/v1', key: 'OPENCODE_GO_API_KEY' },
  ],
  ['deepseek', { base: 'https://api.deepseek.com', key: 'DEEPSEEK_API_KEY' }],
  [
    'qwen-token-plan-cn',
    {
      base: 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1',
      key: 'QWEN_TOKEN_PLAN_CN_API_KEY',
    },
  ],
])

function patchConfig(entries: readonly unknown[], id: string) {
  const matches = entries.filter(isRecord).filter((entry) => entry['id'] === id)
  if (matches.length !== 1) throw new Error('模型配置缺失或重复')
  return recordOf(matches[0]?.['config'])
}

function verifyProvider(provider: string, cfg: Record<string, unknown>, base: string) {
  if (cfg['api'] !== undefined && cfg['api'] !== 'openai-completions')
    throw new Error('不兼容的模型协议')
  if (provider === 'opendesign-go' && cfg['baseURL'] === undefined) throw new Error('缺少模型地址')
  if (
    (cfg['baseURL'] ?? base) !== base ||
    ['baseUrl', 'apiKey', 'headers'].some((field) => field in cfg)
  )
    throw new Error('不允许的模型地址或鉴权覆盖')
}

function verifyReasoning(effort: unknown, supported: unknown) {
  if (effort === undefined || effort === 'off') return
  if (
    typeof effort !== 'string' ||
    !isRecord(supported) ||
    !Object.hasOwn(supported, effort) ||
    typeof supported[effort] !== 'string'
  ) {
    throw new Error('当前自定义模型未声明指定的推理档位')
  }
}

function validatePatch(
  path: string,
  provider: string,
  model: string,
  route: { base: string; key: string },
) {
  const data: unknown = parse(readFileSync(path, 'utf8'), { maxAliasCount: 0 })
  if (!Array.isArray(data)) throw new Error('模型配置格式异常')
  const defaults = patchConfig(data, 'agent-default-model')
  const providers = recordOf(patchConfig(data, 'llm-pi-ai')['providers'])
  const cfg = recordOf(providers[provider])
  if (
    defaults['provider'] !== provider ||
    defaults['model'] !== model ||
    cfg['apiKeyEnv'] !== route.key
  )
    throw new Error('模型路由不一致')
  verifyProvider(provider, cfg, route.base)
  const models = cfg['models']
  if (!Array.isArray(models)) throw new Error('缺少模型列表')
  const selected = models.filter(isRecord).filter((entry) => entry['id'] === model)
  if (selected.length !== 1 || !selected[0]) throw new Error('未配置指定模型')
  const entry = selected[0]
  if (provider === 'opendesign-go')
    verifyReasoning(defaults['reasoningEffort'], entry['reasoningEfforts'])
  if (
    ['apiKeyEnv', 'apiKey', 'api', 'baseUrl', 'baseURL', 'headers'].some((field) => field in entry)
  )
    throw new Error('不允许的模型路由覆盖')
}

function resolveTarget(env: NodeJS.ProcessEnv) {
  const provider = env['FORGELOOP_REAL_SELF_AGENT_PROVIDER']?.trim() ?? ''
  const model = env['FORGELOOP_REAL_SELF_AGENT_MODEL']?.trim() ?? ''
  const route = routes.get(provider)
  const path = env['FORGELOOP_REAL_MODEL_PATCH']?.trim() ?? ''
  if (!route || !model || !path) throw new Error('缺少模型配置')
  const host = new URL(route.base).hostname
  if (
    env['FORGELOOP_MODEL_HOSTS']?.split(',').includes(host) !== true ||
    env['FORGELOOP_VERIFICATION_KEY_NAMES']?.split(',').includes(route.key) !== true
  )
    throw new Error('路由与验收容器不一致')
  validatePatch(path, provider, model, route)
  const key = selectedCredentials([route.key], env)[route.key]
  if (key === undefined) throw new Error('缺少验收密钥')
  return { provider, url: route.base + '/chat/completions', model, key, keyName: route.key }
}

export function writeSelfCredentials(homes: readonly string[], env: NodeJS.ProcessEnv) {
  const { keyName } = resolveTarget(env)
  for (const home of homes) writeVerificationCredentials(home, [keyName], env)
}

async function completion(response: Response): Promise<boolean> {
  const reader = response.body?.getReader()
  if (!reader) return false
  const parts: Uint8Array[] = []
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > 65536) return false
      parts.push(value)
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  let data: unknown
  try {
    data = JSON.parse(Buffer.concat(parts).toString('utf8'))
  } catch {
    return false
  }
  if (!isRecord(data) || data['error'] != null || !Array.isArray(data['choices'])) return false
  const choice: unknown = data['choices'][0]
  if (!isRecord(choice) || !['length', 'stop'].includes(String(choice['finish_reason'])))
    return false
  const message = choice['message']
  return (
    isRecord(message) &&
    message['role'] === 'assistant' &&
    (typeof message['content'] === 'string' || typeof message['reasoning_content'] === 'string')
  )
}

async function requestModel(env: NodeJS.ProcessEnv, send: Request): Promise<Result> {
  let target
  try {
    target = resolveTarget(env)
  } catch {
    return { ok: false, kind: 'configuration' }
  }
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + target.key,
  }
  if (target.provider === 'opencode-go') {
    headers['User-Agent'] = 'ForgeLoop (model preflight)'
    headers['x-opencode-session'] = randomUUID()
  }
  const signal = AbortSignal.timeout(12000)
  try {
    const response = await send(target.url, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers,
      body: JSON.stringify({
        model: target.model,
        max_tokens: 1,
        stream: false,
        messages: [{ role: 'user', content: 'Hi' }],
      }),
    })
    const httpStatus = response.status
    if (httpStatus !== 200) {
      await response.body?.cancel().catch(() => undefined)
      return {
        ok: false,
        kind:
          httpStatus >= 400 && httpStatus <= 599
            ? httpSubmissionKind(httpStatus)
            : 'invalid_response',
        httpStatus,
      }
    }
    return (await completion(response))
      ? { ok: true, kind: 'ok', httpStatus }
      : { ok: false, kind: 'invalid_response', httpStatus }
  } catch (error) {
    return {
      ok: false,
      kind:
        signal.aborted || (error instanceof Error && error.name === 'TimeoutError')
          ? 'timeout'
          : 'network',
    }
  }
}

export async function runSelfModelPreflight(
  reports: string,
  env: NodeJS.ProcessEnv,
  send: Request = fetch,
) {
  const start = performance.now()
  const result = await requestModel(env, send)
  const receipt = {
    ...result,
    stage: 'model_preflight',
    durationMs: Math.round(performance.now() - start),
    at: new Date().toISOString(),
  }
  mkdirSync(reports, { recursive: true })
  writeFileSync(join(reports, 'model-availability.json'), JSON.stringify(receipt) + '\n')
  if (!receipt.ok) {
    const suffix =
      receipt.httpStatus === undefined ? '' : '（HTTP ' + String(receipt.httpStatus) + '）'
    const failure = '模型可用性预检失败：' + receipt.kind + suffix
    writeFileSync(
      join(reports, 'real-self-e2e.json'),
      JSON.stringify({ mode: 'real-self-e2e', failures: [failure] }) + '\n',
    )
  }
  return receipt
}
