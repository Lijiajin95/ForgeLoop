import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ForgeLoopRuntime, type AgentLike } from '../src/runtime/service.js'
import { publishLibraryEntry } from '../src/runtime/library-storage.js'
import { resolveConfig } from '../src/config.js'
import type { AgentRunRequest, AgentRunResult } from '../src/runtime/agent-runner.js'
import { asyncResult, requireValue, stringFieldOf } from './support/runtime.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

const REQUIREMENT_TEXT = '批量退款前必须由店长二次确认'

interface AnalyzeResult {
  readonly ok: boolean
  readonly message: string
  readonly source: string | undefined
}

function tempProject(): string {
  const root = mkdtempSync(join(tmpdir(), 'forgeloop-confirmed-reference-'))
  roots.push(root)
  return root
}

function makeRuntime(root: string, text: string): ForgeLoopRuntime {
  const runner: AgentLike = {
    run(request: AgentRunRequest): Promise<AgentRunResult> {
      return asyncResult(() => {
        return {
          status: 'completed',
          text,
          sessionId: 'session-confirmed-reference',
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

function libraryEntryBody(
  id: string,
  status: 'confirmed' | 'draft' | 'superseded',
  source: string,
  text: string,
): string {
  return (
    '<!-- library\n' +
    JSON.stringify({
      id,
      title: '退款确认规则',
      status,
      domain: 'rule',
      topics: ['refund.confirm'],
      summary: '批量退款前需要店长二次确认',
      source,
      updatedAt: '2026-11-20',
    }) +
    '\n-->\n\n' +
    text +
    '\n'
  )
}

function publishVersion(
  runtime: ForgeLoopRuntime,
  id: string,
  body: string,
  { changeReason, now }: { changeReason: string; now: string },
): string {
  const result = publishLibraryEntry({
    recordsRoot: runtime.config.recordsRoot,
    repo: runtime.repo,
    body,
    changeReason,
    changedBy: 'owner',
    now,
  })
  if (!result.ok) throw new Error(result.reason)
  const version = requireValue(runtime.repo.libraryStore.version(id, result.version), '版本记录')
  return version.bodySha256
}

function citation(id: string, version: number, digest: string): string {
  return `library:${id}@${version}#${digest}`
}

function analysisText(
  source: string,
  entryId: string,
  version: number | string,
  {
    kind = 'library_entry',
    excerpt = '批量退款前必须由店长二次确认。',
  }: { kind?: 'library_entry' | 'project_doc'; excerpt?: string } = {},
): string {
  return JSON.stringify({
    input_kind: 'requirement',
    goal: '批量退款前由店长二次确认',
    scenarios: ['店长对多笔退款执行批量操作'],
    business_points: [
      {
        id: 'BP-1',
        basis: 'project_convention',
        source,
        actor: '店长',
        trigger: '提交批量退款时',
        behavior: '系统弹出二次确认并记录确认人',
        rules: ['未确认不得提交'],
        exceptions: { status: 'not_applicable', items: [], reason: '无额外异常路径' },
      },
    ],
    acceptance_criteria: [
      {
        id: 'AC-1',
        point_ids: ['BP-1'],
        given: '店长已选择多笔退款',
        when: '提交批量退款',
        then: '只有再次确认后才执行退款',
      },
    ],
    assumptions: [],
    conflicts: [],
    references: [
      {
        id: 'REF-1',
        kind,
        locator: source,
        version: String(version),
        excerpt,
        point_ids: ['BP-1'],
        acceptance_ids: [],
      },
    ],
    clarifications: [],
    library_review: {
      reviewed: [{ id: entryId, mode: 'read' }],
      used: [entryId],
      gaps: [],
    },
  })
}

async function analyze(root: string, text: string): Promise<AnalyzeResult> {
  const runtime = makeRuntime(root, text)
  try {
    const submitted = runtime.submit({
      text: REQUIREMENT_TEXT,
      by: 'owner',
      source: 'test:source',
      analyze: false,
    })
    expect(submitted.ok, submitted.message).toBe(true)
    const reqId = stringFieldOf(submitted.data, 'reqId')
    const outcome = await runtime.analyzeRequirement(reqId)
    const source = runtime.repo.latestAnalysis(reqId)?.businessPoints?.[0]?.source
    return { ok: outcome.ok, message: outcome.message, source }
  } finally {
    runtime.close()
  }
}

describe('confirmed versioned reference boundary', () => {
  it('keeps the confirmed version citable while a newer draft is pending and rejects that draft', async () => {
    const root = tempProject()
    const seed = makeRuntime(root, '')
    let confirmedDigest = ''
    let draftDigest = ''
    try {
      confirmedDigest = publishVersion(
        seed,
        'rules.refund',
        libraryEntryBody(
          'rules.refund',
          'confirmed',
          'owner-confirm:req-refund-1',
          '批量退款前必须由店长二次确认。',
        ),
        { changeReason: '确认退款规则', now: '2026-11-20T10:00:00Z' },
      )
      draftDigest = publishVersion(
        seed,
        'rules.refund',
        libraryEntryBody(
          'rules.refund',
          'draft',
          'owner-confirm:req-refund-1',
          '批量退款无需再次确认。',
        ),
        { changeReason: '提交退款规则草稿', now: '2026-11-21T10:00:00Z' },
      )
    } finally {
      seed.close()
    }
    const confirmedSource = citation('rules.refund', 1, confirmedDigest)
    const confirmed = await analyze(root, analysisText(confirmedSource, 'rules.refund', 1))
    expect(confirmed.ok, confirmed.message).toBe(true)
    expect(confirmed.source).toBe(confirmedSource)

    const draftSource = citation('rules.refund', 2, draftDigest)
    const draft = await analyze(root, analysisText(draftSource, 'rules.refund', 2))
    expect(draft.ok).toBe(false)
    expect(draft.message).toContain('不是本项目当前有效的已确认版本或正文摘要不匹配')
    expect(draft.source).toBeUndefined()
  })

  it('rejects a previously confirmed version after the entry is retired as superseded', async () => {
    const root = tempProject()
    const seed = makeRuntime(root, '')
    let digest = ''
    try {
      digest = publishVersion(
        seed,
        'rules.retired',
        libraryEntryBody(
          'rules.retired',
          'confirmed',
          'owner-confirm:req-retired',
          '旧退款规则已确认。',
        ),
        { changeReason: '确认旧规则', now: '2026-11-20T10:00:00Z' },
      )
      publishVersion(
        seed,
        'rules.retired',
        libraryEntryBody(
          'rules.retired',
          'superseded',
          'owner-confirm:req-retired',
          '退款规则已废止。',
        ),
        { changeReason: '废止旧规则', now: '2026-11-21T10:00:00Z' },
      )
    } finally {
      seed.close()
    }
    const retired = await analyze(
      root,
      analysisText(citation('rules.retired', 1, digest), 'rules.retired', 1),
    )
    expect(retired.ok).toBe(false)
    expect(retired.message).toContain('不是本项目当前有效的已确认版本或正文摘要不匹配')
    expect(retired.source).toBeUndefined()
  })

  it('rejects a code-derived entry that only claims confirmed status without owner confirmation', async () => {
    const root = tempProject()
    const seed = makeRuntime(root, '')
    let digest = ''
    try {
      digest = publishVersion(
        seed,
        'rules.code-claim',
        libraryEntryBody(
          'rules.code-claim',
          'confirmed',
          'code:fixture',
          '由代码推断出的退款规则。',
        ),
        { changeReason: '提交未经确认的代码规则', now: '2026-11-20T10:00:00Z' },
      )
    } finally {
      seed.close()
    }
    const rejected = await analyze(
      root,
      analysisText(citation('rules.code-claim', 1, digest), 'rules.code-claim', 1),
    )
    expect(rejected.ok).toBe(false)
    expect(rejected.message).toContain('不是本项目当前有效的已确认版本或正文摘要不匹配')
    expect(rejected.source).toBeUndefined()
  })

  it('accepts a code-derived entry after explicit confirmation metadata binds the cited version', async () => {
    const root = tempProject()
    const seed = makeRuntime(root, '')
    let digest = ''
    try {
      digest = publishVersion(
        seed,
        'rules.code-approved',
        libraryEntryBody(
          'rules.code-approved',
          'confirmed',
          'code:fixture',
          '经所有者确认的退款规则。',
        ),
        { changeReason: '提交代码确认规则', now: '2026-11-20T10:00:00Z' },
      )
      seed.repo.db.handle
        .prepare(
          'UPDATE library_entries SET confirmed_version = 1, confirmed_by = ?, confirmed_at = ? WHERE id = ?',
        )
        .run('owner', '2026-11-20T11:00:00.000Z', 'rules.code-approved')
    } finally {
      seed.close()
    }
    const source = citation('rules.code-approved', 1, digest)
    const accepted = await analyze(
      root,
      analysisText(source, 'rules.code-approved', 1, { excerpt: '经所有者确认的退款规则。' }),
    )
    expect(accepted.ok, accepted.message).toBe(true)
    expect(accepted.source).toBe(source)
  })

  it('rejects an older version even when its body digest matches the current confirmed version', async () => {
    const root = tempProject()
    const seed = makeRuntime(root, '')
    let firstDigest = ''
    let secondDigest = ''
    try {
      const sharedBody = libraryEntryBody(
        'rules.same-body',
        'confirmed',
        'owner-confirm:req-same-body',
        '同一份退款确认正文。',
      )
      firstDigest = publishVersion(seed, 'rules.same-body', sharedBody, {
        changeReason: '首次确认同一正文',
        now: '2026-11-20T10:00:00Z',
      })
      secondDigest = publishVersion(seed, 'rules.same-body', sharedBody, {
        changeReason: '再次确认同一正文',
        now: '2026-11-21T10:00:00Z',
      })
    } finally {
      seed.close()
    }
    expect(secondDigest).toBe(firstDigest)

    const stale = await analyze(
      root,
      analysisText(citation('rules.same-body', 1, firstDigest), 'rules.same-body', 1),
    )
    expect(stale.ok).toBe(false)
    expect(stale.message).toContain('不是本项目当前有效的已确认版本或正文摘要不匹配')
    expect(stale.source).toBeUndefined()

    const currentSource = citation('rules.same-body', 2, secondDigest)
    const current = await analyze(
      root,
      analysisText(currentSource, 'rules.same-body', 2, { excerpt: '同一份退款确认正文。' }),
    )
    expect(current.ok, current.message).toBe(true)
    expect(current.source).toBe(currentSource)
  })

  it('rejects a versioned reference whose version is not a safe integer', async () => {
    const root = tempProject()
    const source = `library:rules.refund@99999999999999999999#${'a'.repeat(64)}`
    const rejected = await analyze(
      root,
      analysisText(source, 'rules.refund', '99999999999999999999'),
    )
    expect(rejected.ok).toBe(false)
    expect(rejected.message).toContain('library:<id>@<正整数>#<64位小写sha256>')
    expect(rejected.source).toBeUndefined()
  })

  it('rejects a project convention reference whose document path contains a NUL byte', async () => {
    const root = tempProject()
    const source = 'docs/退款约定\u0000.md#确认'
    const rejected = await analyze(
      root,
      analysisText(source, 'docs.refund', 1, { kind: 'project_doc' }),
    )
    expect(rejected.ok).toBe(false)
    expect(rejected.message).toContain('路径不能越出项目目录')
    expect(rejected.source).toBeUndefined()
  })

  it('rejects a confirmed version whose stored body is unavailable beside a readable entry', async () => {
    const root = tempProject()
    const seed = makeRuntime(root, '')
    let damagedDigest = ''
    try {
      publishVersion(
        seed,
        'rules.intact',
        libraryEntryBody(
          'rules.intact',
          'confirmed',
          'owner-confirm:req-intact',
          '仍可读取的退款规则。',
        ),
        { changeReason: '确认可用规则', now: '2026-11-20T10:00:00Z' },
      )
      damagedDigest = publishVersion(
        seed,
        'rules.damaged',
        libraryEntryBody(
          'rules.damaged',
          'confirmed',
          'owner-confirm:req-damaged',
          '正文文件丢失的退款规则。',
        ),
        { changeReason: '确认待丢失规则', now: '2026-11-20T11:00:00Z' },
      )
      const version = requireValue(seed.repo.libraryStore.version('rules.damaged', 1), '版本记录')
      rmSync(join(seed.config.recordsRoot, version.path), { force: true })
    } finally {
      seed.close()
    }
    const source = citation('rules.damaged', 1, damagedDigest)
    const rejected = await analyze(root, analysisText(source, 'rules.damaged', 1))
    expect(rejected.ok).toBe(false)
    expect(rejected.message).toContain('不是本项目当前有效的已确认版本或正文摘要不匹配')
    expect(rejected.source).toBeUndefined()
  })
})
