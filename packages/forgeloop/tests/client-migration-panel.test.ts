import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ProjectMigrationPanel, supportsMigration } from '../src/client/parts/part-apply-02.js'

interface ElementNode {
  type: unknown
  props: Record<string, unknown>
  children: unknown[]
}

interface HookSlot {
  value: unknown
}

interface MountState {
  readonly slots: Array<HookSlot | undefined>
  readonly props: Record<string, unknown>
  readonly tree: { current: unknown }
  index: number
  alive: boolean
  render(): void
}

let activeMount: MountState | null = null
let mounted: MountState | null = null

function flatten(children: unknown[]): unknown[] {
  const result: unknown[] = []
  for (const child of children) {
    if (Array.isArray(child)) result.push(...flatten(child))
    else result.push(child)
  }
  return result
}

function createElement(
  type: unknown,
  props: Record<string, unknown> | null,
  ...children: unknown[]
): ElementNode {
  return { type, props: props === null ? {} : props, children: flatten(children) }
}

function currentMount(): MountState {
  if (activeMount === null) throw new Error('hooks 只能在渲染期间调用')
  return activeMount
}

function isStateUpdater(value: unknown): value is (previous: unknown) => unknown {
  return typeof value === 'function'
}

function useState(initial: unknown): [unknown, (next: unknown) => void] {
  const mount = currentMount()
  const index = mount.index
  mount.index += 1
  const slot = mount.slots[index] ?? { value: initial }
  mount.slots[index] = slot
  const set = (next: unknown): void => {
    if (!mount.alive) return
    slot.value = isStateUpdater(next) ? next(slot.value) : next
    mount.render()
  }
  return [slot.value, set]
}

function useEffect(): void {}

function useRef(): { current: unknown } {
  return { current: null }
}

const fakeReact = {
  createElement,
  useState,
  useEffect,
  useCallback: (callback: unknown): unknown => callback,
  useRef,
  useMemo: (factory: () => unknown): unknown => factory(),
}

function isElementNode(value: unknown): value is ElementNode {
  if (typeof value !== 'object' || value === null) return false
  if (!('type' in value) || !('props' in value) || !('children' in value)) return false
  const children: unknown = value['children']
  return Array.isArray(children)
}

function isComponent(value: unknown): value is (props: Record<string, unknown>) => unknown {
  return typeof value === 'function'
}

function renderVNode(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(renderVNode)
  if (!isElementNode(value)) return value
  if (isComponent(value.type)) return renderVNode(value.type(value.props))
  return { type: value.type, props: value.props, children: value.children.map(renderVNode) }
}

function walk(node: unknown, visit: (node: ElementNode) => void): void {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  if (!isElementNode(node)) return
  visit(node)
  for (const child of node.children) walk(child, visit)
}

function textOf(node: unknown): string {
  let text = ''
  walk(node, (current) => {
    for (const child of current.children) {
      if (typeof child === 'string' || typeof child === 'number') text += String(child)
    }
  })
  return text
}

function buttonsIn(root: unknown): ElementNode[] {
  const found: ElementNode[] = []
  walk(root, (node) => {
    if (node.type === 'button') found.push(node)
  })
  return found
}

function buttonWithText(root: unknown, text: string): ElementNode {
  const node = buttonsIn(root).find((candidate) => textOf(candidate).includes(text))
  if (node === undefined) throw new Error(`缺少按钮 ${text}`)
  return node
}

function isClickHandler(value: unknown): value is () => void {
  return typeof value === 'function'
}

function click(node: ElementNode): void {
  const handler = node.props['onClick']
  if (isClickHandler(handler)) handler()
}

function settle(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
}

beforeAll(async () => {
  vi.stubGlobal('window', {
    __ModuleLoader__: {
      load(options: { id: string; factory: (require: (name: string) => unknown) => unknown }) {
        options.factory((name) => {
          if (name === 'react') return fakeReact
          throw new Error(`client.js 只允许 require('react')，收到 ${name}`)
        })
      },
    },
  })
  await import('../src/client/parts/zzzz-register.ts')
})

afterEach(() => {
  if (mounted !== null) mounted.alive = false
  mounted = null
  activeMount = null
})

