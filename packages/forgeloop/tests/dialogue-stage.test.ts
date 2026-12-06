import { describe, expect, it } from 'vitest'
import {
  queryStageOf,
  referencedCandidateOf,
  stageEvidenceOf,
} from '../src/domain/dialogue-stage.js'

describe('business query stage', () => {
  it('maps verification questions to the verification stage', () => {
    for (const text of [
      '这次验证为什么失败',
      '本轮执行了哪些检查',
      '是否已经复验',
      '失败在哪一步',
      '验证阻断了吗',
    ]) {
      expect(queryStageOf(text), text).toBe('verification')
    }
  })

  it('maps deployment questions to the delivery stage', () => {
    for (const text of ['构建了哪个包', '各目标安装到哪一步', '上次核对的是什么', '部署了吗']) {
      expect(queryStageOf(text), text).toBe('delivery')
    }
  })

  it('maps operations questions to the ops stage', () => {
    for (const text of ['有什么事件', '最近处置如何', '修复后复核了吗', '线上告警']) {
      expect(queryStageOf(text), text).toBe('ops')
    }
  })

  it('maps development questions to the development stage', () => {
    for (const text of ['做到哪一步', '改了什么', '这一行为在哪个提交', '任务完成了吗']) {
      expect(queryStageOf(text), text).toBe('development')
    }
  })

  it('maps requirement questions to the product stage', () => {
    for (const text of ['为什么定这条规则', '本次范围是什么', '验收标准是什么', '还要澄清什么']) {
      expect(queryStageOf(text), text).toBe('product')
    }
  })

  it('reports no stage when the question names none', () => {
    expect(queryStageOf('现在怎么样')).toBe('unknown')
    expect(queryStageOf('')).toBe('unknown')
  })

  it('prefers the more specific stage when a message names two', () => {
    expect(queryStageOf('验证失败后部署到哪一版')).toBe('delivery')
  })

  it('resolves a candidate digest or the previous one, and nothing else', () => {
    expect(referencedCandidateOf('看看 3f9a1c2 为什么没通过')).toBe('3f9a1c2')
    for (const text of ['上一版为什么没通过', '前一版验证结果', '历史版本核对']) {
      expect(referencedCandidateOf(text), text).toBe('previous')
    }
    expect(referencedCandidateOf('当前这版为什么没通过')).toBeNull()
  })
})

