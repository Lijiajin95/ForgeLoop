import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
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
import { loadLibrary } from '../src/runtime/library-docs.js'
import { loadLibraryFromStore } from '../src/runtime/library-storage.js'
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
        latestLibraryReview: () => JSON.stringify({ reviewed: [], used: [], gaps: [gap] }),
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

  it('rolls back a decision that cannot preserve an existing indexed entry', () => {
    writeAnswerDecision({
      recordsRoot,
      repo,
      reqId: 'req-1',
      now: '2026-11-14T00:00:00.000Z',
      ...answer,
      topic: 'existing',
    })
    const baseline = repo.libraryStore.list()
    db.handle.exec(
      "CREATE TRIGGER reject_decision BEFORE INSERT ON library_entries BEGIN SELECT RAISE(ABORT,'decision blocked'); END",
    )
    const warning = writeBackClarificationAnswers({
      recordsRoot,
      repo: {
        latestLibraryReview: () => JSON.stringify({ reviewed: [], used: [], gaps: [gap] }),
        libraryStore: repo.libraryStore,
      },
      now: '2026-11-14T00:00:00.000Z',
      reqId: 'req-2',
      questions: [{ questionId: 'Q1-1', text: answer.question }],
      answer: answer.answer,
    })
    expect(warning).toContain('登记版本失败：decision blocked')
    expect(repo.libraryStore.list()).toEqual(baseline)
    expect(repo.libraryStore.versions('decision.req-2.q1-1')).toEqual([])
    expect(loadLibraryFromStore(recordsRoot, repo).entries.map((item) => item.entry.id)).toEqual([
      'decision.req-1.q1-1',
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
        latestLibraryReview: () => JSON.stringify({ reviewed: [], used: [], gaps: [gap] }),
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

describe('legacy project document write-back', () => {
  const now = '2026-11-14T00:00:00.000Z'
  function clarify() {
    return writeBackClarificationAnswers({
      projectPath: root,
      reqId: 'req-2',
      now,
      questions: [{ questionId: answer.questionId, text: answer.question }],
      answer: answer.answer,
      repo: {
        libraryEntries: () => repo.libraryEntries(),
        syncLibrary: (entries, timestamp) => repo.syncLibrary(entries, timestamp),
        latestLibraryReview: () => JSON.stringify({ reviewed: [], used: [], gaps: [gap] }),
      },
    })
  }
  it('indexes the entire directory and keeps the original decision when adding an answer', () => {
    const path = writeAnswerDecision({
      projectPath: root,
      reqId: 'req-1',
      now,
      ...answer,
      topic: 'existing',
    })
    expect(path).toBe('docs/product/library/decisions/decision.req-1.q1-1.md')
    repo.syncLibrary(loadLibrary(root).entries, now)
    expect(clarify()).toBe('')
    expect(
      repo
        .libraryEntries()
        .map((entry) => entry.id)
        .sort(),
    ).toEqual(['decision.req-1.q1-1', 'decision.req-2.q1-1'])
    const stored = loadLibrary(root).entries.find(({ entry }) => entry.id === 'decision.req-2.q1-1')
    expect(stored?.entry.source).toBe('owner-answer:req-2#Q1-1')
    expect(stored?.entry.body).toContain(answer.question)
    expect(clarify()).toBe('')
    expect(repo.libraryEntries()).toHaveLength(2)
  })

  it('rolls back a directory update that would drop a records-only decision', () => {
    writeAnswerDecision({ recordsRoot, repo, reqId: 'req-1', now, ...answer, topic: 'existing' })
    const before = repo.libraryEntries()
    expect(before).toHaveLength(1)
    expect(clarify()).toContain('目录不能覆盖已有需求库条目')
    expect(repo.libraryEntries()).toEqual(before)
    expect(loadLibrary(root).entries).toEqual([])
    expect(loadLibraryFromStore(recordsRoot, repo).entries.map(({ entry }) => entry.id)).toEqual([
      'decision.req-1.q1-1',
    ])
  })
})
