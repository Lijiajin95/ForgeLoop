import { describe, expect, it } from 'vitest'
import {
  authorizePlan,
  bindAuthorization,
  executionOrder,
  parseTaskPlanDraft,
} from '../src/domain/task-plan.js'
import { FAILURE_FORMAL_TEST, GrantLedger, type FailureRound } from '../src/domain/counting.js'
import { ExecutionBudget } from '../src/domain/limits.js'
import { GrantExhaustedError, MalformedError, RuleViolationError } from '../src/domain/errors.js'
import { requireValue } from './support/runtime.js'

const context = {
  requirementId: 'req-1',
  project: 'forgeloop',
  planVersion: 1,
  requirementVersion: 1,
  now: '2026-10-22T00:00:00.000Z',
}

function planPayload() {
  return {
    tasks: [
      {
        task_id: 'a',
        goal: 'first',
        files: ['packages/forgeloop/src/a.ts'],
        acceptance: 'works',
        test_command: ['node', '--test'],
      },
      {
        task_id: 'b',
        goal: 'second',
        files: ['packages/forgeloop/src/b.ts'],
        acceptance: 'works',
        test_command: ['node', '--test'],
        depends_on: ['a'],
      },
    ],
  }
}

describe('task plan rules', () => {
  it('accepts an actionable plan and computes topological order', () => {
    const plan = parseTaskPlanDraft(planPayload(), context)
    expect(executionOrder(plan)).toEqual(['a', 'b'])
  })

  it('accepts a single-task plan without dependencies', () => {
    const payload = { tasks: [planPayload().tasks[0]] }
    expect(parseTaskPlanDraft(payload, context).tasks).toHaveLength(1)
  })

  it('accepts a multi-task plan without dependencies', () => {
    const payload = {
      tasks: [planPayload().tasks[0], { ...planPayload().tasks[1], depends_on: [] }],
    }
    expect(parseTaskPlanDraft(payload, context).tasks.map((task) => task.dependsOn)).toEqual([
      [],
      [],
    ])
  })

  it('rejects unknown dependencies and cycles', () => {
    const missing = planPayload()
    requireValue(missing.tasks[1]).depends_on = ['nope']
    expect(() => parseTaskPlanDraft(missing, context)).toThrow(/不存在/)

    const cyclic = planPayload()
    requireValue(cyclic.tasks[0]).depends_on = ['b']
    expect(() => parseTaskPlanDraft(cyclic, context)).toThrow(/环/)
  })

  it('rejects absolute or escaping file paths', () => {
    const absolute = planPayload()
    requireValue(absolute.tasks[0]).files = ['/etc/passwd']
    expect(() => parseTaskPlanDraft(absolute, context)).toThrow(/相对路径/)

    const escaping = planPayload()
    requireValue(escaping.tasks[0]).files = ['../outside.ts']
    expect(() => parseTaskPlanDraft(escaping, context)).toThrow(/越出/)
  })

  it('rejects a plan that carries its own authorization source', () => {
    const base = planPayload()
    const payload = {
      tasks: [
        { ...requireValue(base.tasks[0]), authorization_source: 'plan-approval:fake' },
        base.tasks[1],
      ],
    }
    expect(() => parseTaskPlanDraft(payload, context)).toThrow(MalformedError)
  })

  it('binds only to a matching approval and derives the source', () => {
    const plan = parseTaskPlanDraft(planPayload(), context)
    expect(authorizePlan(plan, null).status).toBe('missing')
    expect(
      authorizePlan(plan, {
        requirementId: 'req-2',
        planVersion: 1,
        approvedBy: 'owner',
        approvedAt: 'now',
        source: 'cmd',
      }).status,
    ).toBe('stale')
    const approval = {
      requirementId: 'req-1',
      planVersion: 1,
      approvedBy: 'owner',
      approvedAt: 'now',
      source: 'cmd',
    }
    expect(authorizePlan(plan, approval).status).toBe('approved')
    const bound = bindAuthorization(plan, approval)
    expect(
      bound.tasks.every((task) => task.authorizationSource === 'plan-approval:req-1:v1:owner'),
    ).toBe(true)
    expect(() => bindAuthorization(plan, { ...approval, planVersion: 2 })).toThrow(
      RuleViolationError,
    )
  })
})

describe('failure rounds and grants', () => {
  const round = (id: string): FailureRound => ({
    roundId: id,
    stage: FAILURE_FORMAL_TEST,
    summary: 'failed',
    occurredAt: 'now',
  })

  it('counts each round once and stops at the grant quota', () => {
    const ledger = new GrantLedger(1)
    expect(ledger.recordFailure(round('r1')).recorded).toBe(true)
    expect(ledger.recordFailure(round('r1')).recorded).toBe(false)
    ledger.recordFailure(round('r2'))
    ledger.recordFailure(round('r3'))
    expect(ledger.awaitingGrantDecision).toBe(true)
    expect(() => ledger.recordFailure(round('r4'))).toThrow(GrantExhaustedError)

    ledger.appendGrant()
    expect(ledger.grantCount).toBe(2)
    expect(ledger.cumulativeFailures).toBe(3)
    expect(ledger.recordFailure(round('r4')).recorded).toBe(true)
  })

  it('rejects a ledger whose failures exceed its grants', () => {
    expect(() => new GrantLedger(1, [round('a'), round('b'), round('c'), round('d')])).toThrow(
      /超过/,
    )
  })

  it('keeps recording failures without waiting for a grant when rounds are unlimited', () => {
    const ledger = new GrantLedger(1, [], -1)
    for (let index = 0; index < 10; index += 1) {
      expect(ledger.recordFailure(round(`u${index}`)).recorded).toBe(true)
    }
    expect(ledger.cumulativeFailures).toBe(10)
    expect(ledger.remainingInCurrentGrant).toBe(Number.POSITIVE_INFINITY)
    expect(ledger.canRecordFailure).toBe(true)
    expect(ledger.awaitingGrantDecision).toBe(false)
  })

  it('rejects zero or other negative rounds per grant', () => {
    expect(() => new GrantLedger(1, [], 0)).toThrow(/-1 或正整数/)
    expect(() => new GrantLedger(1, [], -2)).toThrow(/-1 或正整数/)
  })
})

describe('execution budget', () => {
  it('charges only execution time and stops starting new actions when exhausted', () => {
    const budget = new ExecutionBudget(10)
    expect(budget.canStartAction()).toBe(true)
    budget.charge(10)
    expect(budget.exhausted).toBe(true)
    expect(budget.canStartAction()).toBe(false)
    expect(() => {
      budget.charge(-1)
    }).toThrow(RuleViolationError)
    budget.extend(20)
    expect(budget.canStartAction()).toBe(true)
  })

  it('rejects an extension that does not exceed consumed time', () => {
    const budget = new ExecutionBudget(10, 8)
    expect(() => {
      budget.extend(8)
    }).toThrow(/必须大于/)
  })
})
