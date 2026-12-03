import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { ForgeLoopRuntime, type AgentLike } from '../src/runtime/service.js'
import { resolveConfig } from '../src/config.js'
import { PLUGIN_VERSION } from '../src/runtime/version.js'
import { sha256OfText } from '../src/domain/delivery.js'
import type { AgentRunRequest, AgentRunResult } from '../src/runtime/agent-runner.js'
import {
  structuredSpecOf,
  structuredPlanOf,
  structuredVerificationOf,
  structuredReviewOf,
  withPromptRequirementSource,
} from './spec-fixture.js'
import { runFormalTest } from '../src/runtime/formal-test.js'
import { registerSmokeControl } from './control-fixture.js'

/**
 * 可发布候选与上线核对：
 * - 候选包只能从已通过独立测试的那份工作区构建，包版本、摘要与验证绑定；
 * - 安装由外部机制完成，程序核对安装文件、运行版本、需求模块与业务记录；
 * - 任一不一致都保留失败记录，不把安装回执当交付完成。
 */

let dir = ''
let profilesRoot = ''
let runtime: ForgeLoopRuntime

const SCENARIO = '任务按依赖完成'
const CRITERION = '两个任务交付且测试通过'
const SMOKE_OUTPUT = 'smoke ok: verified'

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' })
}

async function makeProject(): Promise<string> {
  const project = mkdtempSync(join(tmpdir(), 'forgeloop-release-'))
  await git(project, ['init', '-q'])
  await git(project, ['config', 'user.email', 'test@example.com'])
  await git(project, ['config', 'user.name', 'Test'])
  writeFileSync(
    join(project, '.gitignore'),
    '.forgeloop/\npackages/forgeloop/lib/\npackages/forgeloop/dist/\n',
  )
  writeFileSync(join(project, 'README.md'), 'fixture\n')
  mkdirSync(join(project, 'packages/forgeloop'), { recursive: true })
  writeFileSync(
    join(project, 'packages/forgeloop/package.json'),
    JSON.stringify({ name: 'forgeloop-dsh', version: PLUGIN_VERSION, type: 'module' }, null, 2),
  )
  writeFileSync(join(project, 'packages/forgeloop/src.ts'), 'export const version = 1\n')
  writeFileSync(
    join(project, 'pack.mjs'),
    [
      "import { createHash } from 'node:crypto'",
      "import { execFileSync } from 'node:child_process'",
      "import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'",
      "import { resolve } from 'node:path'",
      'const mode = process.argv[2]',
      "if (mode === 'build') {",
      "  mkdirSync('packages/forgeloop/lib', { recursive: true })",
      "  writeFileSync('packages/forgeloop/lib/index.js', 'export const ok = 1\\n')",
      "} else if (mode === 'package-min') {",
      "  mkdirSync('packages/forgeloop/dist', { recursive: true })",
      "  const tarball = resolve('packages/forgeloop/dist/artifact-min.tar.gz')",
      "  execFileSync('tar', ['-czf', 'packages/forgeloop/dist/artifact-min.tar.gz', '-C', 'packages/forgeloop', 'lib'])",
      "  const sha256 = createHash('sha256').update(readFileSync(tarball)).digest('hex')",
      "  const pkg = JSON.parse(readFileSync('packages/forgeloop/package.json', 'utf8'))",
      "  writeFileSync('packages/forgeloop/dist/artifact.json', JSON.stringify({ name: 'forgeloop-dsh', version: pkg.version, sha256, tarball }))",
      '} else {',
      "  mkdirSync('packages/forgeloop/dist', { recursive: true })",
      "  const tarball = resolve('packages/forgeloop/dist/artifact.tar.gz')",
      "  execFileSync('tar', ['-czf', 'packages/forgeloop/dist/artifact.tar.gz', '-C', 'packages/forgeloop', 'lib'])",
      "  const sha256 = createHash('sha256').update(readFileSync(tarball)).digest('hex')",
      "  const pkg = JSON.parse(readFileSync('packages/forgeloop/package.json', 'utf8'))",
      "  writeFileSync('packages/forgeloop/dist/artifact.json', JSON.stringify({",
      "    name: 'forgeloop-dsh', version: pkg.version, sha256, tarball,",
      "    files: ['lib/index.js'], gitHead: '', builtAt: new Date().toISOString(),",
      '  }))',
      '}',
      '',
    ].join('\n'),
  )
  await git(project, ['add', '-A'])
  await git(project, ['commit', '-qm', 'base'])
  return project
}

