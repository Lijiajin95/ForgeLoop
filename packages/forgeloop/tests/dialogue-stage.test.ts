import { describe, expect, it } from 'vitest'
import { queryStageOf, stageEvidenceOf } from '../src/domain/dialogue-stage.js'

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
})

describe('stage evidence summary', () => {
  it('states the product conclusion and version without inventing a goal', () => {
    expect(stageEvidenceOf({ goal: '支持状态过滤', version: 2 }, 'product')).toContain('v2')
    expect(stageEvidenceOf({ version: 1 }, 'product')).toContain('尚未就绪')
  })

  it('reports development delivery counts and the missing plan', () => {
    expect(
      stageEvidenceOf({ planVersion: 2, delivered: 1, taskCount: 3 }, 'development'),
    ).toContain('1/3')
    expect(stageEvidenceOf({}, 'development')).toContain('尚无任务包')
  })

  it('names the blocking reason only when one is recorded', () => {
    expect(
      stageEvidenceOf(
        { status: 'blocked', analysisProgress: { blockedReason: '用例失败' } },
        'verification',
      ),
    ).toContain('用例失败')
    expect(stageEvidenceOf({ status: 'specified' }, 'verification')).toContain('未登记失败原因')
  })

  it('states delivery materials and the operations gap honestly', () => {
    expect(stageEvidenceOf({ delivered: 2 }, 'delivery')).toContain('2')
    expect(stageEvidenceOf({}, 'delivery')).toContain('尚无已登记制品')
    expect(stageEvidenceOf({}, 'ops')).toContain('未提供事件明细')
  })

  it('adds nothing when the message names no stage', () => {
    expect(stageEvidenceOf({ goal: 'x' }, 'unknown')).toBe('')
  })
})
