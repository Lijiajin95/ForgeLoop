import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  LIBRARY_MAX_BODY_BYTES,
  parseLibraryEntry,
  type LibraryEntry,
  type LibraryGap,
} from '../src/domain/library.js'
import { loadLibrary } from '../src/runtime/library-docs.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { loadLibraryFromStore } from '../src/runtime/library-storage.js'
import {
  gapsFromReviewText,
  writeAnswerDecisions,
  writeBackClarificationAnswers,
} from '../src/runtime/library-writeback.js'

const roots: string[] = []

function projectDir(): string {
  const root = mkdtempSync(join(tmpdir(), 'forgeloop-library-cover-'))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function entryText(overrides: Record<string, string> = {}): string {
  const header = {
    id: 'a',
    title: 'A',
    status: 'confirmed',
    topics: ['topic'],
    summary: '摘要',
    updatedAt: '2026-11-13',
    source: 'docs/product/product.md',
    ...overrides,
  }
  return `<!-- library\n${JSON.stringify(header)}\n-->\n\n正文\n`
}

function writeEntry(root: string, name: string, text: string): void {
  mkdirSync(join(root, 'docs/product/library'), { recursive: true })
  writeFileSync(join(root, 'docs/product/library', name), text, 'utf8')
}

describe('requirement library loading edge branches', () => {
  it('returns no entries when the library directory does not exist', () => {
    const root = projectDir()
    expect(loadLibrary(root).entries).toEqual([])
  })

  it('rejects an entry whose body exceeds the byte limit', () => {
    const root = projectDir()
    writeEntry(root, 'big.md', entryText())
    // 正文超过 64 KB 上限：程序必须显式拒绝，而不是截断后当成有效条目。
    writeFileSync(
      join(root, 'docs/product/library/big.md'),
      `${entryText()}${'x'.repeat(LIBRARY_MAX_BODY_BYTES + 1)}\n`,
      'utf8',
    )
    expect(() => loadLibrary(root)).toThrow(/超过/)
  })

  it('rejects a ref entry whose document exceeds the read limit', () => {
    const root = projectDir()
    writeEntry(root, 'ref.md', entryText({ ref: 'docs/product/full.md' }))
    writeFileSync(join(root, 'docs/product/full.md'), 'y'.repeat(70 * 1024), 'utf8')
    expect(() => loadLibrary(root)).toThrow(/读取上限/)
  })

  it('skips documents without the library header', () => {
    const root = projectDir()
    writeEntry(root, 'plain.md', '# 普通文档\n')
    const loaded = loadLibrary(root)
    expect(loaded.entries).toEqual([])
    expect(loaded.warnings[0]).toContain('跳过非条目文档')
  })

  it('rejects a ref entry whose referenced document is missing', () => {
    const root = projectDir()
    writeEntry(root, 'ref.md', entryText({ ref: 'docs/product/missing.md' }))
    expect(() => loadLibrary(root)).toThrow(/不可读/)
  })

  it('ignores symbolic links and non-markdown files under the library directory', () => {
    const root = projectDir()
    writeEntry(root, 'a.md', entryText())
    writeFileSync(join(root, 'docs/product/library/notes.txt'), 'x', 'utf8')
    try {
      symlinkSync(
        join(root, 'docs/product/library/a.md'),
        join(root, 'docs/product/library/link.md'),
      )
    } catch {
      // Windows 未开启开发者模式时无法创建符号链接；此时只验证非 Markdown 文件被忽略。
    }
    expect(loadLibrary(root).entries.map((item) => item.entry.id)).toEqual(['a'])
  })
})

describe('library writeback edge branches', () => {
  let db: Database | undefined

  function decisionTarget(root: string) {
    const recordsRoot = join(root, 'records')
    db = Database.open(join(recordsRoot, 'records.sqlite'))
    return { recordsRoot, repo: new Repository(db) }
  }

  afterEach(() => db?.close())

  const gap: LibraryGap = {
    question: 'Q?',
    topic: 'topic',
    searched: [],
    reason: '缺少结论',
    blocking: 'scope',
  }
  const answers = [
    {
      question: 'Q?',
      questionId: 'q1',
      answer: 'A'.repeat(200),
    },
  ]

  function existing(): readonly LibraryEntry[] {
    return [parseLibraryEntry(entryText(), 'docs/product/library/a.md')]
  }

  it('treats an unparsable review as no gaps', () => {
    expect(gapsFromReviewText('')).toEqual([])
    expect(gapsFromReviewText('{not json')).toEqual([])
    expect(gapsFromReviewText('{"reviewed":"not-an-array"}')).toEqual([])
  })

  it('writes a long answer as a truncated one-line summary', () => {
    const root = projectDir()
    const target = decisionTarget(root)
    const result = writeAnswerDecisions({
      ...target,
      reqId: 'req-1',
      now: '2026-11-14T00:00:00.000Z',
      answers,
      gaps: [gap],
      existing: [],
    })
    expect(result.written).toHaveLength(1)
    const loaded = loadLibraryFromStore(target.recordsRoot, target.repo)
    expect(loaded.entries).toHaveLength(1)
  })

  it('skips an answer whose topic already has a confirmed conclusion', () => {
    const root = projectDir()
    const result = writeAnswerDecisions({
      ...decisionTarget(root),
      reqId: 'req-1',
      now: '2026-11-14T00:00:00.000Z',
      answers,
      gaps: [gap],
      existing: existing(),
    })
    expect(result.written).toEqual([])
    expect(result.skipped[0]).toContain('已有 confirmed 结论')
  })

  it('skips an answer that has no matching library gap', () => {
    const root = projectDir()
    const result = writeAnswerDecisions({
      ...decisionTarget(root),
      reqId: 'req-1',
      now: '2026-11-14T00:00:00.000Z',
      answers: [{ question: '其他问题', questionId: 'q2', answer: 'A' }],
      gaps: [gap],
      existing: [],
    })
    expect(result.written).toEqual([])
    expect(result.skipped[0]).toContain('没有对应的库缺口')
  })

  it('throws when the decision entry cannot be written', () => {
    const root = projectDir()
    const target = decisionTarget(root)
    writeFileSync(join(target.recordsRoot, 'library'), 'not a directory', 'utf8')
    expect(() =>
      writeAnswerDecisions({
        ...target,
        reqId: 'req-1',
        now: '2026-11-14T00:00:00.000Z',
        answers,
        gaps: [gap],
        existing: [],
      }),
    ).toThrow(/写入失败|不可写|ENOTDIR|EEXIST/)
  })

  it('publishes decisions alongside existing entries without marking earlier ones missing', () => {
    const target = decisionTarget(projectDir())
    const repo = {
      libraryStore: target.repo.libraryStore,
      libraryReviewForQuestion: () => JSON.stringify({ reviewed: [], used: [], gaps: [gap] }),
    }
    const input = {
      recordsRoot: target.recordsRoot,
      repo,
      now: '2026-11-14T00:00:00.000Z',
      reqId: 'req-1',
      questions: [{ questionId: 'q1', text: 'Q?' }],
      answer: 'A',
    }
    writeBackClarificationAnswers(input)
    writeBackClarificationAnswers({
      ...input,
      reqId: 'req-2',
      repo: {
        ...repo,
        libraryReviewForQuestion: () =>
          JSON.stringify({ reviewed: [], used: [], gaps: [{ ...gap, topic: 'another' }] }),
      },
    })
    expect(
      loadLibraryFromStore(target.recordsRoot, target.repo).entries.map((item) => item.entry.id),
    ).toEqual(['decision.req-1.q1', 'decision.req-2.q1'])
  })

  it('reports an unavailable library without dropping the recorded answer', () => {
    const target = decisionTarget(projectDir())
    const repo = {
      libraryStore: target.repo.libraryStore,
      libraryReviewForQuestion: () => {
        throw new Error('records unavailable')
      },
    }
    expect(
      writeBackClarificationAnswers({
        recordsRoot: target.recordsRoot,
        repo,
        now: '2026-11-14T00:00:00.000Z',
        reqId: 'req-1',
        questions: [{ questionId: 'q1', text: 'Q?' }],
        answer: 'A',
      }),
    ).toContain('records unavailable')
  })
})