function result(
  request: AgentRunRequest,
  text: string,
  status: AgentRunResult['status'] = 'completed',
): AgentRunResult {
  mkdirSync(dirname(request.transcriptPath), { recursive: true })
  writeFileSync(request.transcriptPath, '{}\n', 'utf8')
  return {
    status,
    text,
    sessionId: `session-fake-${request.role}`,
    reason: status === 'completed' ? '' : 'fake failure',
    transcriptPath: request.transcriptPath,
    durationMs: 1,
    toolCalls: [],
  }
}

const ANALYSIS = structuredSpecOf({
  goal: '实现两个小改动',
  scenarios: [SCENARIO],
  acceptance_criteria: [CRITERION],
  clarifications: [],
})

const PLAN = structuredPlanOf({
  tasks: [
    {
      task_id: 'a',
      goal: '写 a',
      files: ['docs/a.md'],
      acceptance: 'a 存在',
      test_command: ['node', '-e', 'process.exit(0)'],
    },
    {
      task_id: 'b',
      goal: '写 b',
      files: ['docs/b.md'],
      acceptance: 'b 存在',
      test_command: ['node', '-e', 'process.exit(0)'],
      depends_on: ['a'],
    },
  ],
})

const PLAN_REVIEW = structuredVerificationOf({
  verdict: 'pass',
  blocking: [],
  findings: [],
  summary: '任务包可进入实现',
  verification_plan: [
    {
      scenario: SCENARIO,
      acceptance_criterion: CRITERION,
      method: '在独立候选上执行测试命令',
      required: true,
    },
  ],
})

const VERIFICATION_REPORT = JSON.stringify({
  verdict: 'pass',
  summary: '候选通过独立测试',
  findings: [],
  blocking: [],
  scenarios: [{ scenario: SCENARIO, status: 'pass', evidence: SMOKE_OUTPUT, commands: ['smoke'] }],
})

/** 需求说明派生的测试方案；命令由运行时在固定候选上实际执行。 */
const VERIFICATION_PLAN = structuredVerificationOf({
  scenarios: [
    {
      scenario: SCENARIO,
      acceptance_criterion: CRITERION,
      method: '运行冒烟命令并核对输出',
      required: true,
      checks: [
        {
          label: 'smoke',
          argv: ['node', '-e', `console.log('${SMOKE_OUTPUT}')`],
          expected_output: SMOKE_OUTPUT,
        },
        {
          label: 'smoke-negative',
          argv: ['node', '-e', 'process.exit(1)'],
          expect_failure: true,
        },
      ],
    },
  ],
})

const BUSINESS_REVIEW = structuredReviewOf({
  verdict: 'pass',
  summary: '业务终审通过',
  findings: [],
  blocking: [],
  scenarios: [
    {
      scenario: SCENARIO,
      status: 'pass',
      evidence: SMOKE_OUTPUT,
      commands: ['smoke', 'smoke-negative'],
    },
  ],
  acceptance: [
    {
      criterion: CRITERION,
      status: 'pass',
      evidence: SMOKE_OUTPUT,
      commands: ['smoke', 'smoke-negative'],
    },
  ],
})

