import { beforeAll, describe, expect, it } from 'vitest'
import { initReactRuntime } from '../src/client/parts/runtime.js'
import { StageNodeView } from '../src/client/parts/part-07.js'

beforeAll(() => {
  initReactRuntime((name: string) => {
    if (name !== 'react') throw new Error('意外的模块请求：' + name)
    return {
      createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({
        type,
        props,
        children,
      }),
    }
  })
})

const translations: Record<string, string> = {
  'chat.backgroundUpdate': '后台更新',
  'chat.backgroundStage': '需求 {reqId}（{title}）进入 {stage}（原 {previousStage}）',
  'chat.backgroundProgress': '需求 {reqId}（{title}）当前阶段 {stage}',
  'chat.backgroundUpdateHint': '不是本次查询的回执',
  'node.intake.req': '需求 {reqId}',
  'status.approved': '已准入',
  'status.verifying': '验证中',
}

function translator(key: string, params?: Readonly<Record<string, string | number>>): string {
  const template = translations[key] ?? key
  return Object.entries(params ?? {}).reduce<string>(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    template,
  )
}

function textsOf(node: unknown): string[] {
  const texts: string[] = []
  const visit = (value: unknown): void => {
    if (value === null || value === undefined) return
    if (typeof value === 'string') {
      texts.push(value)
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item)
      return
    }
    if (typeof value === 'object') {
      const record: Record<string, unknown> = Object.fromEntries(Object.entries(value))
      for (const key of Object.keys(record)) {
        if (key === 'children') visit(record[key])
      }
    }
  }
  visit(node)
  return texts
}

describe('StageNodeView', () => {
  it('区分后台更新与本次查询回执，并带需求编号与阶段', () => {
    const node = StageNodeView({
      t: translator,
      node: {
        data: {
          reqId: 'req-1',
          title: '登录改造',
          stage: 'verifying',
          previousStage: 'approved',
        },
      },
    })
    const texts = textsOf(node)
    expect(texts).toContain('后台更新')
    expect(texts.join('\n')).toContain('不是本次查询的回执')
    expect(texts.join('\n')).toContain('req-1')
    expect(texts.join('\n')).toContain('验证中')
    expect(texts.join('\n')).toContain('已准入')
  })

  it('没有上一阶段时用进展文案，缺少标题时退回需求编号', () => {
    const node = StageNodeView({
      t: translator,
      node: { data: { reqId: 'req-2', stage: 'verifying' } },
    })
    const texts = textsOf(node).join('\n')
    expect(texts).toContain('当前阶段')
    expect(texts).not.toContain('原')
    expect(texts).toContain('req-2')
  })

  it('缺少阶段时给出后台更新提示，且不显示需求编号', () => {
    const node = StageNodeView({ t: translator, node: { data: {} } })
    const texts = textsOf(node).join('\n')
    expect(texts).toContain('不是本次查询的回执')
    expect(texts).not.toContain('需求 req')
  })
})
