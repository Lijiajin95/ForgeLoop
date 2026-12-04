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
  it('plans tasks through the public entry and fails closed without analysis', async () => {
    const missing = await runtime.planDevTasks('req-missing', undefined)
    expect(missing).toMatchObject({ ok: false, code: 'not_found' })
    const submitted = runtime.submit({ text: '覆盖运行时入口', by: 'owner', source: 'test' })
    const reqId = stringFieldOf(submitted.data, 'reqId')
    const outcome = await runtime.planDevTasks(reqId, undefined)
    expect(outcome.ok).toBe(false)
    expect(outcome.ok).toBe(false)
    expect(outcome.code).toBe('plan_failed')
  })

  it('reports unlimited failure rounds and runs an ops tick', async () => {
    expect(runtime.remainingFailureRounds('any')).toBe(Number.POSITIVE_INFINITY)
    const tick = await runtime.opsTick()
    expect(tick).toBeDefined()
  })
})