function fakeRunner(): AgentLike {
  const run = async (request: AgentRunRequest): Promise<AgentRunResult> => {
    // 主控只做会话路由；测试里显式选择新建，避免落到默认的文件写入分支。
    if (request.role === 'orchestrator') {
      return result(request, JSON.stringify({ session_id: null, reason: 'test new session' }))
    }
    if (request.role === 'product')
      return result(request, withPromptRequirementSource(request.prompt, ANALYSIS))
    if (request.role === 'dev' && request.prompt.includes('技术方案与研发任务拆解'))
      return result(request, PLAN)
    if (request.role === 'verify' && request.prompt.includes('正在做实现前评审'))
      return result(request, PLAN_REVIEW)
    // 连续研发：测试方案阶段只读需求说明，命令由运行时在固定候选上执行。
    if (request.role === 'verify' && request.prompt.includes('现在只依据需求说明')) {
      return result(request, VERIFICATION_PLAN)
    }
    if (request.role === 'verify' && request.prompt.includes('现在做业务验收'))
      return result(request, BUSINESS_REVIEW)
    // 历史请求路径：测试会话仍需在 verification/ 下产出命令与报告。
    if (request.role === 'verify' && request.prompt.includes('独立测试 Agent')) {
      const verification = join(request.cwd, 'verification')
      mkdirSync(verification, { recursive: true })
      writeFileSync(
        join(verification, 'commands.json'),
        JSON.stringify({
          commands: [
            { label: 'smoke', argv: ['node', '-e', `console.log('${SMOKE_OUTPUT}')`] },
            { label: 'smoke-negative', argv: ['node', '-e', 'process.exit(0)'] },
          ],
        }),
      )
      writeFileSync(join(verification, 'report.json'), VERIFICATION_REPORT)
      mkdirSync(join(verification, 'controls'), { recursive: true })
      writeFileSync(
        join(verification, 'controls.json'),
        JSON.stringify({
          controls: [
            {
              label: 'smoke',
              patch: 'verification/controls/fault.patch',
              expected_failure_output: 'target rule broken',
            },
          ],
        }),
      )
      writeFileSync(
        join(verification, 'controls', 'fault.patch'),
        'diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-fixture\n+broken\n',
      )
      return result(request, VERIFICATION_REPORT)
    }
    if (request.role === 'verify' && request.prompt.includes('独立审查')) {
      return result(
        request,
        JSON.stringify({ verdict: 'pass', blocking: [], findings: [], summary: 'ok' }),
      )
    }
    const allowed =
      /计划中列出的预期文件（仅供参考，不是禁止修改其他文件）：(.+)/
        .exec(request.prompt)?.[1]
        ?.split('、')[0] ?? 'docs/out.md'
    mkdirSync(join(request.cwd, allowed, '..'), { recursive: true })
    writeFileSync(join(request.cwd, allowed), `content ${Date.now()}\n`)
    return result(request, 'done')
  }
  return {
    run,
    async open(request) {
      return {
        sessionId: `session-fake-${request.role}`,
        async send(turn) {
          // 测试会话在产物交付后通过工具逐条执行方案命令，程序按退出码判定。
          if (request.role === 'verify' && turn.prompt.includes('你必须使用工具')) {
            const reqId = /需求身份：(\S+)/.exec(turn.prompt)?.[1] ?? ''
            const labels = [...turn.prompt.matchAll(/- label: (.+)/g)].map((match) =>
              match[1]!.trim(),
            )
            for (const label of labels) {
              const outcome = await runtime.runVerificationCheck(reqId, label)
              if (!outcome.ok) throw new Error(outcome.text)
            }
            await registerSmokeControl(runtime, reqId, labels[0] ?? 'smoke')
            return result(
              {
                role: request.role,
                cwd: request.cwd,
                prompt: turn.prompt,
                permission: request.permission,
                timeoutMs: turn.timeoutMs,
                transcriptPath: turn.transcriptPath,
              },
              JSON.stringify({ executed: labels, summary: 'executed' }),
            )
          }
          return await run({
            ...request,
            prompt: turn.prompt,
            timeoutMs: turn.timeoutMs,
            transcriptPath: turn.transcriptPath,
          })
        },
        async close() {},
      }
    },
  }
}

function makeRuntime(): ForgeLoopRuntime {
  const config = resolveConfig(
    {
      project: 'testproj',
      projectPath: dir,
      owner: 'owner',
      recordsRoot: join(dir, '.forgeloop'),
      pollSeconds: 1,
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
      formalTestTimeoutSeconds: 30,
      maxTaskAttempts: 2,
      // 这些用例验证旧的门禁顺序，不让系统准入把来源 test 直接放行。
      autonomy: {
        allowAnySource: false,
        commitCheckCommand: ['node', '-e', 'console.log("full-suite")'],
      },
      failureRoundsPerGrant: 3,
      maxVerificationAttempts: 3,
      candidateBuildCommand: ['node', 'pack.mjs', 'build'],
      candidatePackageCommand: ['node', 'pack.mjs', 'package'],
      candidateArtifactPath: 'packages/forgeloop/dist/artifact.json',
      dshProfilesRoot: profilesRoot,
    },
    dir,
  )
  const formalTest: typeof runFormalTest = async (request) => {
    if (request.cwd.replaceAll('\\', '/').includes('/controls/')) {
      const output = 'target rule broken: expected fixture, got broken'
      const result = await runFormalTest(request)
      mkdirSync(dirname(request.logPath), { recursive: true })
      writeFileSync(request.logPath, output, 'utf8')
      return { ...result, exitCode: 1, output, logSha256: sha256OfText(output) }
    }
    return runFormalTest(request)
  }
  return new ForgeLoopRuntime({ ctx: {}, config, runner: fakeRunner(), formalTest })
}

