import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import pino from 'pino'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  projectDir,
  resolveConfig,
  type RawConfig,
  type RawDeploymentTarget,
} from '../src/config.js'
import type { DeploymentToolConfig } from '../src/config.js'
import {
  deploymentToolArgv,
  deploymentToolEnv,
  deploymentToolDigest,
  artifactFileDigest,
  runDeploymentTool,
} from '../src/runtime/deployment-tools.js'
import {
  inspectRequirementModules,
  inspectRuntimeIdentity,
  processAlive,
  readInstalledVersion,
  verifyInstalledFiles,
} from '../src/runtime/deployment-inspect.js'
import {
  createPluginLogger,
  hostLogPath,
  maintainLogFiles,
  redactValue,
} from '../src/runtime/log.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { LibraryRebuildStore } from '../src/records/library-rebuild-store.js'
import type { LibraryRebuildRun } from '../src/records/library-rebuild-store.js'
import { Deployments } from '../src/runtime/deployments.js'
import { DeploymentService } from '../src/runtime/deployment-service.js'
import { DeliveryHandoff } from '../src/runtime/delivery-handoff.js'
import {
  loadLibrary,
  publishLibraryDocuments,
  readLibraryDocument,
  type LoadedLibrary,
} from '../src/runtime/library-docs.js'
import { createLibraryRebuild, LibraryRebuildService } from '../src/runtime/library-rebuild.js'
import { type RebuildMaterial, type RebuildMaterials } from '../src/runtime/library-extract.js'
import { saveTaxonomy } from '../src/runtime/library-taxonomy.js'
import type { AgentRunRequest, AgentRunResult } from '../src/runtime/agent-runner.js'
import type { LibrarySyncEntry } from '../src/records/library-store.js'
import { ok, type OperationResult } from '../src/runtime/operation-result.js'
import { expectedAcceptanceFingerprints } from '../src/runtime/acceptance-binding.js'
import type { TaskPlan } from '../src/domain/task-plan.js'
import { sha256OfBytes } from '../src/domain/delivery.js'
import { asRecord } from '../src/domain/json.js'
import type { Requirement } from '../src/domain/requirement.js'
import { createTarball } from './tar-portable.js'
import { asyncResult } from './support/runtime.js'

const dirs: string[] = []
const repos: Repository[] = []
const databases: Database[] = []

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) Reflect.deleteProperty(process.env, name)
  else process.env[name] = value
}

afterEach(() => {
  for (const repo of repos.splice(0)) {
    try {
      repo.close()
    } catch {
      // 已关闭的连接无需再次关闭。
    }
  }
  for (const database of databases.splice(0)) {
    try {
      database.close()
    } catch {
      // 已关闭的连接无需再次关闭。
    }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

function configOf(root: string, raw: RawConfig = {}) {
  return resolveConfig(
    {
      project: 'p',
      projectPath: root,
      recordsRoot: join(root, 'records'),
      ...raw,
    },
    root,
  )
}

function toolOf(path: string, overrides: Partial<DeploymentToolConfig> = {}): DeploymentToolConfig {
  return {
    id: 'fake',
    kind: 'python',
    path,
    capabilities: ['preflight', 'apply', 'status', 'rollback'],
    timeoutSeconds: 5,
    env: [],
    ...overrides,
  }
}

describe('deployment tool environment and invocation', () => {
  it('falls back to the standard PATH when the host has none', () => {
    const saved = process.env['PATH']
    try {
      delete process.env['PATH']
      expect(deploymentToolEnv(toolOf('/tmp/tool.py'))).toEqual({ PATH: '/usr/bin:/bin' })
    } finally {
      restoreEnv('PATH', saved)
    }
  })

  it('captures stderr and reports a spawn failure instead of throwing', async () => {
    const dir = tempDir('forgeloop-gap-tool-')
    const path = join(dir, 'tool.py')
    writeFileSync(
      path,
      [
        'import sys',
        'sys.stderr.write("warn line\\n")',
        'sys.stderr.flush()',
        'sys.stdout.write("ok\\n")',
      ].join('\n'),
    )
    const plan = join(dir, 'plan.json')
    writeFileSync(plan, '{}')
    const result = await runDeploymentTool(toolOf(path), 'apply', plan)
    expect(result.exitCode).toBe(0)
    expect(result.stderr).toContain('warn line')
    expect(result.stdout).toContain('ok')

    const saved = process.env['PATH']
    process.env['PATH'] = join(dir, 'missing-bin')
    try {
      const failed = await runDeploymentTool(toolOf(path), 'apply', plan)
      expect(failed.exitCode).toBe(-1)
      expect(failed.stdout).toBe('')
      expect(failed.sha256).toHaveLength(64)
    } finally {
      restoreEnv('PATH', saved)
    }
  })

  it('truncates output when a later chunk only partially fits', async () => {
    const dir = tempDir('forgeloop-gap-tool-big-')
    const path = join(dir, 'big.py')
    writeFileSync(
      path,
      [
        'import sys, time',
        'sys.stdout.write("x" * 60000)',
        'sys.stdout.flush()',
        'time.sleep(0.2)',
        'sys.stdout.write("y" * 10000)',
        'sys.stdout.flush()',
      ].join('\n'),
    )
    const plan = join(dir, 'plan.json')
    writeFileSync(plan, '{}')
    const result = await runDeploymentTool(toolOf(path), 'apply', plan)
    expect(result.truncated).toBe(true)
    expect(result.stdout.length).toBe(64 * 1024)
    expect(result.stdout.startsWith('x'.repeat(60000))).toBe(true)
  })

  it('reads tool and artifact digests and records script changes', () => {
    const dir = tempDir('forgeloop-gap-tool-digest-')
    const path = join(dir, 'tool.py')
    writeFileSync(path, 'print("v1")\n')
    expect(deploymentToolDigest(path).size).toBeGreaterThan(0)
    expect(artifactFileDigest(path)).toHaveLength(64)
    expect(artifactFileDigest(join(dir, 'missing.py'))).toBeNull()

    const saved = process.env['FORGELOOP_GAP_ENV']
    process.env['FORGELOOP_GAP_ENV'] = 'yes'
    try {
      expect(deploymentToolEnv(toolOf(path, { env: ['FORGELOOP_GAP_ENV'] }))).toEqual({
        PATH: process.env['PATH'],
        FORGELOOP_GAP_ENV: 'yes',
      })
      expect(deploymentToolEnv(toolOf(path, { env: ['MISSING_GAP_ENV'] }))).not.toHaveProperty(
        'MISSING_GAP_ENV',
      )
    } finally {
      restoreEnv('FORGELOOP_GAP_ENV', saved)
    }
    expect(deploymentToolArgv(toolOf(path, { kind: 'shell' }), 'apply', path)).toEqual({
      command: '/bin/sh',
      args: [path, '--op', 'apply', '--plan', path],
    })
  })
})

describe('deployment inspect gaps', () => {
  function installedRoot(dir: string): string {
    const root = join(dir, 'installed')
    mkdirSync(join(root, 'lib', 'runtime'), { recursive: true })
    writeFileSync(join(root, 'lib', 'index.js'), 'index\n')
    writeFileSync(join(root, 'lib', 'runtime', 'service.js'), 'service\n')
    return root
  }

  it('reads installed versions and treats malformed manifests as unknown', async () => {
    const root = tempDir('forgeloop-gap-inspect-version-')
    expect(await readInstalledVersion(root)).toBe('')
    writeFileSync(join(root, 'package.json'), '{')
    expect(await readInstalledVersion(root)).toBe('')
    writeFileSync(join(root, 'package.json'), JSON.stringify({ version: 1 }))
    expect(await readInstalledVersion(root)).toBe('')
    writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '2.3.4' }))
    expect(await readInstalledVersion(root)).toBe('2.3.4')
  })

  it('compares installed files with tarball members and rejects an oversized member', async () => {
    const dir = tempDir('forgeloop-gap-inspect-files-')
    const pack = join(dir, 'pack')
    mkdirSync(join(pack, 'package'), { recursive: true })
    writeFileSync(join(pack, 'package', 'a.js'), 'a\n')
    writeFileSync(join(pack, 'b.js'), 'b\n')
    const tarball = join(dir, 'pkg.tgz')
    createTarball(tarball, pack, ['package/a.js', 'b.js'])
    const root = installedRoot(dir)
    writeFileSync(join(root, 'a.js'), 'a\n')
    writeFileSync(join(root, 'b.js'), 'b\n')
    expect(await verifyInstalledFiles({ files: ['a.js', 'b.js'], tarball }, root)).toEqual({
      ok: true,
      detail: '2 个文件与包内容一致',
    })

    const bigPack = join(dir, 'big')
    mkdirSync(bigPack, { recursive: true })
    writeFileSync(join(bigPack, 'big.bin'), Buffer.alloc(66 * 1024 * 1024))
    const bigTarball = join(dir, 'big.tgz')
    createTarball(bigTarball, bigPack, ['big.bin'])
    writeFileSync(join(root, 'big.bin'), 'placeholder\n')
    expect(await verifyInstalledFiles({ files: ['big.bin'], tarball: bigTarball }, root)).toEqual({
      ok: false,
      detail: '无法读取包内 big.bin',
    })
  })

  it('reports unreadable tarball members when the extractor cannot start', async () => {
    const dir = tempDir('forgeloop-gap-inspect-spawn-')
    const tarball = join(dir, 'pkg.tgz')
    writeFileSync(tarball, 'not-a-tarball')
    const root = installedRoot(dir)
    writeFileSync(join(root, 'a.js'), 'a\n')
    const saved = process.env['PATH']
    process.env['PATH'] = join(dir, 'missing-bin')
    try {
      expect(await verifyInstalledFiles({ files: ['a.js'], tarball }, root)).toEqual({
        ok: false,
        detail: '无法读取包内 a.js',
      })
    } finally {
      restoreEnv('PATH', saved)
    }
  })

  it('inspects runtime identity with and without recorded hashes and pids', async () => {
    const dir = tempDir('forgeloop-gap-inspect-identity-')
    const root = installedRoot(dir)
    expect(await inspectRuntimeIdentity(root, { packageVersion: '1.0.0' })).toBeNull()

    const identityPath = join(root, 'runtime-identity.json')
    writeFileSync(identityPath, '{')
    expect(await inspectRuntimeIdentity(root, { packageVersion: '1.0.0' })).toEqual({
      id: 'running_identity',
      ok: false,
      detail: '运行身份文件无法解析',
    })

    const indexHash = sha256OfBytes(readFileSync(join(root, 'lib', 'index.js')))
    const serviceHash = sha256OfBytes(readFileSync(join(root, 'lib', 'runtime', 'service.js')))
    writeFileSync(
      identityPath,
      JSON.stringify({
        kind: 'forgeloop-runtime-identity',
        version: '1.0.0',
        pid: process.pid,
        indexSha256: indexHash,
        serviceSha256: serviceHash,
      }),
    )
    expect(await inspectRuntimeIdentity(root, { packageVersion: '1.0.0' })).toEqual({
      id: 'running_identity',
      ok: true,
      detail: `运行身份 pid=${process.pid}，入口摘要 ${indexHash}，服务摘要 ${serviceHash}`,
    })

    writeFileSync(
      identityPath,
      JSON.stringify({
        kind: 'forgeloop-runtime-identity',
        version: '1.0.0',
        indexSha256: 7,
        serviceSha256: null,
      }),
    )
    const legacy = await inspectRuntimeIdentity(root, { packageVersion: '1.0.0' })
    expect(legacy?.ok).toBe(false)
    expect(legacy?.detail).toBe('运行身份 pid=未知，入口摘要 ，服务摘要 ')
  })

  it('checks requirement modules from admitted diffs or planned task files', async () => {
    const dir = tempDir('forgeloop-gap-inspect-modules-')
    const root = installedRoot(dir)
    mkdirSync(join(root, 'lib', 'sub'), { recursive: true })
    writeFileSync(join(root, 'lib', 'a.js'), 'a\n')
    writeFileSync(join(root, 'lib', 'sub', 'b.js'), 'b\n')
    const diff = join(dir, 'candidate.diff')
    writeFileSync(
      diff,
      [
        '+++ b/packages/forgeloop/src/a.ts',
        '+++ b/packages/forgeloop/src/sub/b.ts',
        '+++ b/docs/readme.md',
      ].join('\n'),
    )
    const plan: TaskPlan = {
      taskPlanId: 'plan-1',
      requirementId: 'req-1',
      project: 'p',
      planVersion: 1,
      requirementVersion: 1,
      tasks: [
        {
          taskId: 'a',
          goal: 'g',
          files: ['packages/forgeloop/src/c.ts', 'docs/x.md'],
          acceptance: 'a',
          testCommand: [],
          dependsOn: [],
          limits: { limitSeconds: -1, maxFailureRounds: -1 },
          authorizationSource: 'test',
        },
      ],
      createdAt: '2026-11-03T10:00:00.000Z',
    }
    expect(await inspectRequirementModules(true, diff, plan, root)).toEqual({
      ok: true,
      detail: '本次需求的 2 个源码模块已随安装包加载',
    })
    expect(await inspectRequirementModules(false, diff, plan, root)).toEqual({
      ok: false,
      detail: '安装包缺少本次需求的模块：lib/c.js',
    })
  })

  it('judges process liveness for current, zero and exited pids', () => {
    const deadPid = Number(
      execFileSync('node', ['-e', 'console.log(process.pid)'], { encoding: 'utf8' }).trim(),
    )
    expect(processAlive(process.pid)).toBe(true)
    expect(processAlive(0)).toBe(false)
    expect(processAlive(-1)).toBe(false)
    expect(processAlive(deadPid)).toBe(false)
  })
})

