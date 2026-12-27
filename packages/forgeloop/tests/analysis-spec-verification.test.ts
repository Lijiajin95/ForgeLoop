import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ForgeLoopRuntime, type AgentLike } from '../src/runtime/service.js'
import { publishLibraryEntry } from '../src/runtime/library-storage.js'
import { resolveConfig } from '../src/config.js'
import type { AgentRunRequest, AgentRunResult } from '../src/runtime/agent-runner.js'
import { requireValue } from './support/runtime.js'
import { asyncResult } from './support/runtime.js'
import { stringFieldOf } from './support/runtime.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

const REQUIREMENT = '门店订单列表支持按状态筛选'

function point(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'BP-1',
    basis: 'user_requirement',
    source: REQUIREMENT,
    actor: '店长',
    trigger: '打开订单列表时',
    behavior: '按状态筛选订单',
    rules: [],
    exceptions: { status: 'not_applicable', items: [], reason: '无额外异常路径' },
    ...overrides,
  }
}

function acceptance(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'AC-1',
    point_ids: ['BP-1'],
    given: '订单列表有三种状态的订单',
    when: '店长选择已完成筛选',
    then: '列表只显示已完成订单',
    ...overrides,
  }
}

function requirementAnalysis(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    input_kind: 'requirement',
    goal: '门店订单列表按状态筛选',
    scenarios: ['店长在订单列表按状态筛选'],
    business_points: [point()],
    acceptance_criteria: [acceptance()],
    assumptions: [],
    conflicts: [],
    clarifications: [],
    ...overrides,
  })
}

function problemAnalysis(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    input_kind: 'problem',
    goal: '看板刷新后筛选条件丢失',
    problem: {
      phenomenon: '刷新后筛选条件丢失',
      fix_criteria: '刷新后仍按当前筛选条件展示',
    },
    scenarios: ['刷新后回到全部'],
    acceptance_criteria: ['刷新后仍按当前筛选条件展示'],
    business_points: [],
    assumptions: [],
    conflicts: [],
    clarifications: [],
    ...overrides,
  })
}

function makeRuntime(root: string, text: string, onRun?: () => void): ForgeLoopRuntime {
  const runner: AgentLike = {
    run(request: AgentRunRequest): Promise<AgentRunResult> {
      return asyncResult(() => {
        onRun?.()
        return {
          status: 'completed',
          text,
          sessionId: 'session-product',
          reason: '',
          transcriptPath: request.transcriptPath,
          durationMs: 1,
          toolCalls: [],
        }
      })
    },
  }
  const config = resolveConfig(
    {
      project: 'demo',
      projectPath: root,
      recordsRoot: join(root, '.forgeloop'),
      owner: 'owner',
      autoAdvance: true,
      agent: { provider: 'fake', model: 'fake-model', timeoutSeconds: 30 },
    },
    root,
  )
  return new ForgeLoopRuntime({ ctx: {}, config, runner })
}

function submit(runtime: ForgeLoopRuntime, text = REQUIREMENT, source = 'test:source'): string {
  const submitted = runtime.submit({ text, by: 'owner', source, analyze: false })
  expect(submitted.ok, submitted.message).toBe(true)
  return stringFieldOf(submitted.data, 'reqId')
}

function tempProject(): string {
  const root = mkdtempSync(join(tmpdir(), 'forgeloop-spec-verify-'))
  roots.push(root)
  return root
}

const orderConvention = 'rules.order-status'
const statusRule = '订单列表必须支持按状态筛选。'

function publishOrderRule(runtime: ForgeLoopRuntime, status: 'confirmed' | 'draft', body: string) {
  const header = {
    id: orderConvention,
    title: '订单列表',
    status,
    topics: ['订单'],
    summary: '订单状态显示规则',
    source: 'user:order-status',
    updatedAt: '2026-12-15',
  }
  const result = publishLibraryEntry({
    recordsRoot: runtime.config.recordsRoot,
    repo: runtime.repo,
    body: `<!-- library\n${JSON.stringify(header)}\n-->\n\n${body}\n`,
    changeReason: '更新订单筛选规则',
    changedBy: 'test',
    now: '2026-12-15T08:00:00.000Z',
  })
  if (!result.ok) throw new Error(result.reason)
  return result.path
}