async function runQueued(action: 'analyze' | 'plan' | 'advance' | 'verify', reqId: string) {
  const request = runtime.requestOperation({ reqId, action, by: 'tester', source: 'test' })
  expect(request.ok, request.message).toBe(true)
  const requestId = (request.data as { requestId: string }).requestId
  const claimed = runtime.repo.claimNextRequest('test-owner', new Date().toISOString())!
  const outcome = await runtime.executeRequest(claimed, new AbortController().signal)
  runtime.repo.resolveRequest(requestId, outcome.state, outcome.detail, new Date().toISOString())
  return outcome
}

async function admittedRequirement(): Promise<string> {
  const submitted = runtime.submit({
    text: '实现两个文档改动',
    by: 'owner',
    source: 'dsh-session:test-session:msg-1',
  })
  const reqId = (submitted.data as { reqId: string }).reqId
  expect((await runQueued('analyze', reqId)).state).toBe('done')
  const advance = await runQueued('advance', reqId)
  expect(advance.state, advance.detail).toBe('done')
  expect(runtime.repo.getRequirement(reqId)?.status).toBe('committed')
  return reqId
}

beforeEach(async () => {
  // 故障注入只由用例显式开启，避免宿主进程的外部环境变量污染临时夹具。
  delete process.env['FORGELOOP_FAULT_INJECT']
  dir = await makeProject()
  profilesRoot = mkdtempSync(join(tmpdir(), 'forgeloop-profiles-'))
  runtime = makeRuntime()
})

afterEach(async () => {
  runtime.close()
  for (const target of [dir, profilesRoot]) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        rmSync(target, { recursive: true, force: true })
        break
      } catch (error) {
        if (attempt >= 4) throw error
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    }
  }
})

