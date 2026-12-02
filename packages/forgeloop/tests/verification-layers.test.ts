import { describe, expect, it } from 'vitest'
import { parseTaskPlanDraft } from '../src/domain/task-plan.js'

const context = {
  requirementId: 'req-1',
  project: 'forgeloop',
  planVersion: 1,
  requirementVersion: 1,
  now: '2026-12-02T00:00:00.000Z',
}

function plan(testCommand: string[]): unknown {
  return {
    tasks: [
      {
        task_id: 'task-1',
        goal: '完成改动',
        files: ['docs/a.md'],
        acceptance: '文档存在',
        test_command: testCommand,
        depends_on: [],
      },
    ],
  }
}

describe('task plan verification layering', () => {
  it('rejects a task that runs the commit-gate full command', () => {
    expect(() =>
      parseTaskPlanDraft(plan(['make', 'commit-check']), {
        ...context,
        fullSuiteCommand: ['make', 'commit-check'],
      }),
    ).toThrowError(
      '任务 task-1 的测试命令等于提交门全量命令 ["make","commit-check"]；研发阶段只能跑定向测试，全量命令只在提交门执行',
    )
  })

  it('compares the command after trimming and dropping empty parts', () => {
    expect(() =>
      parseTaskPlanDraft(plan([' make ', 'commit-check']), {
        ...context,
        fullSuiteCommand: ['make', 'commit-check'],
      }),
    ).toThrowError('任务 task-1 的测试命令等于提交门全量命令')
  })

  it('accepts a targeted test command', () => {
    const parsed = parseTaskPlanDraft(plan(['npx', 'vitest', 'run', 'tests/a.test.ts']), {
      ...context,
      fullSuiteCommand: ['make', 'commit-check'],
    })
    expect(parsed.tasks[0]?.testCommand).toEqual(['npx', 'vitest', 'run', 'tests/a.test.ts'])
  })

  it('accepts any command when no full suite command is configured', () => {
    const parsed = parseTaskPlanDraft(plan(['make', 'commit-check']), context)
    expect(parsed.tasks[0]?.testCommand).toEqual(['make', 'commit-check'])
  })

  it('ignores an empty full suite command', () => {
    const parsed = parseTaskPlanDraft(plan(['make', 'commit-check']), {
      ...context,
      fullSuiteCommand: [],
    })
    expect(parsed.tasks[0]?.testCommand).toEqual(['make', 'commit-check'])
  })
})
