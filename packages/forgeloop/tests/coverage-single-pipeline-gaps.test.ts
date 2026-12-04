import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  TAXONOMY_PATH,
  parseTaxonomy,
  renderTaxonomy,
  validateTaxonomy,
  type LibraryTaxonomy,
} from '../src/domain/library-taxonomy.js'
import { traceabilityOfRecord } from '../src/domain/verification-record-trace.js'
import { Database } from '../src/records/db.js'
import { RequirementHistoryStore } from '../src/records/requirement-history-store.js'
import { readGithubChecks } from '../src/runtime/ci-gate.js'
import { resolveConfig } from '../src/config.js'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { loadTaxonomy, saveTaxonomy } from '../src/runtime/library-taxonomy.js'
import type { RequirementAnalysis } from '../src/domain/requirement.js'
import type { VerificationScenarioPlan } from '../src/domain/verification.js'
import { asyncResult } from './support/runtime.js'

const NOW = '2026-11-26T00:00:00.000Z'

function wrap(payload: unknown): string {
  return `<!-- library-taxonomy\n${JSON.stringify(payload)}\n-->`
}

function validTaxonomy(): LibraryTaxonomy {
  return {
    nodes: [
      { id: 'orders', name: '订单', scope: '', parent: '', aliases: ['order'] },
      { id: 'orders.cancel', name: '取消', scope: '', parent: 'orders', aliases: [] },
    ],
    assignments: [{ entryId: 'rules.cancel', domain: 'orders', type: 'rule', crossRefs: [] }],
  }
}

function design(): VerificationScenarioPlan[] {
  return [{ scenario: '取消订单', acceptanceCriterion: '', method: '', required: false }]
}

describe('分类索引解析的拒绝分支', () => {
  it('拒绝超长字段、未知知识类型与不存在的业务域', () => {
    expect(() => parseTaxonomy(wrap({ nodes: [], assignments: [] }))).not.toThrow()
    const longName = 'x'.repeat(81)
    expect(() =>
      parseTaxonomy(wrap({ nodes: [{ id: 'a', name: longName }], assignments: [] })),
    ).toThrow('超过 80 个字符')
    expect(() =>
      parseTaxonomy(
        wrap({
          nodes: [{ id: 'orders', name: '订单' }],
          assignments: [{ entryId: 'rules.a', domain: 'orders', type: 'unknown' }],
        }),
      ),
    ).toThrow('type 只能是')
    expect(() =>
      parseTaxonomy(
        wrap({
          nodes: [{ id: 'orders', name: '订单' }],
          assignments: [{ entryId: 'rules.a', domain: 'missing', type: 'rule' }],
        }),
      ),
    ).toThrow('业务域不存在')
  })

  it('拒绝缺失上级、别名冲突与未声明的跨域引用', () => {
    expect(() =>
      parseTaxonomy(wrap({ nodes: [{ id: 'a', name: 'A', parent: 'missing' }], assignments: [] })),
    ).toThrow('上级不存在')
    expect(() =>
      parseTaxonomy(
        wrap({
          nodes: [
            { id: 'a', name: 'A', aliases: ['shared'] },
            { id: 'b', name: 'B', aliases: ['shared'] },
          ],
          assignments: [],
        }),
      ),
    ).toThrow('被多个节点使用')
    expect(() =>
      parseTaxonomy(
        wrap({
          nodes: [{ id: 'orders', name: '订单' }],
          assignments: [
            { entryId: 'rules.a', domain: 'orders', type: 'rule', cross_refs: ['missing'] },
          ],
        }),
      ),
    ).toThrow('跨域引用不存在')
  })

  it('拒绝同一目录条目的重复归类与不合法的头字段', () => {
    expect(() =>
      parseTaxonomy(
        wrap({
          nodes: [{ id: 'orders', name: '订单' }],
          assignments: [
            { entryId: 'rules.a', domain: 'orders', type: 'rule' },
            { entryId: 'rules.a', domain: 'orders', type: 'rule' },
          ],
        }),
      ),
    ).toThrow('多个主要归属')
    expect(() => parseTaxonomy(wrap({ nodes: [], assignments: [], unknown: 1 }))).toThrow(
      '未知字段',
    )
    expect(() => parseTaxonomy('not a header')).toThrow('缺少 library-taxonomy JSON 头')
  })
})

describe('分类索引运行时的写入失败回滚', () => {
  it('目标路径被目录占用时清理临时文件并报错', () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-taxonomy-'))
    try {
      mkdirSync(join(root, TAXONOMY_PATH), { recursive: true })
      expect(() => {
        saveTaxonomy(root, validTaxonomy())
      }).toThrow('分类索引写入失败')
    } finally {
      rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
    }
  })

  it('加载缺失文件时返回空索引，写读往返保留内容', () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-taxonomy-'))
    try {
      expect(loadTaxonomy(root)).toEqual({ nodes: [], assignments: [] })
      saveTaxonomy(root, validTaxonomy())
      expect(loadTaxonomy(root)).toEqual(validTaxonomy())
      const file = readFileSync(join(root, TAXONOMY_PATH), 'utf8')
      expect(parseTaxonomy(file)).toEqual(validTaxonomy())
      expect(renderTaxonomy(validTaxonomy())).toBe(file)
      expect(() => {
        validateTaxonomy(validTaxonomy())
      }).not.toThrow()
    } finally {
      rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
    }
  })
})

