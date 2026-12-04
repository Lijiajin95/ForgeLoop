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

function fakeReactModule(): typeof import('react') {
  return { createElement } as unknown as typeof import('react')
}

beforeAll(() => {
  initReactRuntime(() => fakeReactModule())
})

interface ElementLike {
  type?: unknown
  props?: Record<string, unknown>
  children?: unknown[]
}

function flatten(value: unknown): unknown[] {
  if (Array.isArray(value)) return value.flatMap((item) => flatten(item))
  if (value === null || value === undefined) return []
  if (typeof value === 'object' && 'type' in value) {
    const node = value as ElementLike
    return flatten(node.children ?? (node.props?.['children'] as unknown))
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
    if (node !== null && typeof node === 'object' && 'type' in node) {
      out.push(String((node as ElementLike).type))
    }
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
    expect(textOf(renderMarkdown('<script>alert(1)</script>'))).toContain('<script>alert(1)</script>')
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
})
