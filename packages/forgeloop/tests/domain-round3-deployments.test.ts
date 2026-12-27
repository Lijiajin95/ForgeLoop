import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveConfig, type ForgeLoopConfig } from '../src/config.js'
import * as transitions from '../src/domain/deployment.js'
import { sha256OfText } from '../src/domain/delivery.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { DeploymentService } from '../src/runtime/deployment-service.js'
import { Deployments, type DeploymentsDeps } from '../src/runtime/deployments.js'
import { candidateDeploymentGate } from '../src/runtime/deployment-gate.js'
import * as readiness from '../src/runtime/delivery-readiness.js'
import * as binding from '../src/runtime/acceptance-binding.js'
import { requireValue } from './support/runtime.js'

let root: string
let repo: Repository
let config: ForgeLoopConfig
const at = '2026-12-10T00:00:00Z'
const reqId = 'req-invoice'

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fl-release-'))
  repo = new Repository(Database.open(join(root, 'records.sqlite')))
  const toolDir = join(root, 'records', 'projects', 'invoice', 'deployments', 'tools')
  mkdirSync(toolDir, { recursive: true })
  const tool = join(toolDir, 'tool.py')
  writeFileSync(tool, 'print("fixture tool")')
  config = resolveConfig(
    {
      project: 'invoice',
      projectPath: root,
      recordsRoot: join(root, 'records'),
      deployments: {
        enabled: true,
        tools: [
          {
            id: 'testtool',
            kind: 'python',
            path: tool,
            timeoutSeconds: 2,
            capabilities: ['preflight', 'apply', 'status', 'rollback'],
          },
        ],
        targets: [
          {
            id: 'staging',
            toolId: 'testtool',
            requirementId: reqId,
            approval: 'auto',
            rollback: { keep: 1 },
          },
        ],
        alerts: { webhook: 'https://example.test/alert' },
      },
    },
    root,
  )
})
afterEach(() => {
  vi.restoreAllMocks()
  repo.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 })
})
function artifact(version: string) {
  const path = join(root, 'artifact-' + version + '.tgz')
  writeFileSync(path, version)
  return { path, version, sha256: sha256OfText(version) }
}
function success() {
  return Promise.resolve({
    exitCode: 0,
    stdout: JSON.stringify({ ok: true, state: 'ready' }),
    stderr: '',
    timedOut: false,
    truncated: false,
    sha256: 'a'.repeat(64),
    durationMs: 1,
  })
}
function deployments(overrides: Partial<DeploymentsDeps> = {}) {
  return new Deployments({
    config,
    store: repo.deploymentStore,
    gate: () => ({ ok: true, reason: '' }),
    runTool: success,
    alert: () => Promise.resolve({ ok: true, error: '' }),
    now: () => at,
    ...overrides,
  })
}
it('rejects an unregistered target before creating any rollout record', async () => {
  const service = new DeploymentService({ config, repo, deployments: deployments() })
  expect(await service.request({ targetId: 'retired', by: 'ops', source: 'test' })).toMatchObject({
    ok: false,
    code: 'not_found',
    message: '未登记部署目标：retired',
  })
  expect(service.rollouts().rollouts).toEqual([])
})
it('rejects a stale positive readiness reading when its acceptance evidence cannot be reconstructed', () => {
  repo.submit({
    reqId,
    project: 'invoice',
    text: 'Generate invoice',
    submittedBy: 'owner',
    source: 'test',
    now: at,
  })
  const target = { ...requireValue(config.deployments.targets[0]), approval: 'owner' as const }
  const gate = candidateDeploymentGate(repo)
  const build = artifact('2.0')
  vi.spyOn(readiness, 'deliveryReadiness').mockReturnValue({ ok: true, reason: '' })
  vi.spyOn(repo, 'acceptance').mockReturnValue({ accepted_at: at })
  expect(gate(target, build)).toEqual({
    ok: false,
    reason: '无法复核验收所绑定的候选材料，不能继续部署',
  })
  vi.spyOn(binding, 'expectedAcceptanceFingerprints').mockReturnValue(['expected'])
  expect(gate(target, build)).toEqual({
    ok: false,
    reason: '验收所绑定的候选材料已变化，旧验收不能用于本次部署',
  })
})
it('stops before apply if the target was removed during preflight', async () => {
  const targets = [...config.deployments.targets]
  const current = deployments({
    config: { ...config, deployments: { ...config.deployments, targets } },
    runTool: (_tool, op) => {
      if (op === 'preflight') targets.splice(0)
      return success()
    },
  })
  const result = await current.request({
    targetId: 'staging',
    artifact: artifact('1.0'),
    source: 'test',
  })
  expect(result).toMatchObject({
    ok: false,
    code: 'preflight_failed',
    message: '部署目标已不在配置中',
  })
  const intent = requireValue(current.list()[0])
  expect(intent.state).toBe('preflight_failed')
  expect(current.detail(intent.intentId)?.attempts.map((row) => row.op)).toEqual(['preflight'])
})
it('records a non-Error tool failure without leaking the rejection payload', async () => {
  const current = deployments({ runTool: () => Promise.reject({ private: 'raw result' }) })
  const result = await current.request({
    targetId: 'staging',
    artifact: artifact('1.0'),
    source: 'test',
  })
  expect(result).toMatchObject({
    ok: false,
    code: 'preflight_failed',
    message: '工具 testtool 调用失败：未知错误',
  })
  const intent = requireValue(current.list()[0])
  expect(current.detail(intent.intentId)?.attempts).toMatchObject([
    { exitCode: -1, detail: '工具 testtool 调用失败：未知错误' },
  ])
})
it('does not verify either an installation or rollback when status omits the running version', async () => {
  const current = deployments({ alert: () => Promise.reject({ error: 'transport failed' }) })
  const prior = artifact('1.0')
  repo.deploymentStore.recordDeploymentIntent({
    intentId: 'prior',
    project: 'invoice',
    targetId: 'staging',
    requirementId: reqId,
    artifactSha256: prior.sha256,
    artifactVersion: prior.version,
    artifactPath: prior.path,
    source: 'previous',
    approval: 'auto',
    state: 'verified',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  })
  const requested = await current.request({
    targetId: 'staging',
    artifact: artifact('2.0'),
    source: 'latest',
  })
  expect(requested.ok).toBe(true)
  const intent = requireValue(current.list().find((item) => item.source === 'latest'))
  expect(await current.verify(intent.intentId)).toMatchObject({
    ok: false,
    code: 'verify_failed',
    message: '实际运行版本 未知 与制品 2.0 不一致',
  })
  const rollback = await current.rollback(intent.intentId, 'check prior')
  expect(rollback).toMatchObject({ ok: false, code: 'rollback_verify_failed' })
  expect(rollback.message).toContain('实际运行版本 未知，期望上一已验证版本 1.0')
  expect(current.detail(intent.intentId)?.intent.state).toBe('failed')
  await new Promise((resolve) => setImmediate(resolve))
  expect(
    repo.deploymentStore
      .deploymentDecisions(intent.intentId)
      .some((row) => row.decision === 'alert' && row.detail === '告警发送异常：未知错误'),
  ).toBe(true)
})

