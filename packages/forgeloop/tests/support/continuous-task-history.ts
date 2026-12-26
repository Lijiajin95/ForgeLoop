import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { evidenceDir } from '../../src/config.js'
import type { ForgeLoopRuntime } from '../../src/runtime/service.js'

export function seedPriorTaskFailures(runtime: ForgeLoopRuntime, reqId: string) {
  const dir = evidenceDir(runtime.config, reqId, 1, 'a')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'formal-test.log'),
    'omit-this-prefix' + ' '.repeat(2100) + 'specific final error',
  )
  runtime.repo.recordTaskRun({
    requirementId: reqId,
    taskId: 'a',
    planVersion: 1,
    state: 'failed',
    reason: '',
    executedSeconds: 1,
    updatedAt: runtime.now(),
  })
  for (const n of [1, 2, 3]) {
    runtime.repo.recordFailureRound(reqId, {
      roundId: 'a-failure-' + n,
      stage: 'formal_test',
      summary: 'prior error ' + n,
      occurredAt: new Date(Date.now() + n).toISOString(),
    })
  }
}
