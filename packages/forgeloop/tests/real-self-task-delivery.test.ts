import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from '../src/records/db.js'
import {
  currentPlanTasksDelivered,
  successorAdvanceSettled,
} from '../../../scripts/ts/real-self-task-delivery.ts'

let dir = ''
let database: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-task-delivery-'))
  database = Database.open(join(dir, 'records.sqlite'))
})

afterEach(() => {
  database.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function version(value: number): void {
  database.handle
    .prepare(
      'INSERT INTO requirement_versions (req_id, version, text, created_at) VALUES (?,?,?,?)',
    )
    .run('req-1', value, `需求 v${value}`, '2026-12-18T00:00:00.000Z')
}

function plan(planVersion: number, requirementVersion: number, taskIds: string[]): void {
  const payload = JSON.stringify({
    requirement_version: requirementVersion,
    tasks: taskIds.map((taskId) => ({ task_id: taskId })),
  })
  database.handle
    .prepare(
      'INSERT INTO requirement_task_plans (req_id, plan_version, task_plan_id, plan, created_at) VALUES (?,?,?,?,?)',
    )
    .run('req-1', planVersion, `plan-${planVersion}`, payload, '2026-12-18T00:00:00.000Z')
}

function run(planVersion: number, taskId: string, state: string): void {
  database.handle
    .prepare(
      'INSERT INTO requirement_task_runs (req_id, plan_version, task_id, state, reason, executed_seconds, updated_at) VALUES (?,?,?,?,?,?,?)',
    )
    .run('req-1', planVersion, taskId, state, '', 0, '2026-12-18T00:00:00.000Z')
}

function delivered(): boolean {
  return currentPlanTasksDelivered(database.handle, 'req-1')
}

describe('current plan task delivery', () => {
  it('accepts a current plan whose every task is delivered', () => {
    version(1)
    plan(1, 1, ['t1', 't2'])
    run(1, 't1', 'delivered')
    run(1, 't2', 'delivered')
    expect(delivered()).toBe(true)
  })

  it('ignores superseded plan runs left behind by an earlier plan', () => {
    version(1)
    version(2)
    plan(1, 1, ['t1'])
    run(1, 't1', 'failed')
    plan(2, 2, ['t1'])
    run(2, 't1', 'delivered')
    expect(delivered()).toBe(true)
  })

  it('does not accept delivered rows of a superseded plan when the current plan has no runs', () => {
    version(1)
    version(2)
    plan(1, 1, ['t1'])
    run(1, 't1', 'delivered')
    plan(2, 2, ['t1'])
    expect(delivered()).toBe(false)
  })

  it('requires every task of the current plan to be delivered', () => {
    version(1)
    plan(1, 1, ['t1', 't2'])
    run(1, 't1', 'delivered')
    expect(delivered()).toBe(false)
  })

  it('rejects completed, which is not a legal task run state', () => {
    version(1)
    plan(1, 1, ['t1'])
    run(1, 't1', 'completed')
    expect(delivered()).toBe(false)
  })

  it('requires the plan to bind the current requirement version', () => {
    version(1)
    version(2)
    plan(1, 1, ['t1'])
    run(1, 't1', 'delivered')
    expect(delivered()).toBe(false)
  })

  it('returns false without a plan or without task runs', () => {
    version(1)
    expect(delivered()).toBe(false)
    plan(1, 1, ['t1'])
    expect(delivered()).toBe(false)
  })
})

describe('successor advance settlement', () => {
  it('is only settled after the latest advance action is done', () => {
    const path = join(dir, 'actions.sqlite')
    const db = new DatabaseSync(path)
    try {
      db.exec('CREATE TABLE actions (action_id TEXT, task_id TEXT, node TEXT, state TEXT)')
      db.prepare('INSERT INTO actions VALUES (?,?,?,?)').run('a1', 'req-1', 'advance', 'started')
      expect(successorAdvanceSettled(path, 'req-1')).toBe(false)
      db.prepare('INSERT INTO actions VALUES (?,?,?,?)').run('a2', 'req-1', 'advance', 'done')
      expect(successorAdvanceSettled(path, 'req-1')).toBe(true)
    } finally {
      db.close()
    }
  })

  it('treats a requirement without any advance action as settled', () => {
    const path = join(dir, 'empty-actions.sqlite')
    const db = new DatabaseSync(path)
    try {
      db.exec('CREATE TABLE actions (action_id TEXT, task_id TEXT, node TEXT, state TEXT)')
      expect(successorAdvanceSettled(path, 'req-1')).toBe(true)
    } finally {
      db.close()
    }
  })
})