function mountPanel(props: Record<string, unknown>): MountState {
  const mount: MountState = {
    slots: [],
    props,
    tree: { current: null },
    index: 0,
    alive: true,
    render: () => {},
  }
  mount.render = () => {
    mount.index = 0
    activeMount = mount
    try {
      mount.tree.current = renderVNode(createElement(ProjectMigrationPanel, props))
    } finally {
      activeMount = null
    }
  }
  mount.render()
  mounted = mount
  return mount
}

function treeOf(mount: MountState): unknown {
  return mount.tree.current
}

describe('项目迁移面板的渲染条件', () => {
  it('Reader 同时提供计划与执行方法时才渲染', () => {
    expect(
      supportsMigration({
        projectMigrationPlan: () => Promise.resolve({}),
        projectMigrationRun: () => Promise.resolve({}),
      }),
    ).toBe(true)
  })

  it('缺少执行方法时不渲染', () => {
    expect(supportsMigration({ projectMigrationPlan: () => Promise.resolve({}) })).toBe(false)
  })

  it('缺少计划方法时不渲染', () => {
    expect(supportsMigration({ projectMigrationRun: () => Promise.resolve({}) })).toBe(false)
  })

  it('两个方法都没有时不渲染', () => {
    expect(supportsMigration({})).toBe(false)
  })

  it('非函数值一律视为不支持', () => {
    expect(
      supportsMigration({
        projectMigrationPlan: 'x',
        projectMigrationRun: () => Promise.resolve({}),
      }),
    ).toBe(false)
  })

  it('非对象输入不渲染', () => {
    expect(supportsMigration(undefined)).toBe(false)
  })
})

