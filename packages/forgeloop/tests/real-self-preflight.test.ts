import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, statSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  runSelfModelPreflight,
  writeSelfCredentials,
} from '../../../scripts/ts/real-self-preflight.ts'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

it('writes only the selected key into fresh isolated homes and preserves existing credentials', () => {
  const { dir, env } = fixture()
  const home = mkdtempSync(join(dir, 'isolated-'))
  const file = join(home, '.credentials.yaml')
  const mixed = {
    ...env,
    FORGELOOP_VERIFICATION_KEY_NAMES: 'FORGELOOP_TEST_OD_API_KEY,OPENCODE_GO_API_KEY',
    OPENCODE_GO_API_KEY: 'unrelated',
  }
  writeSelfCredentials([home], mixed)
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
    version: 1,
    records: {},
    refs: { FORGELOOP_TEST_OD_API_KEY: key },
  })
  if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
  expect(() =>
    writeSelfCredentials([home], { ...mixed, FORGELOOP_TEST_OD_API_KEY: 'new' }),
  ).toThrow(/EEXIST/)
  expect(readFileSync(file, 'utf8')).toContain(key)
})

it('does not fall back to an ambient credential file for a missing route key', () => {
  const { dir, env } = fixture()
  const home = mkdtempSync(join(dir, 'empty-'))
  delete env['FORGELOOP_TEST_OD_API_KEY']
  env['FORGELOOP_VERIFICATION_CREDENTIALS'] = join(dir, 'ambient')
  writeFileSync(env['FORGELOOP_VERIFICATION_CREDENTIALS'], 'private')
  expect(() => writeSelfCredentials([home], env)).toThrow(/密钥/)
  expect(existsSync(join(home, '.credentials.yaml'))).toBe(false)
})

const endpoint = 'https://amr-link.open-design.ai/v1'
const model = 'deepseek-v4.1-flash-1214'
const key = 'SYNTHETIC_SECRET_DO_NOT_STORE'
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'fl-entry-probe-'))
  dirs.push(dir)
  const patch = join(dir, 'fixture.yml')
  const yaml = [
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    '      opendesign-go:',
    '        apiKeyEnv: FORGELOOP_TEST_OD_API_KEY',
    '        api: openai-completions',
    '        baseURL: ' + endpoint,
    '        models:',
    '          - id: ' + model,
    '- id: agent-default-model',
    '  config:',
    '    provider: opendesign-go',
    '    model: ' + model,
  ].join('\n')
  writeFileSync(patch, yaml)
  const env: NodeJS.ProcessEnv = {
    FORGELOOP_REAL_MODEL_PATCH: patch,
    FORGELOOP_REAL_SELF_AGENT_PROVIDER: 'opendesign-go',
    FORGELOOP_REAL_SELF_AGENT_MODEL: model,
    FORGELOOP_MODEL_HOSTS: 'amr-link.open-design.ai',
    FORGELOOP_VERIFICATION_KEY_NAMES: 'FORGELOOP_TEST_OD_API_KEY',
    FORGELOOP_TEST_OD_API_KEY: key,
  }
  return { dir, env, patch, yaml }
}
const ok = () =>
  Response.json({
    choices: [{ message: { role: 'assistant', content: 'O' }, finish_reason: 'length' }],
  })

it('refuses unsupported custom reasoning settings before billing and accepts a declared effort', async () => {
  const { dir, env, patch, yaml } = fixture()
  const high = yaml + '\n    reasoningEffort: high\n'
  let calls = 0
  const send = () => {
    calls++
    return Promise.resolve(ok())
  }
  writeFileSync(patch, high)
  expect(await runSelfModelPreflight(dir, env, send)).toMatchObject({
    ok: false,
    kind: 'configuration',
  })
  expect(calls).toBe(0)
  writeFileSync(
    patch,
    high.replace(
      '          - id: ' + model,
      '          - id: ' + model + '\n            reasoningEfforts: {high: high}',
    ),
  )
  expect((await runSelfModelPreflight(dir, env, send)).ok).toBe(true)
  expect(calls).toBe(1)
})

it('allows a one-token reasoning reply and rejects an oversized response', async () => {
  const { dir, env } = fixture()
  const answer = {
    choices: [
      {
        message: { role: 'assistant', content: null, reasoning_content: 'A' },
        finish_reason: 'length',
      },
    ],
  }
  const first = await runSelfModelPreflight(dir, env, () => Promise.resolve(Response.json(answer)))
  expect(first.ok).toBe(true)
  const bad = await runSelfModelPreflight(dir, env, () =>
    Promise.resolve(Response.json({ ...answer, x: 'x'.repeat(66000) })),
  )
  expect(bad).toMatchObject({ ok: false, kind: 'invalid_response' })
})

