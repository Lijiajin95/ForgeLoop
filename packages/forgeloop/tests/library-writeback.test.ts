import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  gapsFromReviewText,
  writeAnswerDecision,
  writeAnswerDecisions,
  writeBackClarificationAnswers,
} from '../src/runtime/library-writeback.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { loadLibraryFromStore, publishLibraryEntry } from '../src/runtime/library-storage.js'
import type { LibraryGap } from '../src/domain/library.js'
import { requireValue } from './support/runtime.js'

let root = ''
let db: Database
let repo: Repository
let recordsRoot: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-library-writeback-'))
  recordsRoot = join(root, 'records')
  db = Database.open(join(recordsRoot, 'records.sqlite'))
  repo = new Repository(db)
})

afterEach(() => {
  db.close()
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

const answer = {
  questionId: 'Q1-1',
  question: '可靠性是替换现有展示还是并存？',
  answer: '替换现有定性展示，保留历史记录但不回填。\n第二行也保留。',
}

const gap: LibraryGap = {
  question: answer.question,
  topic: 'reliability.replace',
  searched: ['metrics.reliability'],
  blocking: 'scope',
  reason: '库内只有度量口径',
}

describe('decision and clarification identity', () => {
  function originalQuestion(path = 'analysis-v1') {
    const now = '2026-11-14T00:00:00.000Z'
    const reqId = 'req-origin'
    repo.submit({
      reqId,
      project: 'p',
      text: '展示可靠性',
      submittedBy: 'test',
      source: 'test',
      now,
    })
    repo.recordAnalysis(
      {
        reqId,
        analysisVersion: 1,
        requirementVersion: 1,
        createdAt: now,
        transcriptPath: path,
        goal: '展示可靠性',
        scenarios: [],
        acceptanceCriteria: [],
        clarifications: [answer.question],
      },
      { questions: [answer.question], updates: [] },
    )
    const log = (
      attempt: number,
      topic: string,
      outcome: 'done' | 'failed' | 'stale' = 'done',
      path = 'analysis-v1',
    ) =>
      repo.recordAnalysisAttempt({
        reqId,
        requirementVersion: 1,
        attempt,
        outcome,
        kind: 'initial',
        detail: '',
        model: 'test',
        promptVersion: 'test',
        transcriptPath: path,
        toolCalls: [],
        createdAt: now,
        libraryReview: JSON.stringify({ reviewed: [], used: [], gaps: [{ ...gap, topic }] }),
      })
    return {
      reqId,
      log,
      now,
      repo,
      recordsRoot,
      questions: [{ questionId: 'Q1-1', text: answer.question }],
      answer: answer.answer,
    }
  }

  it('keeps legacy answers out of the library when the analysis has no transcript', () => {
    const target = originalQuestion('')
    target.log(1, 'unrelated')
    expect(writeBackClarificationAnswers(target)).toBe('')
    expect(repo.libraryStore.list()).toEqual([])
  })

  it('warns instead of publishing when the original attempt cannot be found', () => {
    const target = originalQuestion()
    target.log(1, 'wrong', 'done', 'wrong-origin')
    expect(writeBackClarificationAnswers(target)).toContain('没有可核对的原始分析')
    expect(repo.libraryStore.list()).toEqual([])
  })

  it('discards failed, stale and unrelated attempts without losing the original topic', () => {
    const target = originalQuestion()
    target.log(1, 'original')
    target.log(2, 'failed', 'failed')
    target.log(3, 'stale', 'stale')
    target.log(4, 'wrong', 'done', 'different-turn')
    expect(writeBackClarificationAnswers(target)).toBe('')
    expect(repo.libraryStore.byId('decision.req-origin.q1-1')?.topics).toEqual(['original'])
  })

  it('does not publish decisions when a question or its successful analysis is ambiguous', () => {
    const target = originalQuestion()
    target.log(1, 'original')
    expect(
      writeBackClarificationAnswers({
        ...target,
        questions: [{ questionId: 'Q2-1', text: answer.question }],
      }),
    ).toContain('没有可核对的原始分析')
    expect(repo.libraryStore.list()).toEqual([])
    target.log(2, 'conflicting')
    expect(writeBackClarificationAnswers(target)).toContain('多份成功回执')
    expect(repo.libraryStore.list()).toEqual([])
  })

  it('deduplicates the effective confirmed topic while a later draft is pending', () => {
    const target = originalQuestion()
    target.log(1, '产品范围')
    for (const [status, topic] of [
      ['confirmed', 'product.scope'],
      ['draft', 'proposal.scope'],
    ]) {
      const header = {
        id: 'scope',
        status,
        title: '产品范围',
        source: 'user:scope',
        updatedAt: '2026-11-14',
        summary: '覆盖范围',
        topics: [topic],
      }
      const result = publishLibraryEntry({
        ...target,
        body: '<!-- library\n' + JSON.stringify(header) + '\n-->\n范围',
        changedBy: 'test',
        changeReason: '测试版本',
        now: target.now,
      })
      expect(result.ok).toBe(true)
    }
    expect(writeBackClarificationAnswers(target)).toBe('')
    expect(repo.libraryStore.list().map((x) => x.id)).toEqual(['scope'])
    expect(repo.libraryStore.versions('scope')).toHaveLength(2)
    const v1 = requireValue(repo.libraryStore.versions('scope')[0])
    writeFileSync(join(recordsRoot, v1.path), '损坏的已确认版本')
    expect(writeBackClarificationAnswers(target)).toContain('需求库回写失败')
    expect(repo.libraryStore.list().map((x) => x.id)).toEqual(['scope'])
  })

  it('does not confuse the same question text across analyses or publish ambiguous gaps', () => {
    const same = { ...answer, questionId: 'Q2-1' }
    const input = {
      reqId: 'scope',
      recordsRoot,
      repo,
      now: '2026-11-14T00:00:00.000Z',
      existing: [],
      answers: [answer, same],
    }
    const first = { ...gap, questionId: answer.questionId }
    const second = { ...gap, questionId: same.questionId, topic: 'other' }
    expect(() => writeAnswerDecisions({ ...input, gaps: [first, second, second] })).toThrow(
      '对应多个库缺口',
    )
    expect(repo.libraryStore.list()).toHaveLength(0)
    expect(writeAnswerDecisions({ ...input, gaps: [second, first] }).written).toEqual([
      'Q1-1',
      'Q2-1',
    ])
    expect(repo.libraryStore.byId('decision.scope.q1-1')?.topics).toEqual([gap.topic])
    expect(repo.libraryStore.byId('decision.scope.q2-1')?.topics).toEqual(['other'])
  })

  it('skips a question without a library gap in its original analysis', () => {
    const target = originalQuestion()
    const service = {
      libraryStore: repo.libraryStore,
      libraryReviewForQuestion: () =>
        JSON.stringify({ reviewed: [], used: [], gaps: [{ ...gap, question: '新问题' }] }),
    }
    expect(writeBackClarificationAnswers({ ...target, repo: service })).toBe('')
    expect(repo.libraryStore.list()).toHaveLength(0)
  })
})

describe('answer write-back', () => {
  it('writes decisions without a project entry cap', () => {
    writeAnswerDecision({
      recordsRoot,
      repo,
      reqId: 'req-1',
      now: '2026-11-14T00:00:00.000Z',
      ...answer,
      topic: gap.topic,
    })
    const result = writeAnswerDecisions({
      recordsRoot,
      repo,
      reqId: 'req-2',
      now: '2026-11-14T00:00:00.000Z',
      answers: [answer],
      gaps: [{ ...gap, topic: 'reliability.another-rule' }],
      existing: [],
    })
    expect(result).toEqual({ written: ['Q1-1'], skipped: [] })
    expect(loadLibraryFromStore(recordsRoot, repo).entries.map(({ entry }) => entry.id)).toEqual([
      'decision.req-1.q1-1',
      'decision.req-2.q1-1',
    ])
    const input = {
      recordsRoot,
      repo,
      now: '2026-11-14T00:00:00.000Z',
      ...answer,
      topic: gap.topic,
    }
    expect(() =>
      writeAnswerDecisions({
        ...input,
        reqId: 'req-1',
        answers: [answer],
        gaps: [gap],
        existing: [{ id: 'decision.req-1.q1-1', status: 'confirmed', topics: [] }],
      }),
    ).toThrow('需求库条目 id 重复')
  })

  it('rejects an oversized decision before writing the current library', () => {
    expect(() =>
      writeAnswerDecision({
        recordsRoot,
        repo,
        reqId: 'req-1',
        now: '2026-11-14T00:00:00.000Z',
        ...answer,
        topic: gap.topic,
        answer: '原文'.repeat(40_000),
      }),
    ).toThrow('需求库条目超过读取上限')
    expect(loadLibraryFromStore(recordsRoot, repo).entries).toEqual([])
  })

  it('writes a confirmed decision entry that the library can reload', () => {
    const path = writeAnswerDecision({
      recordsRoot,
      repo,
      reqId: 'req-20261113081857-9528d6',
      now: '2026-11-14T00:00:00.000Z',
      ...answer,
      topic: gap.topic,
    })
    expect(path.replaceAll('\\', '/')).toContain(
      'library/entries/decision.req-20261113081857-9528d6.q1-1/v0001-',
    )
    expect(existsSync(join(root, 'docs'))).toBe(false)

    const library = loadLibraryFromStore(recordsRoot, repo)
    expect(library.entries).toHaveLength(1)
    const entry = requireValue(library.entries[0]).entry
    expect(entry).toMatchObject({
      status: 'confirmed',
      topics: ['reliability.replace'],
      source: 'owner-answer:req-20261113081857-9528d6#Q1-1',
      updatedAt: '2026-11-14',
    })
    expect(entry.path).toBe('')
    expect(entry.body).toContain(answer.question)
    expect(entry.body).toContain('> 替换现有定性展示，保留历史记录但不回填。')
    expect(entry.body).toContain('> 第二行也保留。')
  })

  it('matches aliases against confirmed topics and earlier answers in the same batch', () => {
    const result = writeAnswerDecisions({
      recordsRoot,
      repo,
      reqId: 'qa',
      now: '2026-11-14T00:00:00.000Z',
      answers: [
        answer,
        { ...answer, questionId: 'Q1-2', question: '第二问' },
        { ...answer, questionId: 'Q1-3', question: '第三问' },
      ],
      gaps: [
        { ...gap, topic: '产品范围' },
        { ...gap, question: '第二问', topic: '需求修订' },
        { ...gap, question: '第三问', topic: 'REQUIREMENT . REVISION' },
      ],
      existing: [
        { id: 'scope', status: 'confirmed', topics: ['product.scope'] },
        {
          id: 'manual',
          status: 'confirmed',
          domain: 'reference',
          topics: ['requirement.revision'],
        },
      ],
    })
    expect(result.written).toEqual(['Q1-2'])
    expect(result.skipped).toHaveLength(2)
    expect(repo.libraryStore.list().map((row) => row.id)).toEqual(['decision.qa.q1-2'])
  })

  it('writes matched gaps and skips missing or already confirmed topics', () => {
    const result = writeAnswerDecisions({
      recordsRoot,
      repo,
      reqId: 'req-1',
      now: '2026-11-14T00:00:00.000Z',
      answers: [
        answer,
        { questionId: 'Q1-2', question: '没有缺口的问题？', answer: '回答' },
        { questionId: 'Q1-3', question: '已覆盖主题？', answer: '回答' },
      ],
      gaps: [gap, { ...gap, question: '已覆盖主题？', topic: 'covered.topic' }],
      existing: [{ id: 'old', status: 'confirmed', topics: ['covered.topic'] }],
    })
    expect(result.written).toEqual(['Q1-1'])
    expect(result.skipped.join('\n')).toContain('Q1-2：没有对应的库缺口')
    expect(result.skipped.join('\n')).toContain('Q1-3：主题 covered.topic 已有 confirmed 结论')
    expect(
      loadLibraryFromStore(recordsRoot, repo).entries.map((item) => item.entry.topics[0]),
    ).toEqual(['reliability.replace'])
  })

  it('extracts gaps from a stored review and ignores malformed text', () => {
    const review = {
      reviewed: [{ id: 'metrics.reliability', mode: 'read' }],
      used: ['metrics.reliability'],
      gaps: [gap],
    }
    expect(gapsFromReviewText(JSON.stringify(review))).toEqual([gap])
    expect(gapsFromReviewText('')).toEqual([])
    expect(gapsFromReviewText('not json')).toEqual([])
    expect(gapsFromReviewText('{"reviewed":[]}')).toEqual([])
  })

  it('stores the reviewed answer once, preserving previous entries and provenance', () => {
    const input = {
      recordsRoot,
      repo: {
        libraryReviewForQuestion: () => JSON.stringify({ reviewed: [], used: [], gaps: [gap] }),
        libraryStore: repo.libraryStore,
      },
      now: '2026-11-14T00:00:00.000Z',
      reqId: 'req-1',
      questions: [{ questionId: 'Q1-1', text: answer.question }],
      answer: answer.answer,
    }
    expect(writeBackClarificationAnswers(input)).toEqual('')
    expect(writeBackClarificationAnswers(input)).toEqual('')
    expect(repo.libraryStore.versions('decision.req-1.q1-1')).toMatchObject([
      {
        version: 1,
        status: 'confirmed',
        domain: 'decision',
        triggerReq: 'req-1',
        changedBy: 'owner-answer:req-1#Q1-1',
      },
    ])
    expect(existsSync(join(root, 'docs'))).toBe(false)
    expect(
      loadLibraryFromStore(recordsRoot, repo).entries.map((item) => item.entry.status),
    ).toEqual(['confirmed'])
    writeAnswerDecision({
      recordsRoot,
      repo,
      reqId: 'req-2',
      now: input.now,
      ...answer,
      topic: 'other',
    })
    expect(writeBackClarificationAnswers({ ...input, reqId: 'req-3' })).toEqual('')
    expect(repo.libraryStore.list().map((entry) => [entry.id, entry.missing])).toEqual([
      ['decision.req-1.q1-1', false],
      ['decision.req-2.q1-1', false],
    ])
  })

  it('rejects storage paths redirected to the checkout', () => {
    symlinkSync(root, join(recordsRoot, 'library'), 'junction')
    expect(() =>
      writeAnswerDecision({
        recordsRoot,
        repo,
        reqId: 'req-2',
        now: '2026-11-14T00:00:00.000Z',
        ...answer,
        topic: 'other',
      }),
    ).toThrow(/路径/)
    expect(repo.libraryStore.list()).toEqual([])
    expect(existsSync(join(root, 'entries'))).toBe(false)
  })

  it('rejects normalized id collisions before publishing either decision', () => {
    const second = { ...gap, topic: 'another', question: 'Another question?' }
    expect(() =>
      writeAnswerDecisions({
        recordsRoot,
        repo,
        reqId: 'req-1',
        now: '2026-11-14T00:00:00.000Z',
        answers: [answer, { ...answer, questionId: 'q1-1', question: second.question }],
        gaps: [gap, second],
        existing: [],
      }),
    ).toThrow('需求库条目 id 重复')
    expect(repo.libraryStore.list()).toEqual([])
  })

  it('surfaces failed publication without creating a repository fallback', () => {
    db.handle.exec(
      "CREATE TRIGGER reject_decision BEFORE INSERT ON library_entries BEGIN SELECT RAISE(ABORT,'decision blocked'); END",
    )
    const warning = writeBackClarificationAnswers({
      recordsRoot,
      repo: {
        libraryReviewForQuestion: () => JSON.stringify({ reviewed: [], used: [], gaps: [gap] }),
        libraryStore: repo.libraryStore,
      },
      now: '2026-11-14T00:00:00.000Z',
      reqId: 'req-1',
      questions: [{ questionId: 'Q1-1', text: answer.question }],
      answer: answer.answer,
    })
    expect(warning).toContain('登记版本失败：decision blocked')
    expect(repo.libraryStore.list()).toEqual([])
    expect(existsSync(join(root, 'docs'))).toBe(false)
  })
})
