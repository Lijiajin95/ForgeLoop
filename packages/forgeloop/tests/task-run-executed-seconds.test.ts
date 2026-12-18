import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from '../src/config.js'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { TASK_RUN_DELIVERED, TASK_RUN_FAILED, TASK_RUN_RUNNING } from '../src/domain/status.js'
import type { PlannedTask, TaskPlan } from '../src/domain/task-plan.js'

const REQ = 'req-executed-seconds'
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const task: PlannedTask = {
  taskId: 't1',
  goal: '记录真实任务用时',
  files: ['src/a.ts'],
  acceptance: '任务运行记录包含非零耗时',
  testCommand: ['node', '-e', 'process.exit(0)'],
  dependsOn: [],
  limits: { limitSeconds: -1, maxFailureRounds: -1 },
  authorizationSource: 'test',
}

const plan: TaskPlan = {
  taskPlanId: 'plan-executed-seconds',
  requirementId: REQ,
  project: 'demo',
  planVersion: 1,
  requirementVersion: 1,
  tasks: [task],
  createdAt: '2026-12-18T10:00:00.000Z',
}

function setup(): { runtime: ForgeLoopRuntime; clock: Date } {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-executed-seconds-'))
  dirs.push(dir)
  const config = resolveConfig(
    { project: 'demo', projectPath: dir, recordsRoot: join(dir, '.forgeloop') },
    dir,
  )
  const clock = new Date('2026-12-18T10:00:00.000Z')
  return { runtime: new ForgeLoopRuntime({ ctx: {}, config, now: () => clock }), clock }
}

describe('task run executed seconds', () => {
  it('records the elapsed wall time of a delivered task attempt', () => {
    const { runtime, clock } = setup()

    runtime['recordRun'](REQ, plan, task, { state: TASK_RUN_RUNNING, reason: '' })
    clock.setTime(clock.getTime() + 7_500)
    runtime['recordRun'](REQ, plan, task, { state: TASK_RUN_DELIVERED, reason: '' })

    expect(runtime.repo.taskRuns(REQ, 1)[0]?.executedSeconds).toBe(8)
  })

  it('accumulates attempts but does not count the idle gap between them', () => {
    const { runtime, clock } = setup()

    runtime['recordRun'](REQ, plan, task, { state: TASK_RUN_RUNNING, reason: '' })
    clock.setTime(clock.getTime() + 4_000)
    runtime['recordRun'](REQ, plan, task, { state: TASK_RUN_FAILED, reason: '自验失败' })
    clock.setTime(clock.getTime() + 600_000)
    runtime['recordRun'](REQ, plan, task, { state: TASK_RUN_RUNNING, reason: '' })
    clock.setTime(clock.getTime() + 3_000)
    runtime['recordRun'](REQ, plan, task, { state: TASK_RUN_DELIVERED, reason: '' })

    expect(runtime.repo.taskRuns(REQ, 1)[0]?.executedSeconds).toBe(7)
  })
})
