import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { loadLibrary, readLibraryDocument } from '../src/runtime/library-docs.js'
import { loadLibraryFromStore, publishLibraryEntry } from '../src/runtime/library-storage.js'
import { writeBackClarificationAnswers } from '../src/runtime/library-writeback.js'

let dir = ''
let records = ''
let db: Database
let repo: Repository

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-missing-flag-'))
  records = join(dir, 'records')
  mkdirSync(records, { recursive: true })
  db = Database.open(join(records, 'records.sqlite'))
  repo = new Repository(db)
})

afterEach(() => {
  db.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function body(id: string): string {
  return `<!-- library
{
  "id": "${id}",
  "title": "${id}",
  "status": "confirmed",
  "topics": ["${id}"],
  "summary": "摘要",
  "source": "owner-confirm:x",
  "updatedAt": "2026-12-04"
}
-->

# ${id}
`
}

describe('逐条发布不误标记其它条目缺失', () => {
  it('澄清回写关联需求，目录同步只刷新项目文件，保留系统独有版本及同名文件对应的系统正文', () => {
    const now = '2026-12-04T00:00:00.000Z'
    const source = { recordsRoot: records, projectPath: dir, repo }
    const files = join(dir, 'docs/product/library')
    mkdirSync(files, { recursive: true })
    const removed = join(files, 'removed.md')
    writeFileSync(removed, body('file.removed'))
    repo.syncLibrary(loadLibrary(dir).entries, now)
    expect(repo.libraryEntry('file.removed')?.missing).toBe(false)
    for (const id of ['storage.only', 'storage.both']) {
      expect(
        publishLibraryEntry({
          ...source,
          body: body(id),
          changeReason: '迁移',
          changedBy: 'migration',
          now,
        }).ok,
      ).toBe(true)
    }
    rmSync(removed)
    writeFileSync(
      join(files, 'other.md'),
      body('storage.both').replace('# storage.both', '# 旧副本'),
    )
    const question = '交付是否包含安装说明？'
    const transcriptPath = join(records, 'analysis.jsonl')
    repo.submit({
      reqId: 'req-1',
      text: '交付文档',
      project: 'demo',
      submittedBy: 'test',
      source: 'test',
      now,
    })
    repo.recordAnalysis(
      {
        reqId: 'req-1',
        analysisVersion: 1,
        requirementVersion: 1,
        goal: '交付文档',
        scenarios: [],
        acceptanceCriteria: [],
        clarifications: [question],
        transcriptPath,
        createdAt: now,
      },
      { questions: [question], updates: [] },
    )
    repo.recordAnalysisAttempt({
      reqId: 'req-1',
      requirementVersion: 1,
      attempt: 1,
      kind: 'initial',
      outcome: 'done',
      model: 'test',
      promptVersion: 'v1',
      detail: '',
      transcriptPath,
      toolCalls: [],
      createdAt: now,
      libraryReview: JSON.stringify({
        reviewed: [],
        used: [],
        gaps: [
          {
            question,
            topic: 'delivery.guide',
            searched: [],
            blocking: 'scope',
            reason: '范围待明确',
          },
        ],
      }),
    })
    const outcome = writeBackClarificationAnswers({
      recordsRoot: records,
      repo,
      now,
      reqId: 'req-1',
      questions: [{ questionId: 'Q1-1', text: question }],
      answer: '包含',
    })
    expect(outcome).toBe('')
    expect(repo.libraryStore.versions('decision.req-1.q1-1')).toMatchObject([
      { triggerReq: 'req-1' },
    ])
    repo.syncLibrary(loadLibrary(dir).entries, now)
    expect(repo.libraryEntry('decision.req-1.q1-1')).toMatchObject({
      missing: false,
      status: 'confirmed',
    })
    expect(repo.libraryEntry('file.removed')?.missing).toBe(true)
    expect(readLibraryDocument({ ...source, id: 'storage.only' })?.content).toBe(
      body('storage.only'),
    )
    expect(readLibraryDocument({ ...source, id: 'storage.both' })?.content).toBe(
      body('storage.both'),
    )
    expect(repo.libraryStore.versions('storage.both')).toHaveLength(1)
  })

  it('连续发布 3 条后仍能读回 3 条', () => {
    for (const id of ['a.one', 'b.two', 'c.three']) {
      const result = publishLibraryEntry({
        recordsRoot: records,
        repo,
        body: body(id),
        changeReason: '迁移',
        changedBy: 'migration',
        now: '2026-12-04T00:00:00.000Z',
      })
      expect(result.ok).toBe(true)
    }
    const loaded = loadLibraryFromStore(records, repo)
    expect(loaded.entries).toHaveLength(3)
    expect(loaded.entries.map((item) => item.entry.id).sort()).toEqual([
      'a.one',
      'b.two',
      'c.three',
    ])
  })

  it('全量 sync 仍按“未出现即缺失”判定', () => {
    publishLibraryEntry({
      recordsRoot: records,
      repo,
      body: body('keep.me'),
      changeReason: '迁移',
      changedBy: 'migration',
      now: '2026-12-04T00:00:00.000Z',
    })
    repo.libraryStore.sync([], '2026-12-05T00:00:00.000Z')
    expect(repo.libraryStore.byId('keep.me')?.missing).toBe(true)
  })
})
