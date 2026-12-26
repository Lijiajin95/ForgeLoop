import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseLibraryEntry, type LibraryStatus } from '../src/domain/library.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import {
  architectureProgress,
  cancelArchitectureEvaluation,
  compareSelectedArchitecture,
  evaluateArchitecture,
} from '../src/runtime/architecture-evaluation.js'
import {
  libraryArchitectureEvidence,
  observationGraph,
} from '../src/runtime/architecture-library.js'
import { semanticLibraryInput } from '../src/runtime/architecture-semantic-input.js'
import { publishLibraryEntry } from '../src/runtime/library-storage.js'
import * as workspace from '../src/runtime/workspace.js'

const project = 'delivery'
const commit = 'a'.repeat(40)
const base = 'b'.repeat(40)
const at = '2026-12-12T12:00:00.000Z'
const graph = [
  { path: 'ship.ts', layer: 'domain', dependsOn: [] },
  { path: 'queue.ts', layer: 'domain', dependsOn: ['ship.ts'] },
  { path: 'ship.test.ts', layer: 'test', dependsOn: ['ship.ts'] },
]
let root: string
let repo: Repository
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'architecture-runtime-'))
  repo = new Repository(Database.open(join(root, 'projects', project, 'records.sqlite')))
})
afterEach(() => {
  vi.restoreAllMocks()
  repo.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})
function config() {
  return { project, recordsRoot: root, projectPath: root }
}
function document(id: string, status: LibraryStatus, body: string) {
  const header = {
    id,
    status,
    title: id,
    topics: ['delivery'],
    summary: id,
    source: status === 'confirmed' ? 'owner-confirm:test' : 'code:test',
    updatedAt: '2026-12-12',
  }
  return '<!-- library\n' + JSON.stringify(header) + '\n-->\n\n' + body
}
function block(data: unknown) {
  return '```forgeloop-architecture\n' + JSON.stringify(data) + '\n```'
}
function publish(id: string, body: string, status: LibraryStatus = 'confirmed') {
  const result = publishLibraryEntry({
    repo,
    recordsRoot: root,
    body: document(id, status, body),
    changeReason: 'test revision',
    changedBy: 'test',
    now: at,
  })
  if (!result.ok) throw new Error(result.reason)
  return result.path
}

const evaluation = {
  commit,
  committedAt: at,
  measurementSha256: 'd'.repeat(64),
  observations: { propagationCost: 0.5 },
  fitnessFunctions: [{ id: 'layers', status: 'passed', observed: 0, threshold: 0 }],
}
const batch = {
  metric: 'required-relations',
  cohort: 'relations',
  commit,
  from: at,
  to: at,
  source: { kind: 'contract', ref: 'Git ' + commit + ' / collector edges' },
  completeness: 'complete',
  samples: [{ id: 'ship', at, values: { missing: 1, expected: 2 } }],
}
function output(data: unknown) {
  return { code: 0, stdout: JSON.stringify(data), stderr: '' }
}
function writeStage(_command: string, args: readonly string[]) {
  const index = args.indexOf('--db')
  const path = args[index + 1]
  if (index < 0 || path === undefined || path === '') throw new Error('缺少暂存路径')
  const stage = Database.open(path)
  try {
    const store = new Repository(stage).architectureP1
    store.replaceSnapshot({
      project,
      commit,
      generatedAt: at,
      algorithmVersion: 'v1',
      payload: { commit, fileCount: 2 },
    })
    store.recordRun({ project, refCommit: commit, generatedAt: at, payload: { ref: commit } })
  } finally {
    stage.close()
  }
  return Promise.resolve(output({}))
}

