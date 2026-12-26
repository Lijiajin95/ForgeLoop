import { expect, it } from 'vitest'
import { buildTaskFailureAdvice } from '../src/domain/failure-advice.js'
import { validateOpsCatalog, actionArgv, type OpsAction } from '../src/domain/ops.js'
import { parseDeploymentToolResult } from '../src/domain/deployment.js'
import {
  validatePlanModuleDependencies,
  validateExceptionMarkers,
} from '../src/domain/verification.js'
import { classifyVerificationFailure } from '../src/domain/verification-failure.js'
import { analysisSpecOf, classifySpecChange, validateSpec } from '../src/domain/spec.js'

it('keeps repeated contract evidence unique while taking only the first explicit scope violation', () => {
  const input = { state: 'failed', reason: 'invalid', files: [], remainingRounds: 2 }
  expect(
    buildTaskFailureAdvice({
      ...input,
      testLogTail: '[contracts] modules: billing, orders\n[contracts] modules：billing、pricing',
    })?.scope,
  ).toEqual(['billing', 'orders', 'pricing'])
  expect(
    buildTaskFailureAdvice({
      ...input,
      reason: '改动越出批准文件清单：a.ts,b.ts；改动越出批准文件清单：c.ts',
    })?.scope,
  ).toEqual(['a.ts', 'b.ts'])
  expect(buildTaskFailureAdvice(input)?.scope).toEqual([])
})
it('rejects malformed JSON and preserves missing-field errors for valid tool payloads', () => {
  expect(() => parseDeploymentToolResult(' ')).toThrow('工具没有输出')
  expect(() => parseDeploymentToolResult('{"ok":')).toThrow(/^工具输出不是 JSON：.+/)
  expect(() => parseDeploymentToolResult('{"ok":true}')).toThrow('工具输出缺少 state')
})
it('keeps an unknown placeholder out of execution even if a legacy command can still be formatted', () => {
  const action: OpsAction = {
    id: 'reset',
    command: ['node', '--mode={mode}', '--zone={zone}'],
    resourceId: 'web',
    verifyCheckId: 'up',
    timeoutSeconds: 1,
    auto: false,
    params: [{ name: 'mode', values: ['soft'] }],
  }
  const config = {
    resources: [{ id: 'web', label: 'Web', kind: 'app' as const }],
    checks: [
      {
        id: 'up',
        resourceId: 'web',
        severity: 'major' as const,
        timeoutSeconds: 1,
        command: ['node', '-v'],
      },
    ],
    actions: [action],
  }
  expect(() => validateOpsCatalog(config)).toThrow('未声明的参数 {zone}')
  expect(actionArgv(action, { mode: 'soft' })).toEqual(['node', '--mode=soft', '--zone='])
  expect(() => actionArgv(action, {})).toThrow('缺少参数：mode')
})
it('extracts module names in rule order and exception codes once, retaining separate marker sources', () => {
  const scenario = {
    scenario: 'invoice',
    required: true,
    method: 'shell',
    acceptanceCriterion: 'invoice unavailable',
    checks: [
      {
        label: 'test',
        argv: [
          'node',
          '-e',
          "import('later'); require('first'); import a from '@org/checkout/file'; require('first')",
        ],
        expectedOutput: '',
        expectFailure: false,
      },
    ],
  }
  const plan = { scenarios: [scenario] }
  expect(validatePlanModuleDependencies(plan, { dependencies: [] })).toEqual(
    ['first', '@org/checkout', 'later'].map(
      (x) => '测试方案命令依赖未安装的模块：' + x + '（test）',
    ),
  )
  const issues = validateExceptionMarkers(['输出 ERROR_A 并提示 `ERROR_B`'], plan)
  expect(issues).toHaveLength(2)
  expect(issues[0]).toContain('包含 ERROR_B')
  expect(issues[1]).toContain('包含 ERROR_A')
})
it('uses at most 200 output characters when the launcher reports no exit code', () => {
  const run = {
    label: 'invoice',
    argv: ['node', 'verify.js'],
    output: 'x'.repeat(205),
    aborted: false,
    timedOut: false,
    durationMs: 10,
    exitCode: null,
  }
  const result = classifyVerificationFailure({ blocking: [], commandRuns: [run] })
  expect(result.evidence).toEqual(['invoice: ' + 'x'.repeat(200)])
  expect(result.kind).toBe('environment_error')
})
it('normalizes document anchors independently and reports changes in business group order', () => {
  const point = {
    id: 'BP-8',
    basis: 'project_convention' as const,
    source: 'docs/project.md#section#part',
    actor: 'buyer',
    trigger: 'pay',
    behavior: 'invoice',
    rules: [],
    exceptions: { status: 'assessed' as const, items: [], reason: '' },
  }
  const item = { id: 'AC-1', pointIds: ['BP-8'], given: 'paid', when: 'pay', then: 'sent' }
  const ref = {
    id: 'REF-1',
    kind: 'project_doc' as const,
    locator: 'docs/terms.md#invoices',
    excerpt: 'policy',
    version: 'v1',
    pointIds: ['BP-8'],
    acceptanceIds: ['AC-1'],
  }
  const spec = analysisSpecOf({
    businessPoints: [point],
    acceptanceItems: [item],
    references: [ref],
  })
  const validate = (doc: string) =>
    validateSpec({
      spec,
      inputKind: 'requirement',
      complete: false,
      projectDocExists: (name) => name === 'docs/project.md' || name === doc,
    })
  expect(() => validate('docs/terms.md')).not.toThrow()
  expect(() => validate('docs/wrong.md')).toThrow('项目文档不存在或不可读')
  const next = {
    ...spec,
    points: [{ ...point, behavior: 'changed' }],
    references: [],
    acceptance: [{ ...item, then: 'visible' }],
  }
  expect(classifySpecChange(spec, next)).toEqual({
    kind: 'invalid',
    changed: ['BP-8', 'AC-1', 'REF-1'],
  })
})
