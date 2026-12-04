import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { buildTools } from '../src/tools.js'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { resolveConfig, type ForgeLoopConfig } from '../src/config.js'
import { publishLibraryEntry } from '../src/runtime/library-storage.js'

interface ToolDefinition {
  name: string
  execute(
    args: unknown,
    exec: Record<string, unknown>,
  ): Promise<{ ok: boolean; text: string; data?: unknown }>
}

let dir = ''
let runtime: ForgeLoopRuntime
let config: ForgeLoopConfig
let tool: ToolDefinition

function entryText(text: string): string {
  return `<!-- library
{
  "id": "a.b",
  "title": "a.b",
  "status": "confirmed",
  "domain": "rule",
  "topics": ["t"],
  "summary": "摘要",
  "source": "owner-confirm:x",
  "updatedAt": "2026-12-04"
}
-->

# a.b

${text}
`
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-history-tool-'))
  config = resolveConfig(
    {
      project: 'testproj',
      projectPath: dir,
      recordsRoot: join(dir, '.forgeloop'),
      pollSeconds: 3600,
      owner: 'owner',
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
      formalTestTimeoutSeconds: 30,
      maxTaskAttempts: 2,
      failureRoundsPerGrant: 3,
      maxVerificationAttempts: 3,
    },
    dir,
  )
  runtime = new ForgeLoopRuntime({ ctx: {}, config })
  const built = buildTools(runtime, config) as unknown as ToolDefinition[]
  const found = built.find((item) => item.name === 'forgeloop_library_history')
  if (!found) throw new Error('缺少 forgeloop_library_history')
  tool = found
})

afterEach(() => {
  runtime.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function publish(text: string, reason: string): void {
  const result = publishLibraryEntry({
    recordsRoot: config.recordsRoot,
    repo: runtime.repo,
    body: entryText(text),
    changeReason: reason,
    changedBy: 'owner',
    now: '2026-12-04T00:00:00.000Z',
  })
  if (!result.ok) throw new Error(result.reason)
}

describe('需求库历史工具', () => {
  it('缺少 id 时明确报错', async () => {
    const result = await tool.execute({}, {})
    expect(result.ok).toBe(false)
    expect(result.text).toContain('id is required')
  })

  it('条目无历史时返回 false', async () => {
    const result = await tool.execute({ id: 'missing' }, {})
    expect(result.ok).toBe(false)
  })

  it('列出多个版本及变更理由', async () => {
    publish('第一版', '建立')
    publish('第二版', '修订')
    const result = await tool.execute({ id: 'a.b' }, {})
    expect(result.ok).toBe(true)
    const data = result.data as { versions?: Array<{ changeReason?: string }> }
    expect(data.versions?.length).toBe(2)
    expect(data.versions?.[1]?.changeReason).toBe('修订')
  })

  it('指定 from/to 时返回差异摘要', async () => {
    publish('第一版', '建立')
    publish('第二版', '修订')
    const result = await tool.execute({ id: 'a.b', from: 1, to: 2 }, {})
    expect(result.ok).toBe(true)
    const data = result.data as { summary?: { changed?: boolean } }
    expect(data.summary?.changed).toBe(true)
  })

  it('版本不存在时返回失败而不是抛错', async () => {
    publish('第一版', '建立')
    const result = await tool.execute({ id: 'a.b', from: 1, to: 99 }, {})
    expect(result.ok).toBe(false)
  })
})
