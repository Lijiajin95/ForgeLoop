import { describe, expect, it } from 'vitest'
import {
  LibraryError,
  parseLibraryReview,
  validateLibraryReview,
  type LibraryEntry,
  type LibraryReview,
} from '../src/domain/library.js'

function entry(overrides: Partial<LibraryEntry> = {}): LibraryEntry {
  return {
    id: 'metrics.reliability',
    title: '可靠性度量口径',
    status: 'confirmed',
    topics: ['reliability.metric'],
    summary: '摘要',
    path: 'docs/product/library/metrics.reliability.md',
    ref: '',
    always: false,
    source: 'owner-answer:req-1',
    updatedAt: '2026-11-13',
    body: '正文',
    ...overrides,
  }
}

function review(overrides: Partial<LibraryReview> = {}): LibraryReview {
  return {
    reviewed: [{ id: 'metrics.reliability', mode: 'read', reason: '' }],
    used: ['metrics.reliability'],
    gaps: [],
    ...overrides,
  }
}

describe('library review parsing', () => {
  it('parses reviewed/used/gaps and accepts a missing review', () => {
    expect(parseLibraryReview(undefined)).toBeNull()
    const parsed = parseLibraryReview({
      reviewed: [
        { id: 'a', mode: 'read' },
        { id: 'b', mode: 'dismissed', reason: '无关' },
      ],
      used: ['a'],
      gaps: [
        {
          question: '口径是什么？',
          topic: 'custom.topic',
          searched: ['a', 'b'],
          blocking: 'scope',
          reason: '库内没有结论',
        },
      ],
    })
    expect(parsed).toMatchObject({
      reviewed: [
        { id: 'a', mode: 'read', reason: '' },
        { id: 'b', mode: 'dismissed', reason: '无关' },
      ],
      used: ['a'],
      gaps: [{ topic: 'custom.topic', searched: ['a', 'b'], blocking: 'scope' }],
    })
  })

  it('rejects dismissed without reason and invalid blocking', () => {
    expect(() =>
      parseLibraryReview({ reviewed: [{ id: 'a', mode: 'dismissed' }], gaps: [] }),
    ).toThrow(LibraryError)
    expect(() =>
      parseLibraryReview({
        reviewed: [{ id: 'a', mode: 'read' }],
        gaps: [{ question: 'q', topic: 't', searched: [], blocking: 'later', reason: 'r' }],
      }),
    ).toThrow('blocking')
  })
})