describe('candidate build and deployment checks', { timeout: 180_000 }, () => {
  it('rejects an admitted build when the verification report was modified after verification', async () => {
    const reqId = await admittedRequirement()
    const candidate = runtime.repo.latestCodeCandidate(reqId, 1)!
    const verification = runtime.repo.verificationForCandidate(reqId, 1, candidate.candidateSha256)!
    writeFileSync(
      verification.reportPath,
      `${readFileSync(verification.reportPath, 'utf8')}\n`,
      'utf8',
    )
    expect(await runtime.buildCandidate({ reqId, by: 'owner' })).toMatchObject({
      ok: false,
      code: 'verification_invalid',
    })
  })

  it('rejects an admitted build when the verified workspace source changed', async () => {
    const reqId = await admittedRequirement()
    const candidate = runtime.repo.latestCodeCandidate(reqId, 1)!
    const verification = runtime.repo.verificationForCandidate(reqId, 1, candidate.candidateSha256)!
    const sourceFile = join(verification.evidenceDir, 'workspace', 'packages/forgeloop/src.ts')
    expect(existsSync(sourceFile)).toBe(true)
    writeFileSync(sourceFile, 'export const version = 999\n', 'utf8')
    expect(await runtime.buildCandidate({ reqId, by: 'owner' })).toMatchObject({
      ok: false,
      code: 'candidate_content_mismatch',
    })
  })

  it('rejects an admitted build when the verification identity fields disagree', async () => {
    const reqId = await admittedRequirement()
    const candidate = runtime.repo.latestCodeCandidate(reqId, 1)!
    const verification = runtime.repo.verificationForCandidate(reqId, 1, candidate.candidateSha256)!
    const canonical = JSON.parse(readFileSync(verification.reportPath, 'utf8')) as Record<
      string,
      unknown
    >
    canonical['candidateSha256'] = '0'.repeat(64)
    const text = `${JSON.stringify(canonical, null, 2)}\n`
    writeFileSync(verification.reportPath, text, 'utf8')
    runtime.repo.db.handle
      .prepare(
        'UPDATE requirement_verifications SET report_sha256 = ? WHERE req_id = ? AND candidate_sha256 = ?',
      )
      .run(sha256OfText(text), reqId, candidate.candidateSha256)
    expect(await runtime.buildCandidate({ reqId, by: 'owner' })).toMatchObject({
      ok: false,
      code: 'verification_invalid',
    })
  })

  it('rejects a build that changes protected candidate content in the build or package step', async () => {
    const reqId = await admittedRequirement()
    const originalBuild = runtime.config.candidateBuildCommand
    const originalPackage = runtime.config.candidatePackageCommand
    const mutate = (file: string): string[] => [
      process.execPath,
      '-e',
      `require('node:fs').appendFileSync(${JSON.stringify(file)}, '-mutation')`,
    ]
    try {
      ;(runtime.config as { candidateBuildCommand: readonly string[] }).candidateBuildCommand =
        mutate('packages/forgeloop/src.ts')
      expect(await runtime.buildCandidate({ reqId, by: 'owner' })).toMatchObject({
        ok: false,
        code: 'candidate_content_changed',
      })
      ;(runtime.config as { candidateBuildCommand: readonly string[] }).candidateBuildCommand =
        originalBuild
      ;(runtime.config as { candidatePackageCommand: readonly string[] }).candidatePackageCommand =
        mutate('packages/forgeloop/src.ts')
      expect(await runtime.buildCandidate({ reqId, by: 'owner' })).toMatchObject({
        ok: false,
        code: 'candidate_content_changed',
      })
      ;(runtime.config as { candidatePackageCommand: readonly string[] }).candidatePackageCommand =
        originalPackage
      ;(runtime.config as { candidateBuildCommand: readonly string[] }).candidateBuildCommand = [
        process.execPath,
        '-e',
        "require('node:fs').rmSync('packages/forgeloop/src.ts')",
      ]
      expect(await runtime.buildCandidate({ reqId, by: 'owner' })).toMatchObject({
        ok: false,
        code: 'candidate_content_changed',
      })
    } finally {
      ;(runtime.config as { candidateBuildCommand: readonly string[] }).candidateBuildCommand =
        originalBuild
      ;(runtime.config as { candidatePackageCommand: readonly string[] }).candidatePackageCommand =
        originalPackage
    }
  })

  it('rejects admitted builds when the business report, candidate diff or commit file list changed', async () => {
    const reviewReq = await admittedRequirement()
    const reviewCandidate = runtime.repo.latestCodeCandidate(reviewReq, 1)!
    const review = runtime.repo.businessReviewForCandidate(
      reviewReq,
      1,
      reviewCandidate.candidateSha256,
    )!
    writeFileSync(review.reportPath, `${readFileSync(review.reportPath, 'utf8')}\n`, 'utf8')
    expect(await runtime.buildCandidate({ reqId: reviewReq, by: 'owner' })).toMatchObject({
      ok: false,
      code: 'business_review_invalid',
    })

    const diffReq = await admittedRequirement()
    const diffCandidate = runtime.repo.latestCodeCandidate(diffReq, 1)!
    writeFileSync(
      diffCandidate.diffPath,
      `${readFileSync(diffCandidate.diffPath, 'utf8')}\n`,
      'utf8',
    )
    expect(await runtime.buildCandidate({ reqId: diffReq, by: 'owner' })).toMatchObject({
      ok: false,
      code: 'candidate_content_mismatch',
    })

    const commitReq = await admittedRequirement()
    runtime.repo.db.handle
      .prepare('UPDATE requirement_commits SET files_json = \'["tampered"]\' WHERE req_id = ?')
      .run(commitReq)
    expect(await runtime.buildCandidate({ reqId: commitReq, by: 'owner' })).toMatchObject({
      ok: false,
      code: 'commit_identity_mismatch',
    })
  })

  it('rejects missing verification, business or candidate material files', async () => {
    const noReport = await admittedRequirement()
    const noReportCandidate = runtime.repo.latestCodeCandidate(noReport, 1)!
    const noReportVerification = runtime.repo.verificationForCandidate(
      noReport,
      1,
      noReportCandidate.candidateSha256,
    )!
    rmSync(noReportVerification.reportPath, { force: true })
    expect(await runtime.buildCandidate({ reqId: noReport, by: 'owner' })).toMatchObject({
      ok: false,
      code: 'verification_invalid',
    })

    const noReview = await admittedRequirement()
    const noReviewCandidate = runtime.repo.latestCodeCandidate(noReview, 1)!
    const noReviewRecord = runtime.repo.businessReviewForCandidate(
      noReview,
      1,
      noReviewCandidate.candidateSha256,
    )!
    rmSync(noReviewRecord.reportPath, { force: true })
    expect(await runtime.buildCandidate({ reqId: noReview, by: 'owner' })).toMatchObject({
      ok: false,
      code: 'business_review_invalid',
    })

    const noDiff = await admittedRequirement()
    const noDiffCandidate = runtime.repo.latestCodeCandidate(noDiff, 1)!
    const noDiffVerification = runtime.repo.verificationForCandidate(
      noDiff,
      1,
      noDiffCandidate.candidateSha256,
    )!
    rmSync(noDiffCandidate.diffPath, { force: true })
    rmSync(join(noDiffVerification.evidenceDir, 'candidate.diff'), { force: true })
    expect(await runtime.buildCandidate({ reqId: noDiff, by: 'owner' })).toMatchObject({
      ok: false,
      code: 'candidate_content_mismatch',
    })
  })
  it('refuses an admitted build when the controlled commit is missing', async () => {
    const reqId = await admittedRequirement()
    runtime.repo.db.handle.prepare('DELETE FROM requirement_commits WHERE req_id = ?').run(reqId)
    expect(await runtime.buildCandidate({ reqId, by: 'owner' })).toMatchObject({
      ok: false,
      code: 'commit_required',
    })
  })

  it('reports admitted build prerequisites and candidate material failures explicitly', async () => {
    const noVerification = await admittedRequirement()
    runtime.repo.db.handle
      .prepare('DELETE FROM requirement_verifications WHERE req_id = ?')
      .run(noVerification)
    expect(await runtime.buildCandidate({ reqId: noVerification, by: 'owner' })).toMatchObject({
      ok: false,
      code: 'verification_required',
    })

    const noReview = await admittedRequirement()
    runtime.repo.db.handle
      .prepare('DELETE FROM requirement_business_reviews WHERE req_id = ?')
      .run(noReview)
    expect(await runtime.buildCandidate({ reqId: noReview, by: 'owner' })).toMatchObject({
      ok: false,
      code: 'business_review_required',
    })

    const badVersion = await admittedRequirement()
    expect(
      await runtime.buildCandidate({ reqId: badVersion, by: 'owner', version: 'latest' }),
    ).toMatchObject({
      ok: false,
      code: 'version_invalid',
    })

    const noWorkspace = await admittedRequirement()
    const verification = runtime.repo.verificationForCandidate(
      noWorkspace,
      1,
      runtime.repo.latestCodeCandidate(noWorkspace, 1)!.candidateSha256,
    )!
    rmSync(join(verification.evidenceDir, 'workspace'), { recursive: true, force: true })
    expect(await runtime.buildCandidate({ reqId: noWorkspace, by: 'owner' })).toMatchObject({
      ok: false,
      code: 'verification_workspace_missing',
    })

    const noManifest = await admittedRequirement()
    const manifestVerification = runtime.repo.verificationForCandidate(
      noManifest,
      1,
      runtime.repo.latestCodeCandidate(noManifest, 1)!.candidateSha256,
    )!
    rmSync(join(manifestVerification.evidenceDir, 'workspace', 'packages/forgeloop/package.json'), {
      force: true,
    })
    expect(await runtime.buildCandidate({ reqId: noManifest, by: 'owner' })).toMatchObject({
      ok: false,
      code: 'candidate_content_mismatch',
    })

    const noCommands = await admittedRequirement()
    const savedBuild = runtime.config.candidateBuildCommand
    ;(runtime.config as { candidateBuildCommand: readonly string[] }).candidateBuildCommand = []
    expect(await runtime.buildCandidate({ reqId: noCommands, by: 'owner' })).toMatchObject({
      ok: false,
      code: 'candidate_not_configured',
    })
    ;(runtime.config as { candidateBuildCommand: readonly string[] }).candidateBuildCommand =
      savedBuild

    const failedVerification = await admittedRequirement()
    runtime.repo.db.handle
      .prepare("UPDATE requirement_verifications SET verdict = 'block' WHERE req_id = ?")
      .run(failedVerification)
    expect(await runtime.buildCandidate({ reqId: failedVerification, by: 'owner' })).toMatchObject({
      ok: false,
      code: 'verification_required',
    })

    const failedReview = await admittedRequirement()
    runtime.repo.db.handle
      .prepare("UPDATE requirement_business_reviews SET verdict = 'block' WHERE req_id = ?")
      .run(failedReview)
    expect(await runtime.buildCandidate({ reqId: failedReview, by: 'owner' })).toMatchObject({
      ok: false,
      code: 'business_review_required',
    })
    // 该用例串行跑十余次完整流水线，合并后慢机/覆盖率插桩下 15 秒仍不稳定。
    // 2026-11-16 在 Windows 工作副本上实测：单独运行 78 秒；全量覆盖率并行（4 worker）
    // 超过 120 秒；2026-12-04 在 Node 26.14 的全量并行下超过 240 秒。这些数字都是同一份
    // 业务断言，因此只提高该集成用例的时限到 600 秒，未改业务判定、覆盖率或超时门槛。
  }, 600_000)
})