it('blocks a second provider address, inline overrides and ambiguous model entries', async () => {
  const { dir, env, patch, yaml } = fixture()
  const poisoned = [
    yaml.replace(endpoint, 'https://opencode.ai/inference/go/openai/v1'),
    yaml.replace('        api:', '        apiKey: inline-secret\n        api:'),
    yaml.replace(
      '          - id: ' + model,
      '          - id: ' + model + '\n            baseURL: https://other.invalid',
    ),
    yaml.replace(
      '          - id: ' + model,
      '          - id: ' + model + '\n          - id: ' + model,
    ),
    yaml + '\n' + yaml,
  ]
  let calls = 0
  for (const cfg of poisoned) {
    writeFileSync(patch, cfg)
    const result = await runSelfModelPreflight(dir, env, () => {
      calls++
      return Promise.resolve(ok())
    })
    expect(result.kind).toBe('configuration')
  }
  expect(calls).toBe(0)
})

it('probes only the selected route once with one output token and no project prompt', async () => {
  const { dir, env } = fixture()
  const calls: { url: string; init: RequestInit }[] = []
  const result = await runSelfModelPreflight(dir, env, (url, init) => {
    calls.push({ url, init })
    return Promise.resolve(ok())
  })
  expect(result).toMatchObject({ ok: true, kind: 'ok', httpStatus: 200 })
  expect(calls).toHaveLength(1)
  const call = calls[0]
  expect(call?.url).toBe(endpoint + '/chat/completions')
  expect(call?.init).toMatchObject({ method: 'POST', redirect: 'error' })
  expect(call?.init.signal).toBeInstanceOf(AbortSignal)
  const headers = new Headers(call?.init.headers)
  expect(headers.get('authorization')).toBe('Bearer ' + key)
  expect(headers.has('x-opencode-session')).toBe(false)
  expect(headers.has('user-agent')).toBe(false)
  expect(JSON.parse(String(call?.init.body))).toEqual({
    model,
    max_tokens: 1,
    stream: false,
    messages: [{ role: 'user', content: 'Hi' }],
  })
  expect(readFileSync(join(dir, 'model-availability.json'), 'utf8')).not.toContain(key)
})

it.each([
  [400, 'invalid_request'],
  [401, 'authentication'],
  [402, 'payment_required'],
  [403, 'authentication'],
  [404, 'not_found'],
  [408, 'timeout'],
  [413, 'payload_too_large'],
  [422, 'invalid_request'],
  [429, 'rate_limit'],
  [503, 'upstream'],
] as const)(
  'fails closed and archives status %i without retrying or exposing response content',
  async (status, kind) => {
    const { dir, env } = fixture()
    let calls = 0
    const result = await runSelfModelPreflight(dir, env, () => {
      calls++
      return Promise.resolve(new Response('private body ' + key, { status }))
    })
    expect(calls).toBe(1)
    expect(result).toMatchObject({ ok: false, kind, httpStatus: status })
    const receipt = readFileSync(join(dir, 'model-availability.json'), 'utf8')
    expect(JSON.parse(receipt)).toEqual(result)
    expect(receipt).not.toContain('private')
    expect(receipt).not.toContain(key)
    expect(receipt).not.toContain(dir)
    expect(readFileSync(join(dir, 'real-self-e2e.json'), 'utf8')).toContain('HTTP ' + status)
  },
)

