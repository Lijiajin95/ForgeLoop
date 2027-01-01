import { beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { resolveConfig } from '../src/config.js'
import type { OperationResult } from '../src/runtime/operation-result.js'

/**
 * 需求详情中受控提交信息的只读界面展示：
 * 在没有浏览器的情况下执行客户端入口模块，直接渲染 RequirementDetail 组件，覆盖
 * - 非空提交信息显示原文；
 * - 空串/纯空白提交信息显示“无提交信息”，且不出现“—”；
 * - 没有提交记录时仍保持空态；
 * - 提交证据块不出现批准、推进、验收等写动作。
 * 除直接渲染固定详情数据外，最后一条用例通过 requirementDetail 验证
 * 服务端组装与客户端展示的衔接。
 * 这里不启动 DSH，也不访问网络。
 */

interface VNode {
  type: unknown
  props: Record<string, unknown>
  children: unknown[]
}

interface Registered {
  id: string
}

interface ClientExports {
  name: string
  inject: string[]
  apply: (ctx: unknown) => void
  __components: { RequirementDetail: (props: Record<string, unknown>) => unknown }
}

interface DetailVersion {
  version: number
  text: string
  createdAt: string
  revisedBy: string
}

interface DetailProgress {
  total: number
  delivered: number
  failed: number
  running: number
  awaitingInput: number
}

const dictionaries = new Map<string, Record<string, Record<string, string>>>()
let exportsValue: ClientExports
let registered: Registered
let t: (key: string, params?: Record<string, unknown>) => string

function interpolate(template: string, params?: Record<string, unknown>): string {
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    Object.hasOwn(params, key) ? String(params[key]) : match,
  )
}

function dictionaryOf(
  dictionaries: Readonly<Record<string, Record<string, string>>>,
  locale: string,
): Record<string, string> | undefined {
  return dictionaries[locale]
}

function flatten(children: unknown[]): unknown[] {
  const result: unknown[] = []
  for (const child of children) {
    if (Array.isArray(child)) result.push(...flatten(child))
    else result.push(child)
  }
  return result
}

function createElement(
  type: unknown,
  props: Record<string, unknown> | null,
  ...children: unknown[]
): VNode {
  return { type, props: props || {}, children: flatten(children) }
}

const fakeReact = {
  createElement,
  useState: (initial: unknown) => [initial, () => {}],
  useEffect: () => {},
  useCallback: (callback: () => unknown) => callback,
  useRef: () => ({ current: null }),
  useMemo: (factory: () => unknown) => factory(),
}

function isVNode(value: unknown): value is VNode {
  return typeof value === 'object' && value !== null && 'type' in value && 'props' in value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isComponentType(value: unknown): value is (props: Record<string, unknown>) => unknown {
  return typeof value === 'function'
}

/** 递归展开函数组件，得到只有原生元素的渲染树。 */
function renderVNode(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(renderVNode)
  if (!isVNode(value)) return value
  if (isComponentType(value.type)) {
    const children = value.children.length <= 1 ? value.children[0] : value.children
    const rendered = value.type({
      ...value.props,
      children,
    })
    return renderVNode(rendered)
  }
  return {
    type: value.type,
    props: value.props,
    children: value.children.map(renderVNode),
  }
}

function walk(node: unknown, visit: (node: VNode) => void): void {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  if (!isVNode(node)) return
  visit(node)
  for (const child of node.children) walk(child, visit)
}

function textOf(node: unknown): string {
  let text = ''
  walk(node, (current) => {
    for (const child of current.children) {
      if (typeof child === 'string' || typeof child === 'number') text += String(child)
    }
  })
  return text
}

function findByAttr(root: unknown, attribute: string, value: string): VNode | null {
  let found: VNode | null = null
  walk(root, (node) => {
    if (!found && node.props[attribute] === value) found = node
  })
  return found
}

function requireByAttr(root: unknown, attribute: string, value: string): VNode {
  const found = findByAttr(root, attribute, value)
  if (!found) throw new Error(`缺少 ${attribute}=${value} 节点`)
  return found
}

function buttonsIn(node: unknown): VNode[] {
  const found: VNode[] = []
  walk(node, (current) => {
    if (current.type === 'button') found.push(current)
  })
  return found
}

/** 证据块必须只读：不允许出现输入框、下拉框或可编辑区域。 */
function editableIn(node: unknown): VNode[] {
  const found: VNode[] = []
  walk(node, (current) => {
    if (
      typeof current.type === 'string' &&
      ['input', 'textarea', 'select'].includes(current.type)
    ) {
      found.push(current)
    }
    if (current.props['contentEditable'] === true || current.props['contentEditable'] === 'true') {
      found.push(current)
    }
  })
  return found
}

interface DetailData {
  reqId: string
  versions: DetailVersion[]
  analysis: unknown
  latestPlan: unknown
  artifacts: unknown[]
  failureRoundDetails: unknown[]
  pendingRequests: unknown[]
  progress: DetailProgress
  acceptanceRecord: unknown
  planReview: unknown
  verification: unknown
  admission?: unknown
  commit?: unknown
}

function isDetailVersion(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value['version'] === 'number' &&
    typeof value['text'] === 'string' &&
    typeof value['createdAt'] === 'string' &&
    typeof value['revisedBy'] === 'string'
  )
}