function libraryAnalysis(overrides: Record<string, unknown> = {}): string {
  return requirementAnalysis({
    business_points: [point({ basis: 'project_convention', source: 'library:rules.order-status' })],
    references: [
      {
        id: 'REF-1',
        kind: 'library_entry',
        locator: orderConvention,
        version: 'v1',
        excerpt: statusRule,
        point_ids: ['BP-1'],
        acceptance_ids: [],
        ...overrides,
      },
    ],
    library_review: {
      reviewed: [{ id: orderConvention, mode: 'read' }],
      used: [orderConvention],
      gaps: [],
    },
  })
}

describe('versioned library conventions', () => {
  it('records the effective confirmed version despite a newer draft without project Markdown', async () => {
    const runtime = makeRuntime(tempProject(), libraryAnalysis())
    try {
      publishOrderRule(runtime, 'confirmed', statusRule)
      publishOrderRule(runtime, 'draft', '订单按创建日期筛选。')
      const reqId = submit(runtime)
      const outcome = await runtime.analyzeRequirement(reqId)
      expect(outcome.ok, outcome.message).toBe(true)
      expect(runtime.repo.latestAnalysis(reqId)?.references).toMatchObject([
        { kind: 'library_entry', locator: orderConvention, version: 'v1', excerpt: statusRule },
      ])
    } finally {
      runtime.close()
    }
  })

  it.each([
    ['wrong version', { version: 'v2' }, '版本不匹配'],
    ['missing entry', { locator: 'rules.unknown' }, '未确认或不可读'],
    ['metadata instead of body', { excerpt: '订单状态显示规则' }, '正文摘录'],
    ['fabrication', { excerpt: '订单支持批量取消。' }, '正文摘录'],
    ['punctuation', { excerpt: '。' }, '正文摘录'],
    ['different source', { kind: 'owner_decision' }, '对应的 library_entry'],
    ['unmapped reference', { point_ids: [], acceptance_ids: ['AC-1'] }, '对应的 library_entry'],
  ] as const)('rejects %s', async (_case, overrides, message) => {
    const runtime = makeRuntime(tempProject(), libraryAnalysis(overrides))
    try {
      publishOrderRule(runtime, 'confirmed', statusRule)
      const reqId = submit(runtime)
      const outcome = await runtime.analyzeRequirement(reqId)
      expect(outcome.ok).toBe(false)
      expect(outcome.message).toContain(message)
      expect(runtime.repo.latestAnalysis(reqId)).toBeNull()
    } finally {
      runtime.close()
    }
  })

  it('rejects a draft even when version and text match', async () => {
    const runtime = makeRuntime(tempProject(), libraryAnalysis())
    try {
      publishOrderRule(runtime, 'draft', statusRule)
      const outcome = await runtime.analyzeRequirement(submit(runtime))
      expect(outcome.ok).toBe(false)
      expect(outcome.message).toContain('未确认或不可读')
    } finally {
      runtime.close()
    }
  })

  it.each(['corrupt', 'revised'])('rejects %s evidence during the model run', async (change) => {
    const runtime = makeRuntime(
      tempProject(),
      libraryAnalysis({ version: change === 'revised' ? 'v2' : 'v1' }),
      () => {
        if (change === 'corrupt') writeFileSync(path, 'invalid')
        else publishOrderRule(runtime, 'confirmed', statusRule)
      },
    )
    const path = publishOrderRule(runtime, 'confirmed', statusRule)
    try {
      const reqId = submit(runtime)
      const outcome = await runtime.analyzeRequirement(reqId)
      expect(outcome.ok).toBe(false)
      expect(outcome.message).toContain('未确认或不可读')
      expect(runtime.repo.latestAnalysis(reqId)).toBeNull()
    } finally {
      runtime.close()
    }
  })
})

