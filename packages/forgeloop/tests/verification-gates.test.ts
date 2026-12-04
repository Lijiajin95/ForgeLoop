import { describe, expect, it } from 'vitest'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { VerificationCheckRegistry } from '../src/runtime/verification-checks.js'
import type { VerificationControlSpec } from '../src/domain/verification-controls.js'
import { sha256OfText } from '../src/domain/delivery.js'
import type { SelfVerificationReport } from '../src/domain/self-verification.js'
import { parseRequirementVerificationPlan } from '../src/domain/verification.js'
import { resolveConfig } from '../src/config.js'
import { asyncResult } from './support/runtime.js'

/**
 * 连续推进的验证门禁：同版测试材料、对照有效性、会话身份与符号链接越界。
 * 这些用例只通过测试工具的公开入口观察结果，不复制内部实现。
 */

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-gates-'))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir })
  writeFileSync(join(dir, 'README.md'), 'fixture\n')
  execFileSync('git', ['add', '-A'], { cwd: dir })
  execFileSync('git', ['commit', '-qm', 'base'], { cwd: dir })
  return dir
}

const planText = JSON.stringify({
  scenarios: [
    {
      scenario: '交付文档',
      acceptance_criterion: '文档包含标记',
      method: '读取 verification/input.txt',
      required: true,
      checks: [
        {
          label: 'read-input',
          argv: [
            'node',
            '-e',
            "const fs=require('node:fs');const t=fs.readFileSync('verification/input.txt','utf8');if(!t.includes('ok')){console.error('marker-missing');process.exit(1)}console.log('marker-ok')",
          ],
          expected_output: 'marker-ok',
        },
      ],
    },
  ],
})

function harness(
  options: {
    workspace?: string
    formalTest?: ConstructorParameters<typeof VerificationCheckRegistry>[0]['formalTest']
  } = {},
) {
  const dir = options.workspace ?? project()
  const registry = new VerificationCheckRegistry({
    ctx: {},
    config: resolveConfig({}, dir),
    formalTest:
      options.formalTest ??
      (async (request) => {
        const { spawn } = await import('node:child_process')
        return await new Promise((resolve) => {
          const child = spawn(request.argv[0] ?? '', request.argv.slice(1), {
            cwd: request.cwd,
            env: process.env,
          })
          let output = ''
          child.stdout.on('data', (chunk) => (output += String(chunk)))
          child.stderr.on('data', (chunk) => (output += String(chunk)))
          child.on('close', (code) => {
            mkdirSync(join(request.logPath, '..'), { recursive: true })
            writeFileSync(request.logPath, output)
            resolve({
              exitCode: code,
              timedOut: false,
              aborted: false,
              logPath: request.logPath,
              logSha256: sha256OfText(output),
              durationMs: 1,
              output,
            })
          })
        })
      }),
    now: () => '2026-11-06T00:00:00.000Z',
  })
  const reqId = 'req-gates'
  mkdirSync(join(dir, 'verification'), { recursive: true })
  writeFileSync(join(dir, 'verification/input.txt'), 'ok\n')
  const handle = registry.activate({
    reqId,
    candidateSha256: 'a'.repeat(64),
    workspace: dir,
    dir: join(dir, '.attempt-1'),
    head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim(),
    plan: parseRequirementVerificationPlan(planText),
    signal: new AbortController().signal,
    timeoutMs: 30_000,
    sessionId: 'session-verify',
    attemptId: 'attempt-1',
  })
  return { dir, registry, reqId, handle }
}

const control = (patch = 'verification/controls/fault.patch'): VerificationControlSpec => ({
  label: 'read-input',
  patch,
  expectedFailureOutput: 'marker-missing',
})