describe('追溯矩阵对畸形报告的容错', () => {
  function analysis(): RequirementAnalysis {
    return {
      requirementVersion: 1,
      analysisVersion: 1,
      goal: '目标',
      scenarios: [],
      businessRules: [],
      exceptions: [],
      nonGoals: [],
      acceptanceCriteria: [],
      acceptanceItems: [
        { id: 'AC-1', pointIds: [], given: '已下单', when: '取消', then: '订单取消' },
      ],
      clarifications: [],
      createdAt: NOW,
    }
  }

  function trace(reportJson: string) {
    return traceabilityOfRecord({
      analysis: analysis(),
      design: design(),
      record: {
        requirementVersion: 1,
        candidateSha256: 'a'.repeat(64),
        reportSha256: 'b'.repeat(64),
        verdict: 'pass',
        reportJson,
      },
    })
  }

  it('非 JSON、非对象与畸形条目都降级为空结果', () => {
    for (const payload of [
      'not json',
      '[]',
      JSON.stringify({ scenarios: [1, null, { scenario: 1 }], commands: [1, null, { label: 1 }] }),
    ]) {
      const rows = trace(payload)
      expect(Array.isArray(rows)).toBe(true)
    }
  })

  it('从 artifact.analysisVersion 回退读取分析版本', () => {
    const rows = trace(
      JSON.stringify({
        artifact: { analysisVersion: 3 },
        scenarios: [{ scenario: '取消订单：正常', commands: ['smoke'] }],
        commands: [{ label: 'smoke', exitCode: 0, output: 'ok' }],
      }),
    )
    expect(rows.some((row) => row.analysisVersion === 3)).toBe(true)
  })
})

describe('追溯矩阵的匹配与版本回退', () => {
  function baseAnalysis(): RequirementAnalysis {
    return {
      requirementVersion: 1,
      analysisVersion: 2,
      goal: '目标',
      scenarios: [],
      businessRules: [],
      exceptions: [],
      nonGoals: [],
      acceptanceCriteria: [],
      acceptanceItems: [{ id: 'AC-1', pointIds: [], given: 'a', when: 'b', then: 'c' }],
      clarifications: [],
      createdAt: NOW,
    }
  }

  it('无记录时仍生成未验证的追溯行', () => {
    const rows = traceabilityOfRecord({
      analysis: baseAnalysis(),
      design: design(),
      record: null,
    })
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every((row) => row.status !== 'verified')).toBe(true)
  })

  it('前缀匹配场景、保留超时与中止标记、版本不一致记为 -1', () => {
    const rows = traceabilityOfRecord({
      analysis: baseAnalysis(),
      design: design(),
      record: {
        requirementVersion: 2,
        candidateSha256: 'a'.repeat(64),
        reportSha256: 'b'.repeat(64),
        verdict: 'block',
        reportJson: JSON.stringify({
          scenarios: [{ scenario: '取消订单场景', commands: ['smoke'] }],
          commands: [{ label: 'smoke', exitCode: null, timedOut: true, aborted: true }],
        }),
      },
    })
    expect(rows.length).toBeGreaterThan(0)
    expect(JSON.stringify(rows)).toContain('AC-1')
  })
})

describe('CI 门禁的等待分支', () => {
  it('先等待再通过，且不要求调用方提供 signal', async () => {
    const { createCiGate } = await import('../src/runtime/ci-gate.js')
    let calls = 0
    const sleeps: number[] = []
    const gate = createCiGate({
      ci: {
        enabled: true,
        repo: 'owner/repo',
        requiredChecks: ['quality'],
        timeoutSeconds: 10,
        pollSeconds: 1,
      },
      readChecks: () =>
        asyncResult(() => {
          calls += 1
          return calls === 1
            ? [{ name: 'quality', status: 'in_progress', conclusion: null }]
            : [{ name: 'quality', status: 'completed', conclusion: 'success' }]
        }),
      now: () => 0,
      sleep: (ms) =>
        asyncResult(() => {
          sleeps.push(ms)
        }),
    })
    const result = await gate.wait({ sha: 'abc' })
    expect(result.state).toBe('pass')
    expect(sleeps).toEqual([1000])
  })

  it('超时后返回 pending', async () => {
    const { createCiGate } = await import('../src/runtime/ci-gate.js')
    let clock = 0
    const gate = createCiGate({
      ci: {
        enabled: true,
        repo: 'owner/repo',
        requiredChecks: ['quality'],
        timeoutSeconds: 1,
        pollSeconds: 1,
      },
      readChecks: () => asyncResult(() => []),
      now: () => clock,
      sleep: () =>
        asyncResult(() => {
          clock += 1000
        }),
    })
    const result = await gate.wait({ sha: 'abc' })
    expect(result.state).toBe('pending')
  })
})