describe('business point sources', () => {
  it('accepts a user requirement quote that appears verbatim in the requirement text', async () => {
    const root = tempProject()
    const runtime = makeRuntime(root, requirementAnalysis())
    const reqId = submit(runtime)
    const outcome = await runtime.analyzeRequirement(reqId)
    expect(outcome.ok, outcome.message).toBe(true)
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('specified')
    runtime.close()
  })

  it('rejects a user requirement source that cannot be found in the requirement versions', async () => {
    const root = tempProject()
    const runtime = makeRuntime(
      root,
      requirementAnalysis({
        business_points: [point({ source: '用户想要一个更好的列表' })],
      }),
    )
    const reqId = submit(runtime)
    const outcome = await runtime.analyzeRequirement(reqId)
    expect(outcome.ok).toBe(false)
    expect(outcome.message).toContain('用户原文依据无法在需求版本中逐字核对')
    expect(runtime.repo.latestAnalysis(reqId)).toBeNull()
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('analysis_failed')
    runtime.close()
  })

  it('accepts a project convention only when the Markdown document exists', async () => {
    const root = tempProject()
    mkdirSync(join(root, 'docs'), { recursive: true })
    writeFileSync(join(root, 'docs/conventions.md'), '# 约定\n\n批量操作需二次确认。\n')
    const okRuntime = makeRuntime(
      root,
      requirementAnalysis({
        business_points: [
          point({ basis: 'project_convention', source: 'docs/conventions.md#批量操作' }),
        ],
        references: [
          {
            id: 'REF-1',
            kind: 'project_doc',
            locator: 'docs/conventions.md#批量操作',
            version: '2026-11-20',
            excerpt: '批量操作需二次确认。',
            point_ids: ['BP-1'],
            acceptance_ids: [],
          },
        ],
      }),
    )
    const reqId = submit(okRuntime)
    expect((await okRuntime.analyzeRequirement(reqId)).ok).toBe(true)
    okRuntime.close()

    const missingRuntime = makeRuntime(
      root,
      requirementAnalysis({
        business_points: [point({ basis: 'project_convention', source: 'docs/missing.md' })],
      }),
    )
    const missingReq = submit(missingRuntime)
    const outcome = await missingRuntime.analyzeRequirement(missingReq)
    expect(outcome.ok).toBe(false)
    expect(outcome.message).toContain('项目约定文档不存在或不可读')
    missingRuntime.close()
  })

  it('rejects project convention paths that traverse outside the project', async () => {
    const root = tempProject()
    mkdirSync(join(root, 'docs'), { recursive: true })
    writeFileSync(join(root, 'docs/conventions.md'), '# 约定\n\n批量操作需二次确认。\n')
    writeFileSync(join(root, 'secret.md'), '# 秘密\n\n不能读取。\n')
    const runtime = makeRuntime(
      root,
      requirementAnalysis({
        business_points: [point({ basis: 'project_convention', source: 'docs/../secret.md#秘密' })],
        references: [
          {
            id: 'REF-1',
            kind: 'project_doc',
            locator: 'docs/conventions.md#批量操作',
            version: '2026-11-20',
            excerpt: '批量操作需二次确认。',
            point_ids: ['BP-1'],
            acceptance_ids: [],
          },
        ],
      }),
    )
    const reqId = submit(runtime)
    const outcome = await runtime.analyzeRequirement(reqId)
    expect(outcome.ok).toBe(false)
    expect(outcome.message).toContain('路径不能越出项目目录')
    expect(runtime.repo.latestAnalysis(reqId)).toBeNull()
    runtime.close()
  })

  it('does not accept a versioned project convention from its string shape alone', async () => {
    const root = tempProject()
    const source = `library:conventions@1#${'a'.repeat(64)}`
    const runtime = makeRuntime(
      root,
      requirementAnalysis({
        business_points: [point({ basis: 'project_convention', source })],
        references: [
          {
            id: 'REF-1',
            kind: 'library_entry',
            locator: source,
            version: '1',
            excerpt: '批量操作需二次确认。',
            point_ids: ['BP-1'],
            acceptance_ids: [],
          },
        ],
      }),
    )
    const reqId = submit(runtime)
    const outcome = await runtime.analyzeRequirement(reqId)
    expect(outcome.ok).toBe(false)
    expect(outcome.message).toContain('不是本项目当前有效的已确认版本或正文摘要不匹配')
    expect(runtime.repo.latestAnalysis(reqId)).toBeNull()
    runtime.close()
  })

  it.each(['current', 'draft', 'wrong-digest', 'old', 'damaged'])(
    'resolves %s citations against the project version store',
    async (mode) => {
      const root = tempProject()
      const seed = makeRuntime(root, '')
      const id = 'rules.conventions'
      const publish = (body: string) =>
        publishLibraryEntry({
          recordsRoot: seed.config.recordsRoot,
          repo: seed.repo,
          body:
            '<!-- library\n' +
            JSON.stringify({
              id,
              status: mode === 'draft' ? 'draft' : 'confirmed',
              title: '订单',
              source: 'user:fixture',
              topics: ['order'],
              summary: '订单',
              updatedAt: '2026-11-03',
            }) +
            '\n-->\n\n' +
            body,
          now: '2026-11-03T10:00:00Z',
          changeReason: 'fixture',
          changedBy: 'test',
        })
      const original = publish('批量操作需二次确认。')
      if (!original.ok) throw new Error(original.reason)
      const digest = requireValue(seed.repo.libraryStore.versions(id)[0]).bodySha256
      if (mode === 'old') expect(publish('更改后的规则。').ok).toBe(true)
      if (mode === 'damaged') writeFileSync(original.path, 'invalid')
      seed.close()
      const source = `library:${id}@1#${mode === 'wrong-digest' ? '0'.repeat(64) : digest}`
      const runtime = makeRuntime(
        root,
        requirementAnalysis({
          business_points: [point({ basis: 'project_convention', source })],
          references: [
            {
              id: 'REF-1',
              kind: 'library_entry',
              locator: source,
              version: '1',
              excerpt: '批量操作需二次确认。',
              point_ids: ['BP-1'],
              acceptance_ids: [],
            },
          ],
          library_review: { reviewed: [{ id, mode: 'read' }], used: [id], gaps: [] },
        }),
      )
      try {
        const reqId = submit(runtime)
        const outcome = await runtime.analyzeRequirement(reqId)
        expect(outcome.ok, outcome.message).toBe(mode === 'current')
        if (mode === 'current')
          expect(runtime.repo.latestAnalysis(reqId)?.businessPoints?.[0]?.source).toBe(source)
        else expect(runtime.repo.latestAnalysis(reqId)).toBeNull()
      } finally {
        runtime.close()
      }
    },
  )

  it('reports every structural problem at once so one correction can fix them all', async () => {
    const root = tempProject()
    mkdirSync(join(root, 'src'), { recursive: true })
    writeFileSync(join(root, 'src', 'coordinator.ts'), 'export const coordinator = {}\n')
    const runtime = makeRuntime(
      root,
      requirementAnalysis({
        business_points: [point({ source: '用户想要一个更好的列表' })],
        references: [
          {
            id: 'REF-1',
            kind: 'project_doc',
            locator: 'src/coordinator.ts',
            version: '2026-12-16',
            excerpt: '看门狗收口说明缺少最后进展信息。',
            point_ids: ['BP-1'],
            acceptance_ids: ['AC-1'],
          },
        ],
      }),
    )
    const reqId = submit(runtime)
    const outcome = await runtime.analyzeRequirement(reqId)
    expect(outcome.ok).toBe(false)
    expect(outcome.message).toContain('用户原文依据无法在需求版本中逐字核对')
    expect(outcome.message).toContain('代码文件不能作为查证依据')
    runtime.close()
  })

  it('asks for a Markdown document when a reference points at a code file', async () => {
    const root = tempProject()
    mkdirSync(join(root, 'src'), { recursive: true })
    writeFileSync(join(root, 'src', 'coordinator.ts'), 'export const coordinator = {}\n')
    const runtime = makeRuntime(
      root,
      requirementAnalysis({
        references: [
          {
            id: 'REF-1',
            kind: 'project_doc',
            locator: 'src/coordinator.ts',
            version: '2026-12-16',
            excerpt: '看门狗收口说明缺少最后进展信息。',
            point_ids: ['BP-1'],
            acceptance_ids: ['AC-1'],
          },
        ],
      }),
    )
    const reqId = submit(runtime)
    const outcome = await runtime.analyzeRequirement(reqId)
    expect(outcome.ok).toBe(false)
    expect(outcome.message).toContain('必须是项目内 Markdown 文档')
    expect(outcome.message).toContain('代码文件不能作为查证依据')
    expect(runtime.repo.latestAnalysis(reqId)).toBeNull()
    runtime.close()
  })

  it('requires external material to be an http(s) URL', async () => {
    const root = tempProject()
    const runtime = makeRuntime(
      root,
      requirementAnalysis({
        business_points: [point({ basis: 'external_material', source: '某行业报告 2026' })],
      }),
    )
    const reqId = submit(runtime)
    const outcome = await runtime.analyzeRequirement(reqId)
    expect(outcome.ok).toBe(false)
    expect(outcome.message).toContain('外部资料必须是 http(s) 地址')
    runtime.close()
  })
})

