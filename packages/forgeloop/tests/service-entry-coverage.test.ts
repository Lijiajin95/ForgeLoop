import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { resolveConfig } from '../src/config.js'
import { stringFieldOf } from './support/runtime.js'

let dir = ''
let runtime: ForgeLoopRuntime

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-coverage-fns-'))
  const config = resolveConfig(
    {
      project: 'coverage-fns',
      projectPath: dir,
      recordsRoot: join(dir, '.forgeloop'),
      pollSeconds: 3600,
      owner: 'owner',
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
    },
    dir,
  )
  runtime = new ForgeLoopRuntime({ ctx: {}, config })
})

afterEach(() => {
  runtime.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('runtime entry functions', () => {
  it('queues plan requests through the public entry and fails closed without analysis', () => {
    expect(
      runtime.requestOperation({
        reqId: 'req-missing',
        action: 'plan',
        by: 'owner',
        source: 'test',
      }),
    ).toMatchObject({ ok: false, code: 'not_found' })
    const submitted = runtime.submit({ text: '覆盖运行时入口', by: 'owner', source: 'test' })
    const reqId = stringFieldOf(submitted.data, 'reqId')
    expect(
      runtime.requestOperation({ reqId, action: 'plan', by: 'owner', source: 'test' }),
    ).toMatchObject({ ok: false, code: 'analysis_missing' })
  })

  it('reports unlimited failure rounds and runs an ops tick', async () => {
    expect(runtime.remainingFailureRounds('any')).toBe(Number.POSITIVE_INFINITY)
    const tick = await runtime.opsTick()
    expect(tick).toBeDefined()
  })
})
