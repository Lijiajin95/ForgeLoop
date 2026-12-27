import { afterEach, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig, type DeploymentToolConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { sha256OfText } from '../src/domain/delivery.js'
import { MalformedError } from '../src/domain/errors.js'
import { parseDeploymentToolResult } from '../src/domain/deployment.js'
import type { TaskPlan } from '../src/domain/task-plan.js'
import {
  inspectRequirementModules,
  inspectRuntimeIdentity,
  verifyInstalledFiles,
} from '../src/runtime/deployment-inspect.js'
import { runDeploymentTool } from '../src/runtime/deployment-tools.js'
import { Deployments } from '../src/runtime/deployments.js'
import { createTarball } from './tar-portable.js'
import { parseJsonRecord, requireValue } from './support/runtime.js'

const NOW = '2026-12-10T00:00:00.000Z'
const dirs: string[] = []
const repos: Repository[] = []

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function toolOf(path: string, kind: 'python' | 'shell' = 'python'): DeploymentToolConfig {
  return {
    id: 'fake',
    kind,
    path,
    capabilities: ['preflight', 'apply', 'status', 'rollback'],
    timeoutSeconds: 5,
    env: [],
  }
}

afterEach(() => {
  for (const repo of repos.splice(0)) repo.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

it('rejects runtimes with missing entry or mismatched service bytes', async () => {
  const dir = tempDir('forgeloop-scenario-identity-')
  const root = join(dir, 'installed')
  mkdirSync(join(root, 'lib', 'runtime'), { recursive: true })
  const index = 'export const index = 1\n'
  const service = 'export const service = 1\n'
  writeFileSync(join(root, 'lib', 'index.js'), index)
  writeFileSync(join(root, 'lib', 'runtime', 'service.js'), service)
  const indexSha = sha256OfText(index)
  const identity = (serviceSha: string): string =>
    JSON.stringify({
      kind: 'forgeloop-runtime-identity',
      version: '1.0.0',
      pid: process.pid,
      indexSha256: indexSha,
      serviceSha256: serviceSha,
    })
  writeFileSync(join(root, 'runtime-identity.json'), identity(sha256OfText(service)))
  rmSync(join(root, 'lib', 'index.js'))
  expect(await inspectRuntimeIdentity(root, { packageVersion: '1.0.0' })).toEqual({
    id: 'running_identity',
    ok: false,
    detail: '运行身份文件无法解析',
  })
  writeFileSync(join(root, 'lib', 'index.js'), index)
  writeFileSync(join(root, 'runtime-identity.json'), identity('0'.repeat(64)))
  expect(await inspectRuntimeIdentity(root, { packageVersion: '1.0.0' })).toEqual({
    id: 'running_identity',
    ok: false,
    detail: `运行身份 pid=${process.pid}，入口摘要 ${indexSha}，服务摘要 ${'0'.repeat(64)}`,
  })
})

it('verifies nested tar members and empty source change sets', async () => {
  const dir = tempDir('forgeloop-scenario-modules-')
  const pack = join(dir, 'pack')
  mkdirSync(join(pack, 'package', 'lib'), { recursive: true })
  const content = 'export const nested = 1\n'
  writeFileSync(join(pack, 'package', 'lib', 'nested.js'), content)
  const tarball = join(dir, 'build.tgz')
  createTarball(tarball, pack, ['package/lib/nested.js'])
  const root = join(dir, 'installed')
  mkdirSync(join(root, 'lib'), { recursive: true })
  writeFileSync(join(root, 'lib', 'nested.js'), content)
  expect(await verifyInstalledFiles({ files: ['lib/nested.js'], tarball }, root)).toEqual({
    ok: true,
    detail: '1 个文件与包内容一致',
  })
  writeFileSync(join(root, 'lib', 'nested.js'), 'tampered\n')
  expect(await verifyInstalledFiles({ files: ['lib/nested.js'], tarball }, root)).toEqual({
    ok: false,
    detail: '内容不一致 lib/nested.js',
  })
  const diff = join(dir, 'candidate.diff')
  writeFileSync(
    diff,
    [
      '--- a/packages/forgeloop/src/removed.ts',
      '+++ /dev/null',
      '+++ b/docs/guide.md',
      '+++ b/packages/forgeloop/src/widget.tsx',
    ].join('\n'),
  )
  const plan: TaskPlan = {
    taskPlanId: 'plan-1',
    requirementId: 'req-1',
    project: 'p',
    planVersion: 1,
    requirementVersion: 1,
    tasks: [],
    createdAt: NOW,
  }
  for (const admitted of [true, false]) {
    expect(await inspectRequirementModules(admitted, diff, plan, root)).toEqual({
      ok: true,
      detail: '本次需求的 0 个源码模块已随安装包加载',
    })
  }
})

it.runIf(process.platform !== 'win32')(
  'executes shell deployment tools with the plan path and caps output at the byte limit',
  async () => {
    const dir = tempDir('forgeloop-scenario-tools-')
    const plan = join(dir, 'plan.json')
    writeFileSync(plan, '{"op":"apply"}')
    const script = join(dir, 'tool.sh')
    writeFileSync(
      script,
      `#!/bin/sh\nprintf '{"ok":true,"state":"ready","detail":"%s","plan":%s}' "$2" "$(cat "$4")"\n`,
    )
    const result = await runDeploymentTool(toolOf(script, 'shell'), 'apply', plan)
    expect(result.exitCode).toBe(0)
    expect(result.timedOut).toBe(false)
    expect(result.truncated).toBe(false)
    expect(parseJsonRecord(result.stdout)).toEqual({
      ok: true,
      state: 'ready',
      detail: 'apply',
      plan: { op: 'apply' },
    })
    expect(result.sha256).toHaveLength(64)
    for (const bytes of [65536, 65537]) {
      const path = join(dir, `size-${bytes}.py`)
      writeFileSync(path, `import sys\nsys.stdout.write("x" * ${bytes})\n`)
      const sized = await runDeploymentTool(toolOf(path), 'apply', plan)
      expect(sized.truncated).toBe(bytes > 65536)
      expect(sized.stdout.length).toBe(65536)
    }
  },
)

it('records malformed apply output with failed attempt and failed intent', async () => {
  const dir = tempDir('forgeloop-scenario-deploy-')
  const repo = new Repository(Database.open(join(dir, 'records.sqlite')))
  repos.push(repo)
  const toolDir = join(dir, 'records', 'projects', 'shop', 'deployments', 'tools')
  mkdirSync(toolDir, { recursive: true })
  const toolPath = join(toolDir, 'tool.py')
  writeFileSync(toolPath, 'print("fixture")\n')
  const config = resolveConfig(
    {
      project: 'shop',
      projectPath: dir,
      recordsRoot: join(dir, 'records'),
      deployments: {
        enabled: true,
        alerts: { webhook: 'http://127.0.0.1:9/unused', timeoutSeconds: 1 },
        tools: [
          {
            id: 'tool',
            kind: 'python',
            path: toolPath,
            timeoutSeconds: 2,
            capabilities: ['preflight', 'apply', 'status', 'rollback'],
          },
        ],
        targets: [
          {
            id: 'staging',
            toolId: 'tool',
            requirementId: 'req-1',
            approval: 'auto',
            rollback: { keep: 1 },
          },
        ],
      },
    },
    dir,
  )
  const artifactText = 'artifact-1.0.0'
  const artifactPath = join(dir, 'artifact.tgz')
  writeFileSync(artifactPath, artifactText)
  const deployments = new Deployments({
    config,
    store: repo.deploymentStore,
    gate: () => ({ ok: true, reason: '' }),
    runTool: (_tool, op) =>
      Promise.resolve({
        exitCode: 0,
        stdout: op === 'preflight' ? '{"ok":true,"state":"ready"}' : '{"ok":true}',
        stderr: '',
        timedOut: false,
        truncated: false,
        sha256: 'a'.repeat(64),
        durationMs: 1,
      }),
    alert: () => Promise.resolve({ ok: true, error: '' }),
    now: () => NOW,
  })
  const outcome = await deployments.request({
    targetId: 'staging',
    artifact: { path: artifactPath, version: '1.0.0', sha256: sha256OfText(artifactText) },
    source: 'scenario',
  })
  expect(outcome).toEqual({
    ok: false,
    code: 'tool_failed',
    message: '工具 tool 的 apply 输出不可解析：工具输出缺少 state',
  })
  const intent = requireValue(deployments.list()[0])
  expect(intent.state).toBe('failed')
  const attempts = requireValue(deployments.detail(intent.intentId)).attempts
  expect(attempts).toHaveLength(2)
  expect(requireValue(attempts.find((attempt) => attempt.op === 'preflight'))).toMatchObject({
    state: 'ready',
    exitCode: 0,
  })
  const applyAttempt = requireValue(attempts.find((attempt) => attempt.op === 'apply'))
  expect(applyAttempt).toMatchObject({
    state: 'failed',
    exitCode: 0,
    detail: outcome.message,
  })
  expect(applyAttempt.resultJson).toContain('"stdout":"{\\"ok\\":true}"')
})

it('reports JSON parser detail and rejects primitive JSON tool outputs', () => {
  expect(() => parseDeploymentToolResult('{"ok":true,')).toThrow(MalformedError)
  let message = ''
  try {
    parseDeploymentToolResult('{"ok":true,')
  } catch (error) {
    message = error instanceof Error ? error.message : ''
  }
  expect(message.startsWith('工具输出不是 JSON：')).toBe(true)
  expect(message.length).toBeGreaterThan('工具输出不是 JSON：'.length)
  for (const raw of ['null', 'true', '42', '"text"']) {
    expect(() => parseDeploymentToolResult(raw)).toThrow('工具输出必须是 JSON 对象')
  }
})