function isDetailData(value: unknown): value is DetailData {
  if (!isRecord(value)) return false
  const versions = value['versions']
  return (
    typeof value['reqId'] === 'string' &&
    Array.isArray(versions) &&
    versions.every(isDetailVersion) &&
    Array.isArray(value['artifacts']) &&
    Array.isArray(value['failureRoundDetails']) &&
    Array.isArray(value['pendingRequests']) &&
    isRecord(value['progress'])
  )
}

function detailDataOf(result: OperationResult): DetailData {
  if (!isDetailData(result.data)) throw new Error('需求详情数据结构不符')
  return result.data
}

function reqIdOf(result: OperationResult): string {
  if (!isRecord(result.data) || typeof result.data['reqId'] !== 'string') {
    throw new Error('提交需求未返回需求 ID')
  }
  return result.data['reqId']
}

function commitMessageOf(data: DetailData): string {
  if (!isRecord(data.commit) || typeof data.commit['commitMessage'] !== 'string') {
    throw new Error('需求详情缺少受控提交信息')
  }
  return data.commit['commitMessage']
}

function detailData(overrides: Partial<DetailData> = {}): DetailData {
  return {
    reqId: 'req-commit-message-view',
    versions: [
      {
        version: 1,
        text: '需求原文：展示受控提交信息',
        createdAt: '2026-10-31T00:00:00.000Z',
        revisedBy: 'owner',
      },
    ],
    analysis: null,
    latestPlan: null,
    artifacts: [],
    failureRoundDetails: [],
    pendingRequests: [],
    progress: { total: 0, delivered: 0, failed: 0, running: 0, awaitingInput: 0 },
    acceptanceRecord: null,
    planReview: null,
    verification: null,
    ...overrides,
  }
}

/** 受控提交证据的固定身份字段；各用例只替换 commitMessage 或整条记录。 */
function commitEvidence(commitMessage: string): Record<string, unknown> {
  return {
    commitSha: 'commit-message-1234',
    commitMessage,
    files: ['packages/forgeloop/client.js'],
    committedAt: '2026-10-31T02:00:00.000Z',
  }
}

function renderDetail(data: DetailData): VNode {
  const Component = exportsValue.__components.RequirementDetail
  const rendered = renderVNode({
    type: Component,
    props: {
      t,
      detail: { phase: 'ready', reqId: data.reqId, data, error: '' },
      tasks: [],
      onOpenTask: () => {},
    },
    children: [],
  })
  if (!isVNode(rendered)) throw new Error('RequirementDetail 没有渲染出元素')
  return rendered
}

function commitBlock(data: DetailData): VNode {
  const page = renderDetail(data)
  return requireByAttr(page, 'data-evidence', 'commit')
}