describe('stage evidence summary', () => {
  it('states the product conclusion and version without inventing a goal', () => {
    expect(stageEvidenceOf({ goal: '支持状态过滤', version: 2 }, 'product')).toContain('v2')
    expect(stageEvidenceOf({ version: 1 }, 'product')).toContain('尚未就绪')
  })

  it('reports how many acceptance criteria the explanation carries', () => {
    const text = stageEvidenceOf(
      { goal: '支持状态过滤', version: 2, acceptanceCriteria: ['按状态筛选', '返回后保留'] },
      'product',
    )
    expect(text).toContain('2 项验收样例')
    expect(stageEvidenceOf({ goal: '支持状态过滤', version: 2 }, 'product')).not.toContain(
      '验收样例',
    )
  })

  it('reports development delivery counts and the missing plan', () => {
    expect(
      stageEvidenceOf({ planVersion: 2, delivered: 1, taskCount: 3 }, 'development'),
    ).toContain('1/3')
    expect(stageEvidenceOf({}, 'development')).toContain('尚无任务包')
  })

  it('names the blocking reason when development is blocked', () => {
    const blocked = stageEvidenceOf(
      { planVersion: 2, delivered: 1, taskCount: 3, blockedReason: '等待客户确认返回键行为' },
      'development',
    )
    expect(blocked).toContain('阻塞')
    expect(blocked).toContain('等待客户确认返回键行为')
    expect(
      stageEvidenceOf({ planVersion: 2, delivered: 1, taskCount: 3 }, 'development'),
    ).not.toContain('阻塞')
  })

  it('names the blocking reasons from the recorded verification, or reports none', () => {
    expect(
      stageEvidenceOf(
        {
          verification: {
            verdict: 'block',
            blocking: ['用例失败'],
            verifiedAt: '2026-01-02T00:00:00Z',
          },
        },
        'verification',
      ),
    ).toContain('用例失败')
    expect(stageEvidenceOf({}, 'verification')).toContain('还没有验证记录')
  })

  it('states delivery counts from registered intents and the operations gap honestly', () => {
    expect(
      stageEvidenceOf(
        {
          deployment: {
            verified: 2,
            pending: 1,
            latest: { targetId: 'local', state: 'verified' },
          },
        },
        'delivery',
      ),
    ).toContain('已核对 2')
    expect(stageEvidenceOf({}, 'delivery')).toContain('尚无已登记部署意图')
    expect(stageEvidenceOf({}, 'ops')).toContain('尚无关联的运维事件')
  })

  it('says the current runtime observation is missing on delivery', () => {
    const verified = stageEvidenceOf(
      { deployment: { verified: 1, pending: 0, latest: { targetId: 'test', state: 'verified' } } },
      'delivery',
    )
    expect(verified).toContain('已核对 1')
    expect(verified).toContain('缺少当前运行观测')
    expect(stageEvidenceOf({}, 'delivery')).toContain('尚无已登记部署意图')
  })

  it('names the delivered material even without any deployment intent', () => {
    const text = stageEvidenceOf(
      { material: { candidateSha256: 'cand0009', recordedAt: '2026-01-08T00:00:00Z' } },
      'delivery',
    )
    expect(text).toContain('cand000')
    expect(text).toContain('2026-01-08')
  })

  it('names the linked operations events with their state and time', () => {
    const text = stageEvidenceOf(
      {
        opsEvents: [
          {
            eventId: 'ops-1',
            state: 'recovered',
            title: '磁盘告警',
            updatedAt: '2026-01-05T00:00:00Z',
          },
          { eventId: 'ops-2', state: 'open', title: '接口超时', updatedAt: '2026-01-06T00:00:00Z' },
        ],
      },
      'ops',
    )
    expect(text).toContain('2 条')
    expect(text).toContain('ops-2')
    expect(text).toContain('2026-01-06T00:00:00Z')
  })

  it('adds nothing when the message names no stage', () => {
    expect(stageEvidenceOf({ goal: 'x' }, 'unknown')).toBe('')
  })

  it('reports an unknown verdict and a pass without blocking reasons', () => {
    expect(
      stageEvidenceOf(
        { verification: { verdict: '', verifiedAt: '2026-01-02T00:00:00Z' } },
        'verification',
      ),
    ).toContain('未知')
    const passed = stageEvidenceOf(
      { verification: { verdict: 'pass', verifiedAt: '2026-01-02T00:00:00Z' } },
      'verification',
    )
    expect(passed).toContain('通过')
    expect(passed).not.toContain('阻断')
  })

  it('ignores malformed blocking lists instead of joining non-strings', () => {
    const text = stageEvidenceOf(
      {
        verification: { verdict: 'block', blocking: [1, '用例失败'] },
      },
      'verification',
    )
    expect(text).toContain('用例失败')
    expect(text).not.toContain('1')
  })

  it('treats a plan version that is not a number as no plan', () => {
    expect(stageEvidenceOf({ planVersion: '2' }, 'development')).toContain('尚无任务包')
  })

  it('tolerates the latest delivery intent missing from the record', () => {
    expect(stageEvidenceOf({ deployment: { verified: 1, pending: 0 } }, 'delivery')).toContain(
      '已核对 1',
    )
  })

  it('reads a supplied history entry when the current candidate has none', () => {
    const withHistory = stageEvidenceOf(
      {
        verificationHistory: [
          { verdict: 'block', blocking: ['用例失败'], verifiedAt: '2026-01-02T00:00:00Z' },
        ],
      },
      'verification',
    )
    expect(withHistory).toContain('用例失败')

    for (const malformed of [[], [null], ['text'], [[]]]) {
      expect(
        stageEvidenceOf({ verificationHistory: malformed }, 'verification'),
        String(malformed),
      ).toContain('还没有验证记录')
    }
    expect(stageEvidenceOf({ verificationHistory: 'not-a-list' }, 'verification')).toContain(
      '还没有验证记录',
    )
  })
})
it('names the candidate the verdict belongs to', () => {
  const text = stageEvidenceOf(
    {
      verification: {
        verdict: 'pass',
        candidateSha256: 'abcdef1234567890',
        verifiedAt: '2026-01-02T00:00:00Z',
      },
    },
    'verification',
  )
  expect(text).toContain('abcdef1')
  expect(text).not.toContain('abcdef1234567890')
})