describe('单提交架构评估', () => {
  beforeEach(() => {
    vi.spyOn(workspace, 'headCommit').mockResolvedValue(commit)
  })

  it('将评估器批次、需求库及 P1 快照一起保存，重评时清除过期批次', async () => {
    publish('design.ship', block({ commit, weights: { 'ship.ts': 2 } }))
    const scan = output({ ...evaluation, libraryGraph: graph, observationBatches: [batch] })
    vi.spyOn(workspace, 'runCommand')
      .mockResolvedValueOnce(scan)
      .mockImplementationOnce(writeStage)
      .mockResolvedValueOnce(output(evaluation))
      .mockImplementationOnce(writeStage)
    const readings = () =>
      repo.architectureObservations.read(project, {
        commit,
        from: null,
        to: '2099-01-01T00:00:00.000Z',
      })
    await expect(evaluateArchitecture(repo, config(), commit)).resolves.toMatchObject({
      ok: true,
      data: { commit },
    })
    expect(repo.architectureMetrics.history(project)).toMatchObject([
      { commit, evidence: { 'library-mapping-review': { status: 'partial' } } },
    ])
    expect(repo.architectureP1.snapshot(project, commit)).toMatchObject({
      payload: { commit, fileCount: 2 },
    })
    expect(readings().find((row) => row.key === 'required-relations')?.values[0]).toMatchObject({
      value: 0.5,
      denominator: 2,
    })
    expect(readings().find((row) => row.key === 'weighted-propagation')?.values[0]).toMatchObject({
      value: 4,
      denominator: 1,
    })
    await expect(evaluateArchitecture(repo, config(), commit)).resolves.toMatchObject({ ok: true })
    expect(repo.architectureMetrics.history(project)).toHaveLength(1)
    expect(readings().find((row) => row.key === 'required-relations')?.samples).toBe(0)
    expect(readings().find((row) => row.key === 'weighted-propagation')?.samples).toBe(0)
  })

  it('写入提交点失败时回滚已暂存的读数和样本，释放评估资格', async () => {
    vi.spyOn(workspace, 'runCommand')
      .mockResolvedValueOnce(output({ ...evaluation, observationBatches: [batch] }))
      .mockImplementationOnce(writeStage)
    repo.libraryStore.db.handle.exec(
      "CREATE TRIGGER fail_point BEFORE INSERT ON architecture_commit_points BEGIN SELECT RAISE(ABORT,'point failed'); END",
    )
    await expect(evaluateArchitecture(repo, config(), commit, 'run')).rejects.toThrow(
      'point failed',
    )
    expect(repo.architectureP1.snapshot(project, commit)).toBeNull()
    expect(repo.architectureMetrics.history(project)).toEqual([])
    expect(
      repo.architectureObservations
        .read(project, { commit, from: null, to: at })
        .find((row) => row.key === 'required-relations')?.samples,
    ).toBe(0)
    expect(architectureProgress(repo, commit, 'run')).toBeNull()
  })

  it('拒绝不完整身份、不可核验读数及其他提交的观察批次', async () => {
    const responses = [
      { commit: base },
      { ...evaluation, measurementSha256: '' },
      { ...evaluation, fitnessFunctions: [{ id: 'layers', status: 'unavailable', threshold: 0 }] },
      { ...evaluation, observationBatches: [{ ...batch, commit: base }] },
    ]
    const runner = vi.spyOn(workspace, 'runCommand')
    expect((await evaluateArchitecture(repo, config(), 'short')).code).toBe('bad_request')
    for (const response of responses) {
      runner.mockResolvedValueOnce(output(response))
      await expect(evaluateArchitecture(repo, config(), commit)).resolves.toMatchObject({
        code: 'evaluation_failed',
        message:
          'observationBatches' in response
            ? '架构观察结果的提交身份不匹配'
            : '架构评估结果缺少可核验的提交身份或读数',
      })
    }
    expect(repo.architectureMetrics.history(project)).toEqual([])
  })

  it('两个采集阶段均对错误脱敏，错误信息为空时给出对应阶段', async () => {
    const runner = vi.spyOn(workspace, 'runCommand')
    const failure = { code: 1, stdout: '', stderr: 'password=private' }
    const empty = { ...failure, stderr: ' ' }
    for (const [error, message] of [
      [failure, 'password=[REDACTED]'],
      [empty, '架构评估未完成'],
    ] as const) {
      runner.mockResolvedValueOnce(error)
      await expect(evaluateArchitecture(repo, config(), commit)).resolves.toMatchObject({
        code: 'evaluation_failed',
        message,
      })
    }
    for (const [error, message] of [
      [failure, 'password=[REDACTED]'],
      [empty, 'P1 评估未完成'],
    ] as const) {
      runner.mockResolvedValueOnce(output(evaluation)).mockResolvedValueOnce(error)
      await expect(evaluateArchitecture(repo, config(), commit)).resolves.toMatchObject({
        code: 'evaluation_failed',
        message,
      })
    }
    expect(repo.architectureMetrics.history(project)).toEqual([])
  })

  it('进入历史采集后可凭原票据取消，延迟返回的成功结果不得发布', async () => {
    const started = Promise.withResolvers<void>()
    const delayed = Promise.withResolvers<workspace.CommandResult>()
    vi.spyOn(workspace, 'runCommand')
      .mockResolvedValueOnce(output(evaluation))
      .mockImplementationOnce(() => {
        started.resolve()
        return delayed.promise
      })
    const pending = evaluateArchitecture(repo, config(), commit, 'run')
    await started.promise
    expect(architectureProgress(repo, commit, '')).toBeNull()
    expect(architectureProgress(repo, commit, 'run')).toEqual({ phase: 'history' })
    expect(cancelArchitectureEvaluation(repo, commit, 'run')).toBe(true)
    expect(cancelArchitectureEvaluation(repo, commit, 'run')).toBe(false)
    delayed.resolve(output({}))
    await expect(pending).resolves.toMatchObject({ code: 'cancelled' })
    expect(architectureProgress(repo, commit, 'run')).toBeNull()
    expect(repo.architectureP1.snapshots(project)).toEqual([])
  })
})