/** 证据块只读：没有按钮、可编辑控件，也没有批准/推进/验收动作文案。 */
function expectReadOnlyEvidence(block: VNode): void {
  expect(buttonsIn(block)).toEqual([])
  expect(editableIn(block)).toEqual([])
  expect(textOf(block)).not.toMatch(/批准|推进|验收|approve|advance|accept/i)
}

const fakeWindow: {
  __ModuleLoader__: {
    load(options: {
      id: string
      factory: (require: (name: string) => unknown) => ClientExports
    }): void
  }
} = {
  __ModuleLoader__: {
    load(options) {
      exportsValue = options.factory((name) => {
        if (name === 'react') return fakeReact
        throw new Error(`client.js 只允许 require('react')，收到 ${name}`)
      })
      registered = { id: options.id }
    },
  },
}

beforeAll(async () => {
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true })
  await import('../src/client/parts/zzzz-register.ts')
  expect(registered.id).toBe('forgeloop-dsh')

  const ctx = {
    effect: (callback: () => () => void) => {
      callback()
      return () => {}
    },
    locale: {
      register: (namespace: string, dicts: Record<string, Record<string, string>>) => {
        dictionaries.set(namespace, dicts)
        return () => {}
      },
      bind: () => (key: string) => key,
    },
    slots: {
      inject: (_key: string, callback: () => unknown) => {
        callback()
        return () => {}
      },
      register: () => () => {},
    },
    uiConversation: {
      events: {
        register: () => () => {},
      },
    },
  }
  exportsValue.apply(ctx)

  const dictionary = dictionaries.get('forgeloop-board')
  expect(dictionary, 'forgeloop-board 词典未注册').toBeDefined()
  if (!dictionary) throw new Error('forgeloop-board 词典未注册')
  const zh = dictionaryOf(dictionary, 'zh')
  if (!zh) throw new Error('forgeloop-board 缺少中文词典')
  t = (key, params) => interpolate(zh[key] ?? key, params)
})