describe('commitment conflicts pause admission', () => {
  it('lists each conflict with options and blocks admission until the owner decides', async () => {
    const root = tempProject()
    // 先受理一条已有承诺；冲突引用必须指向真实存在的其他需求。
    const setup = makeRuntime(root, requirementAnalysis())
    const existing = submit(setup, '只有店长可以批量取消订单', 'test:existing')
    setup.close()

    const runtime = makeRuntime(
      root,
      requirementAnalysis({
        business_points: [
          point({
            source: '所有店员都可以批量取消订单',
            behavior: '所有店员都可以批量取消订单',
          }),
        ],
        conflicts: [
          {
            existing_req_id: existing,
            commitment: '只有店长可以批量取消订单',
            conflict: '新要求允许所有店员批量取消，与已有权限承诺不能同时满足',
            options: ['保留仅店长可取消', '放开给所有店员并撤销旧承诺'],
            decision_needed: '是否放弃“仅店长可取消”的既有承诺',
          },
        ],
      }),
    )
    const reqId = submit(runtime, '所有店员都可以批量取消订单', 'test:new')
    const outcome = await runtime.analyzeRequirement(reqId)
    expect(outcome.ok, outcome.message).toBe(true)
    expect(runtime.repo.latestAnalysis(reqId)?.conflicts).toHaveLength(1)
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('blocked')
    expect(runtime.repo.getRequirement(reqId)?.blockedReason).toContain(existing)
    expect(runtime.repo.getRequirement(reqId)?.blockedReason).toContain('取舍')
    const admission = runtime.repo.admissionsFor(reqId).at(-1)
    expect(admission).toMatchObject({ decision: 'block' })
    expect(admission?.reason).toContain('需要所有者决定取舍')
    expect(runtime.autoQueueRequests()).not.toContain(reqId)
    runtime.close()
  })

  it('rejects a conflict that cites an unknown or the current requirement', async () => {
    const root = tempProject()
    const runtime = makeRuntime(
      root,
      requirementAnalysis({
        conflicts: [
          {
            existing_req_id: 'req-does-not-exist',
            commitment: '旧承诺',
            conflict: '冲突',
            options: ['保留旧承诺', '采用新要求'],
            decision_needed: '取舍',
          },
        ],
      }),
    )
    const reqId = submit(runtime)
    const outcome = await runtime.analyzeRequirement(reqId)
    expect(outcome.ok).toBe(false)
    expect(outcome.message).toContain('不是项目中已存在的其他需求')
    expect(runtime.repo.latestAnalysis(reqId)).toBeNull()
    runtime.close()
  })

  it('requires at least two comparable options for a conflict', async () => {
    const root = tempProject()
    const runtime = makeRuntime(
      root,
      requirementAnalysis({
        conflicts: [
          {
            existing_req_id: 'req-x',
            commitment: '旧承诺',
            conflict: '冲突',
            options: ['只有一种'],
            decision_needed: '取舍',
          },
        ],
      }),
    )
    const reqId = submit(runtime)
    const outcome = await runtime.analyzeRequirement(reqId)
    expect(outcome.ok).toBe(false)
    expect(outcome.message).toContain('至少两种可比较的取舍')
    runtime.close()
  })
})

