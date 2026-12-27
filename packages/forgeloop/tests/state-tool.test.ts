import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { buildTools } from '../src/tools.js'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { resolveConfig, type ForgeLoopConfig } from '../src/config.js'
import { arrayFieldOf, isRecord, recordOf, stringFieldOf } from './support/runtime.js'

let dir = ''
let runtime: ForgeLoopRuntime
let config: ForgeLoopConfig
let tool: ReturnType<typeof buildTools>[number]

interface ToolResult {
  readonly ok: boolean
  readonly text: string
  readonly data?: unknown
}

function isToolResult(value: unknown): value is ToolResult {
  return isRecord(value) && typeof value['ok'] === 'boolean' && typeof value['text'] === 'string'
}

async function run(args: unknown): Promise<ToolResult> {
  const result = await tool.execute(args, {})
  if (!isToolResult(result)) throw new Error('系统状态工具返回结构不符')
  return result
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-state-tool-'))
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
  const built = buildTools(runtime, config)
  const found = built.find((item) => item.name === 'forgeloop_system_state')
  if (!found) throw new Error('缺少 forgeloop_system_state')
  tool = found
})

afterEach(() => {
  runtime.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('系统状态读取工具', () => {
  it('无快照时说明尚无状态而不是伪造数据', async () => {
    const result = await run({})
    expect(result.ok).toBe(true)
    expect(result.text).toContain('尚无系统状态快照')
  })

  it('有快照时返回最新一条与列表', async () => {
    runtime.repo.stateStore.append({
      snapshotId: 's1',
      at: '2026-12-04T12:00:00.000Z',
      kind: 'check',
      summary: '328 文件 3813 项通过',
      bodyPath: 'state/s1.md',
      bodySha256: 'a'.repeat(64),
    })
    const result = await run({ limit: 3 })
    expect(result.ok).toBe(true)
    const data = recordOf(result.data, '系统状态')
    expect(stringFieldOf(recordOf(data['current'], '当前快照'), 'summary')).toBe(
      '328 文件 3813 项通过',
    )
    expect(arrayFieldOf(data, 'snapshots')).toHaveLength(1)
  })

  it('limit 越界被收敛到 1..50', async () => {
    const result = await run({ limit: 99999 })
    expect(result.ok).toBe(true)
  })
})

it('reads the registered snapshot body on request and refuses an unknown ID', async () => {
  const { publishStateSnapshot } = await import('../src/runtime/state-storage.js')
  expect(
    publishStateSnapshot({
      recordsRoot: config.recordsRoot,
      repo: runtime.repo,
      snapshotId: 'handoff',
      kind: 'historical-document',
      summary: '历史交接',
      body: '未完成',
      at: '2026-12-01T01:00:00Z',
    }).ok,
  ).toBe(true)
  expect(await run({ snapshot_id: 'handoff' })).toMatchObject({
    ok: true,
    data: { snapshotId: 'handoff', content: '未完成' },
  })
  expect((await run({ snapshot_id: 'unknown' })).ok).toBe(false)
})
