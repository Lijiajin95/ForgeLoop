import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  existsSync,
  readFileSync,
  symlinkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { buildScopedTools, buildTools, registerTools } from '../src/tools.js'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { resolveConfig, type ForgeLoopConfig } from '../src/config.js'
import type { TaskPlan } from '../src/domain/task-plan.js'
import { requireValue } from './support/runtime.js'
import { asyncResult } from './support/runtime.js'
import { booleanFieldOf, recordFieldOf, stringFieldOf } from './support/runtime.js'

interface ToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
  output: { render(args: unknown, value: unknown): unknown[]; schema: Record<string, unknown> }
  execute(
    args: unknown,
    exec: Record<string, unknown>,
  ): Promise<{ ok: boolean; text: string; data?: unknown }>
}

let dir = ''
let runtime: ForgeLoopRuntime
let config: ForgeLoopConfig
let tools: ToolDefinition[]

function isToolDefinition(value: unknown): value is ToolDefinition {
  return typeof value === 'object' && value !== null
}

function toolDefinitionsOf(value: readonly unknown[]): ToolDefinition[] {
  return value.map((item) => {
    if (!isToolDefinition(item)) throw new Error('工具定义必须是对象')
    return item
  })
}

interface TextBlock {
  readonly type: string
  readonly text: string
}

function isTextBlock(value: unknown): value is TextBlock {
  return typeof value === 'object' && value !== null
}

function textBlockOf(value: unknown): TextBlock {
  if (!isTextBlock(value)) throw new Error('渲染块必须是对象')
  return value
}

function isForgeLoopRuntimeStub(value: unknown): value is ForgeLoopRuntime {
  return typeof value === 'object' && value !== null
}

function runtimeStub(value: Record<string, unknown>): ForgeLoopRuntime {
  if (!isForgeLoopRuntimeStub(value)) throw new Error('运行时桩必须是对象')
  return value
}

function tool(name: string): ToolDefinition {
  const found = tools.find((candidate) => candidate.name === name)
  if (!found) throw new Error(`missing tool ${name}`)
  return found
}

function call(name: string, args: unknown) {
  return asyncResult(() => {
    return tool(name).execute(args, {})
  })
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-tools-'))
  config = resolveConfig(
    {
      project: 'testproj',
      projectPath: dir,
      recordsRoot: join(dir, '.forgeloop'),
      pollSeconds: 3600,
      owner: 'owner',
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
      formalTestTimeoutSeconds: 30,
      maxTaskAttempts: 2,
      failureRoundsPerGrant: 3,
      maxVerificationAttempts: 3,
    },
    dir,
  )
  runtime = new ForgeLoopRuntime({ ctx: {}, config })
  tools = toolDefinitionsOf(buildTools(runtime, config))
})