it('identifies ForgeLoop and isolates single-turn OpenCode Go preflight sessions', async () => {
  const { dir, env, patch, yaml } = fixture()
  const id = 'deepseek-v4.1-flash'
  writeFileSync(
    patch,
    yaml
      .replaceAll('opendesign-go', 'opencode-go')
      .replaceAll(model, id)
      .replace('FORGELOOP_TEST_OD_API_KEY', 'OPENCODE_GO_API_KEY')
      .replace('        baseURL: ' + endpoint + '\n', '')
      .replace('        api: openai-completions\n', ''),
  )
  const actual = {
    ...env,
    FORGELOOP_REAL_SELF_AGENT_PROVIDER: 'opencode-go',
    FORGELOOP_REAL_SELF_AGENT_MODEL: id,
    FORGELOOP_MODEL_HOSTS: 'opencode.ai',
    FORGELOOP_VERIFICATION_KEY_NAMES: 'OPENCODE_GO_API_KEY',
    OPENCODE_GO_API_KEY: key,
  }
  const calls: { url: string; headers: Headers }[] = []
  const probe = () =>
    runSelfModelPreflight(dir, actual, (url, init) => {
      calls.push({ url, headers: new Headers(init.headers) })
      return Promise.resolve(ok())
    })
  expect((await probe()).ok).toBe(true)
  expect((await probe()).ok).toBe(true)
  expect(calls).toHaveLength(2)
  const sessions = new Set<string>()
  for (const { url, headers } of calls) {
    expect(url).toBe('https://opencode.ai/inference/go/openai/v1/chat/completions')
    expect(headers.get('user-agent') ?? '').toMatch(/^ForgeLoop\b/)
    const session = headers.get('x-opencode-session') ?? ''
    expect(session).toMatch(/^[a-z0-9-]{30,80}$/i)
    expect(session).not.toContain(key)
    expect(readFileSync(join(dir, 'model-availability.json'), 'utf8')).not.toContain(session)
    sessions.add(session)
  }
  expect(sessions.size).toBe(2)
})

it.each([
  'missing-key',
  'other-key',
  'other-host',
  'tls',
  'userinfo',
  'port',
  'query',
  'model',
  'provider',
  'no-model',
  'wrong-api',
  'invalid-patch',
  'missing-patch',
] as const)('rejects %s before making an authenticated request', async (mode) => {
  const { dir, env, patch, yaml } = fixture()
  if (mode === 'missing-key') delete env['FORGELOOP_TEST_OD_API_KEY']
  if (mode === 'other-key')
    writeFileSync(patch, yaml.replace('FORGELOOP_TEST_OD_API_KEY', 'OTHER_SECRET'))
  if (mode === 'other-host') env['FORGELOOP_MODEL_HOSTS'] = 'api.deepseek.com'
  if (mode === 'tls') writeFileSync(patch, yaml.replace('https:', 'http:'))
  if (mode === 'userinfo') writeFileSync(patch, yaml.replace('https://', 'https://test@'))
  if (mode === 'port') writeFileSync(patch, yaml.replace('.ai/v1', '.ai:9999/v1'))
  if (mode === 'query') writeFileSync(patch, yaml.replace('/v1', '/v1?hidden=1'))
  if (mode === 'model') writeFileSync(patch, yaml.replace('model: ' + model, 'model: other'))
  if (mode === 'provider')
    writeFileSync(patch, yaml.replace('provider: opendesign-go', 'provider: opencode-go'))
  if (mode === 'wrong-api')
    writeFileSync(patch, yaml.replace('openai-completions', 'anthropic-messages'))
  if (mode === 'no-model') env['FORGELOOP_REAL_SELF_AGENT_MODEL'] = ''
  if (mode === 'invalid-patch') writeFileSync(patch, 'bad: [')
  if (mode === 'missing-patch') delete env['FORGELOOP_REAL_MODEL_PATCH']
  let count = 0
  const result = await runSelfModelPreflight(dir, env, () => {
    count++
    return Promise.resolve(ok())
  })
  expect(result).toMatchObject({ ok: false, kind: 'configuration' })
  expect(count).toBe(0)
})

it.each([
  'empty',
  'html',
  'error-json',
  'invalid-choice',
  'redirect',
  'timeout',
  'transport',
] as const)('refuses %s instead of assuming availability', async (mode) => {
  const { dir, env } = fixture()
  const result = await runSelfModelPreflight(dir, env, () => {
    if (mode === 'timeout') return Promise.reject(new DOMException(key, 'TimeoutError'))
    if (mode === 'transport') return Promise.reject(new Error(key))
    if (mode === 'redirect') return Promise.resolve(new Response(null, { status: 307 }))
    if (mode === 'error-json')
      return Promise.resolve(
        Response.json({
          error: { message: key },
          choices: [{ message: { role: 'assistant', content: 'x' }, finish_reason: 'stop' }],
        }),
      )
    if (mode === 'invalid-choice') return Promise.resolve(Response.json({ choices: [{}] }))
    return Promise.resolve(new Response(mode === 'html' ? '<html>ok</html>' : ''))
  })
  expect(result.ok).toBe(false)
  expect(result.kind).toBe(
    mode === 'timeout' ? 'timeout' : mode === 'transport' ? 'network' : 'invalid_response',
  )
  expect(readFileSync(join(dir, 'model-availability.json'), 'utf8')).not.toContain(key)
})
