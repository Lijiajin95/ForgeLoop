import { beforeAll, describe, expect, it, vi } from 'vitest'
import { ConversationQuestion } from '../src/client/parts/part-03'
import { asyncResult } from './support/runtime.js'

interface VNode {
  type: unknown
  props: Record<string, unknown>
  children: unknown[]
}

const fakeReact = {
  createElement(
    type: unknown,
    props: Record<string, unknown> | null,
    ...children: unknown[]
  ): VNode {
    return { type, props: props ?? {}, children }
  },
  useState(initial: unknown): [unknown, (next: unknown) => void] {
    return [initial, vi.fn()]
  },
  useEffect(): void {},
  useCallback<Callback>(callback: Callback): Callback {
    return callback
  },
  useRef(initial: unknown): { current: unknown } {
    return { current: initial }
  },
}

beforeAll(async () => {
  vi.stubGlobal('window', {
    __ModuleLoader__: {
      load(options: {
        id: string
        factory(require: (name: string) => unknown): unknown
      }): void {
        options.factory((name) => {
          if (name === 'react') return fakeReact
          throw new Error(`client part 只允许 require('react')，收到 ${name}`)
        })
      },
    },
  })
  await import('../src/client/parts/zzzz-register.ts')
})

type TestTranslator = (key: string, params?: Readonly<Record<string, string | number>>) => string

const t: TestTranslator = (key, params) => {
  if (params === undefined) return key
  return `${key}(${Object.entries(params)
    .map(([name, value]) => `${name}=${String(value)}`)
    .join(',')})`
}

function isVNode(value: unknown): value is VNode {
  if (typeof value !== 'object' || value === null) return false
  if (!('type' in value) || !('props' in value) || !('children' in value)) return false
  return typeof value.props === 'object' && value.props !== null && Array.isArray(value.children)
}

function textOf(node: unknown): string {
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map((child: unknown) => textOf(child)).join(' ')
  if (!isVNode(node)) return ''
  if (node.type === 'style') return ''
  return textOf(node.children)
}

function findElement(node: unknown, predicate: (element: VNode) => boolean): VNode | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, predicate)
      if (found !== undefined) return found
    }
    return undefined
  }
  if (!isVNode(node)) return undefined
  if (predicate(node)) return node
  return findElement(node.children, predicate)
}

function isHandler(value: unknown): value is (event?: unknown) => void | Promise<void> {
  return typeof value === 'function'
}

function click(node: VNode | undefined, event: unknown): void | Promise<void> {
  const onClick = node?.props['onClick']
  if (!isHandler(onClick)) throw new Error('缺少可点击的按钮')
  return onClick(event)
}

const sessionId = 'session-chat'
const hostDraftKey = `dsh.conversation.${sessionId}`
const reqId = 'req-20261203120000-a0b4bc'
const question = '对比哪段时间？'
const requirement = { reqId, version: 3 }
const detail: DetailView = {
  reqId,
  status: 'awaiting_clarification',
  versions: [{ version: 3 }],
  analysis: { requirementVersion: 3 },
  clarificationHistory: {
    questions: [{ reqId, questionId: 'Q1-2', text: question, status: 'open' }],
  },
}

function unavailableReaderMethod(): Promise<never> {
  return Promise.reject(new Error('reader 桩未实现'))
}

function reader(): Reader {
  return {
    read: unavailableReaderMethod,
    detail: () => asyncResult(() => detail),
    execution: unavailableReaderMethod,
    task: unavailableReaderMethod,
    session: unavailableReaderMethod,
    board: unavailableReaderMethod,
    queue: unavailableReaderMethod,
    attention: unavailableReaderMethod,
    ops: unavailableReaderMethod,
    opsDetail: unavailableReaderMethod,
    reliability: unavailableReaderMethod,
    product: unavailableReaderMethod,
    library: unavailableReaderMethod,
    libraryEntry: unavailableReaderMethod,
    libraryRebuildStatus: unavailableReaderMethod,
    libraryRebuildRun: unavailableReaderMethod,
    libraryRebuildCancel: unavailableReaderMethod,
    libraryRebuildConfirm: unavailableReaderMethod,
    projectMigrationPlan: unavailableReaderMethod,
    projectMigrationRun: unavailableReaderMethod,
    retry: unavailableReaderMethod,
  }
}