describe('library clarification gate', () => {
  const id = 'metrics.reliability'
  const question = '哪些地区开放？'
  const gap = {
    question,
    topic: 'rollout.region',
    searched: [id],
    blocking: 'scope' as const,
    reason: '未说明地区',
  }
  const dismissed = [{ id, mode: 'dismissed' as const, reason: '无关' }]

  it('requires read for both adoption and searched evidence and rejects duplicate uses', () => {
    const validate = (value: LibraryReview) =>
      validateLibraryReview({
        entries: [entry()],
        review: value,
        clarifications: value.gaps.map((item) => item.question),
      })
    expect(() => validate(review({ reviewed: dismissed }))).toThrow('未读取')
    expect(() => validate(review({ reviewed: dismissed, used: [], gaps: [gap] }))).toThrow('未读取')
    expect(() => validate(review({ used: [id, id] }))).toThrow('重复')
    expect(() => validate(review({ reviewed: dismissed, used: [] }))).not.toThrow()
  })

  it.each(['产品范围', '产品适用范围', ' PRODUCT . Scope ', 'ＰＲＯＤＵＣＴ．ＳＣＯＰＥ'])(
    'recognizes the confirmed scope label %s',
    (topic) => {
      expect(() =>
        validateLibraryReview({
          review: review({ gaps: [{ ...gap, topic }] }),
          entries: [entry({ topics: ['product.scope'] })],
          clarifications: [question],
        }),
      ).toThrow('已覆盖主题')
    },
  )

  it('respects a decision outside the selected batch and does not use unrelated entries for citations', () => {
    const extra = entry({ id: 'other', topics: ['产品范围'] })
    expect(() =>
      validateLibraryReview({
        review: review({ gaps: [{ ...gap, topic: 'product.scope' }] }),
        entries: [entry()],
        coverageEntries: [entry(), extra],
        clarifications: [question],
      }),
    ).toThrow('已覆盖主题')
    expect(() =>
      validateLibraryReview({
        review: review({ used: ['other'] }),
        entries: [entry()],
        coverageEntries: [entry(), extra],
        clarifications: [],
      }),
    ).toThrow('未遍历')
  })

  it('keeps drafts, reference material and narrower unresolved topics open', () => {
    for (const e of [
      entry({ domain: 'reference' }),
      entry({ status: 'draft' }),
      entry({ status: 'superseded' }),
    ]) {
      expect(() =>
        validateLibraryReview({
          review: review({ used: [], gaps: [{ ...gap, topic: '可靠性度量口径' }] }),
          entries: [e],
          clarifications: [question],
        }),
      ).not.toThrow()
    }
    for (const topic of ['产品范围.地区', '范围', '产品范围外的例外']) {
      expect(() =>
        validateLibraryReview({
          review: review({ gaps: [{ ...gap, topic }] }),
          entries: [entry({ topics: ['product.scope'] })],
          clarifications: [question],
        }),
      ).not.toThrow()
    }
  })

  it('enforces one-to-one gaps, unique topics and outstanding question identity', () => {
    const next = '哪些渠道开放？'
    const validate = (
      questions: string[],
      gaps: LibraryReview['gaps'],
      openQuestions: string[] = [],
    ) =>
      validateLibraryReview({
        review: review({ gaps }),
        entries: [entry()],
        clarifications: questions,
        openQuestions,
      })
    expect(() => validate([question, next], [gap, { ...gap, topic: 'channel' }])).toThrow('重复')
    expect(() =>
      validate(
        [question, '哪些地区开放?'],
        [gap, { ...gap, question: '哪些地区开放?', topic: 'channel' }],
      ),
    ).toThrow('重复')
    expect(() =>
      validate(
        [question, next],
        [
          { ...gap, topic: 'product.scope' },
          { ...gap, question: next, topic: '产品范围' },
        ],
      ),
    ).toThrow('重复')
    expect(() => validate([question], [gap], ['哪些地区开放'])).toThrow('重复')
    expect(() =>
      validate(
        [question, next],
        [{ ...gap, question: next, topic: 'channel' }, gap],
        ['地区例外如何处理？'],
      ),
    ).not.toThrow()
  })

  it('allows questions when the library is empty and requires review when it is not', () => {
    expect(() => {
      validateLibraryReview({ review: null, entries: [], clarifications: ['问题？'] })
    }).not.toThrow()
    expect(() => {
      validateLibraryReview({ review: null, entries: [entry()], clarifications: [] })
    }).toThrow('必须给出 library_review')
  })

  it('requires every entry to be reviewed exactly once', () => {
    expect(() => {
      validateLibraryReview({
        review: review({ reviewed: [] }),
        entries: [entry()],
        clarifications: [],
      })
    }).toThrow('未覆盖全部条目')
    expect(() => {
      validateLibraryReview({
        review: review({
          reviewed: [
            { id: 'metrics.reliability', mode: 'read', reason: '' },
            { id: 'metrics.reliability', mode: 'dismissed', reason: '重复' },
          ],
        }),
        entries: [entry()],
        clarifications: [],
      })
    }).toThrow('不能重复')
  })

  it('rejects used/searched ids that were not reviewed', () => {
    expect(() => {
      validateLibraryReview({
        review: review({ used: ['ghost'] }),
        entries: [entry()],
        clarifications: [],
      })
    }).toThrow('used 引用了未遍历')
    expect(() => {
      validateLibraryReview({
        review: review({
          gaps: [
            { question: 'q', topic: 't', searched: ['ghost'], blocking: 'scope', reason: 'r' },
          ],
        }),
        entries: [entry()],
        clarifications: ['q'],
      })
    }).toThrow('gaps 引用了未遍历')
  })

  it('blocks repeated questions already covered by a confirmed topic', () => {
    expect(() => {
      validateLibraryReview({
        review: review({
          gaps: [
            {
              question: '可靠性口径是什么？',
              topic: 'reliability.metric',
              searched: ['metrics.reliability'],
              blocking: 'scope',
              reason: '想确认',
            },
          ],
        }),
        entries: [entry()],
        clarifications: ['可靠性口径是什么？'],
      })
    }).toThrow('已覆盖主题')
  })

  it('requires one gap per clarification and caps questions at three', () => {
    expect(() => {
      validateLibraryReview({
        review: review(),
        entries: [entry()],
        clarifications: ['新问题？'],
      })
    }).toThrow('每条澄清必须对应')
    expect(() => {
      validateLibraryReview({
        review: review(),
        entries: [entry()],
        clarifications: ['a', 'b', 'c', 'd'],
      })
    }).toThrow('最多提出 3 条')
  })

  it('accepts a fully reviewed library with an uncovered blocking gap', () => {
    expect(() => {
      validateLibraryReview({
        review: review({
          gaps: [
            {
              question: '替换还是并存？',
              topic: 'reliability.replace',
              searched: ['metrics.reliability'],
              blocking: 'scope',
              reason: '库内只有口径',
            },
          ],
        }),
        entries: [entry()],
        clarifications: ['替换还是并存？'],
      })
    }).not.toThrow()
  })
})