describe('提交比较', () => {
  const result = {
    status: 'measured',
    commonModuleCount: 4,
    pcFixedBaseline: 0.25,
    pcFixedTarget: 0.5,
    addedReachablePairCount: 4,
    removedReachablePairCount: 0,
  }
  const payload = {
    baseCommit: base,
    targetCommit: commit,
    comparable: true,
    algorithmVersion: 'fixed-set-pc-v1',
    result,
  }
  function compare() {
    return compareSelectedArchitecture(repo, config(), base, commit)
  }
  it('仅在两个不同的有效提交均已评估时允许比较', async () => {
    for (const [left, right] of [
      ['short', commit],
      [base, 'short'],
      [base, base],
    ] as const) {
      await expect(compareSelectedArchitecture(repo, config(), left, right)).resolves.toMatchObject(
        { code: 'bad_request' },
      )
    }
    await expect(compare()).resolves.toMatchObject({ code: 'not_found' })
    repo.architectureMetrics.replaceHistory(project, [{ ...evaluation, commit: base }])
    await expect(compare()).resolves.toMatchObject({ code: 'not_found' })
  })
  it('拒绝进程失败、身份错配与不可比结果，保存有效比较及可选窗口读数', async () => {
    repo.architectureMetrics.replaceHistory(project, [{ ...evaluation, commit: base }, evaluation])
    const runner = vi.spyOn(workspace, 'runCommand')
    runner.mockResolvedValueOnce({ code: 1, stdout: '', stderr: 'token=private' })
    await expect(compare()).resolves.toMatchObject({
      code: 'evaluation_failed',
      message: 'token=[REDACTED]',
    })
    for (const invalid of [
      { baseCommit: commit },
      { targetCommit: base },
      { comparable: false },
      { algorithmVersion: 1 },
      { result: null },
      { result: { status: 'missing' } },
    ]) {
      runner.mockResolvedValueOnce(output({ ...payload, ...invalid }))
      await expect(compare()).resolves.toMatchObject({
        code: 'evaluation_failed',
        message: '没有可比的完整依赖图',
      })
    }
    expect(repo.architectureMetrics.comparisons(project)).toEqual([])
    runner.mockResolvedValueOnce(output(payload))
    await expect(compare()).resolves.toMatchObject({
      ok: true,
      data: {
        base,
        target: commit,
        common: 4,
        before: 0.25,
        after: 0.5,
        added: 4,
        removed: 0,
        selected: null,
        effective: null,
        weighted: null,
      },
    })
    const range = {
      evolution: {
        window: { selectedCommitCount: 5 },
        denominators: { effectiveProductionCommitCount: 3 },
      },
      propagation: { normalizedWeightedPropagationCost: 0 },
    }
    runner.mockResolvedValueOnce(output({ ...payload, range }))
    await expect(compare()).resolves.toMatchObject({
      ok: true,
      data: { selected: 5, effective: 3, weighted: 0 },
    })
    expect(repo.architectureMetrics.comparisons(project, commit)).toMatchObject([
      { baseCommit: base, targetCommit: commit, payload: { range } },
    ])
  })
})