const LIBRARY_DIR = 'docs/product/library'
const REBUILD_NOW = '2026-11-16T10:00:00.000Z'

function rebuildCandidateJson(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'rules.cancel-shipped-order',
    title: '已发货订单的取消',
    topics: ['order.cancel'],
    summary: '已发货订单在签收前可以取消，取消后进入退款。',
    scope: '订单履约，2026-11 版本',
    goal: '允许用户在签收前取消已发货订单。',
    actors: ['下单用户'],
    trigger: '订单已发货且未签收。',
    behavior: '系统接受取消并生成退款。',
    rules: ['签收后不允许取消'],
    exceptions: ['已签收：拒绝取消'],
    acceptance: ['用户看到“已取消，退款处理中”'],
    evidence: [
      {
        evidence_id: 'EV-67a46f1fd9b2',
        kind: 'doc',
        ref: 'docs/order.md',
        locator: '取消规则',
        time: '',
        digest: 'sha256:8968cc9af11d9faf9c5cff57239cb184',
        excerpt: '已发货订单在签收前可以取消',
      },
    ],
    confidence: 'high',
    gaps: [],
    ...overrides,
  }
}

function completedAgent(text: string): AgentRunResult {
  return {
    status: 'completed',
    text,
    sessionId: 'session',
    reason: '',
    transcriptPath: '',
    durationMs: 0,
    toolCalls: [],
  }
}

function rebuildMaterials(count: number): RebuildMaterials {
  return {
    materials: Array.from({ length: count }, (_, index): RebuildMaterial => ({
      evidenceId: `EV-gap-${index}`,
      kind: 'doc',
      ref: 'docs/order.md',
      locator: `line-${index}`,
      time: '',
      digest: `digest-${index}`,
      text: `evidence ${index}`,
    })),
    counts: { doc: count, acceptance: 0, git: 0, source: 0, library: 0 },
    skipped: [],
  }
}

function doneRebuildRun(overrides: Partial<LibraryRebuildRun> = {}): LibraryRebuildRun {
  return {
    runId: 'lrb-gap-seed',
    project: 'p',
    status: 'done',
    stage: 'done',
    requestedBy: 'owner',
    source: 'test',
    pid: process.pid,
    batchLogJson: '[]',
    materials: 0,
    batches: 0,
    batchesDone: 0,
    candidates: 0,
    published: 0,
    drafts: 0,
    conflicts: 0,
    unresolved: 0,
    error: '',
    startedAt: '2026-11-15T00:00:00.000Z',
    finishedAt: '2026-11-15T00:10:00.000Z',
    reportPath: '',
    publishedJson: '[]',
    ...overrides,
  }
}

function rebuildSetup(options: {
  runner: (request: AgentRunRequest) => Promise<AgentRunResult>
  collect?: (projectPath: string) => RebuildMaterials
  load?: (projectPath: string) => LoadedLibrary
  sync?: (entries: readonly LibrarySyncEntry[], now: string) => void
  seed?: (store: LibraryRebuildStore) => void
  storeWrap?: (
    store: LibraryRebuildStore,
    ref: { current?: LibraryRebuildService },
  ) => LibraryRebuildStore
}): {
  dir: string
  config: ReturnType<typeof resolveConfig>
  store: LibraryRebuildStore
  service: LibraryRebuildService
  calls: AgentRunRequest[]
  entryPath: string
} {
  const dir = tempDir('forgeloop-gap-rebuild-')
  mkdirSync(join(dir, 'docs'), { recursive: true })
  writeFileSync(join(dir, 'docs/order.md'), '# 取消规则\n\n已发货订单在签收前可以取消。\n', 'utf8')
  const config = resolveConfig(
    {
      project: 'p',
      projectPath: dir,
      recordsRoot: join(dir, 'records'),
      owner: 'owner',
      autoAdvance: false,
    },
    dir,
  )
  mkdirSync(projectDir(config), { recursive: true })
  const db = Database.open(join(projectDir(config), 'records.sqlite'))
  databases.push(db)
  const base = new LibraryRebuildStore(db)
  options.seed?.(base)
  const serviceRef: { current?: LibraryRebuildService } = {}
  const store = options.storeWrap ? options.storeWrap(base, serviceRef) : base
  const calls: AgentRunRequest[] = []
  const service = new LibraryRebuildService({
    config,
    store,
    runner: {
      run: (request) =>
        asyncResult(() => {
          calls.push(request)
          return options.runner(request)
        }),
    },
    load: options.load ?? loadLibrary,
    ...(options.collect === undefined ? {} : { collect: options.collect }),
    ...(options.sync === undefined ? {} : { sync: options.sync }),
    now: () => REBUILD_NOW,
  })
  serviceRef.current = service
  return { dir, config, store: base, service, calls, entryPath: join(dir, LIBRARY_DIR) }
}