describe('problem fast path', () => {
  it('rejects blank repair criteria', async () => {
    const root = tempProject()
    const runtime = makeRuntime(root, problemAnalysis({ acceptance_criteria: ['   ', ''] }))
    const reqId = submit(runtime, '看板刷新后筛选条件丢失')
    const outcome = await runtime.analyzeRequirement(reqId)
    expect(outcome.ok).toBe(false)
    expect(outcome.message).toContain('只能包含非空字符串')
    runtime.close()
  })

  it('keeps the phenomenon and concrete repair criteria without product spec fields', async () => {
    const root = tempProject()
    const runtime = makeRuntime(root, problemAnalysis())
    const reqId = submit(runtime, '看板刷新后筛选条件丢失')
    const outcome = await runtime.analyzeRequirement(reqId)
    expect(outcome.ok, outcome.message).toBe(true)
    const analysis = requireValue(runtime.repo.latestAnalysis(reqId))
    expect(analysis.inputKind).toBe('problem')
    expect(analysis.businessPoints ?? []).toEqual([])
    expect(analysis.acceptanceCriteria).toEqual(['刷新后仍按当前筛选条件展示'])
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('specified')
    runtime.close()
  })

  it('rejects business points on a problem input', async () => {
    const root = tempProject()
    const runtime = makeRuntime(
      root,
      problemAnalysis({
        business_points: [point({ id: 'BP-1' })],
        acceptance_criteria: [acceptance()],
      }),
    )
    const reqId = submit(runtime, '看板刷新后筛选条件丢失')
    const outcome = await runtime.analyzeRequirement(reqId)
    expect(outcome.ok).toBe(false)
    expect(outcome.message).toContain('问题输入不做业务要点拆解')
    runtime.close()
  })
})