function collect(selected = commit, isHead = true) {
  return libraryArchitectureEvidence(repo, config(), { commit: selected, graph, at, isHead })
}
function details(result: ReturnType<typeof collect>) {
  return result.review.values?.map((item) => item.value).join('\n') ?? ''
}
function git(...args: string[]) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
}

describe('需求库与提交图核对', () => {
  it('只用真实 Git 文件生成分层候选，分辨删除和改名的历史映射', () => {
    git('init', '-q')
    git('config', 'user.name', 'fixture')
    git('config', 'user.email', 'fixture@example.test')
    git('config', 'commit.gpgSign', 'false')
    writeFileSync(join(root, 'old.ts'), 'export const ship = true')
    writeFileSync(join(root, 'queue.ts'), 'export const jobs = []')
    git('add', 'old.ts', 'queue.ts')
    git('commit', '-qm', 'initial')
    const before = git('rev-parse', 'HEAD')
    renameSync(join(root, 'old.ts'), join(root, 'ship.ts'))
    writeFileSync(join(root, 'queue.ts'), 'export const jobs = [1]')
    git('add', 'old.ts', 'ship.ts', 'queue.ts')
    git('commit', '-qm', 'rename')
    const head = git('rev-parse', 'HEAD')
    publish('rules.job', '[git] ' + head + ' · ship.ts, queue.ts, ship.test.ts · delivery')
    publish(
      'rules.ship',
      '[git] ' + head + ' · ship.ts · confirmed\n[git] ' + before + ' · ship.ts · missing',
    )
    publish(
      'design.stale',
      [
        block({ commit: before, components: [{ files: ['old.ts'] }, null] }),
        block({ commit: before, components: [{ files: ['removed.ts'] }] }),
        block({ commit: before, components: [{ files: ['queue.ts'] }] }),
        block({ commit: base, components: [{ files: ['lost.ts'] }] }),
      ].join('\n'),
    )
    const result = collect(head)
    expect(result.batches).toEqual([])
    expect(result.review.summary[1]).toContain('2/3 readable entries')
    const review = details(result)
    expect(review).toContain('old.ts → ship.ts')
    expect(review).toContain('removed.ts')
    expect(review).toContain('lost.ts')
    expect(review).not.toContain(before + ':ship.ts')
    expect(review).not.toContain('ship.test.ts')
    expect(review).toContain(blockDraft(head))
  })

  function blockDraft(head: string) {
    return JSON.stringify(
      {
        commit: head,
        status: 'candidate',
        confirmed: false,
        components: [
          {
            id: 'domain',
            files: ['queue.ts', 'ship.ts'],
            publicFiles: [],
            capabilities: ['rules.job@1', 'rules.ship@1'],
          },
        ],
      },
      null,
      2,
    )
  }

  it('未版本化的文档只生成候选，缺失、受篡改或声明缺提交时单独报告', () => {
    for (const id of ['plain', 'absent', 'changed', 'bad']) {
      const path = id + '.md'
      const raw = document(
        id,
        'confirmed',
        block(id === 'bad' ? {} : { commit, weights: { 'ship.ts': 1 } }),
      )
      const entry = parseLibraryEntry(raw, path)
      const sha256 = createHash('sha256').update(entry.body).digest('hex')
      repo.libraryStore.upsertOne({ entry, sha256, bytes: Buffer.byteLength(raw) }, at)
      if (id !== 'absent') writeFileSync(join(root, path), id === 'changed' ? raw + 'changed' : raw)
    }
    const result = collect()
    expect(result.batches).toEqual([])
    expect(result.review.values).toEqual(
      expect.arrayContaining([
        {
          label: ['plain@1', 'plain@1'],
          value: '候选 · 需要已确认的版本正文 / Confirmed version required',
        },
        { label: ['absent', 'absent'], value: '缺少版本和可核对的条目正文' },
        { label: ['changed', 'changed'], value: '索引与正文摘要不符' },
        { label: ['bad', 'bad'], value: '度量声明缺少提交' },
      ]),
    )
  })

  it('绑定可查的历史确认版本，待确认草稿不替换生效版本', () => {
    publish('rules.ship', 'first')
    publish('rules.ship', 'second')
    publish('rules.ship', 'pending', 'draft')
    publish(
      'design.ship',
      block({
        commit,
        components: [
          {
            id: 'worker',
            files: ['ship.ts'],
            publicFiles: ['ship.ts'],
            capabilities: ['rules.ship@1'],
          },
        ],
      }),
    )
    const result = collect()
    expect(result.batches).toMatchObject([
      {
        metric: 'semantic-cohesion',
        samples: [{ id: 'component:worker' }, { id: 'capability:rules.ship@1' }],
      },
    ])
    expect(details(result)).toContain('historical confirmed version')
    expect(details(result)).toContain('待确认草稿')
    expect(details(result)).toMatch(/rules.ship@2 · SHA256 [0-9a-f]{64} · pending v3/)
  })

  it('逐项解释重复、缺失或越界的组件声明，保留其他有效指标', () => {
    const valid = {
      id: 'worker',
      capabilities: ['rules.ship@1'],
      files: ['ship.ts'],
      publicFiles: [],
    }
    publish('rules.ship', 'ship')
    publish(
      'design.ship',
      block({
        commit,
        weights: { 'queue.ts': 0 },
        components: [
          valid,
          null,
          { ...valid, capabilities: ['wrong@1'], publicFiles: ['other'] },
          { id: ' ', files: ['ship.test.ts'], capabilities: [], publicFiles: null },
          { ...valid, id: 4, files: ['queue.ts', 'queue.ts'], capabilities: [null] },
          { ...valid, id: 'other', files: [''], capabilities: {} },
        ],
      }),
    )
    const result = collect()
    expect(result.batches).toMatchObject([{ metric: 'weighted-propagation' }])
    const review = details(result)
    for (const problem of [
      '组件声明必须是对象',
      '组件 id 缺失或重复',
      '组件能力声明无效',
      '能力引用未确认或版本不存在：wrong@1',
      '组件文件声明无效',
      'publicFiles 必须属于组件 files',
      '文件不在当前提交的生产源码图：ship.test.ts',
      '文件被多个组件声明：ship.ts',
    ]) {
      expect(review).toContain(problem)
    }
  })

  it('冲突、空组件和不完整分区不得用于读数，例外登记仅限当前提交', () => {
    publish(
      'design.first',
      block({
        commit,
        weights: { 'ship.ts': 1 },
        components: [],
        designModules: [{ id: 'worker', files: ['ship.ts'], terminal: false }],
        exceptions: [
          { id: 'old', approvalRef: 'record-1', approvedAt: '2026-12-01', expiresAt: '2026-12-11' },
        ],
      }),
    )
    publish('design.second', block({ commit, weights: { 'ship.ts': 2 } }))
    const result = collect()
    expect(result.batches).toMatchObject([
      { metric: 'policy-exceptions', samples: [{ values: { overdue: 1 } }] },
    ])
    expect(details(result)).toContain('Conflicting definitions')
    expect(details(result)).toContain('缺少 components 声明')
    expect(
      result.review.values?.find((item) => item.label[1] === 'decoupling-level')?.value,
    ).toContain('Ineligible definition')
    expect(collect(commit, false).batches).toEqual([])
  })

  it('排除无效权重和仅部分有效的例外批次', () => {
    for (const weights of [
      null,
      { 'unknown.ts': 1 },
      { 'ship.ts': -1 },
      { 'ship.ts': 1_000_001 },
      { 'ship.ts': '1' },
    ]) {
      publish(
        'design.check',
        block({
          commit,
          weights,
          exceptions: [
            { id: 'old', approvalRef: 'record', approvedAt: '2026-12-01', expiresAt: '2026-12-11' },
            {},
          ],
        }),
      )
      const result = collect()
      expect(result.batches).toEqual([])
      expect(details(result)).toContain('declaration is invalid')
      expect(
        result.review.values?.find((item) => item.label[1] === 'policy-exceptions')?.value,
      ).toContain('Ineligible definition')
    }
  })

  it('超长样本身份只使对应批次无效', () => {
    publish(
      'design.ship',
      block({
        commit,
        weights: { 'ship.ts': 2 },
        exceptions: [
          {
            id: 'x'.repeat(401),
            approvalRef: 'record',
            approvedAt: '2026-12-01',
            expiresAt: '2026-12-11',
          },
        ],
      }),
    )
    const result = collect()
    expect(result.batches).toMatchObject([{ metric: 'weighted-propagation' }])
    expect(details(result)).toContain('无效的样本身份')
  })

  it('依赖图缺省时不构造节点，存在坏节点时拒绝整张图', () => {
    expect(observationGraph(undefined)).toEqual([])
    for (const item of [
      null,
      {},
      { path: 'x' },
      { path: 'x', layer: 'a' },
      { path: 'x', layer: 'a', dependsOn: [1] },
    ]) {
      expect(() => observationGraph([...graph, item])).toThrow('无效的提交依赖图')
    }
  })

  it('按截止时刻确定确认状态，跳过已失效条目和不可见提交，隐式引用只匹配生产文件', () => {
    const commits = [
      {
        sha: commit,
        files: ['ship.ts', 'lib/queue.ts', 'ship.spec.ts', 'tests/check.ts', 'fixtures/input.json'],
      },
    ]
    const input = { project, recordsRoot: root, cutoff: at, commits }
    expect(semanticLibraryInput({ ...input, recordsRoot: null })).toEqual({
      library: [],
      citations: [],
      diagnostics: [],
    })
    expect(() => semanticLibraryInput({ ...input, cutoff: 'unknown' })).toThrow('观测时间无效')
    publish('rules.absent', 'removed')
    repo.libraryStore.sync([], at)
    publish('rules.old', 'old', 'superseded')
    expect(collect().review.summary[1]).toContain('1 missing index entries')
    publish('rules.ship', '[git] ' + base + ' · ship.ts\n[git] ' + commit + ' · delivery work')
    publish('rules.queue', '[git] ' + commit + ' · lib/queue.ts')
    repo.libraryStore.db.handle
      .prepare("UPDATE library_entries SET confirmed_at = ? WHERE id = 'rules.queue'")
      .run('2026-12-13T00:00:00Z')
    const result = semanticLibraryInput(input)
    expect(result.diagnostics).toEqual([])
    expect(result.library.map((item) => [item.id, item.status]).sort()).toEqual([
      ['rules.queue', 'draft'],
      ['rules.ship', 'confirmed'],
    ])
    expect(result.citations.map((item) => [item.id, item.sha, item.path]).sort()).toEqual([
      ['rules.queue', commit, 'lib/queue.ts'],
      ['rules.ship', commit, 'lib/queue.ts'],
      ['rules.ship', commit, 'ship.ts'],
    ])
    expect(
      semanticLibraryInput({ ...input, cutoff: '2026-12-14' }).library.find(
        (item) => item.id === 'rules.queue',
      )?.status,
    ).toBe('confirmed')
  })
})