describe('requirement detail commit message view', () => {
  it('reads just the selected task plan without concealing damaged records in history', () => {
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-plan-read-'))
    const config = resolveConfig(
      { project: 'testproj', projectPath: dir, recordsRoot: join(dir, '.forgeloop') },
      dir,
    )
    const runtime = new ForgeLoopRuntime({ ctx: {}, config })
    try {
      const repo = runtime.repo
      const insert = repo.db.prepare(
        'INSERT INTO requirement_task_plans (req_id,plan_version,task_plan_id,plan,created_at) VALUES (?,?,?, ?,?)',
      )
      insert.run('r', 2, 'current', '{"requirement_version": 3}', '2026-12-01')
      insert.run('r', 1, 'historical', '{', '2026-12-02')
      insert.run('other', 4, 'different', '{}', '2026-12-01')
      expect(repo.latestTaskPlan('r')).toMatchObject({
        taskPlanId: 'current',
        planVersion: 2,
        requirementVersion: 3,
      })
      expect(repo.taskPlan('r', 2)).toEqual(repo.latestTaskPlan('r'))
      expect(repo.taskPlan('r', 4)).toBeNull()
      expect(repo.latestTaskPlan('unknown')).toBeNull()
      expect(() => repo.taskPlans('r')).toThrow(SyntaxError)
      expect(() => repo.taskPlan('r', 1)).toThrow(SyntaxError)
      insert.run('r', 3, 'broken', '{', '2026-12-04')
      expect(() => repo.latestTaskPlan('r')).toThrow(SyntaxError)
    } finally {
      runtime.close()
      rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
    }
  })

  it('renders the original text for a non-empty commit message', () => {
    const block = commitBlock(detailData({ commit: commitEvidence('feat: 保留提交原文') }))
    const text = textOf(block)

    expect(text).toContain('提交信息: feat: 保留提交原文')
    expect(text).not.toContain('无提交信息')
    expectReadOnlyEvidence(block)
  })

  it('renders 无提交信息 for an empty or whitespace-only commit message without a dash', () => {
    for (const commitMessage of ['', ' \n\t ']) {
      const block = commitBlock(detailData({ commit: commitEvidence(commitMessage) }))
      const text = textOf(block)

      expect(text).toContain('提交信息: 无提交信息')
      expect(text).not.toContain('—')
      expectReadOnlyEvidence(block)
    }
  })

  it('keeps the null empty state when there is no controlled commit record', () => {
    const page = renderDetail(detailData({ commit: null }))
    const empty = requireByAttr(page, 'data-evidence-empty', 'commit')
    const block = requireByAttr(page, 'data-evidence', 'commit')

    expect(textOf(empty)).toBe('没有受控提交记录')
    expect(textOf(block)).not.toContain('提交信息')
    expect(textOf(block)).not.toContain('无提交信息')
    expectReadOnlyEvidence(block)
  })

  it('verifies the assembled detail and read-only rendering end to end', () => {
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-commit-message-verify-'))
    const config = resolveConfig(
      {
        project: 'testproj',
        projectPath: dir,
        recordsRoot: join(dir, '.forgeloop'),
        pollSeconds: 1,
        agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
        formalTestTimeoutSeconds: 30,
        maxTaskAttempts: 2,
        failureRoundsPerGrant: 3,
        maxVerificationAttempts: 3,
      },
      dir,
    )
    const runtime = new ForgeLoopRuntime({ ctx: {}, config })
    try {
      const submitted = runtime.submit({
        text: '验证提交信息展示',
        by: 'owner',
        source: 'test',
      })
      expect(submitted.ok, submitted.message).toBe(true)
      const reqId = reqIdOf(submitted)
      const record = (
        candidateSha256: string,
        commitMessage: string,
        committedAt: string,
      ): void => {
        runtime.repo.recordCommit({
          requirementId: reqId,
          planVersion: 1,
          candidateSha256,
          commitSha: candidateSha256,
          commitMessage,
          checkCommand: ['npm', 'run', 'check'],
          checkLogPath: join(dir, `${candidateSha256}.log`),
          checkSha256: `check-${candidateSha256}`,
          files: ['packages/forgeloop/client.js'],
          committedAt,
        })
      }

      record('candidate-assembled-empty', '', '2026-10-31T01:00:00.000Z')
      const emptyResult = runtime.requirementDetail(reqId)
      expect(emptyResult.ok, emptyResult.message).toBe(true)
      const emptyData = detailDataOf(emptyResult)
      expect(commitMessageOf(emptyData)).toBe('无提交信息')
      const emptyBlock = commitBlock(emptyData)
      expect(textOf(emptyBlock)).toContain('提交信息: 无提交信息')
      expect(textOf(emptyBlock)).not.toContain('—')
      expectReadOnlyEvidence(emptyBlock)

      record('candidate-assembled-original', 'feat: 组装后的提交原文', '2026-10-31T02:00:00.000Z')
      const originalResult = runtime.requirementDetail(reqId)
      expect(originalResult.ok, originalResult.message).toBe(true)
      const originalBlock = commitBlock(detailDataOf(originalResult))
      expect(textOf(originalBlock)).toContain('提交信息: feat: 组装后的提交原文')
      expect(textOf(originalBlock)).not.toContain('无提交信息')
      expectReadOnlyEvidence(originalBlock)

      const old = runtime.submit({
        text: '没有受控提交记录的旧需求',
        by: 'owner',
        source: 'test',
      })
      expect(old.ok, old.message).toBe(true)
      const oldId = reqIdOf(old)
      const oldResult = runtime.requirementDetail(oldId)
      expect(oldResult.ok, oldResult.message).toBe(true)
      const oldData = detailDataOf(oldResult)
      expect(oldData.commit).toBeNull()
      const oldPage = renderDetail(oldData)
      const oldEmpty = requireByAttr(oldPage, 'data-evidence-empty', 'commit')
      const oldBlock = requireByAttr(oldPage, 'data-evidence', 'commit')
      expect(textOf(oldEmpty)).toBe('没有受控提交记录')
      expect(textOf(oldBlock)).not.toContain('提交信息')
      expectReadOnlyEvidence(oldBlock)
    } finally {
      runtime.close()
      rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
    }
  })
})
