import { describe, expect, it } from 'vitest'
import { parseIntakeDirective } from '../src/session/intake.js'
import { classifyDialogue, dialogueParts } from '../src/domain/dialogue.js'

describe('business dialogue intent', () => {
  it('reports an empty input as unprocessable without inventing an intent', () => {
    for (const text of ['', '   ', '\n']) {
      const intent = classifyDialogue(text)
      expect(intent.shape, JSON.stringify(text)).toBe('statement')
      expect(intent.write, JSON.stringify(text)).toBe(false)
      expect(intent.reason).toContain('没有可处理')
    }
  })

  it('keeps explicit requirement and answer prefixes as business writes', () => {
    expect(parseIntakeDirective('新需求：把订单列表改成状态多选')).toMatchObject({
      kind: 'new',
      text: '把订单列表改成状态多选',
    })
    expect(parseIntakeDirective('回答 req-1 [Q1-1]：保留 30 天')).toMatchObject({
      kind: 'answer',
      reqId: 'req-1',
      questionIds: ['Q1-1'],
      text: '保留 30 天',
    })
  })

  it('treats a question as a query that writes nothing', () => {
    for (const text of [
      '测试环境现在跑哪一版？',
      '这次验证为什么失败',
      '做到哪一步了',
      '有什么事件',
      '请问这一版什么时候能上线',
    ]) {
      const intent = classifyDialogue(text)
      expect(intent.shape, text).toBe('query')
      expect(intent.write, text).toBe(false)
    }
  })

  it('treats a plan request as a discussion that writes nothing', () => {
    for (const text of ['支持多选会有什么影响，先给我方案', '先给方案，暂不实现', '说说你的建议']) {
      const intent = classifyDialogue(text)
      expect(intent.shape, text).toBe('discussion')
      expect(intent.write, text).toBe(false)
    }
  })

  it('treats an explicit handover as a requirement', () => {
    for (const text of [
      '请把订单列表改成状态多选',
      '给看板加状态过滤',
      '给登录页加个验证码',
      '新增订单导出功能',
      '修复导出失败的问题',
      '按刚才确认的范围做',
    ]) {
      const intent = classifyDialogue(text)
      expect(intent.shape, text).toBe('handover')
      expect(intent.write, text).toBe(true)
    }
  })

  it('treats an observed defect report as a handover', () => {
    for (const text of ['导出总是失败', '登录后白屏', '这个页面卡了', '我发现导出会丢数据']) {
      const intent = classifyDialogue(text)
      expect(intent.shape, text).toBe('handover')
      expect(intent.write, text).toBe(true)
    }
  })

  it('does not turn a quoted or negated handover into a real one', () => {
    for (const text of ['他说的“请实现”只是转述，先不要做', '不要改订单列表', '先别实现']) {
      const intent = classifyDialogue(text)
      expect(intent.write, text).toBe(false)
    }
  })

  it('keeps an ambiguous write request out of admission and asks for one point', () => {
    const intent = classifyDialogue('那件事就那样弄一下')
    expect(intent.write).toBe(false)
    expect(intent.reason).toContain('确认')
  })

  it('reports a plain statement so the caller can bind it to an open question', () => {
    const intent = classifyDialogue('保留 30 天')
    expect(intent.shape).toBe('statement')
    expect(intent.write).toBe(false)
  })

  it('reports one message carrying a statement and a question as compound', () => {
    const intent = classifyDialogue('这题保留 30 天，另外测试环境跑哪版？')
    expect(intent.shape).toBe('compound')
  })

  it('splits a compound message so only the handover part is admitted', () => {
    const parts = dialogueParts('这题保留 30 天，另外测试环境跑哪版？把导出失败也修一下')
    expect(parts.map((part) => part.kind)).toEqual(['statement', 'query', 'handover'])
    expect(parts.filter((part) => part.kind === 'handover').map((part) => part.text)).toEqual([
      '把导出失败也修一下',
    ])
  })

  it('承认以连接词开头的交办部分，不把整轮降级成讨论', () => {
    for (const text of [
      '讨论一下订单多选的影响，然后帮我实现导出',
      '评估一下这个方案，接着把列表改成多选',
      '说说风险，然后再加一个筛选',
    ]) {
      const intent = classifyDialogue(text)
      expect(intent.shape, text).toBe('compound')
      expect(intent.write, text).toBe(true)
      const parts = dialogueParts(text)
      expect(
        parts.filter((part) => part.kind === 'handover'),
        text,
      ).toHaveLength(1)
    }
  })
})
