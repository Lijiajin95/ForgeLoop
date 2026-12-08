import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { Coordinator } from '../src/runtime/coordinator.js'
import { resolveConfig } from '../src/config.js'

let dir = ''
let runtime: ForgeLoopRuntime
let coordinator: Coordinator | undefined

function make(opsEnabled: boolean): ForgeLoopRuntime {
  const config = resolveConfig(
    {
      project: 'observable',
      projectPath: dir,
      recordsRoot: join(dir, '.forgeloop'),
      pollSeconds: 3600,
      autoAdvance: false,
      ops: opsEnabled
        ? {
            enabled: true,
            monitor: { enabled: true },
            resources: [{ id: 'disk', kind: 'host' }],
            checks: [
              {
                id: 'disk-pressure',
                resourceId: 'disk',
                command: ['echo', 'ok'],
                intervalSeconds: 3600,
                severity: 'major',
              },
            ],
          }
        : { enabled: false },
      agent: { provider: '', model: '', timeoutSeconds: 30 },
    },
    dir,
  )
  return new ForgeLoopRuntime({ ctx: {}, config })
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-ops-facts-timer-'))
})

afterEach(async () => {
  await coordinator?.stop()
  coordinator = undefined
  runtime.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('运维事实定时器跟随 ops 开关', () => {
  it('运维开启时启动即采集一次，写出 ops-facts 快照', async () => {
    runtime = make(true)
    coordinator = new Coordinator({ runtime, pollSeconds: 3600 })
    coordinator.start()
    expect(await waitForOpsFacts(runtime)).toBe(true)
  })

  it('运维关闭时不采集任何 ops-facts 快照', async () => {
    runtime = make(false)
    coordinator = new Coordinator({ runtime, pollSeconds: 3600 })
    coordinator.start()
    expect(await waitForOpsFacts(runtime)).toBe(false)
  })
})

async function waitForOpsFacts(instance: ForgeLoopRuntime): Promise<boolean> {
  const deadline = Date.now() + 6000
  while (Date.now() < deadline) {
    if (instance.repo.stateStore.list(50).some((row) => row.snapshotId.startsWith('ops-facts-')))
      return true
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  return false
}