it('leaves the intent at draft without running a tool when the state machine denies the transition', async () => {
  const runTool = vi.fn(success)
  const current = deployments({
    runTool,
    gate: () => ({ ok: false, reason: 'acceptance revoked' }),
  })
  const deny = vi.spyOn(transitions, 'canTransition').mockReturnValueOnce(false)
  try {
    await expect(
      current.request({ targetId: 'staging', artifact: artifact('1.0'), source: 'test' }),
    ).rejects.toThrow('部署状态非法：draft → preflight_failed')
    const intent = requireValue(current.list()[0])
    expect(intent.state).toBe('draft')
    expect(current.detail(intent.intentId)?.attempts).toEqual([])
    expect(runTool).not.toHaveBeenCalled()
  } finally {
    deny.mockRestore()
  }
})

it('keeps preflight closed without exposing an unstructured parser failure', async () => {
  vi.spyOn(transitions, 'parseDeploymentToolResult').mockImplementationOnce(() => {
    throw 'private payload'
  })
  const current = deployments()
  const result = await current.request({
    targetId: 'staging',
    artifact: artifact('1.0'),
    source: 'test',
  })
  expect(result).toMatchObject({
    ok: false,
    code: 'preflight_failed',
    message: '工具 testtool 的 preflight 输出不可解析：',
  })
  const intent = requireValue(current.list()[0])
  expect(intent.state).toBe('preflight_failed')
  expect(current.detail(intent.intentId)?.attempts).toMatchObject([
    { op: 'preflight', state: 'failed', detail: '工具 testtool 的 preflight 输出不可解析：' },
  ])
})
