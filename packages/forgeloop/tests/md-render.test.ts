import { beforeAll, describe, expect, it } from 'vitest'
import { renderMarkdown } from '../src/client/parts/flb-md-render.js'
import { initReactRuntime } from '../src/client/parts/runtime.js'

function createElement(
  type: unknown,
  props: Record<string, unknown> | null,
  ...children: unknown[]
): unknown {
  return { type, props: props ?? {}, children }
}

function fakeReactModule(): { createElement: typeof createElement } {
  return { createElement }
}

beforeAll(() => {
  initReactRuntime(() => fakeReactModule())
})

interface ElementLike {
  type?: unknown
  props?: Record<string, unknown>
  children?: unknown[]
}

function isElementLike(value: unknown): value is ElementLike {
  return typeof value === 'object' && value !== null && 'type' in value
}

function flatten(value: unknown): unknown[] {
  if (Array.isArray(value)) return value.flatMap((item) => flatten(item))
  if (value === null || value === undefined) return []
  if (isElementLike(value)) {
    return flatten(value.children ?? value.props?.['children'])
  }
  return [value]
}

function textOf(nodes: readonly unknown[]): string {
  return flatten(nodes)
    .filter((item): item is string => typeof item === 'string')
    .join('\n')
}

function kinds(nodes: readonly unknown[]): string[] {
  const out: string[] = []
  for (const node of nodes) {
    if (isElementLike(node)) out.push(String(node.type))
  }
  return out
}

describe('Markdown 只读渲染', () => {
  it('渲染标题', () => {
    expect(textOf(renderMarkdown('## 小节'))).toContain('小节')
  })

  it('渲染无序列表', () => {
    const text = textOf(renderMarkdown('- 甲\n- 乙'))
    expect(text).toContain('甲')
    expect(text).toContain('乙')
  })

  it('渲染表格为行列结构', () => {
    const nodes = renderMarkdown('| 名称 | 值 |\n| --- | --- |\n| a | 1 |')
    expect(textOf(nodes)).toContain('名称')
    expect(textOf(nodes)).toContain('a')
    expect(kinds(nodes)).toContain('table')
  })

  it('渲染代码块保留原文', () => {
    expect(textOf(renderMarkdown('```\nconst x = 1\n```'))).toContain('const x = 1')
  })

  it('HTML 标签作为文本保留', () => {
    expect(textOf(renderMarkdown('<script>alert(1)</script>'))).toContain(
      '<script>alert(1)</script>',
    )
  })

  it('行内代码与粗体保留文字', () => {
    const text = textOf(renderMarkdown('用 `x` 和 **重点**'))
    expect(text).toContain('x')
    expect(text).toContain('重点')
  })

  it('空文本返回空节点', () => {
    expect(renderMarkdown('')).toEqual([])
  })

  it('链接只显示文字', () => {
    expect(textOf(renderMarkdown('见 [文档](https://example.com)'))).toContain('文档')
  })

  it('连续段落不合并', () => {
    const nodes = renderMarkdown('第一段\n\n第二段')
    expect(kinds(nodes).filter((k) => k === 'p').length).toBe(2)
  })

  it('标题层级封顶到 h6', () => {
    expect(kinds(renderMarkdown('###### 六级'))).toEqual(['h6'])
    expect(kinds(renderMarkdown('# 一级'))).toEqual(['h2'])
  })

  it('不带首尾竖线的表格也按行列渲染', () => {
    const nodes = renderMarkdown('名称 | 值\n--- | ---\na | 1')
    expect(kinds(nodes)).toEqual(['table'])
    expect(textOf(nodes)).toContain('名称')
    expect(textOf(nodes)).toContain('1')
  })

  it('有序列表与段落混排', () => {
    const nodes = renderMarkdown('1. 甲\n2. 乙\n\n收尾段落')
    expect(kinds(nodes)).toEqual(['ol', 'p'])
    expect(textOf(nodes)).toContain('乙')
  })

  it('段落遇标题、列表与代码围栏时截断', () => {
    const nodes = renderMarkdown('说明\n## 小节\n- 项目\n```\ncode\n```')
    expect(kinds(nodes)).toEqual(['p', 'h3', 'ul', 'pre'])
  })

  it('空代码围栏渲染空字符串', () => {
    const nodes = renderMarkdown('```\n```')
    expect(kinds(nodes)).toEqual(['pre'])
    expect(textOf(nodes)).toBe('')
  })

  it('末尾没有换行的段落照常渲染', () => {
    expect(textOf(renderMarkdown('没有结尾换行'))).toBe('没有结尾换行')
  })

  it('拒绝缺少 createElement 的 react 模块', () => {
    expect(() => initReactRuntime(() => ({}))).toThrow('react 模块缺少 createElement')
    expect(() => initReactRuntime(() => null)).toThrow('react 模块缺少 createElement')
  })
})

it('retains adjacent inline marks in order without introducing empty text segments', () => {
  const rendered = renderMarkdown('**第一项**[第二项](https://example.com)**第三项**')
  expect(flatten(rendered)).toEqual(['第一项', '第二项', '第三项'])
})
