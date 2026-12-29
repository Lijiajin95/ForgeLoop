import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as workspaceApi from '../src/runtime/workspace.js'
import {
  symlinkSync,
  utimesSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import {
  checkGuidance,
  verificationMaterialsDigest,
  VerificationCheckRegistry,
  type VerificationCheckActivation,
} from '../src/runtime/verification-checks.js'
import {
  judgeVerificationResult,
  parsePlanReview,
  validatePlanCoverage,
  type VerificationCheckPlan,
  type VerificationCheckRun,
  type VerificationPlan,
} from '../src/domain/verification.js'
import type { TestRunRequest, TestRunResult } from '../src/runtime/formal-test.js'
import { sha256OfText } from '../src/domain/delivery.js'
import { resolveConfig, type RawConfig } from '../src/config.js'
import { asyncResult } from './support/runtime.js'
import { arrayFieldOf, parseJsonRecord, recordOf, stringFieldOf } from './support/runtime.js'

const SCENARIO = '任务按依赖完成'
const CRITERION = '两个任务交付且测试通过'

/**
 * 覆盖率门禁补充：测试命令执行上下文的拒绝与留证边界。
 * 只通过注册表的公开方法（run/writeControl/writeMaterial/executeControls/snapshot）
 * 观察工具文本、返回数据与落盘材料；覆盖方案外命令、对照自检回滚、
 * 测试材料越界、候选提交变化与工作区损坏等拒绝路径。
 */

const NOW = '2026-11-06T00:00:00.000Z'
const REQ_ID = 'req-check-cov'

let project = ''
const tempDirs: string[] = []

function outerDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-check-dir-'))
  tempDirs.push(dir)
  return dir
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' })
}

