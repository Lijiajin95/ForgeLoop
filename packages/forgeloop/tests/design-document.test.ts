import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveConfig } from '../src/config.js'
import { ForgeLoopRuntime, type AgentLike } from '../src/runtime/service.js'
import { SessionIntake, type PreStepNext } from '../src/session/intake.js'
import {
  MAX_DOCUMENT_TITLE_CHARS,
  designDocumentSnapshot,
  documentDirectiveOf,
  documentIntakeResultOf,
} from '../src/domain/design-document.js'
import { designDocumentIntakeOf } from '../src/runtime/design-document-intake.js'
import { structuredSpecOf, withPromptRequirementSource } from './spec-fixture.js'
import {
  numberFieldOf,
  recordFieldOf,
  recordOf,
  requireValue,
  stringFieldOf,
} from './support/runtime.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function projectRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'forgeloop-doc-'))
  roots.push(root)
  return root
}

function writeDoc(root: string, path: string, body: string): void {
  const target = join(root, ...path.split('/'))
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, body, 'utf8')
}

function configFor(root: string, project = 'testproj') {
  return resolveConfig(
    {
      project,
      projectPath: root,
      recordsRoot: join(root, '.forgeloop'),
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
    },
    root,
  )
}

const analysisText = structuredSpecOf({
  goal: '按设计文档交付可安装包',
  scenarios: ['用户提交设计文档后自动进入研发'],
  acceptance_criteria: ['提交后产生需求并排队研发'],
  clarifications: [],
})

function runtimeFor(
  root: string,
  {
    project,
    beforeAnalyze = () => Promise.resolve(),
  }: { project?: string; beforeAnalyze?: (prompt: string) => Promise<void> } = {},
) {
  const runner: AgentLike = {
    async run(request) {
      if (request.phase === 'analysis') await beforeAnalyze(request.prompt)
      return {
        status: 'completed',
        text: withPromptRequirementSource(request.prompt, analysisText),
        sessionId: 'session-doc-agent',
        reason: '',
        transcriptPath: request.transcriptPath,
        durationMs: 1,
        toolCalls: [],
      }
    },
  }
  return new ForgeLoopRuntime({
    ctx: {},
    config: configFor(root, project),
    runner,
    now: () => new Date('2026-11-16T10:00:00.000Z'),
  })
}

const DOC = '# 可安装交付\n\n用户提交设计文档，系统保存快照并自动研发。'
const DOC_REVISED = '# 可安装交付\n\n用户提交设计文档，系统保存快照、自动研发并留下试装证据。'

type IntakeData = {
  reqId: string
  requirementVersion: number
  outcome: 'created' | 'duplicate' | 'revised' | 'recreated'
  document: { path: string; sha256: string; title: string }
}

function intakeOutcomeOf(value: string): IntakeData['outcome'] {
  if (
    value === 'created' ||
    value === 'duplicate' ||
    value === 'revised' ||
    value === 'recreated'
  ) {
    return value
  }
  throw new Error(`未知受理结果：${value}`)
}

function dataOf(result: {
  ok: boolean
  data?: unknown
  message: string
  code: string
}): IntakeData {
  if (!result.ok) throw new Error(result.message)
  const data = recordOf(result.data, '受理结果')
  const document = recordFieldOf(data, 'document')
  return {
    reqId: stringFieldOf(data, 'reqId'),
    requirementVersion: numberFieldOf(data, 'requirementVersion'),
    outcome: intakeOutcomeOf(stringFieldOf(data, 'outcome')),
    document: {
      path: stringFieldOf(document, 'path'),
      sha256: stringFieldOf(document, 'sha256'),
      title: stringFieldOf(document, 'title'),
    },
  }
}

