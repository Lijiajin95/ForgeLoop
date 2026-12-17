import { describe, expect, it } from 'vitest'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'

describe('task run heartbeat', () => {
  it('does not resurrect a delivered task run with late activity', () => {
    const repo = new Repository(Database.open(':memory:'))
    repo.recordTaskRun({
      requirementId: 'req-heartbeat',
      planVersion: 1,
      taskId: 'watchdog-detail',
      state: 'delivered',
      reason: '',
      executedSeconds: 0,
      updatedAt: '2026-12-17T03:50:31.294Z',
    })
    repo.heartbeatTaskRun({
      requirementId: 'req-heartbeat',
      planVersion: 1,
      taskId: 'watchdog-detail',
      reason: '执行步骤 1',
      updatedAt: '2026-12-17T03:50:32.000Z',
    })
    expect(repo.taskRuns('req-heartbeat', 1)[0]?.state).toBe('delivered')
  })

  it('still records the latest activity while the task run is running', () => {
    const repo = new Repository(Database.open(':memory:'))
    repo.recordTaskRun({
      requirementId: 'req-active',
      planVersion: 1,
      taskId: 'a',
      state: 'running',
      reason: '研发 Agent 工作中',
      executedSeconds: 0,
      updatedAt: '2026-12-17T03:00:00.000Z',
    })
    repo.heartbeatTaskRun({
      requirementId: 'req-active',
      planVersion: 1,
      taskId: 'a',
      reason: '执行步骤 2',
      updatedAt: '2026-12-17T03:00:05.000Z',
    })
    const run = repo.taskRuns('req-active', 1)[0]
    expect(run?.state).toBe('running')
    expect(run?.reason).toBe('执行步骤 2')
  })
})