class CancellingStore extends LibraryRebuildStore {
  constructor(
    base: LibraryRebuildStore,
    private readonly service: { current?: LibraryRebuildService },
    private readonly cancelWhen: (patch: Parameters<LibraryRebuildStore['update']>[1]) => boolean,
  ) {
    super(base.db)
  }

  override update(runId: string, patch: Parameters<LibraryRebuildStore['update']>[1]): void {
    super.update(runId, patch)
    if (this.cancelWhen(patch)) this.service.current?.cancel(runId)
  }
}

class UnreadableRebuildStore extends LibraryRebuildStore {
  constructor(
    db: Database,
    readonly updates: unknown[],
  ) {
    super(db)
  }

  override save(_run: LibraryRebuildRun): void {}

  override update(runId: string, patch: Parameters<LibraryRebuildStore['update']>[1]): void {
    this.updates.push({ runId, patch })
  }

  override get(_runId: string): LibraryRebuildRun | null {
    return null
  }

  override latest(_project: string): LibraryRebuildRun | null {
    return null
  }

  override latestDone(_project: string): LibraryRebuildRun | null {
    return null
  }

  override markInterrupted(_project: string, _pid: number, _now: string): number {
    return 0
  }
}

function finishedRun(service: LibraryRebuildService, runId: string): LibraryRebuildRun {
  const run = service.status(runId)
  if (!run) throw new Error(`未找到重建运行：${runId}`)
  return run
}

