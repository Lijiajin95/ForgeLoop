import { describe, expect, it } from 'vitest'
import { parseTaskPlanDraft } from '../src/domain/task-plan.js'

const context = {
  requirementId: 'req-1',
  project: 'forgeloop',
  planVersion: 1,
  requirementVersion: 1,
  now: '2026-10-23T00:00:00.000Z',
}

function rawTask(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    task_id: 't1',
    goal: '完成 t1',
    files: ['docs/t1.md'],
    acceptance: 't1 存在',
    test_command: ['node', '-e', 'process.exit(0)'],
    depends_on: [],
    ...overrides,
  }
}

function draft(overrides: Record<string, unknown> = {}): unknown {
  return { tasks: [rawTask(overrides)] }
}

describe('task plan submission gate', () => {
  it('keeps camelCase task fields', () => {
    const plan = parseTaskPlanDraft(
      {
        tasks: [
          {
            taskId: 'camel',
            goal: '完成 camel',
            files: ['docs/camel.md'],
            acceptance: 'camel 存在',
            testCommand: ['node', '-e', 'process.exit(0)'],
            dependsOn: ['base'],
            limits: { limit_seconds: 60, max_failure_rounds: 1 },
          },
          {
            taskId: 'base',
            goal: '完成 base',
            files: ['docs/base.md'],
            acceptance: 'base 存在',
            testCommand: ['node', '-e', 'process.exit(0)'],
            dependsOn: [],
            limits: { limit_seconds: 60, max_failure_rounds: 1 },
          },
        ],
      },
      context,
    )
    expect(plan.tasks[0]?.taskId).toBe('camel')
    expect(plan.tasks[0]?.testCommand).toEqual(['node', '-e', 'process.exit(0)'])
    expect(plan.tasks[0]?.dependsOn).toEqual(['base'])
  })

  it('rejects an empty technical solution approach', () => {
    expect(() =>
      parseTaskPlanDraft(
        {
          tasks: [rawTask()],
          technical_solution: { summary: 's', approach: [], risks: [] },
        },
        context,
      ),
    ).toThrow('technical_solution.approach')
  })

  it('rejects a task whose command equals the full suite after trimming', () => {
    expect(() =>
      parseTaskPlanDraft(draft({ test_command: [' pnpm ', ' test '] }), {
        ...context,
        fullSuiteCommand: ['pnpm', 'test'],
      }),
    ).toThrow('全量命令')
  })

  it('rejects a task whose command equals a spaced full suite', () => {
    expect(() =>
      parseTaskPlanDraft(draft(), {
        ...context,
        fullSuiteCommand: [' node ', ' -e ', ' process.exit(0) '],
      }),
    ).toThrow('全量命令')
  })

  it('does not treat a shorter command as the full suite', () => {
    expect(() =>
      parseTaskPlanDraft(draft({ test_command: ['pnpm'] }), {
        ...context,
        fullSuiteCommand: ['pnpm', 'test'],
      }),
    ).not.toThrow()
  })

  it('does not treat a same-length different command as the full suite', () => {
    expect(() =>
      parseTaskPlanDraft(draft({ test_command: ['pnpm', 'build'] }), {
        ...context,
        fullSuiteCommand: ['pnpm', 'test'],
      }),
    ).not.toThrow()
  })

  it('ignores an empty or whitespace-only full suite', () => {
    for (const fullSuiteCommand of [[], ['  '], ['', ' ']]) {
      expect(() => parseTaskPlanDraft(draft(), { ...context, fullSuiteCommand })).not.toThrow()
    }
  })

  it('accepts an executable path containing spaces when no full suite is configured', () => {
    expect(() =>
      parseTaskPlanDraft(draft({ test_command: ['./Stryker was here'] }), context),
    ).not.toThrow()
  })

  it('reports the offending task identity and command', () => {
    expect(() =>
      parseTaskPlanDraft(draft(), {
        ...context,
        fullSuiteCommand: ['node', '-e', 'process.exit(0)'],
      }),
    ).toThrow(/t1.*process.exit/)
  })
})

it('rejects complete shell commands masquerading as argv before scheduling', () => {
  expect(() =>
    parseTaskPlanDraft(
      draft({ test_command: ['npm run build:client --workspace forgeloop-dsh', 'npm run test'] }),
      context,
    ),
  ).toThrow(/argv/)
  expect(
    parseTaskPlanDraft(
      draft({ test_command: ['npm', 'run', 'test', '--', 'file with spaces'] }),
      context,
    ).tasks[0]?.testCommand[4],
  ).toBe('file with spaces')
})
