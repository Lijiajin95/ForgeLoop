import { beforeAll, describe, expect, it } from 'vitest'
import { initReactRuntime } from '../src/client/parts/runtime.js'

interface ElementLike {
  type?: unknown
  props?: Record<string, unknown>
  children?: unknown[]
}

function createElement(
  type: unknown,
  props: Record<string, unknown> | null,
  ...children: unknown[]
): unknown {
  return { type, props: props ?? {}, children }
}

let slot: unknown = undefined

function useState(initial: unknown): [unknown, (next: unknown) => void] {
  if (slot === undefined) slot = initial
  const set = (next: unknown): void => {
    slot = next
  }
  return [slot, set]
}

beforeAll(() => {
  initReactRuntime(
    () =>
      ({
        createElement,
        useState,
        useEffect: () => undefined,
        useCallback: (fn: unknown) => fn,
        useRef: () => ({ current: undefined }),
        useMemo: (factory: () => unknown) => factory(),
      }) as unknown as typeof import('react'),
  )
})

function flatten(value: unknown): unknown[] {
  if (Array.isArray(value)) return value.flatMap((item) => flatten(item))
  if (value === null || value === undefined) return []
  if (typeof value === 'object' && 'type' in value) {
    const node = value as ElementLike
    return flatten(node.children ?? [])
  }
  return [value]
}

function textOf(nodes: readonly unknown[]): string {
  return flatten(nodes)
    .filter((item): item is string => typeof item === 'string')
    .join('\n')
}

describe('项目迁移面板', () => {
  it('渲染说明与两个动作按钮', async () => {
    slot = undefined
    const { ProjectMigrationPanel } = await import('../src/client/parts/part-apply-02.js')
    const read = {
      projectMigrationPlan: () => Promise.resolve({ counts: {}, entries: [] }),
      projectMigrationRun: () => Promise.resolve({ libraryWritten: 0 }),
    }
    const tree = ProjectMigrationPanel({ read } as never)
    const text = textOf([tree])
    expect(text).toContain('项目迁移')
    expect(text).toContain('查看迁移计划')
    expect(text).toContain('执行迁移')
  })
})
