import { expect, it } from 'vitest'
import {
  DELIVERED_TASK_STATES,
  planRequirementVersion,
  taskRunCounts,
} from '../../../scripts/ts/real-self-snapshot.ts'

it('counts delivered runs of the latest plan version as completed', () => {
  const runs = [
    { planVersion: 1, state: 'delivered' },
    { planVersion: 2, state: 'delivered' },
    { planVersion: 2, state: 'running' },
    { planVersion: 2, state: 'delivered' },
  ]
  expect(taskRunCounts(runs, 2)).toEqual({ total: 3, completed: 2 })
})

it('does not treat completed or failed runs as a delivered success', () => {
  expect(
    taskRunCounts(
      [
        { planVersion: 1, state: 'delivered' },
        { planVersion: 1, state: 'completed' },
        { planVersion: 1, state: 'failed' },
        { planVersion: 1, state: 'blocked' },
      ],
      1,
    ),
  ).toEqual({ total: 4, completed: 1 })
})

it('reports zero when the requirement has no plan version yet', () => {
  expect(taskRunCounts([{ planVersion: 1, state: 'delivered' }], 0)).toEqual({
    total: 0,
    completed: 0,
  })
  expect(taskRunCounts([], 0)).toEqual({ total: 0, completed: 0 })
})

it('treats delivered as the only success terminal, matching the runtime task states', () => {
  expect([...DELIVERED_TASK_STATES].sort()).toEqual(['delivered'])
})

it('reads the requirement version bound to a task plan and falls back to zero', () => {
  expect(planRequirementVersion('{"requirement_version":3,"tasks":[]}')).toBe(3)
  expect(planRequirementVersion('')).toBe(0)
  expect(planRequirementVersion('not-json')).toBe(0)
  expect(planRequirementVersion('{"tasks":[]}')).toBe(0)
})