afterEach(() => {
  runtime.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function submitRequirement(text = '工具面测试'): Promise<string> {
  return asyncResult(() => {
    const submitted = runtime.submit({ text, by: 'owner', source: 'test' })
    return stringFieldOf(submitted.data, 'reqId')
  })
}

function plan(reqId: string): TaskPlan {
  return {
    taskPlanId: `plan-${reqId}-1`,
    requirementId: reqId,
    project: 'testproj',
    planVersion: 1,
    requirementVersion: 1,
    createdAt: '2026-10-23T00:00:01.000Z',
    tasks: [
      {
        taskId: 't1',
        goal: '写文档',
        files: ['docs/a.md'],
        acceptance: '文档存在',
        testCommand: ['node', '-e', 'process.exit(0)'],
        dependsOn: [],
        limits: { limitSeconds: 60, maxFailureRounds: 2 },
        authorizationSource: '',
      },
      {
        taskId: 't2',
        goal: '补测试',
        files: ['docs/b.md'],
        acceptance: '测试存在',
        testCommand: ['node', '-e', 'process.exit(0)'],
        dependsOn: ['t1'],
        limits: { limitSeconds: 60, maxFailureRounds: 2 },
        authorizationSource: '',
      },
    ],
  }
}

describe('tool surface', () => {
  it('exposes exactly the twenty-three documented tools with renderable output', () => {
    expect(tools.map((definition) => definition.name)).toEqual([
      'forgeloop_status',
      'forgeloop_show_requirement',
      'forgeloop_show_plan',
      'forgeloop_evidence',
      'forgeloop_requests',
      'forgeloop_impact',
      'forgeloop_ops',
      'forgeloop_ops_artifact',
      'forgeloop_ops_logs',
      'forgeloop_rollouts',
      'forgeloop_run_verification_check',
      'forgeloop_write_verification_material',
      'forgeloop_read_verification_evidence',
      'forgeloop_read_project_doc',
      'forgeloop_read_library_entry',
      'forgeloop_library_history',
      'forgeloop_system_state',
      'forgeloop_write_project_doc',
      'forgeloop_web_search',
      'forgeloop_web_fetch',
      'forgeloop_record_assumption_result',
      'forgeloop_review_requirement',
      'forgeloop_submit_requirement',
    ])
    const rendered = tool('forgeloop_status').output.render(
      {},
      { ok: true, text: '标题', data: { a: 1 } },
    )
    expect(rendered).toHaveLength(1)
    const block = textBlockOf(requireValue(rendered[0]))
    expect(block.type).toBe('text')
    expect(block.text).toContain('标题')
    expect(block.text).toContain('"a": 1')
  })

  it('never exposes deployment or human decisions as model tools', () => {
    const forbidden =
      /deploy|deployment|publish|release|approve|cancel|grant|budget_extend|commitment|decide|decision/i
    expect(
      tools.map((definition) => definition.name).filter((name) => forbidden.test(name)),
    ).toEqual([])
    const decisionParams = /^(approved|by|owner|decided_by)$/i
    for (const definition of tools) {
      const parameters = requireValue(definition.parameters)
      const names = Object.keys(parameters['properties'] ?? {}).filter((name) =>
        decisionParams.test(name),
      )
      expect(names, definition.name).toEqual([])
    }
  })

  it('lists requirements and reads one by id', async () => {
    const list = await call('forgeloop_status', {})
    expect(list.ok).toBe(true)
    const reqId = await submitRequirement()
    const single = await call('forgeloop_status', { req_id: reqId })
    expect(single.ok).toBe(true)
    expect(single.text).toContain(reqId)
    expect((await call('forgeloop_status', { req_id: 'req-missing' })).ok).toBe(false)
  })

  it('requires fields for the verification material tool', async () => {
    expect((await call('forgeloop_write_verification_material', {})).text).toContain(
      'req_id is required',
    )
    expect(
      (await call('forgeloop_write_verification_material', { req_id: 'req-1' })).text,
    ).toContain('path is required')
    expect(
      (
        await call('forgeloop_write_verification_material', {
          req_id: 'req-1',
          path: 'verification/a.js',
        })
      ).text,
    ).toContain('content is required')
  })

  it('reads a requirement library entry and reports unknown ids', async () => {
    expect((await call('forgeloop_read_library_entry', {})).text).toContain('id is required')
    expect((await call('forgeloop_read_library_entry', { id: 'missing' })).ok).toBe(false)
    mkdirSync(join(dir, 'docs/product/library'), { recursive: true })
    writeFileSync(
      join(dir, 'docs/product/library/a.md'),
      '<!-- library\n{"id":"a","title":"A","status":"confirmed","topics":["t"],"summary":"s","source":"user:owner","updatedAt":"2026-11-14"}\n-->\n\n正文\n',
      'utf8',
    )
    const found = await call('forgeloop_read_library_entry', { id: 'a' })
    expect(found.ok).toBe(true)
    expect(found.text).toContain('a')
  })

  it('requires req_id for the per-requirement readers', async () => {
    for (const name of [
      'forgeloop_show_requirement',
      'forgeloop_show_plan',
      'forgeloop_evidence',
      'forgeloop_impact',
    ]) {
      const result = await call(name, {})
      expect(result.ok, name).toBe(false)
      expect(result.text).toContain('req_id is required')
    }
  })

  it('reads the latest plan and rejects an unknown requirement', async () => {
    const reqId = await submitRequirement()
    runtime.repo.recordTaskPlan(plan(reqId))
    const shown = await call('forgeloop_show_plan', { req_id: reqId })
    expect(shown.ok).toBe(true)
    expect(shown.text).toContain('任务包 v1')
    expect((await call('forgeloop_show_plan', { req_id: 'req-missing' })).ok).toBe(false)
  })

  it('reads delivery evidence and request lists', async () => {
    const reqId = await submitRequirement()
    runtime.repo.recordTaskPlan(plan(reqId))
    expect((await call('forgeloop_evidence', { req_id: reqId })).ok).toBe(true)
    expect((await call('forgeloop_requests', { req_id: reqId })).ok).toBe(true)
    expect((await call('forgeloop_requests', {})).ok).toBe(true)
  })

  it('returns impact facts without calling a model unless explain is explicit', async () => {
    const reqId = await submitRequirement()
    const facts = await call('forgeloop_impact', { req_id: reqId })
    expect(facts.ok).toBe(true)
    expect(facts.text).toContain('影响摘要')
    expect((await call('forgeloop_impact', { req_id: 'req-missing' })).ok).toBe(false)
  })

  it('reads and writes project Markdown documents, and nothing else', async () => {
    const written = await call('forgeloop_write_project_doc', {
      path: 'docs/product/notes.md',
      content: '# 业务背景\n\n行业：本地生活服务\n',
    })
    expect(written.ok, written.text).toBe(true)
    expect(existsSync(join(dir, 'docs/product/notes.md'))).toBe(false)
    expect(
      readFileSync(
        join(config.recordsRoot, 'projects/testproj/documents/managed/docs/product/notes.md'),
        'utf8',
      ),
    ).toContain('本地生活服务')
    const read = await call('forgeloop_read_project_doc', {
      path: 'docs/product/notes.md',
    })
    expect(read.ok, read.text).toBe(true)
    expect(read.data).toMatchObject({
      path: 'docs/product/notes.md',
      truncated: false,
    })
    expect(stringFieldOf(read.data, 'content')).toContain('本地生活服务')

    // 业务背景文档只由运行时按分析结果写，工具入口一律拒绝。
    const refused = await call('forgeloop_write_project_doc', {
      path: './docs/product/business-context.md',
      content: '# 业务背景\n\n行业：本地生活服务\n',
    })
    expect(refused.ok).toBe(false)
    expect(refused.text).toContain('由程序在分析结束时同步')
    expect(refused.text).toContain('business_context')
    for (const path of ['docs/product/LIBRARY/rule.md', 'docs/product/library-index.md']) {
      const denied = await call('forgeloop_write_project_doc', { path, content: 'x' })
      expect(denied.ok).toBe(false)
      expect(denied.text).toContain('受控发布')
    }
    // 大小写不敏感的文件系统上，换个写法也不能绕过。
    expect(
      (
        await call('forgeloop_write_project_doc', {
          path: 'docs/product/BUSINESS-CONTEXT.MD',
          content: 'x',
        })
      ).ok,
    ).toBe(false)

    expect((await call('forgeloop_read_project_doc', {})).text).toContain('path is required')
    expect((await call('forgeloop_read_project_doc', { path: 'docs/missing.md' })).ok).toBe(false)
    expect((await call('forgeloop_read_project_doc', { path: '../outside.md' })).text).toContain(
      '超出项目目录',
    )
    expect(
      (await call('forgeloop_write_project_doc', { path: 'src/index.ts', content: 'x' })).text,
    ).toContain('只允许读写 Markdown')
    expect(
      (await call('forgeloop_write_project_doc', { path: 'docs/a.md', content: '内容' })).ok,
    ).toBe(true)
    expect((await call('forgeloop_write_project_doc', { path: 'docs/b.md' })).text).toContain(
      'content is required',
    )
    expect(
      (await call('forgeloop_write_project_doc', { path: '/etc/a.md', content: 'x' })).ok,
    ).toBe(false)
  })
})

describe('requirement intake tool', () => {
  it('reads the operations view without exposing decisions', async () => {
    const outcome = await call('forgeloop_ops', {})
    expect(outcome.ok).toBe(true)
    expect(outcome.data).toMatchObject({ summary: { enabled: false }, events: [] })
    expect((await call('forgeloop_ops', { event_id: 'ops-missing' })).ok).toBe(false)
  })

  it('reads registered artifact state and log tails, and rejects unknown ids', async () => {
    mkdirSync(join(dir, 'logs'), { recursive: true })
    writeFileSync(join(dir, 'logs', 'host.log'), 'INFO ready\nERROR boom\nERROR again\n', 'utf8')
    const opsConfig = resolveConfig(
      {
        projectPath: dir,
        recordsRoot: join(dir, '.forgeloop'),
        dshProfilesRoot: join(dir, 'profiles'),
        ops: {
          enabled: true,
          monitor: { enabled: true },
          artifacts: [{ id: 'host', profile: 'web', logs: [{ id: 'run', path: 'logs/host.log' }] }],
        },
      },
      dir,
    )
    const local = toolDefinitionsOf(buildTools(runtime, opsConfig))
    const exec = (name: string, args: unknown) => {
      const found = local.find((definition) => definition.name === name)
      if (!found) throw new Error(`missing tool ${name}`)
      return found.execute(args, {})
    }
    const state = await exec('forgeloop_ops_artifact', { artifact_id: 'host' })
    expect(state.ok).toBe(true)
    expect(state.data).toMatchObject({ artifactId: 'host', profile: 'web' })
    expect(booleanFieldOf(recordFieldOf(state.data, 'runtime'), 'packagePresent')).toBe(false)
    expect(await exec('forgeloop_ops_artifact', { artifact_id: 'nope' })).toMatchObject({
      ok: false,
      text: '未登记研发制品：nope',
    })
    expect(await exec('forgeloop_ops_artifact', {})).toMatchObject({
      ok: false,
      text: 'artifact_id is required',
    })

    const logs = await exec('forgeloop_ops_logs', {
      artifact_id: 'host',
      log_id: 'run',
      contains: 'error',
    })
    expect(logs.ok).toBe(true)
    expect(logs.data).toMatchObject({ matchedLines: 2, totalLines: 3 })
    expect(
      await exec('forgeloop_ops_logs', { artifact_id: 'host', log_id: 'run', lines: '2' }),
    ).toMatchObject({ ok: false, text: 'lines must be an integer between 1 and 500' })
    expect(await exec('forgeloop_ops_logs', { artifact_id: 'host' })).toMatchObject({
      ok: false,
      text: 'log_id is required',
    })
    expect(
      await exec('forgeloop_ops_logs', { artifact_id: 'host', log_id: 'missing' }),
    ).toMatchObject({ ok: false, text: '制品 host 没有登记日志：missing' })
  })

  it('reads deployment targets and intents without exposing deploy actions', async () => {
    const list = await call('forgeloop_rollouts', {})
    expect(list.ok).toBe(true)
    expect(list.data).toMatchObject({ targets: [], intents: [] })
    expect(await call('forgeloop_rollouts', { intent_id: 'missing' })).toMatchObject({
      ok: false,
      text: '未找到部署 missing',
    })
  })

  it('requires text and records the tool identity, never the caller claims', async () => {
    const missing = await call('forgeloop_submit_requirement', {})
    expect(missing.ok).toBe(false)
    expect(missing.text).toContain('text is required')

    const submitted = await call('forgeloop_submit_requirement', {
      text: '新增看板过滤',
      by: 'owner',
      approved: true,
      source: 'forged',
    })
    expect(submitted.ok).toBe(true)
    const reqId = stringFieldOf(submitted.data, 'reqId')
    const record = requireValue(runtime.repo.getRequirement(reqId))
    expect(record.submittedBy).toBe('agent:owner')
    expect(record.source).toBe('dsh-tool:submit_requirement')
    expect(requireValue(record.versions[0]).source).toBe('dsh-tool:submit_requirement')
    expect(record.status).toBe('analysis_pending')
  })

  it('reuses a client key for the same text and rejects a different one', async () => {
    const first = await call('forgeloop_submit_requirement', {
      text: '幂等需求',
      client_key: 'k-1',
    })
    expect(first.ok).toBe(true)
    const again = await call('forgeloop_submit_requirement', {
      text: '幂等需求',
      client_key: 'k-1',
    })
    expect(again.ok).toBe(true)
    expect(again.text).toContain('未重复创建')
    await expect(
      call('forgeloop_submit_requirement', { text: '不同内容', client_key: 'k-1' }),
    ).rejects.toThrow('拒绝猜用户想改哪一条')
  })

  it('normalizes non-object arguments and registers every definition', async () => {
    const list = await tool('forgeloop_status').execute(null, {})
    expect(list.ok).toBe(true)

    const registered: string[] = []
    const disposers = registerTools(
      {
        register(definition: unknown) {
          registered.push(stringFieldOf(definition, 'name'))
          return () => undefined
        },
      },
      tools,
    )
    expect(registered).toHaveLength(23)
    expect(disposers).toHaveLength(23)
  })

  it('explains the key requirement without a DeepSeek key, and never stores the key', async () => {
    const saved = process.env['DEEPSEEK_API_KEY']
    delete process.env['DEEPSEEK_API_KEY']
    try {
      const search = await call('forgeloop_web_search', { query: '本地生活服务' })
      expect(search.ok).toBe(false)
      expect(search.text).toContain('DEEPSEEK_API_KEY')
      expect(search.text).toContain('不写入 DSH 配置或环境')
      expect(search.text).toContain('未发出任何网络请求')
      const fetch = await call('forgeloop_web_fetch', { url: 'https://example.com/a' })
      expect(fetch.ok).toBe(false)
      expect(fetch.text).toContain('DEEPSEEK_API_KEY')
      // 工具描述本身也说明密钥来源与只读口径，模型可以据此向用户解释。
      expect(tool('forgeloop_web_search').description).toContain('DEEPSEEK_API_KEY')
      expect(tool('forgeloop_web_search').description).toContain('never written into DSH')
      expect(tool('forgeloop_web_fetch').description).toContain('DEEPSEEK_API_KEY')
      expect(process.env['DEEPSEEK_API_KEY']).toBeUndefined()
    } finally {
      if (saved !== undefined) process.env['DEEPSEEK_API_KEY'] = saved
    }
    expect((await call('forgeloop_web_search', {})).text).toContain('query is required')
    expect((await call('forgeloop_web_fetch', {})).text).toContain('url is required')
  })

  it('states the key requirement on successful calls and keeps the key out of the result', async () => {
    const savedKey = process.env['DEEPSEEK_API_KEY']
    const savedBase = process.env['FORGELOOP_WEB_BASE_URL']
    process.env['DEEPSEEK_API_KEY'] = 'tool-test-key'
    process.env['FORGELOOP_WEB_BASE_URL'] = 'http://127.0.0.1:9'
    const answer = {
      results: [
        {
          title: '门店结算',
          url: 'https://example.com/settle',
          snippet: '摘要',
          summary: '较长摘要',
          site_name: '示例',
          date: '2026-06-01T00:00:00+00:00',
          authority: 3,
        },
      ],
    }
    vi.stubGlobal('fetch', () =>
      asyncResult(() => ({
        ok: true,
        status: 200,
        text: () => asyncResult(() => JSON.stringify(answer)),
      })),
    )
    try {
      const search = await call('forgeloop_web_search', { query: '门店结算', count: 1 })
      expect(search.ok, search.text).toBe(true)
      expect(search.text).toContain('联网说明')
      expect(search.text).toContain('DEEPSEEK_API_KEY')
      expect(search.text).not.toContain('tool-test-key')
      expect(JSON.stringify(search.data)).not.toContain('tool-test-key')
      expect(process.env['DEEPSEEK_API_KEY']).toBe('tool-test-key')
    } finally {
      vi.unstubAllGlobals()
      if (savedKey === undefined) delete process.env['DEEPSEEK_API_KEY']
      else process.env['DEEPSEEK_API_KEY'] = savedKey
      if (savedBase === undefined) delete process.env['FORGELOOP_WEB_BASE_URL']
      else process.env['FORGELOOP_WEB_BASE_URL'] = savedBase
    }
  })

  it('runs verification checks only for the active requirement context', async () => {
    expect((await call('forgeloop_run_verification_check', {})).text).toContain(
      'req_id is required',
    )
    expect((await call('forgeloop_run_verification_check', { req_id: 'req-1' })).text).toContain(
      'label is required',
    )
    const outcome = await call('forgeloop_run_verification_check', {
      req_id: 'req-1',
      label: 'unit',
    })
    expect(outcome.ok).toBe(false)
    expect(outcome.text).toContain('没有正在进行的验证')
  })

  it('renders a non-object value and a value without text', () => {
    const rendered = tool('forgeloop_status').output.render({}, null)
    expect(textBlockOf(requireValue(rendered[0])).text).toContain('null')
    const withoutText = tool('forgeloop_status').output.render({}, { ok: true, data: { a: 1 } })
    expect(textBlockOf(requireValue(withoutText[0])).text).toContain('"a": 1')
  })

  it('reads one requirement and one plan version through the tool surface', async () => {
    const reqId = await submitRequirement()
    const single = await call('forgeloop_show_requirement', { req_id: reqId })
    expect(single.ok, single.text).toBe(true)
    expect(single.text).toContain(reqId)
    const plan = await call('forgeloop_show_plan', { req_id: reqId, plan_version: 1 })
    expect(plan.ok).toBe(false)
    expect(plan.text).toContain('没有对应任务包')
  })

  it('reports a truncated project document', async () => {
    writeFileSync(join(config.projectPath, 'big.md'), `${'x'.repeat(70_000)}\n`, 'utf8')
    const outcome = await call('forgeloop_read_project_doc', { path: 'big.md' })
    expect(outcome.ok, outcome.text).toBe(true)
    expect(outcome.text).toContain('超过上限，内容已截断')
  })

  it('accepts a verification outcome without a data field', async () => {
    const fakeTools = toolDefinitionsOf(
      buildTools(
        runtimeStub({
          runVerificationCheck: () => asyncResult(() => ({ ok: true, text: 'checked' })),
        }),
        config,
      ),
    )
    const definition = fakeTools.find(
      (candidate) => candidate.name === 'forgeloop_run_verification_check',
    )
    const outcome = await definition?.execute({ req_id: 'req-1', label: 'unit' }, {})
    expect(outcome).toEqual({ ok: true, text: 'checked' })
  })

  it('formats search fallbacks and fetches pages with and without a title', async () => {
    const savedKey = process.env['DEEPSEEK_API_KEY']
    const savedBase = process.env['FORGELOOP_WEB_BASE_URL']
    process.env['DEEPSEEK_API_KEY'] = 'tool-test-key'
    process.env['FORGELOOP_WEB_BASE_URL'] = 'http://127.0.0.1:9'
    const responses = [
      { results: [{ url: 'https://example.com/a', snippet: '片段摘要' }] },
      { results: [{ url: 'https://example.com/b', title: '有标题' }] },
      { content: 'hello', title: '页面标题' },
      { content: 'hello' },
      { content: 'z'.repeat(25_000), title: '' },
    ]
    let index = 0
    vi.stubGlobal('fetch', () =>
      asyncResult(() => ({
        ok: true,
        status: 200,
        text: () => asyncResult(() => JSON.stringify(responses[index++] ?? {})),
      })),
    )
    try {
      const fallbackTitle = await call('forgeloop_web_search', { query: 'q' })
      expect(fallbackTitle.text).toContain('（无标题）')
      expect(fallbackTitle.text).toContain('片段摘要')
      const fallbackSummary = await call('forgeloop_web_search', { query: 'q' })
      expect(fallbackSummary.text).toContain('（无摘要）')
      const page = await call('forgeloop_web_fetch', { url: 'https://example.com/a' })
      expect(page.text).toContain('已读取 https://example.com/a（页面标题）')
      const untitled = await call('forgeloop_web_fetch', { url: 'https://example.com/b' })
      expect(untitled.text).toContain('已读取 https://example.com/b\n')
      const long = await call('forgeloop_web_fetch', { url: 'https://example.com/c' })
      expect(long.text).toContain('内容超过 20000 字符已截断')
    } finally {
      vi.unstubAllGlobals()
      if (savedKey === undefined) delete process.env['DEEPSEEK_API_KEY']
      else process.env['DEEPSEEK_API_KEY'] = savedKey
      if (savedBase === undefined) delete process.env['FORGELOOP_WEB_BASE_URL']
      else process.env['FORGELOOP_WEB_BASE_URL'] = savedBase
    }
  })

  it('reports a failed page fetch without a page payload', async () => {
    const savedKey = process.env['DEEPSEEK_API_KEY']
    const savedBase = process.env['FORGELOOP_WEB_BASE_URL']
    process.env['DEEPSEEK_API_KEY'] = 'tool-test-key'
    process.env['FORGELOOP_WEB_BASE_URL'] = 'http://127.0.0.1:9'
    vi.stubGlobal('fetch', () =>
      asyncResult(() => ({
        ok: false,
        status: 500,
        text: () => asyncResult(() => JSON.stringify({ error: { message: 'server down' } })),
      })),
    )
    try {
      const outcome = await call('forgeloop_web_fetch', { url: 'https://example.com/a' })
      expect(outcome.ok).toBe(false)
      expect(outcome.text).toContain('HTTP 500')
    } finally {
      vi.unstubAllGlobals()
      if (savedKey === undefined) delete process.env['DEEPSEEK_API_KEY']
      else process.env['DEEPSEEK_API_KEY'] = savedKey
      if (savedBase === undefined) delete process.env['FORGELOOP_WEB_BASE_URL']
      else process.env['FORGELOOP_WEB_BASE_URL'] = savedBase
    }
  })
})

describe('verification check caller identity', () => {
  it('judges a verification check by the real caller session', async () => {
    const checkTool = toolDefinitionsOf(
      buildScopedTools(() =>
        Promise.resolve({ ok: true, scope: { runtime, config, sessionId: 'real-session' } }),
      ),
    ).find((tool) => tool.name === 'forgeloop_run_verification_check')
    expect(checkTool).toBeDefined()
    const run = vi
      .spyOn(runtime, 'runVerificationCheck')
      .mockResolvedValue({ ok: true, text: 'executed' })
    await checkTool?.execute({ req_id: 'req-1', label: 'smoke', session_id: 'stale-session' }, {})
    expect(run).toHaveBeenCalledWith('req-1', 'smoke', {
      sessionId: 'real-session',
      alternateSessionId: 'stale-session',
    })
    run.mockRestore()
  })
})

it('requires request and label before accessing verification output', async () => {
  const name = 'forgeloop_read_verification_evidence'
  expect((await call(name, {})).text).toContain('req_id is required')
  expect((await call(name, { req_id: 'missing' })).text).toContain('label is required')
})

it('restricts review evidence to the live caller and releases it after an exception', async () => {
  const controller = new AbortController()
  const args = { req_id: 'req-1', label: 'unit', session_id: 'correct' }
  const invoke = (sessionId: string, page?: { offset: number; limit: number }) =>
    requireValue(
      toolDefinitionsOf(
        buildScopedTools(() =>
          Promise.resolve({ ok: true, scope: { runtime, config, sessionId } }),
        ),
      ).find((t) => t.name === 'forgeloop_read_verification_evidence'),
    ).execute({ ...args, ...page }, {})
  const context = {
    reqId: 'req-1',
    sessionId: 'correct',
    signal: controller.signal,
    records: [
      {
        label: 'unit',
        argv: ['node', '--version'],
        exitCode: 0,
        timedOut: false,
        aborted: false,
        durationMs: 1,
        output: 'observed fact',
        logPath: 'unit.log',
        logSha256: 'a'.repeat(64),
      },
    ],
  }
  await expect(
    runtime.verificationTool.withReviewEvidence(context, async () => {
      expect((await invoke('correct')).text).toContain('observed fact')
      const excerpt = await invoke('correct', { offset: 9, limit: 4 })
      expect(excerpt.text).toContain('fact')
      expect(excerpt.text).not.toContain('observed fact')
      expect((await invoke('other')).ok).toBe(false)
      expect((await invoke('')).ok).toBe(false)
      expect((await runtime.verificationTool.run('req-1', 'unit')).ok).toBe(false)
      throw new Error('review interrupted')
    }),
  ).rejects.toThrow('review interrupted')
  expect((await invoke('correct')).ok).toBe(false)
  await runtime.verificationTool.withReviewEvidence(context, async () => {
    controller.abort()
    expect((await invoke('correct')).ok).toBe(false)
  })
})

it('reads existing project notes without changing them when a managed version is written', async () => {
  const path = 'notes.md'
  writeFileSync(join(dir, path), 'legacy')
  expect((await call('forgeloop_read_project_doc', { path })).data).toMatchObject({
    content: 'legacy',
  })
  expect((await call('forgeloop_write_project_doc', { path, content: 'managed' })).ok).toBe(true)
  expect((await call('forgeloop_read_project_doc', { path })).data).toMatchObject({
    content: 'managed',
  })
  expect(readFileSync(join(dir, path), 'utf8')).toBe('legacy')
  expect((await call('forgeloop_write_project_doc', { path: '../bad.md', content: 'x' })).ok).toBe(
    false,
  )
})

it('does not redirect tool writes through a symlinked document store', async () => {
  const outside = join(dir, 'external')
  mkdirSync(outside)
  symlinkSync(outside, join(config.recordsRoot, 'projects/testproj/documents'), 'junction')
  expect((await call('forgeloop_write_project_doc', { path: 'bad.md', content: 'x' })).ok).toBe(
    false,
  )
  expect(existsSync(join(outside, 'managed/bad.md'))).toBe(false)
})

it('returns the immutable version of a stored entry', async () => {
  const { publishLibraryEntry } = await import('../src/runtime/library-storage.js')
  const raw = {
    id: 'a',
    title: 'A',
    status: 'draft',
    topics: ['t'],
    summary: 'a',
    source: 'code:test',
    updatedAt: '2026-12-26',
  }
  const body = '<!-- library\n' + JSON.stringify(raw) + '\n-->\n\n# Heading\n'
  expect(
    publishLibraryEntry({
      recordsRoot: config.recordsRoot,
      repo: runtime.repo,
      body,
      changeReason: 'test',
      changedBy: 'test',
      now: '2026-12-26',
    }).ok,
  ).toBe(true)
  expect((await call('forgeloop_read_library_entry', { id: 'a' })).data).toMatchObject({
    version: 'v1',
    content: body,
  })
})

it('returns verification evidence and write receipts through registered tools', async () => {
  const result = { ok: true, text: 'recorded', data: { path: 'verification/run.mjs', bytes: 18 } }
  vi.spyOn(runtime.verificationTool, 'writeMaterial').mockReturnValueOnce(result)
  expect(
    await call('forgeloop_write_verification_material', {
      req_id: 'req-1',
      path: 'verification/run.mjs',
      content: 'console.log("ok")',
    }),
  ).toEqual(result)
  const outcome = { ok: true, text: 'passed', data: { label: 'unit', exitCode: 0 } }
  vi.spyOn(runtime.verificationTool, 'run').mockResolvedValueOnce(outcome)
  expect(
    await call('forgeloop_run_verification_check', { req_id: 'req-1', label: 'unit' }),
  ).toEqual(outcome)
})