describe('verification material freeze', () => {
  it('blocks a control when the positive script changed after the green run', async () => {
    const { dir, registry, reqId, handle } = harness()
    expect((await registry.run(reqId, 'read-input', { sessionId: 'session-verify' })).ok).toBe(true)
    // 换掉同一 label 使用的脚本/输入，再执行对照。
    writeFileSync(join(dir, 'verification/input.txt'), 'changed\n')
    mkdirSync(join(dir, 'verification/controls'), { recursive: true })
    writeFileSync(
      join(dir, 'verification/controls/fault.patch'),
      'diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-fixture\n+broken\n',
    )
    const outcome = await registry.executeControls(reqId, handle.token, {
      commands: [{ label: 'read-input', argv: ['node', '-e', '0'] }],
      controls: [control()],
    })
    expect(outcome?.issues.join('；')).toContain('测试材料在正向执行后发生变化')
    handle.release()
  })

  it('rejects a control that leaves the command without an exit code', async () => {
    const {
      dir,
      registry,
      reqId,
      handle: initial,
    } = harness({
      formalTest: (request) =>
        asyncResult(() => ({
          exitCode: null,
          timedOut: false,
          aborted: false,
          logPath: request.logPath,
          logSha256: sha256OfText('marker-missing'),
          durationMs: 1,
          output: 'marker-missing',
        })),
    })
    initial.release()
    mkdirSync(join(dir, 'verification/controls'), { recursive: true })
    writeFileSync(
      join(dir, 'verification/controls/fault.patch'),
      'diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-fixture\n+broken\n',
    )
    const handle = registry.activate({
      reqId,
      candidateSha256: 'b'.repeat(64),
      workspace: dir,
      dir: mkdtempSync(join(tmpdir(), 'forgeloop-attempt-')),
      head: 'head',
      plan: parseRequirementVerificationPlan(planText),
      signal: new AbortController().signal,
      timeoutMs: 1000,
      sessionId: 'session-null',
    })
    const outcome = await registry.writeControl(
      reqId,
      {
        label: 'read-input',
        patch:
          'diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-fixture\n+broken\n',
        expectedFailureOutput: 'marker-missing',
      },
      { sessionId: 'session-null' },
    )
    expect(outcome.ok).toBe(false)
    expect(outcome.text).toContain('没有取得退出码')
    handle.release()
  })
})