function makeProject(): Promise<string> {
  return asyncResult(() => {
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-check-cov-'))
    git(dir, ['init', '-q'])
    git(dir, ['config', 'user.email', 'test@example.com'])
    git(dir, ['config', 'user.name', 'Test'])
    writeFileSync(join(dir, '.gitignore'), '.forgeloop/\n')
    writeFileSync(join(dir, 'README.md'), 'fixture\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'base'])
    return dir
  })
}

const VALID_PATCH =
  'diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-fixture\n+broken\n'

function planWith(label: string, overrides: Partial<VerificationCheckPlan> = {}): VerificationPlan {
  return {
    scenarios: [
      {
        scenario: '候选按文档交付',
        acceptanceCriterion: '命令输出证明候选可用',
        method: '执行测试命令',
        required: true,
        checks: [
          {
            label,
            argv: ['node', '-e', 'process.exit(0)'],
            expectedOutput: '',
            expectFailure: false,
            ...overrides,
          },
        ],
      },
    ],
  }
}

function testResult(
  request: TestRunRequest,
  overrides: Partial<TestRunResult> = {},
): TestRunResult {
  const output = overrides.output ?? 'verified ok'
  return {
    exitCode: 0,
    timedOut: false,
    aborted: false,
    logPath: request.logPath,
    logSha256: sha256OfText(output),
    durationMs: 1,
    output,
    ...overrides,
  }
}

interface HarnessOptions {
  sessionId?: string
  plan?: VerificationPlan
  workspace?: string
  formalTest?: (request: TestRunRequest) => Promise<TestRunResult> | TestRunResult
  signal?: AbortSignal
  reqId?: string
  dir?: string
  config?: Partial<RawConfig>
}

function harness(options: HarnessOptions = {}) {
  return asyncResult(() => {
    const workspace = options.workspace ?? project
    const plan = options.plan ?? planWith('smoke')
    const formalTest = options.formalTest ?? ((request: TestRunRequest) => testResult(request))
    const registry = new VerificationCheckRegistry({
      ctx: {},
      config: resolveConfig({
        project: 'verification-checks',
        projectPath: workspace,
        recordsRoot: join(workspace, '.forgeloop'),
        owner: 'owner',
        autonomy: { commitCheckCommand: [] },
        logging: { level: 'info' },
        ...options.config,
      }),
      formalTest: (request) => Promise.resolve(formalTest(request)),
      now: () => NOW,
    })
    const reqId = options.reqId ?? REQ_ID
    const activation: VerificationCheckActivation = {
      ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
      reqId,
      candidateSha256: 'a'.repeat(64),
      workspace,
      dir: options.dir ?? join(workspace, '.forgeloop', 'checks'),
      head:
        options.workspace !== undefined
          ? 'b'.repeat(40)
          : git(workspace, ['rev-parse', 'HEAD']).trim(),
      plan,
      signal: options.signal ?? new AbortController().signal,
      timeoutMs: 5_000,
    }
    const handle = registry.activate(activation)
    return { registry, reqId, handle, plan }
  })
}

function controlsLabels(): string[] {
  const controlsPath = join(project, 'verification/controls.json')
  const parsed = parseJsonRecord(readFileSync(controlsPath, 'utf8'))
  return arrayFieldOf(parsed, 'controls').map((control) => stringFieldOf(control, 'label'))
}

function stringListFieldOf(value: unknown, key: string): string[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return []
  const list: unknown = recordOf(value)[key]
  if (!Array.isArray(list)) return []
  const items: string[] = []
  for (const item of list) {
    if (typeof item !== 'string') throw new Error(`字段 ${key} 不是字符串数组`)
    items.push(item)
  }
  return items
}

beforeEach(async () => {
  project = await makeProject()
})

afterEach(() => {
  rmSync(project, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('verification control registration boundaries', () => {
  it('refuses a control for a label outside the plan and an underspecified failure fragment', async () => {
    const { registry, reqId } = await harness({ plan: planWith('read') })

    const unknown = await registry.writeControl(reqId, {
      label: 'missing',
      patch: VALID_PATCH,
      expectedFailureOutput: 'target rule broken',
    })
    expect(unknown.ok).toBe(false)
    expect(unknown.text).toBe('命令 missing 不在当前测试方案中；敏感性对照只能绑定方案里的 label。')

    const short = await registry.writeControl(reqId, {
      label: 'read',
      patch: VALID_PATCH,
      expectedFailureOutput: '  short  ',
    })
    expect(short).toEqual({
      ok: false,
      text: 'expected_failure_output 至少 8 个字符，必须能核对到目标业务规则。',
    })
    expect(existsSync(join(project, 'verification/controls.json'))).toBe(false)
  })

  it('refuses a control patch that does not touch business implementation', async () => {
    const { registry, reqId } = await harness({ plan: planWith('read') })
    const outcome = await registry.writeControl(reqId, {
      label: 'read',
      patch:
        'diff --git a/verification/check.js b/verification/check.js\n--- a/verification/check.js\n+++ b/verification/check.js\n@@ -1 +1 @@\n-old\n+new\n',
      expectedFailureOutput: 'target rule broken',
    })
    expect(outcome.ok).toBe(false)
    expect(outcome.text).toContain('必须触及业务实现')
    expect(existsSync(join(project, 'verification/controls.json'))).toBe(false)
  })

  it('writes and self-checks a control while merging the existing control list', async () => {
    mkdirSync(join(project, 'verification/controls'), { recursive: true })
    writeFileSync(
      join(project, 'verification/controls.json'),
      JSON.stringify({
        controls: [
          {
            label: 'old',
            patch: 'verification/controls/old.patch',
            expected_failure_output: 'old failure evidence',
          },
        ],
      }) + '\n',
      'utf8',
    )
    const { registry, reqId } = await harness({
      plan: planWith('read'),
      dir: outerDir(),
      formalTest: (request) =>
        testResult(request, {
          exitCode: 1,
          output: 'target rule broken: expected fixture, got broken',
        }),
    })
    const written = await registry.writeControl(reqId, {
      label: 'read',
      patch: VALID_PATCH,
      expectedFailureOutput: 'target rule broken',
    })
    expect(written.ok, written.text).toBe(true)
    expect(written.text).toContain('已写入并自检通过敏感性对照 verification/controls/read.patch')
    expect(written.text).toContain('受控副本退出码 1')
    expect(written.data).toEqual({ label: 'read', patch: 'verification/controls/read.patch' })
    expect(controlsLabels()).toEqual(['old', 'read'])
    expect(readFileSync(join(project, 'verification/controls/read.patch'), 'utf8')).toBe(
      VALID_PATCH.trimEnd() + '\n',
    )
  })

  it('records a controlled copy without an exit code instead of claiming success', async () => {
    const { registry, reqId } = await harness({
      plan: planWith('read'),
      dir: outerDir(),
      formalTest: (request) =>
        testResult(request, {
          exitCode: null,
          output: 'target rule broken: executor unavailable',
        }),
    })
    const written = await registry.writeControl(reqId, {
      label: 'read',
      patch: VALID_PATCH,
      expectedFailureOutput: 'target rule broken',
    })
    // 没有退出码不能算自检通过：对照被撤销，并如实报告退出码缺失。
    expect(written.ok, written.text).toBe(false)
    expect(written.text).toContain('敏感性对照没有取得退出码')
    expect(written.text).toContain('受控副本退出码 null')
  })

  it('rolls back a control whose self-check did not fail on the target rule', async () => {
    const { registry, reqId } = await harness({
      plan: planWith('read'),
      dir: outerDir(),
      formalTest: (request) => testResult(request, { exitCode: 1, output: 'unrelated crash' }),
    })
    const outcome = await registry.writeControl(reqId, {
      label: 'read',
      patch: VALID_PATCH,
      expectedFailureOutput: 'target rule broken',
    })
    expect(outcome.ok).toBe(false)
    expect(outcome.text).toContain('对照自检未通过，已撤销本次对照')
    expect(outcome.text).toContain('敏感性对照的失败输出未包含目标业务规则证据')
    expect(outcome.data).toEqual({
      label: 'read',
      issues: ['敏感性对照的失败输出未包含目标业务规则证据：read（预期 target rule broken）'],
    })
    expect(controlsLabels()).toEqual([])
    expect(existsSync(join(project, 'verification/controls/read.patch'))).toBe(false)
  })

  it('refuses the control write when the verification directory cannot be created', async () => {
    writeFileSync(join(project, 'verification'), 'not a directory\n', 'utf8')
    const { registry, reqId } = await harness({ plan: planWith('read') })
    const outcome = await registry.writeControl(reqId, {
      label: 'read',
      patch: VALID_PATCH,
      expectedFailureOutput: 'target rule broken',
    })
    expect(outcome.ok).toBe(false)
    expect(outcome.text).toContain('写入敏感性对照失败：')
  })
})

describe('verification material boundaries', () => {
  it('refuses material outside verification/ and material that overwrites controls', async () => {
    const { registry, reqId } = await harness()
    const outside = registry.writeMaterial(reqId, { path: 'docs/check.js', content: 'x' })
    expect(outside).toEqual({
      ok: false,
      text: '测试材料只能写到 verification/ 下，且不能覆盖 controls/；对照补丁请用敏感性对照工具。',
    })
    const escape = registry.writeMaterial(reqId, {
      path: 'verification/../src/a.ts',
      content: 'x',
    })
    expect(escape.text).toBe(
      '测试材料只能写到 verification/ 下，且不能覆盖 controls/；对照补丁请用敏感性对照工具。',
    )
    const controls = registry.writeMaterial(reqId, {
      path: 'verification/controls/fault.patch',
      content: 'x',
    })
    expect(controls.text).toBe(
      '测试材料只能写到 verification/ 下，且不能覆盖 controls/；对照补丁请用敏感性对照工具。',
    )
    const missing = registry.writeMaterial('req-missing', {
      path: 'verification/a.js',
      content: 'x',
    })
    expect(missing.text).toBe('没有正在进行的验证：req-missing。只有测试会话可以写入测试材料。')
  })

  it('writes nested material under verification/ and reports a failed write', async () => {
    const { registry, reqId } = await harness()
    const written = registry.writeMaterial(reqId, {
      path: '/verification/nested/check.js',
      content: 'console.log("ok")\n',
    })
    expect(written).toEqual({
      ok: true,
      text: '已写入测试材料 verification/nested/check.js。',
      data: { path: 'verification/nested/check.js' },
    })
    expect(readFileSync(join(project, 'verification/nested/check.js'), 'utf8')).toBe(
      'console.log("ok")\n',
    )

    writeFileSync(join(project, 'verification/blocker'), 'file blocks directory\n', 'utf8')
    const failed = registry.writeMaterial(reqId, {
      path: 'verification/blocker/child.js',
      content: 'x',
    })
    expect(failed.ok).toBe(false)
    expect(failed.text).toContain('写入测试材料失败：')
  })
})

describe('verification check execution integrity', () => {
  it('uses a safe log name for a label that is not filesystem friendly', async () => {
    const dir = join(project, '.forgeloop', 'checks')
    const { registry, reqId } = await harness({
      plan: planWith(''),
      dir,
      formalTest: (request) => testResult(request),
    })
    const outcome = await registry.run(reqId, '')
    expect(outcome.ok).toBe(true)
    expect(outcome.data).toMatchObject({
      label: '',
      logPath: join(dir, 'verification-1-check.log'),
    })
    expect(outcome.text).toContain('日志：' + join(dir, 'verification-1-check.log'))
  })

  it('blocks execution when the candidate Git metadata cannot be read', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'forgeloop-not-git-'))
    try {
      const { registry, reqId } = await harness({ workspace: plain, plan: planWith('smoke') })
      const outcome = await registry.run(reqId, 'smoke')
      expect(outcome.ok).toBe(false)
      expect(outcome.text).toBe('候选提交在验证开始后发生变化；本次命令没有执行，验证将被阻断。')
      expect(outcome.data).toMatchObject({
        label: 'smoke',
        integrityIssues: ['无法读取候选提交；测试工作区可能已损坏', '验证期间候选提交发生变化'],
      })
    } finally {
      rmSync(plain, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
    }
  })

  it('flags a candidate commit that moved during the command', async () => {
    const { registry, reqId } = await harness({
      plan: planWith('smoke'),
      formalTest: (request) =>
        asyncResult(() => {
          git(project, ['commit', '-qm', 'moved during verification', '--allow-empty'])
          return testResult(request)
        }),
    })
    const outcome = await registry.run(reqId, 'smoke')
    expect(outcome.ok).toBe(true)
    expect(outcome.data).toMatchObject({
      integrityIssues: ['验证期间候选提交发生变化'],
    })
    expect(outcome.text).toContain('候选完整性告警：验证期间候选提交发生变化')
  })

  it('records a damaged workspace instead of silently accepting the run', async () => {
    const { registry, reqId } = await harness({
      plan: planWith('smoke'),
      formalTest: (request) => {
        rmSync(join(project, '.git'), {
          maxRetries: 10,
          retryDelay: 50,
          recursive: true,
          force: true,
        })
        return testResult(request)
      },
    })
    const outcome = await registry.run(reqId, 'smoke')
    expect(outcome.ok).toBe(true)
    const issues = stringListFieldOf(outcome.data, 'integrityIssues')
    expect(issues).toContain('无法读取候选提交；测试工作区可能已损坏')
    expect(issues.some((issue) => issue.startsWith('无法核对候选完整性：'))).toBe(true)
  })

  it('returns null for controls when the requirement or token no longer matches', async () => {
    const { registry, reqId, handle, plan } = await harness()
    const commands = plan.scenarios.flatMap((scenario) => scenario.checks ?? [])
    expect(
      await registry.executeControls('req-missing', handle.token, { commands, controls: [] }),
    ).toBeNull()
    expect(
      await registry.executeControls(reqId, 'stale-token', { commands, controls: [] }),
    ).toBeNull()
    expect(await registry.executeControls(reqId, handle.token, { commands, controls: [] })).toEqual(
      {
        results: [],
        issues: [],
      },
    )
  })
})

describe('missing verification materials', () => {
  it('fails the command with an actionable message instead of a module resolution error', async () => {
    const plan = planWith('needs-script', { argv: ['node', 'verification/not-written.js'] })
    const built = await harness({ plan })
    const outcome = await built.registry.run(built.reqId, 'needs-script')
    expect(outcome.ok).toBe(false)
    expect(outcome.text).toContain('验证脚本未创建')
    expect(outcome.text).toContain('verification/not-written.js')
    expect(outcome.data).toMatchObject({ executed: false, exitCode: null })
    const runs = built.registry.snapshot(built.reqId, built.handle.token)?.runs ?? []
    expect(runs).toEqual([])
  })

  it('does not claim the command ran when the refusal record cannot be saved', async () => {
    const blocked = join(project, 'blocked-refusal-dir')
    writeFileSync(blocked, 'not a directory\n')
    const built = await harness({
      plan: planWith('blocked-refusal', { argv: ['node', 'verification/not-written.js'] }),
      dir: blocked,
    })

    const outcome = await built.registry.run(built.reqId, 'blocked-refusal')
    expect(outcome.ok).toBe(false)
    expect(outcome.text).toContain('验证脚本未创建')
    expect(outcome.text).toContain('拒绝记录未能保存')
    expect(outcome.data).toMatchObject({
      label: 'blocked-refusal',
      executed: false,
      exitCode: null,
    })
    expect(outcome.data).not.toHaveProperty('logPath')
    const snapshot = built.registry.snapshot(built.reqId, built.handle.token)
    expect(snapshot?.rejections).toContain('验证脚本未创建')
    expect(snapshot?.runs).toEqual([])
  })

  it('refuses a missing negative-control script without recording an executed failure', async () => {
    const plan = planWith('missing-control', {
      argv: ['node', 'verification/counter.mjs'],
      expectFailure: true,
    })
    const built = await harness({ plan })
    const outcome = await built.registry.run(built.reqId, 'missing-control')
    expect(outcome.ok).toBe(false)
    expect(outcome.text).toContain('验证脚本未创建')
    expect(outcome.text).not.toContain('命令已执行')
    expect(outcome.data).toMatchObject({ executed: false, exitCode: null })
    expect(built.registry.snapshot(built.reqId, built.handle.token)?.runs).toEqual([])
  })

  it('resolves missing material paths in multiple arguments and ignores paths outside verification', async () => {
    const plan = planWith('multiple-missing', {
      argv: [
        'node',
        './verification/first.js',
        'verification/../README.md',
        'verification/second.js',
      ],
    })
    const built = await harness({ plan })
    const outcome = await built.registry.run(built.reqId, 'multiple-missing')
    expect(outcome.ok).toBe(false)
    expect(outcome.text).toContain('verification/first.js')
    expect(outcome.text).toContain('verification/second.js')
    expect(outcome.text).not.toContain('README.md')
  })
})

describe('missing verification materials', () => {
  it('does not treat verification/ inside a bash -c script string as a missing material file', async () => {
    const plan = planWith('shell-filter', {
      argv: [
        'bash',
        '-c',
        'test -z "$(git status --porcelain | grep -v verification/)" && echo OK',
      ],
    })
    const built = await harness({ plan })
    await built.registry.run(built.reqId, 'shell-filter')
    const runs = built.registry.snapshot(built.reqId, built.handle.token)?.runs ?? []
    expect(runs[0]?.output).not.toContain('验证脚本未创建')
  })
})

describe('verification layer boundary', () => {
  it('keeps rejected session details out of evidence and accepts the correct session', async () => {
    const { registry, reqId, handle } = await harness({ sessionId: 'valid-session' })
    expect((await registry.run(reqId, 'smoke', { sessionId: 'wrong-session' })).ok).toBe(false)
    const rejected = registry.snapshot(reqId, handle.token)
    expect(rejected?.rejections).toEqual(['会话或验证尝试不匹配'])
    expect(rejected?.runs).toEqual([])
    expect(JSON.stringify(rejected)).not.toContain('wrong-session')
    expect((await registry.run(reqId, 'smoke', { sessionId: 'valid-session' })).ok).toBe(true)
    expect(registry.snapshot(reqId, handle.token)?.runs).toHaveLength(1)
  })

  it('accepts a call whose session matches any supplied identity', async () => {
    const { registry, reqId } = await harness({ sessionId: 'valid-session' })
    const caller = { sessionId: 'child-session', alternateSessionId: 'valid-session' }
    expect((await registry.run(reqId, 'smoke', caller)).ok).toBe(true)
  })

  it('does not block a call that carries a stale attempt id', async () => {
    const { registry, reqId } = await harness({ sessionId: 'valid-session' })
    const caller = { sessionId: 'valid-session', attemptId: 'attempt-1' }
    expect((await registry.run(reqId, 'smoke', caller)).ok).toBe(true)
  })

  it('records only bounded rejection categories for the active attempt', async () => {
    const { registry, reqId, handle } = await harness({ plan: planWith('planned') })
    for (const label of ['private-label-1', 'private-label-2']) {
      expect((await registry.run(reqId, label)).ok).toBe(false)
    }
    const snapshot = registry.snapshot(reqId, handle.token)
    expect(snapshot?.rejections).toEqual(['命令不在方案中'])
    expect(snapshot?.runs).toEqual([])
    expect(JSON.stringify(snapshot)).not.toContain('private-label')
    handle.release()
    expect(registry.snapshot(reqId, handle.token)).toBeNull()
  })

  it('refuses the commit-gate full command while allowing a targeted check', async () => {
    const config = { autonomy: { commitCheckCommand: ['just', 'commit-check'] } }
    const full = await harness({
      plan: planWith('full', { argv: ['just', 'commit-check'] }),
      config,
    })
    const refused = await full.registry.run(full.reqId, 'full')
    expect(refused.ok).toBe(false)
    expect(refused.text).toBe(
      '命令 full 是提交门全量命令，不能在验证阶段执行；请改用定向验收命令。',
    )
    expect(full.registry.snapshot(full.reqId, full.handle.token)?.runs).toEqual([])
    expect(full.registry.snapshot(full.reqId, full.handle.token)?.rejections).toEqual([
      '提交门命令禁止执行',
    ])

    const targeted = await harness({
      plan: planWith('targeted', { argv: ['node', '-e', 'process.exit(0)'] }),
      config,
      reqId: 'req-check-targeted',
    })
    const ran = await targeted.registry.run(targeted.reqId, 'targeted')
    expect(ran.ok, ran.text).toBe(true)
  })
})

describe('coverage acceptance of wording variance', () => {
  it('accepts a plan entry that quotes the analysis text verbatim and adds testable detail', () => {
    const review = parsePlanReview(
      JSON.stringify({
        verdict: 'pass',
        blocking: [],
        findings: [],
        summary: '可进入实现',
        verification_plan: [
          {
            scenario: `${SCENARIO}（覆盖依赖顺序）`,
            acceptance_criterion: `${CRITERION}；并核对两个任务的交付证据`,
            method: '在独立候选上执行测试命令',
            required: true,
          },
        ],
      }),
    )
    expect(
      validatePlanCoverage({ scenarios: [SCENARIO], acceptanceCriteria: [CRITERION] }, review),
    ).toEqual([])
  })

  it('still blocks a plan entry that paraphrases instead of referencing the analysis text', () => {
    const review = parsePlanReview(
      JSON.stringify({
        verdict: 'pass',
        blocking: [],
        findings: [],
        summary: '可进入实现',
        verification_plan: [
          {
            scenario: '依赖按顺序完成',
            acceptance_criterion: '两个任务都交付了',
            method: '在独立候选上执行测试命令',
            required: true,
          },
        ],
      }),
    )
    expect(
      validatePlanCoverage({ scenarios: [SCENARIO], acceptanceCriteria: [CRITERION] }, review),
    ).toEqual([`验证计划缺少业务场景：${SCENARIO}`, `验证计划缺少验收标准：${CRITERION}`])
  })

  it('matches references after collapsing whitespace differences', () => {
    const review = parsePlanReview(
      JSON.stringify({
        verdict: 'pass',
        blocking: [],
        findings: [],
        summary: '可进入实现',
        verification_plan: [
          {
            scenario: '任务按依赖   完成',
            acceptance_criterion: '两个任务交付且测试通过',
            method: '在独立候选上执行测试命令',
            required: true,
          },
        ],
      }),
    )
    expect(
      validatePlanCoverage({ scenarios: [SCENARIO], acceptanceCriteria: [CRITERION] }, review),
    ).toEqual([])
  })
})

describe('verification result judgement', () => {
  const plan: VerificationPlan = {
    scenarios: [
      {
        scenario: SCENARIO,
        acceptanceCriterion: CRITERION,
        method: '运行方案里的命令并核对输出',
        required: true,
        checks: [
          {
            label: 'slow',
            argv: ['node', '-e', 'sleep'],
            expectedOutput: '',
            expectFailure: false,
          },
          {
            label: 'noisy',
            argv: ['node', '-e', 'print'],
            expectedOutput: 'READY',
            expectFailure: false,
          },
        ],
      },
    ],
  }
  const artifact = {
    requirementVersion: 1,
    candidateSha256: 'a'.repeat(64),
    workspace: '/tmp/forgeloop-verification',
  }
  const environment = {
    platform: 'darwin',
    nodeVersion: 'v22.0.0',
    startedAt: '2026-11-02T00:00:00.000Z',
  }
  const finishedAt = '2026-11-02T00:01:00.000Z'
  const run = (over: Partial<VerificationCheckRun>): VerificationCheckRun => ({
    label: 'slow',
    argv: [],
    exitCode: 0,
    timedOut: false,
    aborted: false,
    durationMs: 1,
    output: '',
    ...over,
  })

  it('fails a timed-out command and an output that misses the expected evidence', () => {
    const result = judgeVerificationResult({
      plan,
      artifact,
      environment,
      finishedAt,
      checks: [run({ label: 'slow', timedOut: true }), run({ label: 'noisy', output: 'done' })],
    })
    expect(result.verdict).toBe('failed')
    expect(result.failures).toEqual([
      '测试命令超时：slow',
      '测试命令输出缺少预期片段：noisy（预期 READY）；输出：done',
    ])
  })

  it('fails a missing run, an aborted command, an unknown exit code and an empty scenario', () => {
    const missing = judgeVerificationResult({
      plan,
      artifact,
      environment,
      finishedAt,
      checks: [run({ label: 'noisy', output: 'READY' })],
    })
    expect(missing.failures).toEqual(['缺少测试命令执行结果：slow'])

    const aborted = judgeVerificationResult({
      plan,
      artifact,
      environment,
      finishedAt,
      checks: [run({ label: 'slow', aborted: true }), run({ label: 'noisy', output: 'READY' })],
    })
    expect(aborted.failures).toEqual(['测试命令被中止：slow'])

    const unknown = judgeVerificationResult({
      plan,
      artifact,
      environment,
      finishedAt,
      checks: [run({ label: 'slow', exitCode: null }), run({ label: 'noisy', output: 'READY' })],
    })
    expect(unknown.failures).toEqual(['测试命令失败：slow（退出码 null）'])

    const [firstScenario] = plan.scenarios
    if (!firstScenario) throw new Error('测试方案缺少场景')
    const empty = judgeVerificationResult({
      plan: {
        scenarios: [{ ...firstScenario, checks: [] }],
      },
      artifact,
      environment,
      finishedAt,
      checks: [],
    })
    expect(empty.failures).toEqual([`测试场景没有可执行命令：${SCENARIO}`])
  })
})

function reusePlan(
  checks: readonly { label: string; argv: readonly string[]; expectFailure?: boolean }[],
): VerificationPlan {
  return {
    scenarios: [
      {
        scenario: '相同命令的多个场景断言',
        acceptanceCriterion: '同一只读命令输出被多个场景引用',
        method: '运行同一命令',
        required: true,
        checks: checks.map((check) => ({
          label: check.label,
          argv: check.argv,
          expectedOutput: '',
          expectFailure: check.expectFailure ?? false,
        })),
      },
    ],
  }
}

it('does not dispatch a manually activated context as a runtime plan', async () => {
  const { registry, reqId, handle } = await harness()
  await expect(registry.executePlan(reqId, handle.token)).rejects.toThrow(/不匹配/)
  expect(registry.snapshot(reqId, handle.token)?.runs).toEqual([])
})

describe('verification check input changes', () => {
  it.each(['registration', 'reuse'])(
    'reruns identical checks when ignored inputs could not be listed during %s',
    async (stage) => {
      let count = 0
      const argv = ['node', '--version']
      const { registry, reqId } = await harness({
        plan: reusePlan([
          { label: 'a', argv },
          { label: 'b', argv },
        ]),
        formalTest: (request) => testResult(request, { output: 'run-' + ++count }),
      })
      const list = vi.spyOn(workspaceApi, 'git')
      try {
        if (stage === 'registration') list.mockRejectedValueOnce(new Error('index unavailable'))
        expect((await registry.run(reqId, 'a')).text).toContain('run-1')
        if (stage === 'reuse') list.mockRejectedValueOnce(new Error('index unavailable'))
        const second = await registry.run(reqId, 'b')
        expect(second.data?.['reusedFrom']).toBeUndefined()
        expect(second.text).toContain('run-2')
      } finally {
        list.mockRestore()
      }
    },
  )

  it('rechecks when an ignored input appears after a successful run', async () => {
    writeFileSync(join(project, '.gitignore'), 'ignored.txt\n.forgeloop/\n')
    git(project, ['add', '.gitignore'])
    git(project, ['commit', '-qm', 'declare optional input'])
    const argv = ['node', '-e', "console.log(require('node:fs').existsSync('ignored.txt'))"]
    const { registry, reqId } = await harness({
      plan: reusePlan([
        { label: 'before', argv },
        { label: 'after', argv },
      ]),
      formalTest: (request) =>
        testResult(request, {
          output: execFileSync(process.execPath, argv.slice(1), { cwd: project, encoding: 'utf8' }),
        }),
    })
    expect((await registry.run(reqId, 'before')).text).toContain('false')
    writeFileSync(join(project, 'ignored.txt'), 'input')
    const after = await registry.run(reqId, 'after')
    expect(after.text).toContain('true')
    expect(after.data?.['reusedFrom']).toBeUndefined()
  })

  it('does not cache a command as evidence for materials written while it was running', async () => {
    let count = 0
    const argv = ['node', '--version']
    let published = false
    const { registry, reqId } = await harness({
      plan: reusePlan([
        { label: 'a', argv },
        { label: 'b', argv },
      ]),
      formalTest: (request): TestRunResult => {
        count += 1
        if (count === 1)
          published = registry.writeMaterial(REQ_ID, {
            path: 'verification/data.json',
            content: '{"input":1}',
          }).ok
        return testResult(request, { output: 'observation-' + count })
      },
    })
    expect((await registry.run(reqId, 'a')).text).toContain('observation-1')
    expect(published).toBe(true)
    const after = await registry.run(reqId, 'b')
    expect(after.data?.['reusedFrom']).toBeUndefined()
    expect(after.text).toContain('observation-2')
  })

  it('does not launch the command if the stop signal arrives while reading candidate HEAD', async () => {
    const controller = new AbortController()
    const started = vi.fn((request: TestRunRequest) => testResult(request))
    const { registry, reqId } = await harness({ signal: controller.signal, formalTest: started })
    const actual = workspaceApi.requireGit
    const head = vi.spyOn(workspaceApi, 'requireGit').mockImplementationOnce(async (cwd, args) => {
      const value = await actual(cwd, args)
      controller.abort()
      return value
    })
    try {
      const stopped = await registry.run(reqId, 'smoke')
      expect(started).not.toHaveBeenCalled()
      expect(stopped.data).toMatchObject({ aborted: true, exitCode: null })
    } finally {
      head.mockRestore()
    }
  })
})

describe('verification check result reuse on the real tool path', () => {
  it('rechecks nested verification inputs changed outside the material writer', async () => {
    let runs = 0
    const argv = ['node', '-e', 'process.exit(0)']
    const { registry, reqId } = await harness({
      plan: reusePlan([
        { label: 'a', argv },
        { label: 'b', argv },
      ]),
      formalTest: (request) => testResult(request, { output: 'run-' + String(++runs) }),
    })
    const path = 'verification/group/input.txt'
    expect(registry.writeMaterial(reqId, { path, content: 'v1' }).ok).toBe(true)
    expect((await registry.run(reqId, 'a')).text).toContain('run-1')
    writeFileSync(join(project, path), 'v2')
    const rerun = await registry.run(reqId, 'b')
    expect(rerun.data?.['reusedFrom']).toBeUndefined()
    expect(rerun.text).toContain('run-2')
  })
  it('reuses a successful check result for identical argv in the same attempt', async () => {
    let spawns = 0
    const { registry, reqId, handle } = await harness({
      plan: reusePlan([
        { label: 'first', argv: ['node', '-e', 'process.exit(0)'] },
        { label: 'second', argv: ['node', '-e', 'process.exit(0)'] },
        { label: 'other', argv: ['node', '-e', 'process.exit(0)', 'x'] },
      ]),
      formalTest: (request) => {
        spawns += 1
        return testResult(request, { durationMs: 7 })
      },
    })

    const first = await registry.run(reqId, 'first')
    expect(first.ok).toBe(true)
    expect(spawns).toBe(1)

    const second = await registry.run(reqId, 'second')
    expect(second.ok).toBe(true)
    expect(spawns).toBe(1)
    expect(second.text).toContain('复用')
    expect(second.data?.['reusedFrom']).toBe('first')
    expect(second.data?.['logPath']).toBe(first.data?.['logPath'])

    const snapshot = registry.snapshot(reqId, handle.token)
    expect(snapshot?.runs.map((run) => run.label)).toEqual(['first', 'second'])
    expect(snapshot?.runs[1]?.reusedFrom).toBe('first')

    const other = await registry.run(reqId, 'other')
    expect(other.ok).toBe(true)
    expect(spawns).toBe(2)
  })

  it('does not reuse a failed check or an error control', async () => {
    let spawns = 0
    const { registry, reqId } = await harness({
      plan: reusePlan([
        { label: 'fail-a', argv: ['node', '-e', 'process.exit(1)'] },
        { label: 'fail-b', argv: ['node', '-e', 'process.exit(1)'] },
        { label: 'neg-a', argv: ['node', '-e', 'process.exit(1)'], expectFailure: true },
        { label: 'neg-b', argv: ['node', '-e', 'process.exit(1)'], expectFailure: true },
      ]),
      formalTest: (request) => {
        spawns += 1
        return testResult(request, { exitCode: 1, output: 'failed' })
      },
    })
    await registry.run(reqId, 'fail-a')
    await registry.run(reqId, 'fail-b')
    expect(spawns).toBe(2)
    await registry.run(reqId, 'neg-a')
    await registry.run(reqId, 'neg-b')
    expect(spawns).toBe(4)
  })

  it('does not reuse or report success after the attempt is aborted', async () => {
    let spawns = 0
    const controller = new AbortController()
    const { registry, reqId } = await harness({
      plan: reusePlan([
        { label: 'first', argv: ['node', '-e', 'process.exit(0)'] },
        { label: 'second', argv: ['node', '-e', 'process.exit(0)'] },
      ]),
      signal: controller.signal,
      formalTest: (request) => {
        spawns += 1
        return testResult(request)
      },
    })
    await registry.run(reqId, 'first')
    controller.abort()
    const second = await registry.run(reqId, 'second')
    expect(spawns).toBe(1)
    expect(second.data?.['reusedFrom']).toBeUndefined()
    expect(second.data?.['aborted']).toBe(true)
    const repeat = await registry.run(reqId, 'first')
    expect(repeat.ok).toBe(false)
    expect(spawns).toBe(1)
  })

  it('re-executes after a workspace input change instead of reusing a stale result', async () => {
    writeFileSync(join(project, 'input.txt'), 'v1\n')
    git(project, ['add', '-A'])
    git(project, ['commit', '-qm', 'input'])
    let spawns = 0
    const argv = [
      'node',
      '-e',
      "console.log(require('node:fs').readFileSync('input.txt','utf8').trim())",
    ]
    const { registry, reqId } = await harness({
      plan: reusePlan([
        { label: 'first', argv },
        { label: 'second', argv },
      ]),
      formalTest: (request) => {
        spawns += 1
        const output = execFileSync('node', argv.slice(1), { cwd: project, encoding: 'utf8' })
        return testResult(request, { output })
      },
    })
    const first = await registry.run(reqId, 'first')
    expect(first.ok).toBe(true)
    expect(spawns).toBe(1)
    writeFileSync(join(project, 'input.txt'), 'v2\n')
    const second = await registry.run(reqId, 'second')
    expect(spawns).toBe(2)
    expect(second.data?.['reusedFrom']).toBeUndefined()
    expect(second.text).toContain('v2')
  })

  it('invalidates reuse after new verification material is written', async () => {
    let spawns = 0
    const { registry, reqId } = await harness({
      plan: reusePlan([
        { label: 'first', argv: ['node', '-e', 'process.exit(0)'] },
        { label: 'second', argv: ['node', '-e', 'process.exit(0)'] },
      ]),
      formalTest: (request) => {
        spawns += 1
        return testResult(request)
      },
    })
    await registry.run(reqId, 'first')
    const written = registry.writeMaterial(reqId, {
      path: 'verification/extra.cjs',
      content: 'console.log(1)\n',
    })
    expect(written.ok).toBe(true)
    await registry.run(reqId, 'second')
    expect(spawns).toBe(2)
  })

  it('does not reuse a result after a git-ignored input file changes', async () => {
    writeFileSync(join(project, '.gitignore'), '.forgeloop/\nignored.txt\n')
    writeFileSync(join(project, 'ignored.txt'), 'A\n')
    utimesSync(join(project, 'ignored.txt'), 1700000000, 1700000000)
    git(project, ['add', '.gitignore'])
    git(project, ['commit', '-qm', 'ignore input'])
    let spawns = 0
    const argv = [
      'node',
      '-e',
      "console.log(require('node:fs').readFileSync('ignored.txt','utf8').trim())",
    ]
    const { registry, reqId } = await harness({
      plan: reusePlan([
        { label: 'first', argv },
        { label: 'second', argv },
      ]),
      formalTest: (request) => {
        spawns += 1
        const output = execFileSync('node', argv.slice(1), { cwd: project, encoding: 'utf8' })
        return testResult(request, { output })
      },
    })
    const first = await registry.run(reqId, 'first')
    expect(first.ok).toBe(true)
    expect(spawns).toBe(1)
    writeFileSync(join(project, 'ignored.txt'), 'B\n')
    utimesSync(join(project, 'ignored.txt'), 1700000000, 1700000000)
    const second = await registry.run(reqId, 'second')
    expect(spawns).toBe(2)
    expect(second.data?.['reusedFrom']).toBeUndefined()
    expect(second.text).toContain('B')
  })

  it('does not return a cached success when the attempt is aborted during the async reuse check', async () => {
    let spawns = 0
    const controller = new AbortController()
    const { registry, reqId } = await harness({
      plan: reusePlan([
        { label: 'first', argv: ['node', '-e', 'process.exit(0)'] },
        { label: 'second', argv: ['node', '-e', 'process.exit(0)'] },
      ]),
      signal: controller.signal,
      formalTest: (request) => {
        spawns += 1
        return testResult(request)
      },
    })
    await registry.run(reqId, 'first')
    const pending = registry.run(reqId, 'second')
    controller.abort()
    const second = await pending
    expect(spawns).toBe(1)
    expect(second.data?.['reusedFrom']).toBeUndefined()
    expect(second.data?.['aborted']).toBe(true)
  })
})

describe('verification evidence reading boundaries', () => {
  it('reads a bounded slice of an executed command output by label', async () => {
    const { registry, reqId } = await harness({
      plan: planWith('smoke'),
      formalTest: (request) => testResult(request, { output: '0123456789' }),
    })
    const ran = await registry.run(reqId, 'smoke')
    expect(ran.ok).toBe(true)
    const slice = registry.readEvidence(reqId, { label: 'smoke', offset: 2, limit: 4 })
    expect(slice.ok).toBe(true)
    expect(slice.text).toContain('2345')
    expect(slice.data).toMatchObject({
      label: 'smoke',
      offset: 2,
      limit: 4,
      total: 10,
      nextOffset: 6,
      exitCode: 0,
    })
    const tail = registry.readEvidence(reqId, { label: 'smoke', offset: 8, limit: 5000 })
    expect(tail.ok).toBe(true)
    expect(tail.text).toContain('已到末尾')
    expect(tail.data).toMatchObject({ offset: 8, nextOffset: 10 })
    const clamped = registry.readEvidence(reqId, { label: 'smoke', offset: 999, limit: 0 })
    expect(clamped.ok).toBe(true)
    expect(clamped.data).toMatchObject({ offset: 10, limit: 1, nextOffset: 10 })
  })

  it('rejects unknown labels, absent context and foreign sessions', async () => {
    const { registry, reqId } = await harness({ plan: planWith('smoke'), sessionId: 'sess-1' })
    const absent = registry.readEvidence('req-missing', { label: 'smoke' })
    expect(absent.ok).toBe(false)
    expect(absent.text).toContain('没有正在进行的验证')
    const unexecuted = registry.readEvidence(reqId, { label: 'smoke' }, { sessionId: 'sess-1' })
    expect(unexecuted.ok).toBe(false)
    expect(unexecuted.text).toContain('尚未执行')
    await registry.run(reqId, 'smoke', { sessionId: 'sess-1' })
    const unknown = registry.readEvidence(reqId, { label: 'nope' }, { sessionId: 'sess-1' })
    expect(unknown.ok).toBe(false)
    expect(unknown.text).toContain('尚未执行')
    const foreign = registry.readEvidence(reqId, { label: 'smoke' }, { sessionId: 'other' })
    expect(foreign.ok).toBe(false)
    expect(foreign.text).toContain('测试会话不一致')
  })
})

describe('verification material integrity and evidence boundaries', () => {
  it('rejects control and material writes from a different or expired session', async () => {
    const { registry, reqId, handle } = await harness({ sessionId: 'scope-a' })
    const caller = { sessionId: 'scope-b' }
    const patch = {
      label: 'smoke',
      patch: VALID_PATCH,
      expectedFailureOutput: 'target rule broken',
    }
    const material = { path: 'verification/verify.js', content: 'test' }
    expect(registry.writeMaterial(reqId, material, caller)).toMatchObject({
      ok: false,
      text: '测试会话不一致：当前上下文属于 scope-a，调用来自 scope-b',
    })
    expect(await registry.writeControl(reqId, patch, caller)).toMatchObject({
      ok: false,
      text: '测试会话不一致：当前上下文属于 scope-a，调用来自 scope-b',
    })
    const result = await registry.executeControls(reqId, handle.token, {
      commands: [],
      controls: [],
      caller,
    })
    expect(result).toEqual({ results: [], issues: [expect.stringContaining('测试会话不一致')] })
    handle.release()
    handle.release()
    expect(await registry.writeControl(reqId, patch)).toMatchObject({
      ok: false,
      text: '没有正在进行的验证：req-check-cov。只有测试会话可以为已登记命令写入敏感性对照。',
    })
    expect(registry.writeMaterial(reqId, material)).toMatchObject({
      ok: false,
      text: '没有正在进行的验证：req-check-cov。只有测试会话可以写入测试材料。',
    })
    expect(existsSync(join(project, 'verification'))).toBe(false)
  })

  it('blocks controls changed or removed after registration and detects later material changes', async () => {
    const { registry, reqId, handle } = await harness()
    const commands = [{ label: 'smoke', argv: ['node', 'verification/smoke.js'] }]
    const patch = 'verification/controls/smoke.patch'
    const control = {
      label: 'smoke',
      patch,
      expectedFailureOutput: 'target rule broken',
      patchSha256: sha256OfText(VALID_PATCH.trimEnd()),
    }
    const run = () =>
      registry.executeControls(reqId, handle.token, { commands, controls: [control] })
    expect(await run()).toEqual({ results: [], issues: ['敏感性对照补丁在登记后发生变化：smoke'] })
    mkdirSync(join(project, 'verification/controls'), { recursive: true })
    writeFileSync(join(project, patch), 'modified')
    expect(await run()).toEqual({ results: [], issues: ['敏感性对照补丁在登记后发生变化：smoke'] })
    writeFileSync(join(project, patch), VALID_PATCH)
    const script = join(project, 'verification/smoke.js')
    writeFileSync(script, 'v1')
    expect((await registry.run(reqId, 'smoke')).data?.['exitCode']).toBe(0)
    writeFileSync(script, 'v2')
    expect(await run()).toEqual({
      results: [],
      issues: ['测试材料在正向执行后发生变化；正向与对照必须使用同一版材料'],
    })
  })

  it('does not write verification material through a redirected directory', async () => {
    const { registry, reqId } = await harness()
    const outside = outerDir()
    mkdirSync(join(project, 'verification'))
    symlinkSync(outside, join(project, 'verification', 'linked'), 'junction')
    const result = registry.writeMaterial(reqId, {
      path: 'verification/linked/check.js',
      content: 'must stay local',
    })
    expect(result).toMatchObject({
      ok: false,
      text: '写入测试材料失败：测试材料路径不能经过符号链接：verification/linked/check.js',
    })
    expect(existsSync(join(outside, 'check.js'))).toBe(false)
  })

  it.skipIf(process.platform === 'win32')(
    'binds the symbolic link target to the digest without overwriting that target',
    async () => {
      const { registry, reqId } = await harness()
      const original = join(project, 'README.md')
      const alias = join(project, 'verification', 'readme-link')
      mkdirSync(join(project, 'verification'))
      symlinkSync(original, alias, 'file')
      const digest = verificationMaterialsDigest(project)
      expect(
        registry.writeMaterial(reqId, { path: 'verification/readme-link', content: 'incorrect' }),
      ).toMatchObject({
        ok: false,
        text: '写入测试材料失败：测试材料文件不能是符号链接：verification/readme-link',
      })
      expect(readFileSync(original, 'utf8')).toBe('fixture\n')
      rmSync(alias)
      symlinkSync(join(project, '.gitignore'), alias, 'file')
      expect(verificationMaterialsDigest(project)).not.toBe(digest)
    },
  )

  it('expires a review context after exceptions and does not leak its evidence', async () => {
    const { registry, reqId, handle } = await harness({
      formalTest: (request) =>
        testResult(request, { exitCode: null, output: 'partial verification' }),
    })
    await registry.run(reqId, 'smoke')
    const records = registry.snapshot(reqId, handle.token)?.runs
    if (!records) throw new Error('missing initial check')
    const signal = new AbortController()
    const review = { reqId, sessionId: 'review', signal: signal.signal, records }
    const evidence = () => registry.readEvidence(reqId, { label: 'smoke' }, { sessionId: 'review' })
    const enter = () => registry.withReviewEvidence(review, () => Promise.resolve('accepted'))
    await expect(enter()).rejects.toThrow('已有验证或终审上下文')
    handle.release()
    await expect(
      registry.withReviewEvidence(review, async () => {
        await expect(enter()).rejects.toThrow('已有验证或终审上下文')
        expect(evidence()).toMatchObject({
          ok: true,
          data: { offset: 0, limit: 4000, exitCode: null },
        })
        expect(evidence().text).toContain('exitCode null')
        signal.abort()
        expect(evidence().ok).toBe(false)
        throw new Error('review interrupted')
      }),
    ).rejects.toThrow('review interrupted')
    expect(evidence().ok).toBe(false)
    await expect(enter()).resolves.toBe('accepted')
  })

  it('reports missing, bounded and workspace-relative repair scripts', () => {
    const outside = join(outerDir(), 'sensitive.mjs')
    writeFileSync(outside, 'foreign')
    const source = 'begin-' + 'x'.repeat(4200) + '-end'
    writeFileSync(join(project, 'local.js'), source)
    expect(checkGuidance(['node'], project, 1)).toBe('')
    expect(checkGuidance(['node', '--eval'], project, 1)).toBe('')
    expect(checkGuidance(['node', outside], project, 1)).toBe('')
    expect(checkGuidance(['node', 'missing.mjs'], project, 1)).toBe('')
    expect(checkGuidance(['node', 'local.ts'], project, 1)).toBe('')
    expect(checkGuidance(['node', '--eval', '  throw new Error()  '], project, 1)).toBe(
      'throw new Error()',
    )
    expect(checkGuidance(['node', 'local.js'], project, 1)).toMatch(/^begin-x+…x+-end$/)
    expect(checkGuidance(['node', join(project, 'local.js')], project, 1)).toHaveLength(2201)
  })
})

describe('formal material boundaries', () => {
  it('rejects a directory-only path and controls containing traversal-like labels', async () => {
    const { registry, reqId } = await harness({ plan: planWith('check..duplicate') })
    const written = registry.writeMaterial(reqId, { path: 'verification/', content: 'data' })
    expect(written.ok).toBe(false)
    expect(written.text).toContain('测试材料路径越出 verification/')
    const control = await registry.writeControl(reqId, {
      label: 'check..duplicate',
      patch: VALID_PATCH,
      expectedFailureOutput: 'target rule broken',
    })
    expect(control.ok).toBe(false)
    expect(control.text).toContain('测试材料路径必须位于 verification/ 下')
    expect(existsSync(join(project, 'verification', 'controls', 'check..duplicate.patch'))).toBe(
      false,
    )
  })

  it('reports only the missing verification script and preserves the check category', async () => {
    const { registry, reqId, handle } = await harness({
      plan: planWith('smoke', {
        argv: ['node', 'verification/../README.md', 'verification/missing.js'],
        category: 'regression',
      }),
    })
    const outcome = await registry.run(reqId, 'smoke')
    expect(outcome.text).toContain('验证脚本未创建：verification/missing.js')
    expect(outcome.data).toMatchObject({ category: 'regression', executed: false, exitCode: null })
    expect(registry.snapshot(reqId, handle.token)?.runs).toEqual([])
  })
})

it('keeps an unclassified check without a category when command launch fails', async () => {
  const { registry, reqId, handle } = await harness({
    plan: planWith('legacy-launch'),
    formalTest: () => {
      throw new Error('launcher unavailable')
    },
  })
  const outcome = await registry.run(reqId, 'legacy-launch')
  expect(outcome.text).toContain('legacy-launch：没有退出码')
  expect(outcome.text).toContain('launcher unavailable')
  const runs = registry.snapshot(reqId, handle.token)?.runs
  expect(runs).toMatchObject([
    { label: 'legacy-launch', exitCode: null, logPath: '', logSha256: '' },
  ])
  expect(runs?.[0]).not.toHaveProperty('category')
})

it.each([
  { label: 'failed-regression', argv: ['node', 'check.js'], category: 'regression' as const },
  { label: 'empty-command', argv: [], category: 'acceptance' as const },
])(
  'records the category on failed command launch for $label',
  async ({ label, argv, category }) => {
    const { registry, reqId, handle } = await harness({
      plan: planWith(label, { argv, category }),
      formalTest: () => {
        throw new Error('host cannot start command')
      },
    })
    const outcome = await registry.run(reqId, label)
    expect(outcome.text).toContain('host cannot start command')
    const snapshot = registry.snapshot(reqId, handle.token)
    expect(snapshot?.runs).toMatchObject([{ label, category, exitCode: null, logPath: '' }])
  },
)

it('refuses unscoped Vitest on the single-check and sensitivity control paths', async () => {
  const started = vi.fn((request: TestRunRequest) => testResult(request))
  const { registry, reqId, handle } = await harness({
    plan: planWith('broad', { argv: ['vitest', 'run'] }),
    formalTest: started,
  })
  expect((await registry.run(reqId, 'broad')).text).toContain('全量套件')
  const result = await registry.writeControl(reqId, {
    label: 'broad',
    patch: VALID_PATCH,
    expectedFailureOutput: 'missing-value',
  })
  expect(result.text).toContain('全量套件')
  expect(started).not.toHaveBeenCalled()
  expect(registry.snapshot(reqId, handle.token)?.runs).toEqual([])
})