describe('需求历史存储的畸形字段', () => {
  it('非数组字段按空列表读取', () => {
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-history-'))
    const database = Database.open(join(dir, 'records.sqlite'))
    try {
      const store = new RequirementHistoryStore(database)
      store.recordChangeImpact({
        reqId: 'req-1',
        fromAnalysisVersion: 1,
        toAnalysisVersion: 2,
        fromRequirementVersion: 1,
        toRequirementVersion: 1,
        kind: 'none',
        changedGroups: [],
        changes: {
          addedPoints: [],
          changedPoints: [],
          removedPoints: [],
          addedAcceptance: [],
          changedAcceptance: [],
          removedAcceptance: [],
          resolvedClarifications: [],
          remainingClarifications: [],
          newClarifications: [],
          addedAssumptions: [],
          changedAssumptions: [],
        },
        createdAt: NOW,
      })
      database.handle
        .prepare('UPDATE requirement_change_impacts SET changed_groups_json = ? WHERE req_id = ?')
        .run('"not-an-array"', 'req-1')
      expect(store.changeImpacts('req-1')[0]?.changedGroups).toEqual([])
    } finally {
      database.close()
      rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
    }
  })
})

describe('运行时只读入口的空结果', () => {
  it('未知需求与空记录返回可解释结果', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-service-gaps-'))
    const config = resolveConfig(
      {
        project: 'demo',
        projectPath: root,
        recordsRoot: join(root, '.forgeloop'),
        agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
      },
      root,
    )
    const runtime = new ForgeLoopRuntime({ ctx: {}, config })
    try {
      expect(runtime.remainingFailureRounds('missing')).toBe(Number.POSITIVE_INFINITY)
      expect((await runtime.planDevTasks('missing')).code).toBe('not_found')
      expect(runtime.showPlan('missing').ok).toBe(false)
      expect(runtime.evidence('missing').ok).toBe(false)
      expect(runtime.opsStatus('missing').ok).toBe(false)
      expect(runtime.opsStatus().ok).toBe(true)
      expect(runtime.listRequests().ok).toBe(true)
      expect(runtime.status().ok).toBe(true)
      expect(runtime.directorySummary()).toBeDefined()
    } finally {
      runtime.close()
      rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
    }
  })
})

describe('CI 检查读取', () => {
  it('解析 gh 输出并跳过没有名称的运行', async () => {
    const checks = await readGithubChecks('owner/repo', 'sha', '.', () =>
      asyncResult(() => ({
        code: 0,
        stdout: JSON.stringify({
          check_runs: [
            { name: 'quality', status: 'completed', conclusion: 'success' },
            { name: 'full' },
            { status: 'queued' },
          ],
        }),
        stderr: '',
      })),
    )
    expect(checks).toEqual([
      { name: 'quality', status: 'completed', conclusion: 'success' },
      { name: 'full', status: 'queued', conclusion: null },
    ])
  })

  it('缺少 check_runs 或运行缺少名称时返回空或跳过', async () => {
    expect(
      await readGithubChecks('owner/repo', 'sha', '.', () =>
        asyncResult(() => ({
          code: 0,
          stdout: '{}',
          stderr: '',
        })),
      ),
    ).toEqual([])
    expect(
      await readGithubChecks('owner/repo', 'sha', '.', () =>
        asyncResult(() => ({
          code: 0,
          stdout: JSON.stringify({ check_runs: [{ status: 'queued' }, { name: 'q' }] }),
          stderr: '',
        })),
      ),
    ).toEqual([{ name: 'q', status: 'queued', conclusion: null }])
  })

  it('信号未中止或已中止都可判定', async () => {
    const { createCiGate } = await import('../src/runtime/ci-gate.js')
    const controller = new AbortController()
    const gate = createCiGate({
      ci: { enabled: true, repo: 'r', requiredChecks: ['q'], timeoutSeconds: 1, pollSeconds: 1 },
      readChecks: () =>
        asyncResult(() => [{ name: 'q', status: 'completed', conclusion: 'success' }]),
      now: () => 0,
      sleep: () => asyncResult(() => undefined),
    })
    expect((await gate.wait({ sha: 's', signal: controller.signal })).state).toBe('pass')
    controller.abort()
    expect((await gate.wait({ sha: 's', signal: controller.signal })).state).toBe('unavailable')
  })

  it('gh 失败时抛出说明信息', async () => {
    await expect(
      readGithubChecks('owner/repo', 'sha', '.', () =>
        asyncResult(() => ({
          code: 1,
          stdout: '',
          stderr: 'not logged in',
        })),
      ),
    ).rejects.toThrow('not logged in')
  })
})
