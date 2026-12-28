import { describe, expect, it } from 'vitest'
import { classifyVerificationFailure } from '../src/domain/verification-failure.js'
import type { VerificationCheckRun } from '../src/domain/verification.js'

function run(overrides: Partial<VerificationCheckRun> = {}): VerificationCheckRun {
  return {
    label: 'check-1',
    argv: [],
    exitCode: 0,
    aborted: false,
    timedOut: false,
    durationMs: 0,
    output: '',
    ...overrides,
  }
}

describe('pre-business failure classification', () => {
  it('treats unexecuted plan commands as a test execution error, not an implementation defect', () => {
    const result = classifyVerificationFailure({
      blocking: ['测试 Agent 没有通过工具执行方案中的命令：v4-s1-acceptance-check'],
      commandRuns: [],
    })
    expect(result).toMatchObject({
      kind: 'test_error',
      requiresCodeChange: false,
      evidence: ['方案命令未执行'],
    })
    expect(result.guidance).toContain('同一候选')
  })

  it('keeps unexecuted evidence undetermined when the block is not about the check tool', () => {
    const result = classifyVerificationFailure({
      blocking: ['独立测试流程异常'],
      commandRuns: [],
    })
    expect(result.kind).toBe('undetermined')
  })

  it('treats environment issues as environment errors before anything else', () => {
    const result = classifyVerificationFailure({
      blocking: ['缺少依赖'],
      commandRuns: [run({ exitCode: 1, output: 'AssertionError: expected 1 to be 2' })],
      environmentIssues: ['npm 不可用', ' npm 不可用 '],
    })
    expect(result).toMatchObject({
      kind: 'environment_error',
      requiresCodeChange: false,
      // 环境问题单独成类：blocking 原文会保留在记录里，但归类原因只列环境依据。
      reasons: ['npm 不可用'],
      evidence: ['npm 不可用'],
    })
    expect(result.guidance).toContain('按环境依据复验同一候选')
  })

  it('classifies aborted runs as undetermined with per-run evidence', () => {
    const result = classifyVerificationFailure({
      blocking: [],
      commandRuns: [run({ aborted: true, exitCode: null })],
    })
    expect(result).toMatchObject({
      kind: 'undetermined',
      requiresCodeChange: false,
      reasons: ['测试命令被中止：check-1'],
      evidence: ['check-1（被中止）'],
    })
    expect(result.guidance).toContain('核对现场与副作用')
  })

  it('classifies timeouts before integrity and control issues', () => {
    const result = classifyVerificationFailure({
      blocking: ['场景未通过'],
      commandRuns: [run({ timedOut: true, exitCode: null })],
      integrityIssues: ['候选被改动'],
      controlIssues: ['对照缺失'],
    })
    expect(result).toMatchObject({
      kind: 'undetermined',
      reasons: ['场景未通过', '测试命令超时：check-1'],
      evidence: ['check-1（超时）'],
    })
    expect(result.guidance).toContain('不要求研发改代码')
  })

  it('reports the no-exit-code evidence text for runs without a code', () => {
    const result = classifyVerificationFailure({
      blocking: [],
      commandRuns: [run({ timedOut: true, exitCode: null })],
    })
    expect(result.evidence).toEqual(['check-1（超时）'])
  })

  it('classifies candidate integrity issues as test errors', () => {
    const result = classifyVerificationFailure({
      blocking: ['测试未通过'],
      commandRuns: [run()],
      integrityIssues: ['验证过程修改了候选'],
    })
    expect(result).toMatchObject({
      kind: 'test_error',
      reasons: ['测试未通过', '验证过程修改了候选'],
      evidence: ['验证过程修改了候选'],
    })
    expect(result.guidance).toContain('修正测试材料后在同一候选复验')
  })

  it('classifies missing sensitivity controls as test errors', () => {
    const result = classifyVerificationFailure({
      blocking: [],
      commandRuns: [run()],
      controlIssues: ['必过用例没有对照'],
    })
    expect(result).toMatchObject({
      kind: 'test_error',
      reasons: ['必过用例没有对照'],
      evidence: ['必过用例没有对照'],
    })
    expect(result.guidance).toContain('敏感性对照')
  })

  it('classifies a CommonJS script executed as ESM as a test error', () => {
    const result = classifyVerificationFailure({
      blocking: [],
      commandRuns: [
        run({ exitCode: 1, output: 'ReferenceError: require is not defined in ES module scope' }),
      ],
    })
    expect(result).toMatchObject({
      kind: 'test_error',
      reasons: ['验证脚本自身报错：check-1'],
      evidence: ['check-1（退出码 1）'],
    })
    expect(result.guidance).toContain('把脚本改成工程一致的模块形式')
  })

  it('classifies runs without an exit code as environment errors', () => {
    const result = classifyVerificationFailure({
      blocking: [],
      commandRuns: [run({ exitCode: null, output: 'spawn ENOENT' })],
    })
    expect(result).toMatchObject({
      kind: 'environment_error',
      reasons: ['测试命令未取得退出码：check-1'],
      evidence: ['check-1: spawn ENOENT'],
    })
    expect(result.guidance).toContain('命令无法启动或执行器异常')
  })
})