function persistedDraftText(raw: string | undefined): string {
  if (raw === undefined) throw new Error('宿主没有持久化草稿')
  const parsed: unknown = JSON.parse(raw)
  if (typeof parsed !== 'object' || parsed === null || !('draft' in parsed)) {
    throw new Error('宿主草稿快照缺少 draft')
  }
  const draft = parsed.draft
  if (typeof draft !== 'object' || draft === null || !('text' in draft)) {
    throw new Error('宿主草稿快照缺少 draft.text')
  }
  if (typeof draft.text !== 'string') throw new Error('宿主草稿文本不是字符串')
  return draft.text
}

interface ComposerState {
  text: string
  revision: number
}

function composerInput(composer: ComposerState) {
  return (selector: (input: Record<string, unknown>) => unknown): unknown =>
    selector({
      draft: composer.text,
      draftRev: composer.revision,
      phase: 'plain',
      attachmentIds: [],
    })
}

describe('reply reference restored from the persisted draft', () => {
  it('restores the draft and the referenced clarification after leaving and returning', async () => {
    const composer: ComposerState = { text: '', revision: 1 }
    const stored = new Map<string, string>()
    const insertText = vi.fn(
      (text: string, span: { start: number; end: number; draftRev: number }) => {
        if (span.draftRev !== composer.revision) return false
        composer.text = composer.text.slice(0, span.start) + text + composer.text.slice(span.end)
        composer.revision += 1
        return true
      },
    )
    const setDraft = vi.fn((text: string) => {
      composer.text = text
      composer.revision += 1
    })
    const tree = ConversationQuestion({
      t,
      question,
      requirement,
      read: reader(),
      draftRev: composer.revision,
      inputActions: { insertText, setDraft },
    })
    const focus = vi.fn()
    const trigger = {
      isConnected: true,
      closest: () => ({ querySelector: () => ({ focus }) }),
    }
    const button = findElement(tree, (element) => element.type === 'button')
    await click(button, { currentTarget: trigger })
    expect(insertText).toHaveBeenCalledWith(`回答 ${reqId} [Q1-2]：`, {
      start: 0,
      end: 0,
      draftRev: 1,
    })
    expect(composer.text).toBe(`回答 ${reqId} [Q1-2]：`)
    composer.text += '保留 30 天'

    stored.set(
      hostDraftKey,
      JSON.stringify({
        draft: { text: composer.text, references: [] },
        view: 'chat',
        viewRequest: null,
      }),
    )
    composer.text = ''
    composer.text = persistedDraftText(stored.get(hostDraftKey))

    const { ReplyReferenceDock } = await import('../src/client/parts/reply-target')
    const useInput = composerInput(composer)
    const dock = ReplyReferenceDock({ t, useInput, inputActions: { setDraft } })
    expect(textOf(dock)).toContain(reqId)
    expect(textOf(dock)).toContain('Q1-2')
    expect(composer.text).toContain('保留 30 天')
    expect(composer.text).toContain(`回答 ${reqId} [Q1-2]：`)
    const remove = findElement(dock, (element) => element.type === 'button')
    await click(remove, undefined)
    expect(setDraft).toHaveBeenCalledWith('保留 30 天')
    expect(ReplyReferenceDock({ t, useInput, inputActions: { setDraft } })).toBeNull()
  })

  it('does not claim a reference for a draft without the answer prefix', async () => {
    const { ReplyReferenceDock } = await import('../src/client/parts/reply-target')
    const composer: ComposerState = { text: '另一个草稿', revision: 2 }
    expect(ReplyReferenceDock({ t, useInput: composerInput(composer) })).toBeNull()
    expect(ReplyReferenceDock({ t })).toBeNull()
  })

  it('shows the reference without a remove action when the host cannot rewrite the draft', async () => {
    const { ReplyReferenceDock } = await import('../src/client/parts/reply-target')
    const composer: ComposerState = { text: `回答 ${reqId} [Q1-2]：保留 30 天`, revision: 2 }
    const dock = ReplyReferenceDock({ t, useInput: composerInput(composer) })
    expect(textOf(dock)).toContain(reqId)
    expect(textOf(dock)).toContain('Q1-2')
    expect(findElement(dock, (element) => element.type === 'button')).toBeUndefined()
  })
})