interface RebuildReport {
  readonly invalidCandidates: readonly { readonly reasons: readonly string[] }[]
  readonly taxonomy: { readonly assignments: readonly { readonly entryId: string }[] }
  readonly errors: readonly string[]
  readonly mergeSuggestions: readonly {
    readonly id: string
    readonly kind: string
    readonly matchedId: string
  }[]
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function isRebuildReport(value: unknown): value is RebuildReport {
  const report = asRecord(value)
  if (!report) return false
  const invalid = report['invalidCandidates']
  const taxonomy = asRecord(report['taxonomy'])
  const merge = report['mergeSuggestions']
  return (
    Array.isArray(invalid) &&
    invalid.every((item) => isStringArray(asRecord(item)?.['reasons'])) &&
    taxonomy !== undefined &&
    Array.isArray(taxonomy['assignments']) &&
    taxonomy['assignments'].every((item) => {
      const assignment = asRecord(item)
      return assignment !== undefined && typeof assignment['entryId'] === 'string'
    }) &&
    isStringArray(report['errors']) &&
    Array.isArray(merge) &&
    merge.every((item) => {
      const suggestion = asRecord(item)
      return (
        suggestion !== undefined &&
        typeof suggestion['id'] === 'string' &&
        typeof suggestion['kind'] === 'string' &&
        typeof suggestion['matchedId'] === 'string'
      )
    })
  )
}

function readRunReport(run: LibraryRebuildRun): RebuildReport {
  const parsed: unknown = JSON.parse(readFileSync(join(run.reportPath, 'run.json'), 'utf8'))
  if (!isRebuildReport(parsed)) throw new Error('重建报告结构不符合预期')
  return parsed
}

function logRecord(line: string): Record<string, unknown> {
  const value: unknown = JSON.parse(line)
  const record = asRecord(value)
  if (!record) throw new Error('日志行不是 JSON 对象')
  return record
}

describe('library rebuild gaps', () => {
  it('wires the factory, reports active status and confirms through the library loader', async () => {
    const dir = tempDir('forgeloop-gap-rebuild-factory-')
    mkdirSync(join(dir, 'docs'), { recursive: true })
    writeFileSync(join(dir, 'docs/order.md'), '# 取消规则\n\n已发货订单在签收前可以取消。\n')
    const config = resolveConfig(
      {
        project: 'p',
        projectPath: dir,
        recordsRoot: join(dir, 'records'),
        owner: 'owner',
        autoAdvance: false,
      },
      dir,
    )
    mkdirSync(projectDir(config), { recursive: true })
    const db = Database.open(join(projectDir(config), 'records.sqlite'))
    databases.push(db)
    const store = new LibraryRebuildStore(db)
    let release: (() => void) | undefined
    const pending = new Promise<void>((resolve) => {
      release = () => {
        resolve()
      }
    })
    const syncLibrary = vi.fn((_entries: readonly LibrarySyncEntry[], _now: string) => undefined)
    const service = createLibraryRebuild(
      config,
      { libraryRebuildStore: store, syncLibrary },
      {
        run: async () => {
          await pending
          return completedAgent(JSON.stringify({ candidates: [rebuildCandidateJson()] }))
        },
      },
    )
    const { runId } = await service.start({ by: 'owner', source: 'test' })
    expect(service.status()?.runId).toBe(runId)
    release?.()
    await service.whenIdle()
    expect(service.status(runId)).toMatchObject({ status: 'done', published: 1 })
    const confirmed = service.confirm(runId, 'owner-confirm:test')
    expect(confirmed.confirmed).toEqual(['rules.cancel-shipped-order'])
    expect(syncLibrary).toHaveBeenCalled()
  })

  it('rejects a resume report without a completed evidence list', async () => {
    const reportPath = tempDir('forgeloop-gap-rebuild-resume-')
    writeFileSync(join(reportPath, 'run.json'), JSON.stringify({ completedEvidence: 5 }))
    const { service } = rebuildSetup({
      runner: () => asyncResult(() => completedAgent('{"candidates":[]}')),
      collect: () => rebuildMaterials(0),
      seed: (store) => {
        store.save(doneRebuildRun({ runId: 'lrb-resume', reportPath }))
      },
    })
    await expect(
      service.start({ by: 'owner', source: 'test', resumeFrom: 'lrb-resume' }),
    ).rejects.toThrow('没有续跑记录')
  })

  it('cancels when an abort is observed between batches', async () => {
    const env = rebuildSetup({
      runner: () => asyncResult(() => completedAgent('{"candidates":[]}')),
      collect: () => rebuildMaterials(17),
      storeWrap: (base, ref) => new CancellingStore(base, ref, (patch) => patch.batchesDone === 1),
    })
    const { runId } = await env.service.start({ by: 'owner', source: 'test' })
    await env.service.whenIdle()
    expect(env.service.status(runId)).toMatchObject({ status: 'cancelled' })
  })

  it('cancels when an abort lands after synthesis and before review', async () => {
    const env = rebuildSetup({
      runner: () => asyncResult(() => completedAgent('{"candidates":[]}')),
      collect: () => rebuildMaterials(1),
      storeWrap: (base, ref) => new CancellingStore(base, ref, (patch) => patch.stage === 'review'),
    })
    const { runId } = await env.service.start({ by: 'owner', source: 'test' })
    await env.service.whenIdle()
    expect(env.service.status(runId)).toMatchObject({ status: 'cancelled' })
  })

  it('drops candidates with unknown cross references and keeps taxonomy assignments', async () => {
    const env = rebuildSetup({
      runner: () =>
        asyncResult(() =>
          completedAgent(
            JSON.stringify({
              candidates: [
                rebuildCandidateJson({
                  id: 'rules.valid-one',
                  placement: { domain: 'orders', type: 'rule', cross_refs: [] },
                }),
                rebuildCandidateJson({
                  id: 'rules.valid-two',
                  placement: { domain: 'orders', type: 'rule', cross_refs: [] },
                }),
                rebuildCandidateJson({
                  id: 'rules.cross',
                  placement: { domain: 'orders', type: 'rule', cross_refs: ['ghost'] },
                }),
              ],
              taxonomy_nodes: [
                { id: 'orders', name: '订单', scope: '交易', parent: '', aliases: [] },
                { id: 'orders.cancel', name: '取消', scope: '', parent: 'orders', aliases: [] },
              ],
            }),
          ),
        ),
    })
    saveTaxonomy(env.dir, {
      nodes: [
        { id: 'orders', name: '订单', scope: '交易', parent: '', aliases: [] },
        { id: 'orders.cancel', name: '取消', scope: '', parent: 'orders', aliases: [] },
      ],
      assignments: [{ entryId: 'old.rule', domain: 'orders', type: 'rule', crossRefs: [] }],
    })
    const { runId } = await env.service.start({ by: 'owner', source: 'test' })
    await env.service.whenIdle()
    const run = finishedRun(env.service, runId)
    expect(run).toMatchObject({ status: 'done', published: 2 })
    const report = readRunReport(run)
    expect(report.invalidCandidates).toHaveLength(1)
    expect(report.invalidCandidates[0]?.reasons.join()).toContain('跨域引用')
    expect(report.taxonomy.assignments.map((item) => item.entryId)).toEqual([
      'old.rule',
      'rules.valid-one',
      'rules.valid-two',
    ])
    const prompt = env.calls[0]?.prompt ?? ''
    expect(prompt).toContain('已归属条目：1 条')
    expect(prompt).toContain('（上级 orders）')
    expect(prompt).toContain('｜交易')
  })

  it('records taxonomy read and write failures in the report', async () => {
    const setup = () =>
      rebuildSetup({
        runner: () =>
          asyncResult(() =>
            completedAgent(
              JSON.stringify({
                candidates: [
                  rebuildCandidateJson({
                    id: 'rules.taxonomy',
                    placement: { domain: 'orders', type: 'rule', cross_refs: [] },
                  }),
                ],
                taxonomy_nodes: [
                  { id: 'orders', name: '订单', scope: '交易', parent: '', aliases: [] },
                ],
              }),
            ),
          ),
      })
    const env = setup()
    const indexPath = join(projectDir(env.config), 'documents/docs/product/library-index.md')
    mkdirSync(indexPath, { recursive: true })
    const { runId } = await env.service.start({ by: 'owner', source: 'test' })
    await env.service.whenIdle()
    const run = finishedRun(env.service, runId)
    const report = readRunReport(run)
    expect(run.status).toBe('failed')
    expect(run.error).toContain('分类索引读取失败')
    expect(report.errors.join('\n')).toContain('分类索引读取失败')
    expect(report.errors.join('\n')).not.toContain('分类索引写入失败')
    expect(statSync(indexPath).isDirectory()).toBe(true)
    const blocked = setup()
    writeFileSync(join(projectDir(blocked.config), 'documents'), 'blocked')
    const started = await blocked.service.start({ by: 'owner', source: 'test' })
    await blocked.service.whenIdle()
    const failedRun = finishedRun(blocked.service, started.runId)
    const failed = readRunReport(failedRun)
    expect(failedRun.status).toBe('failed')
    expect(failedRun.error).toContain('分类索引写入失败')
    expect(failed.errors.join('\n')).toContain('分类索引写入失败')
  })

  it('reports an empty batch plan without materials', async () => {
    const env = rebuildSetup({
      runner: () => asyncResult(() => completedAgent('{"candidates":[]}')),
      collect: () => rebuildMaterials(0),
    })
    const { runId } = await env.service.start({ by: 'owner', source: 'test' })
    await env.service.whenIdle()
    const run = finishedRun(env.service, runId)
    expect(run).toMatchObject({ status: 'done', published: 0 })
    expect(readFileSync(join(run.reportPath, 'report.md'), 'utf8')).toContain('（无分域批次）')
  })

  it('reports merge suggestions against the existing library', async () => {
    const env = rebuildSetup({
      runner: () =>
        asyncResult(() =>
          completedAgent(
            JSON.stringify({
              candidates: [
                rebuildCandidateJson({
                  id: 'rules.new-one',
                  title: '新规则',
                  summary: '新摘要',
                  topics: ['order.cancel'],
                }),
              ],
            }),
          ),
        ),
    })
    writeProjectDoc(
      env.dir,
      `${LIBRARY_DIR}/orders.existing.md`,
      libraryHeader(
        {
          id: 'orders.existing',
          title: '旧规则',
          status: 'confirmed',
          topics: ['order.cancel'],
          summary: '旧摘要',
          source: 'docs/order.md',
          updatedAt: '2026-11-10',
        },
        '旧正文',
      ),
    )
    const { runId } = await env.service.start({ by: 'owner', source: 'test' })
    await env.service.whenIdle()
    const run = finishedRun(env.service, runId)
    const report = readRunReport(run)
    expect(report.mergeSuggestions).toHaveLength(1)
    expect(report.mergeSuggestions[0]).toMatchObject({
      id: 'rules.new-one',
      kind: 'supplement',
      matchedId: 'orders.existing',
    })
    expect(readFileSync(join(run.reportPath, 'report.md'), 'utf8')).toContain('归并建议')
  })

  it('reports a batch failure that carries no reason using its status', async () => {
    const env = rebuildSetup({
      runner: () => asyncResult(() => ({ ...completedAgent(''), status: 'error', reason: '' })),
      collect: () => rebuildMaterials(1),
    })
    const { runId } = await env.service.start({ by: 'owner', source: 'test' })
    await env.service.whenIdle()
    const report = readRunReport(finishedRun(env.service, runId))
    expect(report.errors.join('\n')).toContain('未完成：error')
  })

  it('ignores previous publication records without string ids', async () => {
    const env = rebuildSetup({
      runner: () => asyncResult(() => completedAgent('{"candidates":[]}')),
      collect: () => rebuildMaterials(0),
      seed: (store) => {
        store.save(
          doneRebuildRun({
            runId: 'lrb-bad-previous',
            publishedJson:
              '[{"id":5,"sha256":"s","fingerprint":"f"},{"id":"ok.rule","sha256":5,"fingerprint":"f"}]',
          }),
        )
      },
    })
    const { runId } = await env.service.start({ by: 'owner', source: 'test' })
    await env.service.whenIdle()
    expect(env.service.status(runId)).toMatchObject({ status: 'done', published: 0 })
  })

  it('skips an update whose file disappeared before publishing', async () => {
    let rules = ['签收后不允许取消']
    const env = rebuildSetup({
      runner: () =>
        asyncResult(() =>
          completedAgent(JSON.stringify({ candidates: [rebuildCandidateJson({ rules })] })),
        ),
    })
    const first = await env.service.start({ by: 'owner', source: 'test' })
    await env.service.whenIdle()
    expect(env.service.status(first.runId)).toMatchObject({ status: 'done', published: 1 })
    const file = join(env.entryPath, 'rules.cancel-shipped-order.md')
    rules = ['签收前可取消']
    const second = await env.service.start({ by: 'owner', source: 'test' })
    rmSync(file)
    await env.service.whenIdle()
    const run = finishedRun(env.service, second.runId)
    expect(run).toMatchObject({ status: 'failed', published: 0 })
    expect(run.error).toContain('跳过更新')
    expect(readFileSync(join(run.reportPath, 'run.json'), 'utf8')).toContain('跳过更新')
  })

  it('ignores malformed published entries when confirming', () => {
    const { service, store } = rebuildSetup({
      runner: () => asyncResult(() => completedAgent('{"candidates":[]}')),
      collect: () => rebuildMaterials(0),
    })
    store.save(
      doneRebuildRun({
        runId: 'lrb-malformed-published',
        publishedJson:
          '[null,{"id":5,"sha256":"s"},{"id":"x","sha256":5},{"id":"missing.rule","sha256":"s"}]',
      }),
    )
    expect(service.confirm('lrb-malformed-published', 'owner-confirm:test')).toEqual({
      confirmed: [],
      skipped: [
        { id: 'x', reason: '条目不存在' },
        { id: 'missing.rule', reason: '条目不存在' },
      ],
    })
  })
})

describe('library rebuild confirmation and reporting', () => {
  it('skips confirmation when the entry file or its header is unusable', () => {
    const paths: Record<string, string> = {
      'rules.unreadable': `${LIBRARY_DIR}/unreadable.md`,
      'rules.no-arrow': `${LIBRARY_DIR}/no-arrow.md`,
      'rules.no-status': `${LIBRARY_DIR}/no-status.md`,
      'rules.no-source': `${LIBRARY_DIR}/no-source.md`,
      'rules.no-updated': `${LIBRARY_DIR}/no-updated.md`,
    }
    const { dir, service, store } = rebuildSetup({
      runner: () => asyncResult(() => completedAgent('{"candidates":[]}')),
      collect: () => rebuildMaterials(0),
      load: () => ({
        entries: Object.entries(paths).map(([id, path]) => ({
          entry: {
            id,
            title: id,
            status: 'draft',
            topics: [id],
            summary: 's',
            path,
            ref: '',
            always: false,
            source: `library-rebuild:run#${id}`,
            updatedAt: '2026-11-16',
            body: '',
          },
          sha256: 'x',
          bytes: 1,
          content: '',
        })),
        digest: { entries: [] },
        warnings: [],
      }),
    })
    writeProjectDoc(dir, paths['rules.no-arrow'] ?? '', 'no header terminator')
    writeProjectDoc(
      dir,
      paths['rules.no-status'] ?? '',
      libraryHeader({ status: 'confirmed', source: 'x', updatedAt: '2026-11-16' }),
    )
    writeProjectDoc(
      dir,
      paths['rules.no-source'] ?? '',
      libraryHeader({ status: 'draft', updatedAt: '2026-11-16' }),
    )
    writeProjectDoc(
      dir,
      paths['rules.no-updated'] ?? '',
      libraryHeader({ status: 'draft', source: 'x' }),
    )
    store.save(
      doneRebuildRun({
        runId: 'lrb-unusable',
        publishedJson: JSON.stringify(Object.keys(paths).map((id) => ({ id, sha256: '' }))),
      }),
    )
    const result = service.confirm('lrb-unusable', 'owner-confirm:test')
    expect(result.confirmed).toEqual([])
    expect(result.skipped).toEqual([
      { id: 'rules.unreadable', reason: '条目不可读' },
      { id: 'rules.no-arrow', reason: '无法识别条目头' },
      { id: 'rules.no-status', reason: '无法识别条目头' },
      { id: 'rules.no-source', reason: '无法识别条目头' },
      { id: 'rules.no-updated', reason: '无法识别条目头' },
    ])
  })

  it('falls back to the queued record when the store cannot read the run back', async () => {
    const dir = tempDir('forgeloop-gap-rebuild-store-')
    mkdirSync(join(dir, 'docs'), { recursive: true })
    writeFileSync(join(dir, 'docs/order.md'), '# 取消规则\n\n已发货订单在签收前可以取消。\n')
    const config = resolveConfig(
      {
        project: 'p',
        projectPath: dir,
        recordsRoot: join(dir, 'records'),
        owner: 'owner',
        autoAdvance: false,
      },
      dir,
    )
    const db = Database.open(join(projectDir(config), 'records.sqlite'))
    databases.push(db)
    const updates: unknown[] = []
    const store = new UnreadableRebuildStore(db, updates)
    const service = new LibraryRebuildService({
      config,
      store,
      runner: { run: () => asyncResult(() => completedAgent('{"candidates":[]}')) },
      load: () => ({ entries: [], digest: { entries: [] }, warnings: [] }),
      collect: () => rebuildMaterials(0),
      now: () => REBUILD_NOW,
    })
    const started = await service.start({ by: 'owner', source: 'test' })
    expect(started.status.status).toBe('queued')
    await service.whenIdle()
    expect(updates.length).toBeGreaterThan(0)
  })

  it('marks the run failed when the report file cannot be written', async () => {
    let release: (() => void) | undefined
    const pending = new Promise<void>((resolve) => {
      release = () => {
        resolve()
      }
    })
    const env = rebuildSetup({
      runner: async () => {
        await pending
        return completedAgent('{"candidates":[]}')
      },
      collect: () => rebuildMaterials(0),
    })
    const { runId } = await env.service.start({ by: 'owner', source: 'test' })
    mkdirSync(join(projectDir(env.config), 'library-rebuild', runId, 'run.json'), {
      recursive: true,
    })
    release?.()
    await env.service.whenIdle()
    const run = finishedRun(env.service, runId)
    expect(run).toMatchObject({ status: 'failed', reportPath: '' })
    expect(run.error).toContain('报告写入失败：run.json')
    expect(
      statSync(join(projectDir(env.config), 'library-rebuild', runId, 'run.json')).isDirectory(),
    ).toBe(true)
  })
})

function libraryHeader(fields: Record<string, unknown>, body = ''): string {
  return `<!-- library\n${JSON.stringify(fields)}\n-->\n\n${body}`
}

function libraryEntryContent(
  id: string,
  body: string,
  extra: Record<string, unknown> = {},
): string {
  return libraryHeader(
    {
      id,
      title: `规则 ${id}`,
      status: 'confirmed',
      topics: [id],
      summary: '规则摘要',
      source: 'user:owner',
      updatedAt: '2026-11-13',
      ...extra,
    },
    body,
  )
}

function writeProjectDoc(root: string, relative: string, content: string): void {
  const path = join(root, relative)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

function sha256OfText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

describe('library document gaps', () => {
  it('reuses cached non-entry and referenced documents across loads', () => {
    const root = tempDir('forgeloop-gap-library-cache-')
    writeProjectDoc(root, `${LIBRARY_DIR}/README.md`, '# 索引\n')
    writeProjectDoc(
      root,
      `${LIBRARY_DIR}/ref.rule.md`,
      libraryEntryContent('ref.rule', '', { ref: 'docs/ref.md' }),
    )
    writeProjectDoc(root, 'docs/ref.md', '引用正文\n')
    const first = loadLibrary(root)
    expect(first.entries.map((item) => item.entry.id)).toEqual(['ref.rule'])
    expect(first.warnings[0]).toContain('跳过非条目文档')
    const second = loadLibrary(root)
    expect(second.entries.map((item) => item.entry.id)).toEqual(['ref.rule'])
    expect(second.entries[0]?.content).toBe('引用正文\n')
    expect(second.warnings).toEqual(first.warnings)
  })

  it('reads project Markdown per entry while the store has no version, unaffected by broken siblings', () => {
    const root = tempDir('forgeloop-gap-library-read-')
    const relative = `${LIBRARY_DIR}/rule.a.md`
    writeProjectDoc(root, relative, libraryEntryContent('rule.a', '正文一'))
    const database = Database.open(join(root, 'records.sqlite'))
    const repo = new Repository(database)
    repos.push(repo)
    const loaded = loadLibrary(root)
    repo.syncLibrary(loaded.entries, '2026-11-24T10:00:00.000Z')
    const source = { recordsRoot: root, projectPath: root, repo }
    expect(readLibraryDocument({ ...source, id: 'rule.a' })?.entry.id).toBe('rule.a')
    expect(readLibraryDocument({ ...source, id: 'missing.rule' })).toBeNull()

    writeProjectDoc(root, relative, libraryEntryContent('rule.a', '正文二'))
    expect(readLibraryDocument({ ...source, id: 'rule.a' })?.entry.body).toBe('正文二')

    writeProjectDoc(root, `${LIBRARY_DIR}/broken.rule.md`, '<!-- library\n{broken}\n-->\n')
    expect(readLibraryDocument({ ...source, id: 'rule.a' })?.entry.body).toBe('正文二')

    writeProjectDoc(root, relative, '<!-- library\n{broken}\n-->\n')
    expect(() => readLibraryDocument({ ...source, id: 'rule.a' })).toThrow('不是合法 JSON')

    repo.syncLibrary([], '2026-11-24T10:01:00.000Z')
    expect(() => readLibraryDocument({ ...source, id: 'rule.a' })).toThrow('不是合法 JSON')
  })

  it('publishes new and updated entries, skipping identical content', () => {
    const root = tempDir('forgeloop-gap-library-publish-')
    const synced: string[][] = []
    const newPath = `${LIBRARY_DIR}/new.rule.md`
    const created = publishLibraryDocuments(
      root,
      [{ path: newPath, content: libraryEntryContent('new.rule', '新正文') }],
      (library) => synced.push(library.entries.map((item) => item.entry.id)),
    )
    expect(created.entries.map((item) => item.entry.id)).toEqual(['new.rule'])
    expect(synced).toEqual([['new.rule']])

    const updatePath = `${LIBRARY_DIR}/update.rule.md`
    writeProjectDoc(root, updatePath, libraryEntryContent('update.rule', '旧正文'))
    const previous = readFileSync(join(root, updatePath), 'utf8')
    publishLibraryDocuments(root, [
      {
        path: updatePath,
        content: libraryEntryContent('update.rule', '新正文'),
        expectedSha256: sha256OfText(previous),
      },
    ])
    expect(readFileSync(join(root, updatePath), 'utf8')).toContain('新正文')

    const unchanged = readFileSync(join(root, updatePath), 'utf8')
    publishLibraryDocuments(root, [{ path: updatePath, content: unchanged }])
    expect(readFileSync(join(root, updatePath), 'utf8')).toBe(unchanged)
  })

  it('rejects duplicate paths, out-of-library targets, oversized bodies and changed files', () => {
    const root = tempDir('forgeloop-gap-library-reject-')
    const path = `${LIBRARY_DIR}/dup.rule.md`
    expect(() =>
      publishLibraryDocuments(root, [
        { path, content: libraryEntryContent('dup.one', 'a') },
        { path, content: libraryEntryContent('dup.two', 'b') },
      ]),
    ).toThrow('重复路径')
    expect(() =>
      publishLibraryDocuments(root, [
        { path: 'docs/other.md', content: libraryEntryContent('other.rule', 'a') },
      ]),
    ).toThrow('越界')
    expect(() =>
      publishLibraryDocuments(root, [
        {
          path: `${LIBRARY_DIR}/big.rule.md`,
          content: libraryEntryContent('big.rule', 'x'.repeat(64 * 1024 + 1)),
        },
      ]),
    ).toThrow('超过读取上限')
    writeProjectDoc(
      root,
      `${LIBRARY_DIR}/changed.rule.md`,
      libraryEntryContent('changed.rule', '旧'),
    )
    expect(() =>
      publishLibraryDocuments(root, [
        {
          path: `${LIBRARY_DIR}/changed.rule.md`,
          content: libraryEntryContent('changed.rule', '新'),
          expectedSha256: 'not-the-current-digest',
        },
      ]),
    ).toThrow('已变化')
  })

  it('rejects a reference that cannot be read and a missing project root', () => {
    const root = tempDir('forgeloop-gap-library-ref-')
    expect(() =>
      publishLibraryDocuments(root, [
        {
          path: `${LIBRARY_DIR}/ref.rule.md`,
          content: libraryEntryContent('ref.rule', '', { ref: 'docs/missing.md' }),
        },
      ]),
    ).toThrow('引用条目')
    expect(() =>
      publishLibraryDocuments(join(root, 'missing-project'), [
        { path: `${LIBRARY_DIR}/a.rule.md`, content: libraryEntryContent('a.rule', 'a') },
      ]),
    ).toThrow('项目目录不存在')
  })

  it('refuses to publish while another host holds the publication lock', () => {
    const root = tempDir('forgeloop-gap-library-lock-')
    const lockDir = join(root, LIBRARY_DIR, '.publication', 'host.lock')
    mkdirSync(lockDir, { recursive: true })
    writeFileSync(
      join(lockDir, 'owner.json'),
      JSON.stringify({ owner: 'other-host', pid: process.pid, acquiredAt: '2026-11-24T10:00:00Z' }),
    )
    expect(() =>
      publishLibraryDocuments(root, [
        { path: `${LIBRARY_DIR}/lock.rule.md`, content: libraryEntryContent('lock.rule', 'a') },
      ]),
    ).toThrow('需求库正在发布')
  })

  it('restores written files when the index refresh fails', () => {
    const root = tempDir('forgeloop-gap-library-restore-')
    const createdPath = `${LIBRARY_DIR}/created.rule.md`
    expect(() =>
      publishLibraryDocuments(
        root,
        [{ path: createdPath, content: libraryEntryContent('created.rule', '新') }],
        () => {
          throw new Error('index down')
        },
      ),
    ).toThrow('index down')
    expect(existsSync(join(root, createdPath))).toBe(false)

    const updatedPath = `${LIBRARY_DIR}/updated.rule.md`
    const before = libraryEntryContent('updated.rule', '旧正文')
    writeProjectDoc(root, updatedPath, before)
    expect(() =>
      publishLibraryDocuments(
        root,
        [
          {
            path: updatedPath,
            content: libraryEntryContent('updated.rule', '新正文'),
            expectedSha256: sha256OfText(before),
          },
        ],
        () => {
          throw new Error('index down')
        },
      ),
    ).toThrow('index down')
    expect(readFileSync(join(root, updatedPath), 'utf8')).toBe(before)
  })
})

const HANDOFF_REQ = 'req-gap-handoff'
const HANDOFF_NOW = '2026-11-05T10:00:00.000Z'
let handoffArtifact = ''
let handoffArtifactPath = ''

function handoffToolScript(): string {
  return [
    'import json, os, sys',
    'args = sys.argv',
    'op = args[args.index("--op") + 1]',
    'plan = json.load(open(args[args.index("--plan") + 1]))',
    'artifact = plan["artifact"]["sha256"]',
    'tag = plan["params"].get("tag", "")',
    'if op == "preflight":',
    '    failed = tag == "FAIL_PREFLIGHT"',
    '    print(json.dumps({"ok": not failed, "state": "ready" if not failed else "failed", "restorePoint": "rp-1", "detail": "preflight"}))',
    'elif op == "apply":',
    '    print(json.dumps({"ok": True, "state": "applied", "detail": "ok"}))',
    'elif op == "status":',
    '    running = "0" * 64 if tag == "OLD_RUNNING" else artifact',
    '    print(json.dumps({"ok": True, "state": "running", "version": "1.0.0", "artifactSha256": artifact, "runningArtifactSha256": running, "runningPid": os.getpid(), "runningStartedAt": "2026-11-05T10:00:00Z", "detail": "status"}))',
  ].join('\n')
}

function handoffPlan(reqId = HANDOFF_REQ): TaskPlan {
  return {
    taskPlanId: `plan-${reqId}-1`,
    requirementId: reqId,
    project: 'p',
    planVersion: 1,
    requirementVersion: 1,
    tasks: [
      {
        taskId: 'a',
        goal: '写文档',
        files: ['docs/a.md'],
        acceptance: '存在',
        testCommand: ['true'],
        dependsOn: [],
        limits: { limitSeconds: -1, maxFailureRounds: -1 },
        authorizationSource: 'system-admission:test',
      },
    ],
    createdAt: '2026-11-05T10:00:00.000Z',
  }
}

type FixtureDeploymentTarget = RawDeploymentTarget & { readonly autoDeliver?: boolean }

function handoffEnv(targets?: FixtureDeploymentTarget[]) {
  const dir = tempDir('forgeloop-gap-handoff-')
  const database = Database.open(join(dir, 'records.sqlite'))
  const repo = new Repository(database)
  repos.push(repo)
  const toolDir = join(dir, '.forgeloop', 'projects', 'p', 'deployments', 'tools')
  mkdirSync(toolDir, { recursive: true })
  const script = join(toolDir, 'tool.py')
  writeFileSync(script, handoffToolScript())
  handoffArtifactPath = join(dir, 'candidate.tgz')
  writeFileSync(handoffArtifactPath, 'candidate')
  handoffArtifact = createHash('sha256').update('candidate').digest('hex')
  const config = resolveConfig(
    {
      project: 'p',
      projectPath: dir,
      recordsRoot: join(dir, '.forgeloop'),
      deployments: {
        enabled: true,
        alerts: { webhook: 'https://example.com/hook' },
        tools: [
          {
            id: 't',
            kind: 'python',
            path: script,
            capabilities: ['preflight', 'apply', 'status', 'rollback'],
            timeoutSeconds: 10,
          },
        ],
        targets: targets ?? [
          { id: 'auto', toolId: 't', approval: 'auto', autoDeliver: true, rollback: { keep: 1 } },
        ],
      },
    },
    dir,
  )
  return { dir, repo, config }
}

function handoffAdmission(
  reqId: string,
  requirementVersion = 1,
): Parameters<Repository['recordAdmission']>[0] {
  return {
    requirementId: reqId,
    requirementVersion,
    decision: {
      admit: true,
      code: 'admitted',
      reason: 'ok',
      basis: {
        policyVersion: 'test',
        source: 'test',
        submittedBy: 'owner',
        owner: 'owner',
        project: 'p',
        projectPath: '/tmp',
        requirementVersion,
        analysisVersion: 1,
        trustedSource: true,
        allowAnySource: false,
        requireOwner: false,
        codeCommitAllowed: true,
      },
    },
    decidedBy: 'system:admission',
    createdAt: '2026-11-05T09:01:00.000Z',
  }
}

function submitHandoff(repo: Repository, reqId = HANDOFF_REQ): void {
  repo.submit({
    reqId,
    project: 'p',
    text: '自动交付测试',
    submittedBy: 'owner',
    source: 'test',
    now: '2026-11-05T09:00:00.000Z',
  })
}

function seedDelivery(repo: Repository): void {
  submitHandoff(repo)
  repo.recordAdmission(handoffAdmission(HANDOFF_REQ))
  repo.recordTaskPlan(handoffPlan())
  repo.recordCodeCandidate({
    requirementId: HANDOFF_REQ,
    planVersion: 1,
    candidateVersion: 1,
    candidateSha256: 'c'.repeat(64),
    requirementVersion: 1,
    baselineCommit: 'b'.repeat(40),
    snapshotCommit: 's'.repeat(40),
    diffPath: '/tmp/candidate.diff',
    diffSha256: 'd'.repeat(64),
    createdAt: '2026-11-05T09:02:00.000Z',
  })
  repo.recordVerification({
    requirementId: HANDOFF_REQ,
    planVersion: 1,
    candidateSha256: 'c'.repeat(64),
    requirementVersion: 1,
    workspaceSha256: 'w'.repeat(64),
    verdict: 'pass',
    reportJson: '{}',
    reportPath: '/tmp/verification.json',
    reportSha256: 'r'.repeat(64),
    evidenceDir: '/tmp/verification',
    sessionId: 'session-1',
    verifiedAt: '2026-11-05T09:03:00.000Z',
  })
  repo.recordBusinessReview({
    requirementId: HANDOFF_REQ,
    planVersion: 1,
    candidateSha256: 'c'.repeat(64),
    requirementVersion: 1,
    verificationSha256: 'r'.repeat(64),
    verdict: 'pass',
    reportJson: '{}',
    reportPath: '/tmp/review.json',
    reportSha256: 'v'.repeat(64),
    sessionId: 'session-1',
    reviewedAt: '2026-11-05T09:04:00.000Z',
  })
  repo.recordCommit({
    requirementId: HANDOFF_REQ,
    planVersion: 1,
    candidateSha256: 'c'.repeat(64),
    commitSha: 'e'.repeat(40),
    commitMessage: '自动交付测试',
    checkCommand: [],
    checkLogPath: '/tmp/check.log',
    checkSha256: 'f'.repeat(64),
    files: ['docs/a.md'],
    committedAt: '2026-11-05T09:05:00.000Z',
  })
  repo.setStatus(HANDOFF_REQ, 'committed', '已提交')
}

function buildStub(repo: Repository) {
  return vi.fn((reqId: string): Promise<OperationResult> =>
    asyncResult(() => {
      repo.recordCandidateBuild({
        reqId,
        planVersion: 1,
        candidateSha256: 'c'.repeat(64),
        verificationSha256: 'r'.repeat(64),
        packageVersion: '1.0.0',
        artifactSha256: handoffArtifact,
        tarball: handoffArtifactPath,
        files: ['lib/index.js'],
        gitHead: 'head',
        builtAt: '2026-11-05T09:06:00.000Z',
        evidenceDir: '/tmp/build',
      })
      return ok('built', { artifactSha256: handoffArtifact })
    }),
  )
}

function deploymentsFor(
  config: ReturnType<typeof handoffEnv>['config'],
  repo: Repository,
): Deployments {
  return new Deployments({
    config,
    store: repo.deploymentStore,
    gate: () => ({ ok: true, reason: '' }),
    now: () => HANDOFF_NOW,
    alert: () => asyncResult(() => ({ ok: true, error: '' })),
  })
}

function handoffFor(input: {
  config: ReturnType<typeof handoffEnv>['config']
  repo: Repository
  deployments: Deployments
  service: DeploymentService
  build: (reqId: string) => Promise<OperationResult>
}): DeliveryHandoff {
  return new DeliveryHandoff({
    config: input.config,
    repo: input.repo,
    now: () => HANDOFF_NOW,
    buildCandidate: input.build,
    deployments: input.deployments,
    deploymentService: input.service,
    ops: { recheckFix: () => asyncResult(() => undefined) },
  })
}

describe('delivery handoff gaps', () => {
  it('skips a requirement that disappears between listing and planning', async () => {
    const { repo, config } = handoffEnv()
    const deployments = deploymentsFor(config, repo)
    const service = new DeploymentService({ config, repo, deployments })
    const ghost: Requirement = {
      reqId: 'ghost',
      project: 'p',
      status: 'committed',
      blockedReason: '',
      versions: [],
      submittedBy: 'owner',
      source: 'test',
    }
    vi.spyOn(repo, 'listRequirements').mockReturnValue([ghost])
    const build = vi.fn((): Promise<OperationResult> => asyncResult(() => ok('unused')))
    const handoff = handoffFor({
      config,
      repo,
      deployments,
      service,
      build,
    })
    const result = await handoff.tick()
    expect(build).not.toHaveBeenCalled()
    expect(result.built).toBe(0)
  })

  it('skips an admission for another version and a missing code candidate', async () => {
    const { repo, config } = handoffEnv()
    submitHandoff(repo, 'req-stale-admission')
    repo.recordAdmission(handoffAdmission('req-stale-admission', 2))
    repo.setStatus('req-stale-admission', 'committed', '')
    submitHandoff(repo, 'req-no-candidate')
    repo.recordAdmission(handoffAdmission('req-no-candidate'))
    repo.recordTaskPlan(handoffPlan('req-no-candidate'))
    repo.setStatus('req-no-candidate', 'committed', '')
    const deployments = deploymentsFor(config, repo)
    const service = new DeploymentService({ config, repo, deployments })
    const build = vi.fn((): Promise<OperationResult> => asyncResult(() => ok('unused')))
    const handoff = handoffFor({ config, repo, deployments, service, build })
    const result = await handoff.tick()
    expect(build).not.toHaveBeenCalled()
    expect(result.built).toBe(0)
  })

  it('delivers only auto targets bound to the requirement or to all requirements', async () => {
    const targets = [
      { id: 'auto', toolId: 't', approval: 'auto', autoDeliver: true, rollback: { keep: 1 } },
      {
        id: 'bound',
        toolId: 't',
        approval: 'auto',
        autoDeliver: true,
        rollback: { keep: 1 },
        requirementId: HANDOFF_REQ,
      },
      {
        id: 'other',
        toolId: 't',
        approval: 'auto',
        autoDeliver: true,
        rollback: { keep: 1 },
        requirementId: 'other-req',
      },
      {
        id: 'manual',
        toolId: 't',
        approval: 'auto',
        autoDeliver: false,
        rollback: { keep: 1 },
      },
    ]
    const { repo, config } = handoffEnv(targets)
    seedDelivery(repo)
    const deployments = deploymentsFor(config, repo)
    const service = new DeploymentService({ config, repo, deployments })
    const build = buildStub(repo)
    const handoff = handoffFor({ config, repo, deployments, service, build })
    const result = await handoff.tick()
    expect(build).toHaveBeenCalledTimes(1)
    expect(result.built).toBe(1)
    expect(
      deployments
        .list()
        .map((intent) => intent.targetId)
        .sort(),
    ).toEqual(['auto', 'bound'])
    expect(deployments.list().every((intent) => intent.state === 'verified')).toBe(true)
    expect(repo.deliveryStore.handoff(HANDOFF_REQ, 'c'.repeat(64), 'auto')?.state).toBe('verified')
  })

  it('maps every deployment service state to a handoff outcome', async () => {
    const targets = ['applying', 'verified', 'applied', 'empty', 'failed', 'awaiting'].map(
      (id) => ({
        id,
        toolId: 't',
        approval: 'auto',
        autoDeliver: true,
        rollback: { keep: 1 },
      }),
    )
    const { repo, config } = handoffEnv(targets)
    seedDelivery(repo)
    const deployments = deploymentsFor(config, repo)
    const states: Record<string, string> = {
      applying: 'applying',
      verified: 'verified',
      applied: 'applied_pending_verify',
      empty: '',
      failed: 'failed',
      awaiting: 'awaiting_approval',
    }
    const service = new DeploymentService({ config, repo, deployments })
    vi.spyOn(service, 'request').mockImplementation((input) =>
      asyncResult(() => ({
        ok: true,
        code: 'ok',
        message: 'ok',
        data: { intentId: `dep-${input.targetId}`, state: states[input.targetId] ?? 'draft' },
      })),
    )
    const build = buildStub(repo)
    const handoff = handoffFor({ config, repo, deployments, service, build })
    const result = await handoff.tick()
    expect(result).toMatchObject({
      built: 1,
      awaiting: 0,
      proposed: 1,
      applied: 2,
      verified: 1,
      failed: 3,
    })
    expect(repo.deliveryStore.handoff(HANDOFF_REQ, 'c'.repeat(64), 'applying')?.state).toBe(
      'deployed',
    )
    expect(repo.deliveryStore.handoff(HANDOFF_REQ, 'c'.repeat(64), 'verified')?.state).toBe(
      'verified',
    )
    expect(repo.deliveryStore.handoff(HANDOFF_REQ, 'c'.repeat(64), 'applied')?.state).toBe(
      'verify_failed',
    )
    expect(repo.deliveryStore.handoff(HANDOFF_REQ, 'c'.repeat(64), 'empty')?.state).toBe(
      'deploy_failed',
    )
    expect(repo.deliveryStore.handoff(HANDOFF_REQ, 'c'.repeat(64), 'failed')?.detail).toContain(
      '状态 failed',
    )
    expect(repo.deliveryStore.handoff(HANDOFF_REQ, 'c'.repeat(64), 'awaiting')?.state).toBe(
      'proposed',
    )
  })

  it('waits for acceptance without a stored fingerprint and proceeds once accepted', async () => {
    const targets = [
      { id: 'owner', toolId: 't', approval: 'owner', autoDeliver: true, rollback: { keep: 1 } },
    ]
    const { repo, config } = handoffEnv(targets)
    seedDelivery(repo)
    const deployments = deploymentsFor(config, repo)
    const service = new DeploymentService({ config, repo, deployments })
    const build = buildStub(repo)
    vi.spyOn(repo, 'acceptance').mockReturnValueOnce({
      accepted_at: '2026-11-05T09:30:00.000Z',
      accepted_by: 'owner',
      acceptance_source: 'test',
      acceptance_fingerprint: '',
    })
    const waiting = handoffFor({ config, repo, deployments, service, build })
    await waiting.tick()
    expect(repo.deliveryStore.handoff(HANDOFF_REQ, 'c'.repeat(64), 'owner')?.state).toBe(
      'awaiting_acceptance',
    )

    repo.recordAcceptance({
      reqId: HANDOFF_REQ,
      acceptedBy: 'owner',
      source: 'test',
      fingerprint: expectedAcceptanceFingerprints(repo, HANDOFF_REQ, handoffArtifact)[0] ?? '',
      now: '2026-11-05T10:00:00.000Z',
    })
    const accepted = handoffFor({ config, repo, deployments, service, build })
    await accepted.tick()
    expect(deployments.list()).toHaveLength(1)
    expect(deployments.list()[0]?.state).toBe('awaiting_approval')
    expect(repo.deliveryStore.handoff(HANDOFF_REQ, 'c'.repeat(64), 'owner')?.state).toBe('proposed')
  })

  it('leaves applied intents for unknown and owner targets pending verification', async () => {
    const targets = [
      { id: 'auto', toolId: 't', approval: 'auto', autoDeliver: true, rollback: { keep: 1 } },
      {
        id: 'owner-target',
        toolId: 't',
        approval: 'owner',
        autoDeliver: true,
        rollback: { keep: 1 },
      },
    ]
    const { repo, config } = handoffEnv(targets)
    seedDelivery(repo)
    repo.setStatus(HANDOFF_REQ, 'draft', '')
    const intents: ReadonlyArray<readonly [string, string]> = [
      ['dep-ghost', 'ghost'],
      ['dep-owner', 'owner-target'],
    ]
    for (const [intentId, targetId] of intents) {
      repo.deploymentStore.recordDeploymentIntent({
        intentId,
        project: 'p',
        targetId,
        requirementId: HANDOFF_REQ,
        artifactSha256: handoffArtifact,
        artifactPath: handoffArtifactPath,
        artifactVersion: '1.0.0',
        source: `gap-${intentId}`,
        approval: targetId === 'ghost' ? 'auto' : 'owner',
        state: 'applied_pending_verify',
        createdAt: HANDOFF_NOW,
        updatedAt: HANDOFF_NOW,
      })
    }
    const deployments = deploymentsFor(config, repo)
    const service = new DeploymentService({ config, repo, deployments })
    const handoff = handoffFor({
      config,
      repo,
      deployments,
      service,
      build: vi.fn((): Promise<OperationResult> => asyncResult(() => ok('unused'))),
    })
    const result = await handoff.tick()
    expect(repo.deploymentStore.deploymentIntent('dep-ghost')?.state).toBe('applied_pending_verify')
    expect(repo.deploymentStore.deploymentIntent('dep-owner')?.state).toBe('applied_pending_verify')
    expect(result.verified).toBe(0)
    expect(result.failed).toBe(0)
  })

  it('counts and records a failed verification of an applied auto target', async () => {
    const targets = [
      {
        id: 'auto',
        toolId: 't',
        approval: 'auto',
        autoDeliver: true,
        rollback: { keep: 1 },
        params: { tag: 'OLD_RUNNING' },
      },
    ]
    const { repo, config } = handoffEnv(targets)
    seedDelivery(repo)
    const build = buildStub(repo)
    await build(HANDOFF_REQ)
    const deployments = deploymentsFor(config, repo)
    const service = new DeploymentService({ config, repo, deployments })
    const requested = await service.request({
      targetId: 'auto',
      by: 'owner',
      source: 'manual-gap',
      requirementId: HANDOFF_REQ,
    })
    expect(requested.ok).toBe(true)
    expect(deployments.list()[0]?.state).toBe('applied_pending_verify')
    repo.setStatus(HANDOFF_REQ, 'draft', '')
    const handoff = handoffFor({ config, repo, deployments, service, build })
    const result = await handoff.tick()
    expect(result.verified).toBe(0)
    expect(result.failed).toBe(1)
    expect(deployments.list()[0]?.state).toBe('verify_failed')
  })
})

describe('log gaps', () => {
  it('resolves the newest host log file by modification time', () => {
    const root = tempDir('forgeloop-gap-log-host-')
    const config = configOf(root)
    const logs = join(config.recordsRoot, 'logs')
    mkdirSync(logs, { recursive: true })
    const older = join(logs, 'plugin.2026-11-23.1.log')
    const newer = join(logs, 'plugin.2026-11-24.1.log')
    writeFileSync(older, 'old\n')
    writeFileSync(newer, 'new\n')
    utimesSync(older, new Date('2026-11-23T08:00:00.000Z'), new Date('2026-11-23T08:00:00.000Z'))
    utimesSync(newer, new Date('2026-11-24T08:00:00.000Z'), new Date('2026-11-24T08:00:00.000Z'))
    expect(hostLogPath(config)).toBe(newer)
    expect(hostLogPath(configOf(join(root, 'missing')))).toContain('plugin.log')
  })

  it('stops redacting beyond the recursion depth and keeps non-secret values', () => {
    expect(redactValue('sk-abcdefgh')).toBe('sk-[REDACTED]')
    let shallow: unknown = 'sk-abcdefgh'
    for (let index = 0; index < 8; index += 1) shallow = { child: shallow }
    expect(JSON.stringify(redactValue(shallow))).toContain('[REDACTED]')
    let deep: unknown = 'sk-abcdefgh'
    for (let index = 0; index < 9; index += 1) deep = { child: deep }
    expect(JSON.stringify(redactValue(deep))).not.toContain('[REDACTED]')
    expect(redactValue({ api_key: 'abc', count: 3, nested: [true, null] })).toEqual({
      api_key: '[REDACTED]',
      count: 3,
      nested: [true, null],
    })
  })

  it('records an error without a stack and a non-string failure value', () => {
    const root = tempDir('forgeloop-gap-log-error-')
    const config = configOf(root)
    const path = join(root, 'plugin.log')
    const logger = createPluginLogger(config, {
      now: () => new Date('2026-11-24T10:00:00.000Z'),
      destination: pino.destination({ dest: path, sync: true, mkdir: true }),
    })
    const error = new Error('boom')
    Object.defineProperty(error, 'stack', { value: undefined, configurable: true })
    logger.error('failed', { error })
    logger.warn('plain', { error: 42, count: 2, event: 'gap.event' })
    const lines = readFileSync(path, 'utf8').trim().split('\n').map(logRecord)
    expect(lines[0]?.['error']).toEqual({ name: 'Error', message: 'boom', stack: '' })
    expect(lines[1]?.['error']).toEqual({ name: 'Error', message: '42', stack: '' })
    expect(lines[1]).toMatchObject({ count: 2, event: 'gap.event' })
  })

  it('emits again without a folded count when the window passed with no repeats', () => {
    const root = tempDir('forgeloop-gap-log-dedupe-')
    const config = configOf(root)
    const path = join(root, 'plugin.log')
    let clock = Date.parse('2026-11-24T10:00:00.000Z')
    const logger = createPluginLogger(config, {
      now: () => new Date(clock),
      destination: pino.destination({ dest: path, sync: true, mkdir: true }),
    })
    logger.error('single failure')
    clock += 61_000
    logger.error('single failure')
    const lines = readFileSync(path, 'utf8').trim().split('\n').map(logRecord)
    expect(lines).toHaveLength(2)
    expect(lines[1]).not.toHaveProperty('repeated')
  })

  it('keeps logging when the dedupe table has no room to trim', () => {
    const root = tempDir('forgeloop-gap-log-dedupe-empty-')
    const config = configOf(root)
    const path = join(root, 'plugin.log')
    const logger = createPluginLogger(config, {
      now: () => new Date('2026-11-24T10:00:00.000Z'),
      destination: pino.destination({ dest: path, sync: true, mkdir: true }),
      dedupeMaxEntries: -1,
    })
    logger.error('kept')
    expect(readFileSync(path, 'utf8')).toContain('kept')
  })

  it('builds production loggers with and without a rotation size', () => {
    const root = tempDir('forgeloop-gap-log-production-')
    const sized = createPluginLogger(configOf(root, { logging: { maxBytes: 1024 * 1024 } }), {
      echo: false,
    })
    sized.info('sized')
    const unsized = createPluginLogger(
      configOf(join(root, 'second'), { logging: { maxBytes: 0 } }),
      { echo: false },
    )
    unsized.info('unsized')
  })

  it('runs scheduled maintenance from the production logger timer', () => {
    const root = tempDir('forgeloop-gap-log-timer-')
    const config = configOf(root)
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    try {
      vi.setSystemTime(new Date('2026-11-24T10:00:00.000Z'))
      const logger = createPluginLogger(config, { echo: false })
      const directory = dirname(join(root, 'records', 'projects', 'p', 'logs', 'plugin.log'))
      const active = join(directory, 'plugin.log')
      writeFileSync(active, 'yesterday\n')
      utimesSync(active, new Date('2026-11-23T08:00:00.000Z'), new Date('2026-11-23T08:00:00.000Z'))
      vi.advanceTimersByTime(6 * 60 * 60 * 1000)
      expect(existsSync(`${active}.gz`)).toBe(true)
      expect(readFileSync(`${active}.gz`)).toEqual(gzipSync('yesterday\n'))
      logger.info('after maintenance')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps an existing gzip and skips growth-guarded compression', () => {
    const dir = tempDir('forgeloop-gap-log-compress-')
    const existingGzip = join(dir, 'plugin.2026-11-22.1.log.gz')
    writeFileSync(existingGzip, gzipSync('already\n'))
    writeFileSync(join(dir, 'plugin.2026-11-22.1.log'), 'source\n')
    expect(maintainLogFiles(dir, { now: new Date('2026-11-24T10:00:00.000Z') })).toEqual({
      compressed: 1,
      deleted: 0,
    })
    expect(existsSync(join(dir, 'plugin.2026-11-22.1.log'))).toBe(false)
    expect(readFileSync(existingGzip)).toEqual(gzipSync('already\n'))

    const guarded = tempDir('forgeloop-gap-log-guard-')
    const active = join(guarded, 'plugin.log')
    writeFileSync(active, 'stale\n')
    utimesSync(active, new Date('2026-11-23T08:00:00.000Z'), new Date('2026-11-23T08:00:00.000Z'))
    writeFileSync(`${active}.gz`, gzipSync('older\n'))
    expect(maintainLogFiles(guarded, { now: new Date('2026-11-24T10:00:00.000Z') })).toEqual({
      compressed: 0,
      deleted: 0,
    })
    expect(existsSync(active)).toBe(true)
  })

  it('does not delete compressed files with an unparseable date', () => {
    const dir = tempDir('forgeloop-gap-log-date-')
    const invalid = join(dir, 'plugin.2026-99-99.1.log.gz')
    writeFileSync(invalid, gzipSync('invalid date\n'))
    expect(maintainLogFiles(dir, { now: new Date('2026-11-24T10:00:00.000Z') }).deleted).toBe(0)
    expect(existsSync(invalid)).toBe(true)
  })
})
