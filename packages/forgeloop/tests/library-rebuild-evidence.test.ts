import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { projectDir, resolveConfig, type RawConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { LibraryRebuildStore } from '../src/records/library-rebuild-store.js'
import { LibraryRebuildService } from '../src/runtime/library-rebuild.js'
import { collectRebuildMaterials } from '../src/runtime/library-extract.js'
import { loadLibrary } from '../src/runtime/library-docs.js'
import type { AgentRunResult } from '../src/runtime/agent-runner.js'
import {
  evidenceIdOf,
  parseRebuildCandidates,
  prepareRebuildCorrection,
  validateCandidateEvidence,
  type RebuildCandidate,
  type RebuildEvidence,
} from '../src/domain/library-rebuild.js'
import type { RebuildMaterial } from '../src/runtime/library-extract.js'
import { asyncResult } from './support/runtime.js'

const NOW = '2026-11-16T10:00:00.000Z'

function material(overrides: Partial<RebuildMaterial> = {}): RebuildMaterial {
  return {
    kind: 'doc',
    ref: 'docs/order.md',
    locator: '取消规则',
    time: '',
    digest: 'sha256:abc123',
    evidenceId: '',
    text: '已发货订单在签收前可以取消，取消后进入退款。',
    ...overrides,
  }
}

function evidence(overrides: Partial<RebuildEvidence> = {}): RebuildEvidence {
  const base = material()
  return {
    evidenceId: evidenceIdOf(base),
    kind: 'doc',
    ref: 'docs/order.md',
    locator: '取消规则',
    time: '',
    digest: base.digest,
    excerpt: '已发货订单在签收前可以取消',
    ...overrides,
  }
}

function candidate(overrides: Partial<RebuildCandidate> = {}): RebuildCandidate {
  return {
    id: 'rules.cancel-shipped-order',
    title: '已发货订单的取消',
    topics: ['order.cancel'],
    summary: '已发货订单在签收前可以取消。',
    scope: '订单履约',
    goal: '允许用户取消已发货订单。',
    actors: ['下单用户'],
    trigger: '订单已发货且未签收。',
    behavior: '系统接受取消并生成退款。',
    rules: ['签收后不允许取消'],
    exceptions: ['已签收：拒绝取消'],
    acceptance: ['用户看到“已取消，退款处理中”'],
    evidence: [evidence()],
    confidence: 'high',
    gaps: [],
    ...overrides,
  }
}

describe('rebuild evidence identity', () => {
  it('assigns a stable id from source identity and digest', () => {
    const first = evidenceIdOf(material())
    const second = evidenceIdOf(material())
    expect(first).toBe(second)
    expect(first).toMatch(/^EV-[0-9a-f]{12}$/)
    expect(evidenceIdOf(material({ locator: '其他章节' }))).not.toBe(first)
    expect(evidenceIdOf(material({ digest: 'sha256:other' }))).not.toBe(first)
  })

  it('accepts evidence that matches a provided material', () => {
    expect(validateCandidateEvidence(candidate(), [material()])).toEqual({ ok: true, reasons: [] })
  })

  it('rejects candidates that do not reference a provided material', () => {
    const result = validateCandidateEvidence(candidate(), [material({ ref: 'docs/other.md' })])
    expect(result.ok).toBe(false)
    expect(result.reasons.join('；')).toContain('证据')
  })

  it('rejects mismatched locator, digest and excerpt', () => {
    expect(
      validateCandidateEvidence(candidate({ evidence: [evidence({ locator: '别的章节' })] }), [
        material(),
      ]).reasons.join('；'),
    ).toContain('位置')
    expect(
      validateCandidateEvidence(candidate({ evidence: [evidence({ digest: 'sha256:other' })] }), [
        material(),
      ]).reasons.join('；'),
    ).toContain('摘要')
    expect(
      validateCandidateEvidence(
        candidate({ evidence: [evidence({ excerpt: '这句话不在材料里' })] }),
        [material()],
      ).reasons.join('；'),
    ).toContain('摘录')
  })

  it('requires evidence id and excerpt when parsing model output', () => {
    const payload = JSON.stringify({
      candidates: [
        {
          ...candidate(),
          evidence: [{ kind: 'doc', ref: 'docs/order.md', locator: '取消规则' }],
        },
      ],
    })
    expect(() => parseRebuildCandidates(payload)).toThrow(/evidence_id|摘录/)
  })

  it('ignores malformed candidate and evidence shapes while preparing corrections', () => {
    const text = JSON.stringify({
      candidates: [
        null,
        {
          id: 'rules.one',
          title: 'One',
          summary: 'Summary',
          topics: ['order.cancel'],
          evidence: 'bad',
        },
        {
          id: 'rules.two',
          title: 'Two',
          summary: 'Summary',
          topics: ['order.cancel'],
          evidence: [
            { kind: 'doc', excerpt: 7 },
            { kind: 'doc', excerpt: 'not in material' },
          ],
        },
        { id: 'rules.three', title: 'Three', summary: 'Summary', evidence: 'bad' },
      ],
    })
    const correction = prepareRebuildCorrection(
      text,
      [
        { index: 0, reason: 'not an object' },
        { index: 1, reason: 'invalid evidence' },
        { index: 2, reason: 'invalid evidence' },
        { index: 3, reason: 'invalid evidence' },
      ],
      [material()],
    )
    expect(correction.requests.map((request) => request.id)).toEqual(['rules.two', 'rules.three'])
    expect(() => prepareRebuildCorrection('{"candidates":{}}', [], [])).toThrow(
      '重建输出缺少 candidates 数组',
    )
  })

  it('keeps original evidence when correction excerpts are too short or too long', () => {
    const base = candidate({
      evidence: [evidence({ excerpt: 'first mismatch' }), evidence({ excerpt: 'second mismatch' })],
    })
    const noEvidence = {
      id: 'rules.no-evidence',
      title: 'No evidence',
      summary: 'Summary',
      evidence: 'bad',
    }
    const correction = prepareRebuildCorrection(
      JSON.stringify({ candidates: [base, noEvidence] }),
      [
        { index: 0, reason: 'mismatch' },
        { index: 1, reason: 'invalid evidence' },
      ],
      [material()],
    )
    const applied = correction.apply(
      JSON.stringify({
        corrections: [
          {
            index: 0,
            id: base.id,
            excerpts: [
              { index: 0, excerpt: 'short' },
              { index: 1, excerpt: 'x'.repeat(401) },
            ],
          },
          { index: 1, id: noEvidence.id, topics: ['order.cancel'] },
        ],
      }),
    )
    expect(applied.candidates[0]?.evidence.map((item) => item.excerpt)).toEqual([
      'first mismatch',
      'second mismatch',
    ])
    expect(applied.rejected.map((item) => item.index)).toContain(1)
  })
})

function completed(text: string): AgentRunResult {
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

describe('rebuild evidence gate', () => {
  it('keeps invalid candidates in the report and publishes nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-rebuild-evidence-'))
    mkdirSync(join(dir, 'docs'), { recursive: true })
    writeFileSync(
      join(dir, 'docs/order.md'),
      '# 取消规则\n\n已发货订单在签收前可以取消。\n',
      'utf8',
    )
    const raw: RawConfig = {
      project: 'p',
      projectPath: dir,
      recordsRoot: join(dir, 'records'),
      owner: 'owner',
      pollSeconds: 2,
      autoAdvance: false,
    }
    const config = resolveConfig(raw, dir)
    const db = Database.open(join(projectDir(config), 'records.sqlite'))
    const store = new LibraryRebuildStore(db)
    const materials = await collectRebuildMaterials(dir)
    const service = new LibraryRebuildService({
      config,
      store,
      runner: {
        run: () =>
          asyncResult(() =>
            completed(
              JSON.stringify({
                candidates: [
                  {
                    ...candidate(),
                    evidence: [
                      {
                        evidence_id: 'EV-000000000000',
                        kind: 'doc',
                        ref: 'docs/order.md',
                        locator: '取消规则',
                        time: '',
                        digest: '',
                        excerpt: '已发货订单在签收前可以取消',
                      },
                    ],
                  },
                ],
              }),
            ),
          ),
      },
      load: loadLibrary,
      collect: () => materials,
      sync: () => undefined,
      now: () => NOW,
    })
    const { runId } = await service.start({ by: 'owner', source: 'test' })
    await service.whenIdle()
    const run = service.status(runId)
    expect(run).toMatchObject({ status: 'failed', published: 0 })
    expect(run?.error).toContain('不在本轮材料中')
    expect(existsSync(join(dir, 'docs/product/library'))).toBe(false)
    if (!run) throw new Error('重建运行记录缺失')
    const detail = invalidCandidatesOf(
      JSON.parse(readFileSync(join(run.reportPath, 'run.json'), 'utf8')),
    )
    expect(detail[0]?.candidate.id).toBe('rules.cancel-shipped-order')
    expect(detail[0]?.reasons.join('；')).toContain('证据')
  })
})

interface InvalidCandidate {
  candidate: { id: string }
  reasons: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isInvalidCandidate(value: unknown): value is InvalidCandidate {
  if (!isRecord(value)) return false
  const candidate = value['candidate']
  const reasons = value['reasons']
  return (
    isRecord(candidate) &&
    typeof candidate['id'] === 'string' &&
    Array.isArray(reasons) &&
    reasons.every((reason) => typeof reason === 'string')
  )
}

function invalidCandidatesOf(value: unknown): InvalidCandidate[] {
  if (!isRecord(value) || !Array.isArray(value['invalidCandidates'])) {
    throw new Error('重建报告缺少 invalidCandidates')
  }
  const candidates = value['invalidCandidates'].filter(isInvalidCandidate)
  if (candidates.length === 0) throw new Error('重建报告没有无效候选')
  return candidates
}