describe('failed command classification', () => {
  it('treats assertion-shaped failures as implementation defects', () => {
    const result = classifyVerificationFailure({
      blocking: ['测试未通过'],
      commandRuns: [run({ exitCode: 1, output: 'AssertionError: expected 2 to be 3' })],
    })
    expect(result).toMatchObject({ kind: 'implementation_defect', requiresCodeChange: true })
    expect(result.reasons).toEqual(['测试未通过', '业务断言失败：check-1'])
    expect(result.evidence[0]).toContain('check-1（退出码 1）')
    expect(result.guidance).toContain('交回研发定向修复')
  })

  it('keeps non-assertion non-zero exits as undetermined', () => {
    const result = classifyVerificationFailure({
      blocking: [],
      commandRuns: [run({ exitCode: 2, output: 'segment fault' })],
    })
    expect(result).toMatchObject({ kind: 'undetermined', requiresCodeChange: false })
    expect(result.reasons).toEqual(['测试命令非零退出：check-1'])
    expect(result.guidance).toContain('先诊断失败来源')
  })
})

describe('post-business classification', () => {
  it('classifies missing evidence as insufficient evidence', () => {
    const result = classifyVerificationFailure({
      blocking: ['测试未通过'],
      commandRuns: [run()],
      materialIssues: ['缺少测试材料'],
      coverageIssues: ['必过场景未覆盖'],
      evidenceIssues: ['证据无法核对'],
    })
    expect(result).toMatchObject({ kind: 'insufficient_evidence' })
    expect(result.reasons).toEqual(['测试未通过', '缺少测试材料', '必过场景未覆盖', '证据无法核对'])
    expect(result.evidence).toEqual(['缺少测试材料', '必过场景未覆盖', '证据无法核对'])
  })

  it('asks for observations when scenarios failed without command evidence', () => {
    const result = classifyVerificationFailure({
      blocking: [],
      commandRuns: [run()],
      failedScenarios: ['主路径', '异常路径'],
    })
    expect(result).toMatchObject({ kind: 'insufficient_evidence' })
    expect(result.reasons).toEqual(['场景未通过：主路径', '场景未通过：异常路径'])
    expect(result.evidence).toEqual(['主路径', '异常路径'])
    expect(result.guidance).toContain('先补齐观测')
  })

  it('routes requirement disputes to the business review rule', () => {
    for (const text of ['需求歧义：是否允许匿名', '验收标准不清', '目标冲突', '需所有者决定']) {
      const result = classifyVerificationFailure({ blocking: [text], commandRuns: [run()] })
      expect(result).toMatchObject({ kind: 'requirement_dispute', requiresCodeChange: false })
      expect(result.evidence).toEqual([text])
      expect(result.guidance).toContain('Agent 不得自行改写需求')
    }
  })

  it('falls back to undetermined with the blocking reasons', () => {
    const result = classifyVerificationFailure({
      blocking: [' 报告缺少结论 ', '报告缺少结论'],
      commandRuns: [run()],
    })
    expect(result).toMatchObject({ kind: 'undetermined', requiresCodeChange: false })
    expect(result.reasons).toEqual(['报告缺少结论'])
    expect(result.evidence).toEqual(['报告缺少结论'])
    expect(result.guidance).toContain('不以重跑直到通过作为放行依据')
  })
})