describe('项目迁移面板的交互', () => {
  it('不提供迁移方法时面板整体不渲染', () => {
    const mount = mountPanel({ read: {} })
    expect(treeOf(mount)).toBeNull()
  })

  it('初始状态给出面板用途说明与两个按钮', () => {
    const mount = mountPanel({
      read: {
        projectMigrationPlan: () => Promise.resolve({}),
        projectMigrationRun: () => Promise.resolve({}),
      },
    })
    const tree = treeOf(mount)
    expect(textOf(tree)).toContain('项目迁移')
    expect(buttonsIn(tree)).toHaveLength(2)
    expect(buttonWithText(tree, '查看迁移计划').props['disabled']).toBe(false)
    expect(buttonWithText(tree, '执行迁移').props['disabled']).toBe(false)
  })

  it('查看计划后分别展示需求库、状态、归档和跳过计数', async () => {
    let calls = 0
    const mount = mountPanel({
      read: {
        projectMigrationPlan: () => {
          calls += 1
          return Promise.resolve({ counts: { toLibrary: 3, toState: 2, toArchive: 7, skipped: 5 } })
        },
        projectMigrationRun: () => Promise.resolve({}),
      },
    })
    click(buttonWithText(treeOf(mount), '查看迁移计划'))
    await settle()
    expect(calls).toBe(1)
    const text = textOf(treeOf(mount))
    expect(text).toContain('待迁移')
    expect(text).toContain('需求库 3 个')
    expect(text).toContain('状态域 2 个')
    expect(text).toContain('归档 7 个')
    expect(text).toContain('不迁移 5 个')
  })

  it('计划方法收到面板作为 this 绑定，并支持缺省计数按 0 处理', async () => {
    const receiver: unknown[] = []
    const mount = mountPanel({
      read: {
        projectMigrationPlan(this: unknown) {
          receiver.push(this)
          return Promise.resolve({})
        },
        projectMigrationRun: () => Promise.resolve({}),
      },
    })
    click(buttonWithText(treeOf(mount), '查看迁移计划'))
    await settle()
    expect(receiver).toHaveLength(1)
    expect(receiver[0]).toBe(mount.props['read'])
    const text = textOf(treeOf(mount))
    expect(text).toContain('需求库 0 个')
    expect(text).toContain('状态域 0 个')
    expect(text).toContain('不迁移 0 个')
  })

  it('计划失败时显示失败原因', async () => {
    const mount = mountPanel({
      read: {
        projectMigrationPlan: () => Promise.reject(new Error('计划服务不可用')),
        projectMigrationRun: () => Promise.resolve({}),
      },
    })
    click(buttonWithText(treeOf(mount), '查看迁移计划'))
    await settle()
    expect(textOf(treeOf(mount))).toContain('迁移失败：计划服务不可用')
  })

  it('执行迁移后展示写入条数并恢复按钮可用', async () => {
    let runs = 0
    const mount = mountPanel({
      read: {
        projectMigrationPlan: () => Promise.resolve({}),
        projectMigrationRun: () => {
          runs += 1
          return Promise.resolve({
            libraryWritten: 4,
            stateWritten: 2,
            archiveWritten: 6,
            failed: 1,
          })
        },
      },
    })
    click(buttonWithText(treeOf(mount), '执行迁移'))
    expect(buttonWithText(treeOf(mount), '执行迁移').props['disabled']).toBe(true)
    await settle()
    expect(runs).toBe(1)
    const text = textOf(treeOf(mount))
    expect(text).toContain('迁移完成')
    expect(text).toContain('需求库 4 条')
    expect(text).toContain('状态域 2 份')
    expect(text).toContain('归档 6 份')
    expect(text).toContain('失败 1 条')
    expect(buttonWithText(treeOf(mount), '执行迁移').props['disabled']).toBe(false)
  })

  it('执行返回缺字段或非数值时按 0 处理', async () => {
    const mount = mountPanel({
      read: {
        projectMigrationPlan: () => Promise.resolve({}),
        projectMigrationRun: () => Promise.resolve({ libraryWritten: 'x' }),
      },
    })
    click(buttonWithText(treeOf(mount), '执行迁移'))
    await settle()
    const text = textOf(treeOf(mount))
    expect(text).toContain('需求库 0 条')
    expect(text).toContain('状态域 0 份')
    expect(text).toContain('归档 0 份')
    expect(text).toContain('失败 0 条')
  })

  it('执行失败时显示失败原因', async () => {
    const mount = mountPanel({
      read: {
        projectMigrationPlan: () => Promise.resolve({}),
        projectMigrationRun: () => Promise.reject(new Error('执行服务不可用')),
      },
    })
    click(buttonWithText(treeOf(mount), '执行迁移'))
    await settle()
    expect(textOf(treeOf(mount))).toContain('迁移失败：执行服务不可用')
  })
})
it('列出失败条目的具体原因，而不是只给一个失败计数', async () => {
  const mount = mountPanel({
    read: {
      projectMigrationPlan: () => Promise.resolve({}),
      projectMigrationRun: () =>
        Promise.resolve({
          libraryWritten: 0,
          stateWritten: 0,
          failed: 1,
          results: [
            {
              path: 'CONTEXT.md',
              target: 'library',
              id: 'doc.context',
              ok: false,
              reason: '需求库条目 id 只能是小写字母',
            },
            {
              path: 'README.md',
              target: 'library',
              id: 'doc.readme',
              ok: true,
              reason: '写入需求库',
            },
          ],
        }),
    },
  })
  click(buttonWithText(treeOf(mount), '执行迁移'))
  await settle()
  const text = textOf(treeOf(mount))
  expect(text).toContain('CONTEXT.md')
  expect(text).toContain('需求库条目 id 只能是小写字母')
  expect(text).not.toContain('doc.readme')
})

it('keeps failures with only a reason and skips empty or successful migration details', async () => {
  const mount = mountPanel({
    read: {
      projectMigrationPlan: () =>
        Promise.resolve({ counts: { toLibrary: '3', toState: 1, skipped: null } }),
      projectMigrationRun: () =>
        Promise.resolve({
          failed: 2,
          results: [
            null,
            { reason: '权限不足' },
            { path: 'bad.md', reason: 123 },
            {},
            { ok: true, reason: '已迁移' },
          ],
        }),
    },
  })
  click(buttonWithText(treeOf(mount), '查看迁移计划'))
  await settle()
  expect(textOf(treeOf(mount))).toContain('需求库 0 个，状态域 1 个，归档 0 个，不迁移 0 个')
  click(buttonWithText(treeOf(mount), '执行迁移'))
  await settle()
  const failures: string[] = []
  walk(treeOf(mount), (node) => {
    if (node.type === 'li') failures.push(textOf(node))
  })
  expect(failures).toEqual(['权限不足', 'bad.md：'])
})
