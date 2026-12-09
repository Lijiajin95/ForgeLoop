import { describe, expect, it } from 'vitest'
import { nextAttemptNumber } from '../src/domain/analysis-attempt.js'

describe('nextAttemptNumber', () => {
  it('首次派发从 1 开始', () => {
    expect(nextAttemptNumber(0, 0)).toBe(1)
  })

  it('已落库的最大序号更高时接着它递增', () => {
    expect(nextAttemptNumber(3, 0)).toBe(4)
  })

  it('本次运行已预留更高序号时接着预留值递增，忽略落后的落库值', () => {
    // 首次派发失败但尚未落库：库里仍是 0，预留已是 1，重试必须拿到 2。
    expect(nextAttemptNumber(0, 1)).toBe(2)
  })

  it('落库与预留相同时只递增一次', () => {
    expect(nextAttemptNumber(2, 2)).toBe(3)
  })
})