describe('verification tool identity and path confinement', () => {
  it('rejects calls from another verification session', async () => {
    const { registry, reqId, handle } = harness()
    const outcome = await registry.run(reqId, 'read-input', { sessionId: 'other-session' })
    expect(outcome.ok).toBe(false)
    expect(outcome.text).toContain('测试会话不一致')
    handle.release()
  })

  it('rejects material writes that escape through a symlink', () =>
    asyncResult(() => {
      const { dir, registry, reqId, handle } = harness()
      const outside = mkdtempSync(join(tmpdir(), 'forgeloop-outside-'))
      symlinkSync(outside, join(dir, 'verification/link'))
      const outcome = registry.writeMaterial(
        reqId,
        { path: 'verification/link/escape.js', content: 'x' },
        { sessionId: 'session-verify' },
      )
      expect(outcome.ok).toBe(false)
      expect(outcome.text).toContain('符号链接')
      expect(existsSync(join(outside, 'escape.js'))).toBe(false)
      expect(lstatSync(join(dir, 'verification/link')).isSymbolicLink()).toBe(true)
      handle.release()
      rmSync(outside, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
    }))
})

describe('self-verification diff gate', () => {
  const report = (overrides: Partial<SelfVerificationReport> = {}): SelfVerificationReport => ({
    mode: 'self',
    risk: 'low',
    whiteBox: ['npm test'],
    blackBox: [],
    redGreen: {
      required: false,
      failingBefore: false,
      passingAfter: false,
      evidence: '',
      failingCommand: '',
      baselineIdentity: '',
      failingExitCode: null,
      failingLog: '',
      passingCommand: '',
      fixedIdentity: '',
      passingExitCode: null,
      passingLog: '',
    },
    reason: '',
    ...overrides,
  })

  it('allows documentation-only changes and blocks code changes without low-risk evidence', async () => {
    const { changedPathsFromDiff, selfModeAllowedByDiff } =
      await import('../src/domain/self-verification.js')
    expect(changedPathsFromDiff('diff --git a/docs/a.md b/docs/a.md\n')).toEqual(['docs/a.md'])
    expect(
      selfModeAllowedByDiff({ paths: ['docs/a.md'], reports: [report({ risk: 'unknown' })] }).ok,
    ).toBe(true)
    expect(
      selfModeAllowedByDiff({ paths: ['src/a.ts'], reports: [report({ risk: 'unknown' })] }),
    ).toMatchObject({ ok: false })
    expect(
      selfModeAllowedByDiff({ paths: ['src/a.ts'], reports: [report({ risk: 'high' })] }).ok,
    ).toBe(false)
    expect(
      selfModeAllowedByDiff({
        paths: ['src/a.ts'],
        reports: [report({ whiteBox: [], blackBox: [] })],
      }).ok,
    ).toBe(false)
    expect(selfModeAllowedByDiff({ paths: ['src/a.ts'], reports: [report()] }).ok).toBe(true)
  })
})

describe('verification check categories', () => {
  it('defaults to acceptance and requires acceptance evidence on required scenarios', async () => {
    const { parseRequirementVerificationPlan, validateRequirementVerificationPlan } =
      await import('../src/domain/verification.js')
    const plan = parseRequirementVerificationPlan(
      JSON.stringify({
        scenarios: [
          {
            scenario: '完成改动',
            acceptance_criterion: '可观察',
            method: '运行命令',
            required: true,
            checks: [{ label: 'ok', argv: ['node', '-e', '0'] }],
          },
          {
            scenario: '回归',
            acceptance_criterion: '不回归',
            method: '运行回归',
            required: true,
            checks: [{ label: 'reg', argv: ['node', '-e', '0'], category: 'regression' }],
          },
        ],
      }),
    )
    expect(plan.scenarios[0]?.checks?.[0]?.category).toBe('acceptance')
    expect(plan.scenarios[1]?.checks?.[0]?.category).toBe('regression')
    const noAcceptance = parseRequirementVerificationPlan(
      JSON.stringify({
        scenarios: [
          {
            scenario: '完成改动',
            acceptance_criterion: '可观察',
            method: '运行命令',
            required: true,
            checks: [{ label: 'ok', argv: ['node', '-e', '0'], category: 'regression' }],
          },
        ],
      }),
    )
    const issues = validateRequirementVerificationPlan(
      { scenarios: ['完成改动'], acceptanceCriteria: ['可观察'] },
      noAcceptance,
    )
    expect(issues.join('；')).toContain('缺少本次验收（acceptance）')
  })
})

describe('design-stage validation', () => {
  it('does not require command markers before execution preparation', async () => {
    const { parseRequirementVerificationPlan, validateRequirementVerificationPlan } =
      await import('../src/domain/verification.js')
    const exception = '文档缺少标记时，检查命令输出 missing 并以非零状态退出。'
    const plan = parseRequirementVerificationPlan(
      JSON.stringify({
        scenarios: [
          {
            scenario: '生成文档',
            acceptance_criterion: '文档包含标记',
            method: `创建文档并检查标记；${exception}`,
            required: true,
            checks: [],
          },
        ],
      }),
    )
    const issues = validateRequirementVerificationPlan(
      {
        scenarios: ['生成文档'],
        acceptanceCriteria: ['文档包含标记'],
        exceptions: [exception],
      },
      plan,
    )
    expect(issues.join('；')).not.toContain('异常标记断言')
  })
})

describe('prepared plan validation', () => {
  it('allows a required regression scenario without forcing acceptance on every scenario', async () => {
    const { parseRequirementVerificationPlan, validateRequirementVerificationPlan } =
      await import('../src/domain/verification.js')
    const plan = parseRequirementVerificationPlan(
      JSON.stringify({
        scenarios: [
          {
            scenario: '生成文档',
            acceptance_criterion: '文档包含标记',
            method: '运行命令',
            required: true,
            checks: [{ label: 'ok', argv: ['node', '-e', '0'] }],
          },
          {
            scenario: '回归：只改目标文件',
            acceptance_criterion: '不修改其他文件',
            method: '检查变更范围',
            required: true,
            checks: [{ label: 'scope', argv: ['node', '-e', '0'], category: 'regression' }],
          },
        ],
      }),
    )
    const issues = validateRequirementVerificationPlan(
      {
        scenarios: ['生成文档', '回归：只改目标文件'],
        acceptanceCriteria: ['文档包含标记', '不修改其他文件'],
      },
      plan,
    )
    expect(issues.join('；')).not.toContain('必过场景缺少本次验收')
  })

  it('does not require temp-dir tokens when the command runs a verification script', async () => {
    const { parseRequirementVerificationPlan, validateRequirementVerificationPlan } =
      await import('../src/domain/verification.js')
    const exception = '文档缺少标记时，检查命令输出 missing 并以非零状态退出。'
    const plan = parseRequirementVerificationPlan(
      JSON.stringify({
        scenarios: [
          {
            scenario: '生成文档',
            acceptance_criterion: '文档包含标记',
            method: `创建文档并检查标记；${exception}`,
            required: true,
            checks: [
              {
                label: 'missing-in-temp',
                argv: ['node', 'verification/check-marker.js'],
                expected_output: 'missing',
              },
            ],
          },
        ],
      }),
    )
    const issues = validateRequirementVerificationPlan(
      {
        scenarios: ['生成文档'],
        acceptanceCriteria: ['文档包含标记'],
        exceptions: [exception],
      },
      plan,
    )
    expect(issues.join('；')).not.toContain('必须自建临时输入')
  })
})

describe('exception marker extraction', () => {
  it('does not treat a quoted input example as a required output marker', async () => {
    const { parseRequirementVerificationPlan, validateRequirementVerificationPlan } =
      await import('../src/domain/verification.js')
    const exception = '非 "ok" 输入（如 "bad"）必须抛出错误且错误信息包含 "missing"。'
    const plan = parseRequirementVerificationPlan(
      JSON.stringify({
        scenarios: [
          {
            scenario: '标记函数',
            acceptance_criterion: '错误输入被拒绝',
            method: `调用 mark；${exception}`,
            required: true,
            checks: [
              {
                label: 'bad-input',
                argv: ['node', 'verification/check-mark.js'],
                expected_output: 'missing',
              },
            ],
          },
        ],
      }),
    )
    const issues = validateRequirementVerificationPlan(
      {
        scenarios: ['标记函数'],
        acceptanceCriteria: ['错误输入被拒绝'],
        exceptions: [exception],
      },
      plan,
    )
    expect(issues.join('；')).not.toContain('异常标记断言')
  })
})

describe('execution preparation response parsing', () => {
  it('uses the last JSON object when the model repeats the design before checks', async () => {
    const { parseRequirementVerificationPlan, parseVerificationCheckPreparation } =
      await import('../src/domain/verification.js')
    const design = parseRequirementVerificationPlan(
      JSON.stringify({
        scenarios: [
          {
            scenario: '生成文档',
            acceptance_criterion: '文档包含标记',
            method: '检查文档',
            required: true,
            checks: [],
          },
        ],
      }),
    )
    const repeatedDesign = JSON.stringify({ scenarios: [] })
    const checks = JSON.stringify({
      scenarios: [
        {
          scenario: '生成文档',
          checks: [
            {
              label: 'doc-check',
              argv: ['node', 'verification/check.js'],
              expected_output: 'ok',
            },
          ],
        },
      ],
    })
    const plan = parseVerificationCheckPreparation(
      `${repeatedDesign}\n${JSON.stringify(design)}\n${checks}`,
      design,
    )
    expect(plan.scenarios[0]?.checks?.[0]?.label).toBe('doc-check')
  })
})

describe('scripted exception assertions', () => {
  it('accepts a verification script that checks the error text internally', async () => {
    const { parseRequirementVerificationPlan, validateRequirementVerificationPlan } =
      await import('../src/domain/verification.js')
    const exception = '输入为空字符串时必须抛出包含 missing 的错误，不能返回成功标识。'
    const plan = parseRequirementVerificationPlan(
      JSON.stringify({
        scenarios: [
          {
            scenario: '边界输入',
            acceptance_criterion: '错误信息包含 missing',
            method: `运行脚本核对；${exception}`,
            required: true,
            checks: [
              {
                label: 'boundary',
                argv: ['node', 'verification/check-boundary.mjs'],
                expected_output: 'boundary ok',
              },
            ],
          },
        ],
      }),
    )
    const issues = validateRequirementVerificationPlan(
      {
        scenarios: ['边界输入'],
        acceptanceCriteria: ['错误信息包含 missing'],
        exceptions: [exception],
      },
      plan,
    )
    expect(issues.join('；')).not.toContain('异常标记断言')
  })
})

describe('black-box error controls', () => {
  it('accepts a passing expect_failure check without a source patch control', async () => {
    const { validateControlCoverage } = await import('../src/domain/verification-controls.js')
    expect(
      validateControlCoverage({
        requiredScenarios: ['错误输入被拒绝'],
        reportScenarios: [
          { scenario: '错误输入被拒绝', status: 'pass', commands: ['invalid-input'] },
        ],
        controls: [],
        negativeLabels: ['invalid-input'],
      }),
    ).toEqual([])
  })
})