describe('design document directive and snapshot', () => {
  it('only treats an explicit leading reference as a project document', () => {
    expect(documentDirectiveOf('文档：docs/product/a.md')).toEqual({ path: 'docs/product/a.md' })
    expect(documentDirectiveOf('设计文档:  docs/product/b.md ')).toEqual({
      path: 'docs/product/b.md',
    })
    expect(documentDirectiveOf('给看板加过滤')).toBeNull()
    expect(documentDirectiveOf('请参考 文档：docs/a.md')).toBeNull()
    // 前缀存在但路径为空仍按文档入口解析，由受理层明确报错，不静默当成普通需求。
    expect(documentDirectiveOf('文档：')).toEqual({ path: '' })
  })

  it('captures digest, size and a stable title for the snapshot', () => {
    const snapshot = designDocumentSnapshot(DOC, {
      kind: 'project-doc',
      path: 'docs/product/feature.md',
    })
    expect(snapshot).toMatchObject({
      kind: 'project-doc',
      path: 'docs/product/feature.md',
      title: '可安装交付',
    })
    expect(snapshot.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(snapshot.bytes).toBe(Buffer.byteLength(DOC, 'utf8'))

    const inline = designDocumentSnapshot('没有标题的正文\n第二行')
    expect(inline.kind).toBe('inline')
    expect(inline.path).toBe('')
    expect(inline.title).toBe('没有标题的正文')
  })

  it('falls back to a placeholder title and bounds the title length', () => {
    expect(designDocumentSnapshot('   ').title).toBe('未命名设计文档')
    const long = `# ${'标题'.repeat(200)}`
    expect(designDocumentSnapshot(long).title).toHaveLength(MAX_DOCUMENT_TITLE_CHARS)
  })
})

describe('design document intake', () => {
  it('creates one requirement from a project document and snapshots it', () => {
    const root = projectRoot()
    writeDoc(root, 'docs/product/feature.md', DOC)
    const runtime = runtimeFor(root)

    const result = designDocumentIntakeOf(runtime).intake({
      path: 'docs/product/feature.md',
      by: 'owner',
      source: 'dsh-session:s1:m1',
      analyze: false,
    })
    const data = dataOf(result)
    expect(data.outcome).toBe('created')
    expect(data.requirementVersion).toBe(1)
    expect(data.document).toMatchObject({ path: 'docs/product/feature.md', title: '可安装交付' })

    const requirement = runtime.repo.getRequirement(data.reqId)
    expect(requirement?.versions).toHaveLength(1)
    // 需求原文就是文档快照正文，产品分析看到完整文档。
    expect(requirement?.versions[0]?.text).toBe(DOC)
    expect(runtime.repo.documentsOf(data.reqId)).toEqual([
      expect.objectContaining({
        requirementVersion: 1,
        kind: 'project-doc',
        path: 'docs/product/feature.md',
        title: '可安装交付',
        sha256: data.document.sha256,
      }),
    ])
    expect(runtime.repo.latestDocumentByPath('testproj', 'docs/product/feature.md')).toMatchObject({
      reqId: data.reqId,
      requirementVersion: 1,
      sha256: data.document.sha256,
    })
    runtime.close()
  })

  it('returns the original requirement for a repeated delivery of the same document', () => {
    const root = projectRoot()
    writeDoc(root, 'docs/product/feature.md', DOC)
    const runtime = runtimeFor(root)

    const first = dataOf(
      designDocumentIntakeOf(runtime).intake({
        path: 'docs/product/feature.md',
        by: 'owner',
        source: 'dsh-session:s1:m1',
        analyze: false,
      }),
    )
    const again = dataOf(
      designDocumentIntakeOf(runtime).intake({
        path: 'docs/product/feature.md',
        by: 'owner',
        source: 'dsh-session:s1:m2',
        analyze: false,
      }),
    )

    expect(again.outcome).toBe('duplicate')
    expect(again.reqId).toBe(first.reqId)
    expect(again.requirementVersion).toBe(1)
    expect(runtime.repo.getRequirement(first.reqId)?.versions).toHaveLength(1)
    expect(runtime.repo.listRequirements('testproj')).toHaveLength(1)
    runtime.close()
  })

  it('appends a new requirement version when the document is revised', () => {
    const root = projectRoot()
    writeDoc(root, 'docs/product/feature.md', DOC)
    const runtime = runtimeFor(root)

    const first = dataOf(
      designDocumentIntakeOf(runtime).intake({
        path: 'docs/product/feature.md',
        by: 'owner',
        source: 'dsh-session:s1:m1',
        analyze: false,
      }),
    )
    writeDoc(root, 'docs/product/feature.md', DOC_REVISED)
    const revised = dataOf(
      designDocumentIntakeOf(runtime).intake({
        path: 'docs/product/feature.md',
        by: 'owner',
        source: 'dsh-session:s1:m2',
        analyze: false,
      }),
    )

    expect(revised.outcome).toBe('revised')
    expect(revised.reqId).toBe(first.reqId)
    expect(revised.requirementVersion).toBe(2)
    const requirement = runtime.repo.getRequirement(first.reqId)
    expect(requirement?.versions.map((version) => version.text)).toEqual([DOC, DOC_REVISED])
    // 旧快照保留，新快照绑定新版本。
    const documents = runtime.repo.documentsOf(first.reqId)
    expect(documents.map((document) => document.requirementVersion)).toEqual([1, 2])
    expect(documents[0]?.sha256).not.toBe(documents[1]?.sha256)
    expect(documents[1]?.sha256).toBe(revised.document.sha256)
    runtime.close()
  })

  it('starts a new requirement when the bound requirement is already terminal', () => {
    const root = projectRoot()
    writeDoc(root, 'docs/product/feature.md', DOC)
    const runtime = runtimeFor(root)
    const first = dataOf(
      designDocumentIntakeOf(runtime).intake({
        path: 'docs/product/feature.md',
        by: 'owner',
        source: 'dsh-session:s1:m1',
        analyze: false,
      }),
    )
    runtime.repo.setStatus(first.reqId, 'committed', '')
    writeDoc(root, 'docs/product/feature.md', DOC_REVISED)

    const next = dataOf(
      designDocumentIntakeOf(runtime).intake({
        path: 'docs/product/feature.md',
        by: 'owner',
        source: 'dsh-session:s1:m2',
        analyze: false,
      }),
    )

    expect(next.outcome).toBe('recreated')
    expect(next.reqId).not.toBe(first.reqId)
    expect(runtime.repo.getRequirement(next.reqId)?.versions).toHaveLength(1)
    // 已交付需求的快照不被覆盖，最新绑定指向新需求。
    expect(runtime.repo.documentsOf(first.reqId)[0]?.sha256).not.toBe(next.document.sha256)
    expect(runtime.repo.latestDocumentByPath('testproj', 'docs/product/feature.md')?.reqId).toBe(
      next.reqId,
    )
    runtime.close()
  })

  it('rejects unusable document references without creating a requirement', () => {
    const root = projectRoot()
    writeDoc(root, 'docs/code.ts', 'not markdown')
    const runtime = runtimeFor(root)

    const missing = designDocumentIntakeOf(runtime).intake({
      path: 'docs/product/missing.md',
      by: 'owner',
      source: 'dsh-session:s1:m1',
    })
    expect(missing.ok).toBe(false)
    expect(missing.code).toBe('document_not_found')

    for (const path of ['docs/code.ts', '../outside.md', '/abs.md', 'docs/.git/x.md', '']) {
      const rejected = designDocumentIntakeOf(runtime).intake({
        path,
        by: 'owner',
        source: 'dsh-session:s1:m2',
      })
      expect(rejected.ok, path).toBe(false)
      expect(rejected.code).toBe('document_invalid')
    }
    expect(runtime.repo.listRequirements('testproj')).toEqual([])
    runtime.close()
  })

  it('snapshots a pasted body as an inline design document', () => {
    const root = projectRoot()
    const runtime = runtimeFor(root)
    const submitted = runtime.submit({
      text: DOC,
      by: 'owner',
      source: 'dsh-session:s1:m1',
      clientKey: 'dsh-session:s1:m1',
      analyze: false,
    })
    const reqId = stringFieldOf(submitted.data, 'reqId')

    expect(runtime.repo.documentsOf(reqId)).toEqual([
      expect.objectContaining({
        requirementVersion: 1,
        kind: 'inline',
        path: '',
        title: '可安装交付',
      }),
    ])
    runtime.close()
  })
})

class FakeSession {
  readonly id = 'session-forgeloop-1'
  readonly header: Record<string, unknown>
  readonly events: Array<{ type: string; data: Record<string, unknown> }> = []
  readonly append = vi.fn((type: string, data: Record<string, unknown>) => {
    this.events.push({ type, data })
  })
  constructor(header: Record<string, unknown> = { agentPreset: 'forgeloop' }) {
    this.header = header
  }
}

function human(id: string, text: string) {
  return { id, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }
}

describe('design document session intake', () => {
  it('submits and analyzes a referenced project document', async () => {
    const root = projectRoot()
    writeDoc(root, 'docs/product/feature.md', DOC)
    const runtime = runtimeFor(root)
    const intake = new SessionIntake({ runtime, config: runtime.config })
    const session = new FakeSession()
    const next = vi.fn<PreStepNext>(() => Promise.resolve({ kind: 'enter', messages: [] }))

    const decision = await intake.handlePreStep(
      { agent: { session }, messages: [human('msg-1', '文档：docs/product/feature.md')], turn: 1 },
      next,
    )

    expect(decision).toEqual({ kind: 'reject' })
    expect(next).not.toHaveBeenCalled()
    expect(session.events.map((event) => event.type)).toEqual([
      'plugin:forgeloop/intake',
      'plugin:forgeloop/analysis',
    ])
    const intakeEvent = requireValue(session.events[0]).data
    expect(intakeEvent).toMatchObject({
      status: 'accepted',
      sessionId: 'session-forgeloop-1',
      document: { path: 'docs/product/feature.md', title: '可安装交付' },
    })
    const reqId = String(intakeEvent['reqId'])
    expect(reqId).toMatch(/^req-/)
    expect(runtime.repo.getRequirement(reqId)?.versions[0]?.text).toBe(DOC)
    expect(runtime.repo.getRequirement(reqId)?.status).toBe('specified')
    runtime.close()
  })

  it('reports a repeated document as the same requirement without a second analysis', async () => {
    const root = projectRoot()
    writeDoc(root, 'docs/product/feature.md', DOC)
    const runtime = runtimeFor(root)
    const intake = new SessionIntake({ runtime, config: runtime.config })
    const session = new FakeSession()
    const next = vi.fn<PreStepNext>(() => Promise.resolve({ kind: 'enter', messages: [] }))
    const payload = (messageId: string) => ({
      agent: { session },
      messages: [human(messageId, '文档：docs/product/feature.md')],
      turn: 1,
    })

    await intake.handlePreStep(payload('msg-1'), next)
    session.events.length = 0
    await intake.handlePreStep(payload('msg-2'), next)

    expect(session.events.map((event) => event.type)).toEqual(['plugin:forgeloop/intake'])
    expect(requireValue(session.events[0]).data).toMatchObject({ status: 'duplicate' })
    expect(runtime.repo.listRequirements('testproj')).toHaveLength(1)
    runtime.close()
  })

  it('keeps one queue entry and no error when a business session revises an already analyzed document', async () => {
    const root = projectRoot()
    const path = 'docs/product/interactive.md'
    const runtime = runtimeFor(root)
    try {
      const intake = new SessionIntake({ runtime, config: runtime.config })
      const session = new FakeSession()
      const next = vi.fn<PreStepNext>(() => Promise.resolve({ kind: 'enter', messages: [] }))
      const receive = async (turn: number) =>
        intake.handlePreStep(
          {
            agent: { session },
            messages: [human('interactive-' + turn, '文档：' + path)],
            turn,
          },
          next,
        )
      writeDoc(root, path, DOC)
      await receive(1)
      const first = requireValue(runtime.repo.listRequirements('testproj')[0])
      expect(runtime.requirementQueue.inFlight()?.requirementId).toBe(first.reqId)
      session.events.length = 0
      writeDoc(root, path, DOC_REVISED)
      await receive(2)
      expect(session.events.map((event) => event.type)).toEqual([
        'plugin:forgeloop/intake',
        'plugin:forgeloop/analysis',
      ])
      expect(runtime.repo.latestAnalysis(first.reqId)?.requirementVersion).toBe(2)
      expect(runtime.requirementQueue.inFlight()?.requirementId).toBe(first.reqId)
      expect(runtime.requirementQueue.pending()).toEqual([])
      expect(runtime.repo.activeRequests()).toEqual([])
    } finally {
      runtime.close()
    }
  })

  it('shows a clear error when the referenced document cannot be used', async () => {
    const root = projectRoot()
    const runtime = runtimeFor(root)
    const intake = new SessionIntake({ runtime, config: runtime.config })
    const session = new FakeSession()
    const next = vi.fn<PreStepNext>(() => Promise.resolve({ kind: 'enter', messages: [] }))

    await intake.handlePreStep(
      { agent: { session }, messages: [human('msg-1', '文档：docs/missing.md')], turn: 1 },
      next,
    )

    expect(session.events.map((event) => event.type)).toEqual(['plugin:forgeloop/error'])
    expect(String(requireValue(session.events[0]).data['message'])).toContain('docs/missing.md')
    expect(runtime.repo.listRequirements('testproj')).toEqual([])
    runtime.close()
  })
})

describe('design document intake result parsing', () => {
  it('parses every known outcome and rejects malformed payloads', () => {
    const snapshot = {
      kind: 'project-doc',
      path: 'docs/a.md',
      sha256: 'abc',
      bytes: 3,
      title: '标题',
    }
    for (const outcome of requireValue(['created', 'duplicate', 'revised', 'recreated'])) {
      expect(
        documentIntakeResultOf({
          reqId: 'req-1',
          requirementVersion: 2,
          outcome,
          document: snapshot,
        }),
      ).toEqual({ reqId: 'req-1', requirementVersion: 2, outcome, document: snapshot })
    }
    expect(documentIntakeResultOf(null)).toBeNull()
    expect(documentIntakeResultOf({})).toBeNull()
    expect(documentIntakeResultOf({ reqId: '', outcome: 'created', document: {} })).toBeNull()
    expect(documentIntakeResultOf({ reqId: 'r', outcome: 'other', document: {} })).toBeNull()
    expect(documentIntakeResultOf({ reqId: 'r', outcome: 'created' })).toBeNull()
    expect(
      documentIntakeResultOf({
        reqId: 'r',
        outcome: 'created',
        document: { kind: 'inline', bytes: 'x' },
        requirementVersion: 'x',
      }),
    ).toEqual({
      reqId: 'r',
      requirementVersion: 0,
      outcome: 'created',
      document: { kind: 'inline', path: '', sha256: '', bytes: 0, title: '' },
    })
  })
})

describe('design document unusable inputs', () => {
  it('rejects a directory, an oversized document and a blank document', () => {
    const root = projectRoot()
    mkdirSync(join(root, 'docs', 'dir.md'), { recursive: true })
    writeDoc(root, 'docs/big.md', 'x'.repeat(70 * 1024))
    writeDoc(root, 'docs/blank.md', '   ')
    const runtime = runtimeFor(root)
    const intake = designDocumentIntakeOf(runtime)

    const directory = intake.intake({ path: 'docs/dir.md', by: 'owner', source: 'test' })
    expect(directory.ok).toBe(false)
    expect(directory.code).toBe('document_invalid')

    const oversized = intake.intake({ path: 'docs/big.md', by: 'owner', source: 'test' })
    expect(oversized.code).toBe('document_too_large')

    const blank = intake.intake({ path: 'docs/blank.md', by: 'owner', source: 'test' })
    expect(blank.code).toBe('document_invalid')
    expect(runtime.repo.listRequirements('testproj')).toEqual([])
    runtime.close()
  })

  it('accepts the document entry after an explicit new-requirement prefix', async () => {
    const root = projectRoot()
    writeDoc(root, 'docs/product/feature.md', DOC)
    const runtime = runtimeFor(root)
    const intake = new SessionIntake({ runtime, config: runtime.config })
    const session = new FakeSession()
    const next = vi.fn<PreStepNext>(() => Promise.resolve({ kind: 'enter', messages: [] }))

    await intake.handlePreStep(
      {
        agent: { session },
        messages: [human('msg-1', '新需求：文档：docs/product/feature.md')],
        turn: 1,
      },
      next,
    )
    expect(session.events.map((event) => event.type)).toEqual([
      'plugin:forgeloop/intake',
      'plugin:forgeloop/analysis',
    ])
    expect(runtime.repo.listRequirements('testproj')).toHaveLength(1)

    session.events.length = 0
    await intake.handlePreStep(
      { agent: { session }, messages: [human('msg-2', '文档：')], turn: 1 },
      next,
    )
    expect(session.events.map((event) => event.type)).toEqual(['plugin:forgeloop/error'])
    expect(String(requireValue(session.events[0]).data['message'])).toContain('Markdown 路径')
    runtime.close()
  })
})

it('does not report a duplicate when an imported document refers to a removed requirement', () => {
  const root = projectRoot()
  const runtime = runtimeFor(root)
  try {
    const path = 'docs/product/moved.md'
    writeDoc(root, path, DOC)
    const intake = designDocumentIntakeOf(runtime)
    const input = { path, by: 'owner', source: 'dsh-session:s1:doc', analyze: false }
    const first = dataOf(intake.intake(input))
    runtime.repo.db.prepare('DELETE FROM requirements WHERE req_id=?').run(first.reqId)
    const next = dataOf(intake.intake(input))
    expect(next).toMatchObject({ outcome: 'created', requirementVersion: 1 })
    expect(next.reqId).not.toBe(first.reqId)
    expect(runtime.repo.latestDocumentByPath('testproj', path)?.reqId).toBe(next.reqId)
    expect(runtime.repo.activeRequests()).toEqual([])
  } finally {
    runtime.close()
  }
})

it('schedules analysis by default on intake without requeueing an unchanged document', () => {
  const root = projectRoot()
  const path = 'docs/product/created.md'
  writeDoc(root, path, DOC)
  const runtime = runtimeFor(root)
  try {
    const intake = designDocumentIntakeOf(runtime)
    const input = { path, by: 'owner', source: 'dsh-session:s1:m1' }
    const { reqId } = dataOf(intake.intake(input))
    expect(runtime.repo.requestsFor(reqId)).toMatchObject([{ action: 'analyze', state: 'pending' }])
    expect(dataOf(intake.intake(input))).toMatchObject({
      reqId,
      outcome: 'duplicate',
      requirementVersion: 1,
    })
    expect(runtime.repo.requestsFor(reqId)).toHaveLength(1)
  } finally {
    runtime.close()
  }
})

it('schedules analysis by default when revising a previously unqueued document', () => {
  const root = projectRoot()
  const path = 'docs/product/queue.md'
  writeDoc(root, path, DOC)
  const runtime = runtimeFor(root)
  try {
    const intake = designDocumentIntakeOf(runtime)
    const input = { path, by: 'owner', source: 'dsh-session:s1:m1' }
    const created = dataOf(intake.intake({ ...input, analyze: false }))
    expect(created.outcome).toBe('created')
    const reqId = created.reqId
    expect(runtime.repo.requestsFor(reqId)).toEqual([])
    writeDoc(root, path, DOC_REVISED)
    const changed = intake.intake(input)
    expect(dataOf(changed)).toMatchObject({ reqId, outcome: 'revised', requirementVersion: 2 })
    expect(changed.message).toContain('已入队')
    expect(dataOf(intake.intake(input))).toMatchObject({
      reqId,
      outcome: 'duplicate',
      requirementVersion: 2,
    })
    expect(runtime.repo.getRequirement(reqId)?.versions).toHaveLength(2)
    expect(
      runtime.repo.requestsFor(reqId).filter((request) => request.state === 'pending'),
    ).toHaveLength(1)
  } finally {
    runtime.close()
  }
})

it('keeps a single analysis queued when version one is pending during a document revision', () => {
  const root = projectRoot()
  const path = 'docs/product/queue.md'
  writeDoc(root, path, DOC)
  const runtime = runtimeFor(root)
  try {
    const intake = designDocumentIntakeOf(runtime)
    const input = { path, by: 'owner', source: 'dsh-session:s1:m1' }
    const created = dataOf(intake.intake(input))
    expect(created.outcome).toBe('created')
    const reqId = created.reqId
    expect(runtime.repo.requestsFor(reqId)).toMatchObject([{ action: 'analyze', state: 'pending' }])
    writeDoc(root, path, DOC_REVISED)
    const changed = intake.intake(input)
    expect(dataOf(changed)).toMatchObject({ reqId, outcome: 'revised', requirementVersion: 2 })
    expect(changed.message).toContain('已入队')
    expect(dataOf(intake.intake(input))).toMatchObject({
      reqId,
      outcome: 'duplicate',
      requirementVersion: 2,
    })
    expect(runtime.repo.getRequirement(reqId)?.versions).toHaveLength(2)
    expect(
      runtime.repo.requestsFor(reqId).filter((request) => request.state === 'pending'),
    ).toHaveLength(1)
    expect(runtime.repo.requestsFor(reqId)).toMatchObject([
      { action: 'analyze', state: 'dismissed' },
      { action: 'analyze', state: 'pending' },
    ])
    expect(runtime.requirementQueue.inFlight()?.requirementId).toBe(reqId)
    expect(runtime.requirementQueue.pending()).toEqual([])
  } finally {
    runtime.close()
  }
})

it('keeps a revision behind the active document and ahead of later arrivals', () => {
  const root = projectRoot()
  const runtime = runtimeFor(root)
  try {
    const intake = designDocumentIntakeOf(runtime)
    const submit = (path: string, text: string) => {
      writeDoc(root, path, text)
      return dataOf(intake.intake({ path, by: 'owner', source: 'dsh-session:s1:doc' }))
    }
    const first = submit('docs/product/first.md', DOC)
    const waiting = submit('docs/product/waiting.md', DOC + ' second')
    const third = submit('docs/product/third.md', DOC + ' third')
    const pending = runtime.requirementQueue.pending()
    expect(pending.map((row) => row.requirementId)).toEqual([waiting.reqId, third.reqId])
    const updated = submit('docs/product/waiting.md', DOC_REVISED)
    expect(updated).toMatchObject({
      reqId: waiting.reqId,
      requirementVersion: 2,
      outcome: 'revised',
    })
    expect(runtime.requirementQueue.pending()).toEqual(pending)
    expect(runtime.requirementQueue.inFlight()?.requirementId).toBe(first.reqId)
    expect(runtime.repo.activeRequests().map((item) => item.reqId)).toEqual([first.reqId])
  } finally {
    runtime.close()
  }
})

it('reschedules the newest revision once after a claimed analysis settles', () => {
  const root = projectRoot()
  const runtime = runtimeFor(root)
  try {
    const intake = designDocumentIntakeOf(runtime)
    const path = 'docs/product/in-flight.md'
    const input = { path, by: 'owner', source: 'dsh-session:s1:doc' }
    writeDoc(root, path, DOC)
    const { reqId } = dataOf(intake.intake(input))
    const old = runtime.repo.claimNextRequest('first-worker', runtime.now())
    if (!old) throw new Error('没有已领取请求')
    writeDoc(root, path, DOC_REVISED)
    expect(dataOf(intake.intake(input))).toMatchObject({
      reqId,
      requirementVersion: 2,
      outcome: 'revised',
    })
    expect(runtime.repo.activeRequests()).toMatchObject([
      { requestId: old.requestId, state: 'claimed' },
    ])
    expect(runtime.intakeQueuedRequirement()).toBeNull()
    runtime.repo.resolveRequest(old.requestId, 'dismissed', 'superseded by revision', runtime.now())
    expect(runtime.intakeQueuedRequirement()).toBe(reqId)
    expect(runtime.intakeQueuedRequirement()).toBeNull()
    const active = runtime.repo.activeRequests()
    expect(active).toMatchObject([{ reqId, action: 'analyze', state: 'pending' }])
    expect(active[0]?.requestId).not.toBe(old.requestId)
  } finally {
    runtime.close()
  }
})

it('reuses the same revision when two connections read the old binding before either writes', async () => {
  const root = projectRoot()
  const path = 'docs/product/queue.md'
  writeDoc(root, path, DOC)
  const writer = runtimeFor(root)
  const other = runtimeFor(root)
  const input = { path, by: 'owner', source: 'dsh-session:s1:m1' }
  writer.coordinatorOwner = false
  other.coordinatorOwner = false
  let reqId = ''
  try {
    const leading = designDocumentIntakeOf(writer, () => writer.now())
    reqId = dataOf(leading.intake(input)).reqId
    const followerPath = 'docs/product/follower.md'
    writeDoc(root, followerPath, DOC)
    const follower = dataOf(leading.intake({ ...input, path: followerPath }))
    const firstPosition = writer.requirementQueue.pending()
    expect(firstPosition.map((entry) => entry.requirementId)).toEqual([reqId, follower.reqId])

    writeDoc(root, path, DOC_REVISED)
    let accepted: IntakeData | undefined
    const overlapping = designDocumentIntakeOf(other, () => {
      accepted = dataOf(leading.intake(input))
      return other.now()
    })
    const repeated = dataOf(overlapping.intake(input))
    expect(accepted).toMatchObject({ reqId, outcome: 'revised', requirementVersion: 2 })
    expect(repeated).toMatchObject({ reqId, outcome: 'duplicate', requirementVersion: 2 })
    expect(other.requirementQueue.pending()).toEqual(firstPosition)
  } finally {
    writer.close()
    other.close()
  }

  const beforeAnalyze = vi.fn((_prompt: string) => Promise.resolve())
  const reopened = runtimeFor(root, { beforeAnalyze })
  try {
    expect(reopened.intakeQueuedRequirement()).toBe(reqId)
    const request = requireValue(reopened.repo.claimNextRequest('test-coordinator', reopened.now()))
    expect(request.reqId).toBe(reqId)
    const result = await reopened.executeRequest(request, new AbortController().signal)
    expect(result.state, result.detail).toBe('done')
    expect(reopened.repo.latestAnalysis(reqId)?.requirementVersion).toBe(2)
    expect(beforeAnalyze).toHaveBeenCalledTimes(1)
    expect(beforeAnalyze).toHaveBeenCalledWith(expect.stringContaining(DOC_REVISED))
    expect(reopened.repo.versions(reqId).map(({ text }) => text)).toEqual([DOC, DOC_REVISED])
  } finally {
    reopened.close()
  }
})

it('appends both distinct revisions when another connection writes before the transaction opens', () => {
  const root = projectRoot()
  const path = 'docs/product/overlap.md'
  const delayedBody = '# 可安装交付\n\n试装必须记录候选版本。'
  writeDoc(root, path, DOC)
  const leading = runtimeFor(root)
  const delayed = runtimeFor(root)
  leading.coordinatorOwner = false
  delayed.coordinatorOwner = false
  try {
    const input = { path, by: 'owner', source: 'dsh-session:s1:m1' }
    const intake = designDocumentIntakeOf(leading, () => leading.now())
    const { reqId } = dataOf(intake.intake(input))
    writeDoc(root, path, delayedBody)

    const transaction = delayed.repo.db.transaction.bind(delayed.repo.db)
    const beforeAppend = vi
      .spyOn(delayed.repo.db, 'transaction')
      .mockImplementationOnce(<T>(operation: () => T): T => {
        writeDoc(root, path, DOC_REVISED)
        expect(dataOf(intake.intake(input))).toMatchObject({
          reqId,
          outcome: 'revised',
          requirementVersion: 2,
        })
        return transaction(operation)
      })
    try {
      const result = designDocumentIntakeOf(delayed, () => delayed.now()).intake(input)
      expect(dataOf(result)).toMatchObject({ reqId, outcome: 'revised', requirementVersion: 3 })
    } finally {
      beforeAppend.mockRestore()
    }
    expect(leading.repo.versions(reqId).map(({ text }) => text)).toEqual([
      DOC,
      DOC_REVISED,
      delayedBody,
    ])
    expect(leading.requirementQueue.pending().map(({ requirementId }) => requirementId)).toEqual([
      reqId,
    ])
  } finally {
    delayed.close()
    leading.close()
  }
})

it('keeps an already running attempt as stale audit and schedules only the revised version', async () => {
  const root = projectRoot()
  const path = 'docs/product/running.md'
  writeDoc(root, path, DOC)
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const beforeAnalyze = vi.fn(async () => {
    started.resolve()
    await finish.promise
  })
  const runtime = runtimeFor(root, { beforeAnalyze })
  try {
    const intake = designDocumentIntakeOf(runtime)
    const input = { path, by: 'owner', source: 'dsh-session:s1:m1' }
    const { reqId } = dataOf(intake.intake(input))
    const request = requireValue(runtime.repo.claimNextRequest('test-coordinator', runtime.now()))
    const running = runtime.executeRequest(request, new AbortController().signal)
    await started.promise

    writeDoc(root, path, DOC_REVISED)
    try {
      expect(dataOf(intake.intake(input))).toMatchObject({ reqId, requirementVersion: 2 })
      expect(runtime.intakeQueuedRequirement()).toBeNull()
      expect(beforeAnalyze).toHaveBeenCalledTimes(1)
    } finally {
      finish.resolve()
      await running
    }
    const outcome = await running
    expect(outcome.state).toBe('failed')
    expect(outcome.detail).toContain('修订')
    runtime.repo.resolveRequest(request.requestId, outcome.state, outcome.detail, runtime.now())
    expect(runtime.repo.analysisAttempts(reqId, 1)).toMatchObject([{ outcome: 'stale' }])
    expect(runtime.repo.latestAnalysis(reqId)).toBeNull()

    expect(runtime.intakeQueuedRequirement()).toBe(reqId)
    const current = requireValue(runtime.repo.claimNextRequest('test-coordinator', runtime.now()))
    const analyzed = await runtime.executeRequest(current, new AbortController().signal)
    expect(analyzed.state, analyzed.detail).toBe('done')
    expect(runtime.repo.latestAnalysis(reqId)?.requirementVersion).toBe(2)
    expect(beforeAnalyze).toHaveBeenCalledTimes(2)
  } finally {
    runtime.close()
  }
})

it('rejects superseded versioned and legacy claims even when they reach execution after a revision', async () => {
  const root = projectRoot()
  const path = 'docs/product/superseded.md'
  writeDoc(root, path, DOC)
  const beforeAnalyze = vi.fn(() => Promise.resolve())
  const runtime = runtimeFor(root, { beforeAnalyze })
  try {
    const intake = designDocumentIntakeOf(runtime)
    const input = { path, by: 'owner', source: 'dsh-session:s1:m1' }
    const { reqId } = dataOf(intake.intake(input))
    const claim = requireValue(runtime.repo.claimNextRequest('old-coordinator', runtime.now()))
    expect(claim.source).toBe('system:intake:v1')
    writeDoc(root, path, DOC_REVISED)
    expect(dataOf(intake.intake(input))).toMatchObject({ reqId, requirementVersion: 2 })
    for (const request of [claim, { ...claim, source: 'system:intake' }]) {
      await expect(
        runtime.executeRequest(request, new AbortController().signal),
      ).resolves.toMatchObject({
        state: 'failed',
        detail: '需求已修订，原分析请求已过期',
      })
    }
    expect(beforeAnalyze).not.toHaveBeenCalled()
    expect(runtime.requirementQueue.pending()).toMatchObject([{ requirementId: reqId }])
  } finally {
    runtime.close()
  }
})

it('checks the stop record again when a claimed analysis actually starts', async () => {
  const root = projectRoot()
  const path = 'docs/product/late-stop.md'
  writeDoc(root, path, DOC)
  const beforeAnalyze = vi.fn(() => Promise.resolve())
  const runtime = runtimeFor(root, { beforeAnalyze })
  try {
    const { reqId } = dataOf(
      designDocumentIntakeOf(runtime).intake({ path, by: 'owner', source: 'dsh-session:s1:m1' }),
    )
    const claim = requireValue(runtime.repo.claimNextRequest('old-coordinator', runtime.now()))
    expect(runtime.stop({ reqId, by: 'owner', reason: '只读复核' }).ok).toBe(true)
    await expect(
      runtime.executeRequest(claim, new AbortController().signal),
    ).resolves.toMatchObject({ state: 'failed', detail: `需求 ${reqId} 已停止` })
    expect(beforeAnalyze).not.toHaveBeenCalled()
    expect(runtime.repo.activeStop(reqId)).not.toBeNull()
  } finally {
    runtime.close()
  }
})

it('records an interrupted superseded request and claims the revised version after restart', async () => {
  const root = projectRoot()
  const path = 'docs/product/interrupted.md'
  writeDoc(root, path, DOC)
  const runtime = runtimeFor(root)
  const input = { path, by: 'owner', source: 'dsh-session:s1:m1' }
  let reqId = ''
  let requestId = ''
  try {
    const intake = designDocumentIntakeOf(runtime)
    reqId = dataOf(intake.intake(input)).reqId
    requestId = requireValue(
      runtime.repo.claimNextRequest('old-coordinator', runtime.now()),
    ).requestId
    writeDoc(root, path, DOC_REVISED)
    expect(dataOf(intake.intake(input))).toMatchObject({ reqId, requirementVersion: 2 })
  } finally {
    runtime.close()
  }

  const reopened = runtimeFor(root)
  try {
    expect(reopened.recoverInterrupted().interruptedRequests).toEqual([requestId])
    expect(reopened.repo.request(requestId)?.state).toBe('failed')
    expect(reopened.repo.getRequirement(reqId)?.status).toBe('analysis_pending')
    expect(reopened.repo.activeRequests()).toEqual([])
    expect(reopened.intakeQueuedRequirement()).toBe(reqId)
    const request = requireValue(reopened.repo.claimNextRequest('new-coordinator', reopened.now()))
    const outcome = await reopened.executeRequest(request, new AbortController().signal)
    expect(outcome.state, outcome.detail).toBe('done')
    expect(reopened.repo.latestAnalysis(reqId)?.requirementVersion).toBe(2)
    expect(reopened.repo.analysisAttempts(reqId, 1)).toEqual([])
    expect(reopened.repo.analysisAttempts(reqId, 2)).toHaveLength(1)
  } finally {
    reopened.close()
  }
})

it('keeps a stopped requirement stopped after revising its document', async () => {
  const root = projectRoot()
  const path = 'docs/product/stopped.md'
  writeDoc(root, path, DOC)
  const beforeAnalyze = vi.fn(() => Promise.resolve())
  const runtime = runtimeFor(root, { beforeAnalyze })
  try {
    const intake = designDocumentIntakeOf(runtime)
    const input = { path, by: 'owner', source: 'dsh-session:s1:m1' }
    const { reqId } = dataOf(intake.intake(input))
    expect(runtime.stop({ reqId, by: 'owner', reason: '等待复核' }).ok).toBe(true)

    writeDoc(root, path, DOC_REVISED)
    expect(dataOf(intake.intake(input))).toMatchObject({ reqId, requirementVersion: 2 })
    const stopped = runtime.repo.getRequirement(reqId)
    expect(stopped?.status).toBe('blocked')
    expect(stopped?.blockedReason).toContain('等待复核')
    expect(runtime.repo.activeStop(reqId)).not.toBeNull()
    expect(runtime.intakeQueuedRequirement()).toBeNull()
    expect(runtime.repo.activeRequests()).toEqual([])
    expect(await runtime.analyzeRequirement(reqId)).toMatchObject({ ok: false, code: 'stopped' })
    expect(beforeAnalyze).not.toHaveBeenCalled()
  } finally {
    runtime.close()
  }
})

it('keeps the same document path and queue identity separate per project', () => {
  const root = projectRoot()
  const path = 'docs/product/shared-path.md'
  writeDoc(root, path, DOC)
  const first = runtimeFor(root)
  const second = runtimeFor(root, { project: 'another-project' })
  try {
    const firstIntake = designDocumentIntakeOf(first)
    const secondIntake = designDocumentIntakeOf(second)
    const input = { path, by: 'owner', source: 'dsh-session:s1:m1' }
    const firstId = dataOf(firstIntake.intake(input)).reqId
    const secondId = dataOf(secondIntake.intake(input)).reqId
    expect(firstId).not.toBe(secondId)

    writeDoc(root, path, DOC_REVISED)
    expect(dataOf(firstIntake.intake(input))).toMatchObject({
      reqId: firstId,
      requirementVersion: 2,
    })
    expect(second.repo.versions(secondId).map(({ text }) => text)).toEqual([DOC])
    expect(second.repo.activeRequests()).toMatchObject([{ reqId: secondId, state: 'pending' }])
    expect(second.repo.getRequirement(firstId)).toBeNull()
  } finally {
    first.close()
    second.close()
  }
})