describe('dogfood attribution regressions', () => {
  it('treats the original full-suite failure as a command filter error, not an implementation defect', () => {
    const output = [
      ' ✓ tests/autonomy-deployment.test.ts (5 tests) 1ms',
      'stderr | tests/coordinator-transient-retry.test.ts > transient retry',
      'ERROR [forgeloop] 执行异常：spawn npm ENOENT；按失败收口，可重新执行',
      ' ✓ tests/coordinator-stall.test.ts (10 tests) 5ms',
      ' ❯ tests/scenario-workspace.test.ts (2 tests | 1 failed) 84ms',
      '   × applies a fuzzy patch through the fallback and removes the temporary patch 12ms',
      '',
      ' Failed Tests 1 ',
      ' FAIL  tests/scenario-workspace.test.ts > workspace runtime boundaries > applies a fuzzy patch through the fallback',
      'AssertionError: expected false to be true // Object.is equality',
      '',
      ' Test Files  1 failed | 531 passed (532)',
      '      Tests  1 failed | 6474 passed | 2 skipped (6477)',
      '[ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL] forgeloop-dsh@0.0.2 test: `vitest run -- tests/coordinator-stall.test.ts` Exit status 1',
    ].join('\n')
    const result = classifyVerificationFailure({
      blocking: ['测试命令失败：s1-progress-stall-tests（退出码 1）'],
      commandRuns: [
        run({
          label: 's1-progress-stall-tests',
          argv: [
            'pnpm',
            '--filter',
            'forgeloop-dsh',
            'run',
            'test',
            '--',
            'tests/coordinator-stall.test.ts',
          ],
          exitCode: 1,
          output,
        }),
      ],
    })
    expect(result).toMatchObject({ kind: 'test_error', requiresCodeChange: false })
    expect(result.reasons.join('；')).toContain('tests/scenario-workspace.test.ts')
    expect(result.reasons.join('；')).toContain('tests/coordinator-stall.test.ts')
    expect(result.guidance).toContain('不要求研发改代码')
  })

  it('classifies a missing external dependency as an environment error with checkable evidence', () => {
    const output = [
      ' ❯ tests/fuzzy.test.ts (1 test | 1 failed) 12ms',
      '   × applies a fuzzy patch through the fallback',
      '',
      ' Failed Tests 1 ',
      ' FAIL  tests/fuzzy.test.ts > workspace runtime boundaries > applies a fuzzy patch through the fallback',
      'Error: spawn patch ENOENT',
    ].join('\n')
    const result = classifyVerificationFailure({
      blocking: ['测试命令失败：fuzzy（退出码 1）'],
      commandRuns: [
        run({
          label: 'fuzzy',
          argv: ['node', '--test', 'tests/fuzzy.test.ts'],
          exitCode: 1,
          output,
        }),
      ],
    })
    expect(result).toMatchObject({ kind: 'environment_error', requiresCodeChange: false })
    expect(result.evidence.join('；')).toContain('spawn patch ENOENT')
    expect(result.guidance).toContain('恢复')
    expect(result.guidance).toContain('同一候选')
  })

  it('keeps a real business assertion an implementation defect when unrelated env text appears', () => {
    const output = [
      ' ✓ tests/other.test.ts (1 test) 2ms',
      'stderr | tests/other.test.ts > still runs',
      'ERROR [forgeloop] 执行异常：spawn npm ENOENT；按失败收口，可重新执行',
      ' ❯ tests/coordinator-stall.test.ts (10 tests | 1 failed) 20ms',
      '   × identifies stalled requests',
      '',
      ' Failed Tests 1 ',
      ' FAIL  tests/coordinator-stall.test.ts > stall closeout > identifies stalled requests',
      'AssertionError: expected 1 to be 2',
    ].join('\n')
    const result = classifyVerificationFailure({
      blocking: ['测试命令失败：targeted（退出码 1）'],
      commandRuns: [
        run({
          label: 'targeted',
          argv: [
            'pnpm',
            '--filter',
            'forgeloop-dsh',
            'run',
            'test',
            'tests/coordinator-stall.test.ts',
          ],
          exitCode: 1,
          output,
        }),
      ],
    })
    expect(result).toMatchObject({ kind: 'implementation_defect', requiresCodeChange: true })
    expect(result.evidence.join('；')).toContain('AssertionError: expected 1 to be 2')
  })

  it('keeps a real defect visible when another failed command has an environment failure', () => {
    const result = classifyVerificationFailure({
      blocking: ['测试命令失败：env（退出码 127）', '测试命令失败：real（退出码 1）'],
      commandRuns: [
        run({
          label: 'env',
          exitCode: 127,
          output: 'sh: 1: patch: not found',
        }),
        run({
          label: 'real',
          exitCode: 1,
          output: 'AssertionError: expected 2 to be 3',
        }),
      ],
    })
    expect(result).toMatchObject({ kind: 'implementation_defect', requiresCodeChange: true })
    expect(result.evidence.join('；')).toContain('patch: not found')
    expect(result.evidence.join('；')).toContain('AssertionError: expected 2 to be 3')
  })

  it('blocks instead of blaming the environment when another failed command is unexplained', () => {
    const result = classifyVerificationFailure({
      blocking: ['测试命令失败：env（退出码 127）', '测试命令失败：crash（退出码 2）'],
      commandRuns: [
        run({ label: 'env', exitCode: 127, output: 'sh: 1: patch: not found' }),
        run({ label: 'crash', exitCode: 2, output: 'unexpected crash without an assertion' }),
      ],
    })
    expect(result).toMatchObject({ kind: 'undetermined', requiresCodeChange: false })
    expect(result.evidence).toHaveLength(2)
    expect(result.evidence.join('；')).toContain('patch: not found')
    expect(result.evidence.join('；')).toContain('unexpected crash without an assertion')
  })

  it('does not mask a real assertion behind a command that never got an exit code', () => {
    const result = classifyVerificationFailure({
      blocking: ['测试命令未取得退出码：launch', '测试命令失败：real'],
      commandRuns: [
        run({ label: 'launch', exitCode: null, output: 'spawn node ENOENT' }),
        run({ label: 'real', exitCode: 1, output: 'AssertionError: expected 2 to be 3' }),
      ],
    })
    expect(result).toMatchObject({ kind: 'implementation_defect', requiresCodeChange: true })
    expect(result.evidence.join('；')).toContain('AssertionError: expected 2 to be 3')
  })

  it('extracts a standalone FAIL region and truncates oversized failure evidence', () => {
    const output = 'FAIL tests/long.test.ts > very long case\nAssertionError: ' + 'x'.repeat(600)
    const result = classifyVerificationFailure({
      blocking: [],
      commandRuns: [run({ exitCode: 1, output })],
    })
    expect(result).toMatchObject({ kind: 'implementation_defect', requiresCodeChange: true })
    expect(result.evidence[0]).toContain('FAIL tests/long.test.ts')
    expect(result.evidence[0]?.length).toBeLessThan(430)
  })

  it('ignores a directory argument after a test flag and reads file filters separately', () => {
    const skipped = classifyVerificationFailure({
      blocking: [],
      commandRuns: [
        run({
          argv: ['pnpm', 'run', 'test', '-t', 'tests/sub', 'tests/target.test.ts'],
          exitCode: 1,
          output: 'FAIL tests/other.test.ts > unrelated\nAssertionError: expected 1 to be 2',
        }),
      ],
    })
    expect(skipped).toMatchObject({ kind: 'test_error', requiresCodeChange: false })
    expect(skipped.reasons.join('；')).toContain('tests/target.test.ts')
  })

  it('matches file filters inside directory targets with and without a trailing slash', () => {
    for (const [target, file] of [
      ['tests/sub', 'tests/sub/a.test.ts'],
      ['tests/sub/', 'tests/sub/a.test.ts'],
      ['tests/sub', 'packages/x/tests/sub/a.test.ts'],
    ] as const) {
      const result = classifyVerificationFailure({
        blocking: [],
        commandRuns: [
          run({
            argv: ['pnpm', 'run', 'test', target],
            exitCode: 1,
            output: `FAIL ${file} > case\nAssertionError: expected 1 to be 2`,
          }),
        ],
      })
      expect(result.kind, `${target} ${file}`).toBe('implementation_defect')
    }
    const unrelated = classifyVerificationFailure({
      blocking: [],
      commandRuns: [
        run({
          argv: ['pnpm', 'run', 'test', 'tests/sub'],
          exitCode: 1,
          output: 'FAIL tests/other.test.ts > case\nAssertionError: expected 1 to be 2',
        }),
      ],
    })
    expect(unrelated.kind).toBe('test_error')
  })

  it('treats a targeted run without listed failures as an ordinary failure', () => {
    const result = classifyVerificationFailure({
      blocking: [],
      commandRuns: [
        run({
          argv: ['pnpm', 'run', 'test', 'tests/target.test.ts'],
          exitCode: 1,
          output: 'AssertionError: expected 1 to be 2',
        }),
      ],
    })
    expect(result.kind).toBe('implementation_defect')
  })

  it('stays undetermined when a no-exit command is mixed with an unexplained crash', () => {
    const result = classifyVerificationFailure({
      blocking: ['launch', 'crash'],
      commandRuns: [
        run({ label: 'launch', exitCode: null, output: 'spawn node ENOENT' }),
        run({ label: 'crash', exitCode: 2, output: 'segment fault' }),
      ],
    })
    expect(result).toMatchObject({ kind: 'undetermined', requiresCodeChange: false })
    expect(result.evidence.join('；')).toContain('segment fault')
  })
})
