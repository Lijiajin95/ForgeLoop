import { DatabaseSync } from 'node:sqlite'
import { readVerificationRounds } from '../../../scripts/ts/real-self-evidence.ts'
import { expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  MAX_VERIFICATION_DIAGNOSTIC_ROUNDS,
  REQUIREMENT,
  REQUIREMENT_DOC,
  checkSelfRequirement,
  copyEvidence,
  publicSelfReport,
  safeDiagnostic,
  sanitizeVerificationRounds,
  selectEvidenceFiles,
} from '../../../scripts/ts/real-self-evidence.ts'

it('accepts the exact FL-001 request recorded in the isolated baseline', () => {
  expect(REQUIREMENT_DOC).toContain(REQUIREMENT)
  expect(REQUIREMENT).toContain('FL-001')
  expect(REQUIREMENT).toContain('packages/forgeloop/src/runtime/coordinator.ts')
  expect(checkSelfRequirement(REQUIREMENT)).toEqual({ source: true, exact: true })
})

it('rejects a substituted source even when the goal is unchanged', () => {
  expect(checkSelfRequirement(REQUIREMENT.replaceAll('FL-001', 'FL-002'))).toEqual({
    source: false,
    exact: false,
  })
})

it('rejects changed instructions even with the original source', () => {
  expect(checkSelfRequirement(REQUIREMENT + '\n扩大范围')).toEqual({ source: true, exact: false })
})

it('failure report excludes raw errors, paths and nested evidence', () => {
  const report = publicSelfReport({
    reqId: 'req-20261215052050-4ac148',
    coordinatorLog: '/secret',
    evidence: { token: 'secret' },
    failures: [
      '执行失败：secret 已尝试多次仍未通过自验，末轮自验退出码 17；现场保留，等待自动重试',
    ],
  })
  expect(report).toEqual({
    mode: 'real-self-e2e',
    reqId: 'req-20261215052050-4ac148',
    failures: ['末轮自验退出码 17'],
  })
})

it('failure report rejects unknown text and malformed identifiers', () => {
  expect(publicSelfReport({ reqId: 'secret', failures: ['末轮自验退出码 1secret'] })).toEqual({
    mode: 'real-self-e2e',
    failures: ['未分类失败'],
  })
})

it('success report retains verified hashes without nested records or arbitrary values', () => {
  const commitSha = 'a'.repeat(40)
  expect(
    publicSelfReport({
      failures: [],
      intentState: 'verified',
      evidence: { token: 'secret' },
      values: { commitSha, buildSha: 'secret', tarball: 'secret' },
    }),
  ).toEqual({ mode: 'real-self-e2e', failures: [], intentState: 'verified', values: { commitSha } })
})

it.each([
  '末轮未产生改动',
  '末轮研发回合未完成',
  '末轮自验无退出码',
  '末轮候选改动为空',
  '末轮读取工作区状态失败',
])('failure report preserves %s', (reason) => {
  expect(
    publicSelfReport({
      failures: [`任务 secret 已尝试多次仍未通过自验，${reason}；现场保留，等待自动重试`],
    }).failures,
  ).toEqual([reason])
})

it('verification block keeps only the fixed refusal categories', () => {
  expect(
    safeDiagnostic(
      '测试未通过（test_error）：本轮工具拒绝：会话或验证尝试不匹配；测试 Agent 没有通过工具执行方案中的命令：v4-s1-acceptance-check、v4-s2-acceptance-check',
    ),
  ).toBe('独立验证未执行方案命令（工具拒绝：会话或验证尝试不匹配）')
})

it('verification block without a recorded refusal stays classified', () => {
  expect(safeDiagnostic('测试 Agent 没有通过工具执行方案中的命令：v4-s1-acceptance-check')).toBe(
    '独立验证未执行方案命令',
  )
})

it('verification block does not publish model-authored label text', () => {
  expect(
    safeDiagnostic('本轮工具拒绝：秘密提示词；测试 Agent 没有通过工具执行方案中的命令：secret'),
  ).toBe('独立验证未执行方案命令')
})

it('classifies the remaining verification outcomes', () => {
  expect(safeDiagnostic('测试未通过（test_error）：外部命令崩溃')).toBe(
    '独立验证报错（test_error）',
  )
  expect(safeDiagnostic('独立验证未通过：block')).toBe('独立验证未通过')
  expect(safeDiagnostic('业务终审未通过：block')).toBe('业务终审未通过')
})

it('classifies blocked verification rounds without exposing raw blocking text', () => {
  const reason =
    '执行失败：需求持续阻塞超过 900 秒：独立测试阻断（implementation_defect，候选 abcdef0123456789…，尝试 6）：业务断言失败：secret /Users/owner/.dsh/.credentials.yaml --token=hidden；失败轮次 6；业务断言失败'
  const projected = safeDiagnostic(reason)
  expect(projected).toBe('独立验证阻断（implementation_defect）')
  expect(projected).not.toContain('secret')
  expect(projected).not.toContain('/Users')
  expect(safeDiagnostic('独立测试阻断（实现缺陷，候选 abcdef，尝试 2）：业务断言失败')).toBe(
    '独立验证阻断（implementation_defect）',
  )
  expect(safeDiagnostic('独立测试阻断（unknown-secret）：隐藏文本')).toBe('独立验证阻断')
})

it('classifies timeout failures instead of leaving them unclassified', () => {
  expect(safeDiagnostic('独立测试 Agent 超时：no output')).toBe('独立测试超时')
  expect(
    safeDiagnostic('执行失败：等待需求到 verified 超时（3600 秒）；最后状态：{"status":"blocked"}'),
  ).toBe('等待交付超时')
  expect(
    safeDiagnostic(
      '需求持续阻塞超过 900 秒：独立测试阻断（undetermined，候选 abc，尝试 1）：测试命令超时：slow',
    ),
  ).toBe('独立测试超时')
  expect(safeDiagnostic('业务终审 Agent 超时：no output')).toBe('业务终审超时')
})

const CANDIDATE_A = 'a'.repeat(64)
const CANDIDATE_B = 'b'.repeat(64)
const REPORT_SHA = 'c'.repeat(64)

function verificationAttempt(
  overrides: {
    row?: Record<string, unknown>
    report?: Record<string, unknown>
  } = {},
): Record<string, unknown> {
  const reportCandidate = overrides.report?.['candidateSha256'] ?? CANDIDATE_A
  return {
    candidate_sha256: CANDIDATE_A,
    candidate_version: 1,
    attempt_number: 1,
    verdict: 'block',
    failure_kind: 'implementation_defect',
    report_sha256: REPORT_SHA,
    report_json: JSON.stringify({
      kind: 'verification',
      candidateSha256: reportCandidate,
      candidateVersion: 1,
      attemptNumber: 1,
      verdict: 'block',
      failureKind: 'implementation_defect',
      summary: 'secret summary /Users/owner/project',
      blocking: ['secret blocking'],
      commands: [
        {
          label: 'secret-label',
          argv: ['node', '/Users/owner/secret.ts'],
          exitCode: 1,
          timedOut: false,
          logPath: '/Users/owner/verification.log',
          outputTail: 'secret output',
        },
        {
          label: 'second',
          argv: ['secret'],
          exitCode: 0,
          timedOut: false,
          outputTail: 'ok',
        },
      ],
      ...overrides.report,
    }),
    ...overrides.row,
  }
}

it('projects bounded per-round verification evidence without raw text or paths', () => {
  const rounds = sanitizeVerificationRounds([verificationAttempt()])
  expect(rounds).toEqual([
    {
      candidateVersion: 1,
      attemptNumber: 1,
      candidateSha256: CANDIDATE_A,
      verdict: 'block',
      failureKind: 'implementation_defect',
      commandCount: 2,
      exitCodes: [1, 0],
      timedOutCommands: 0,
      reportSha256: REPORT_SHA,
    },
  ])
  const text = JSON.stringify(rounds)
  expect(text).not.toContain('secret')
  expect(text).not.toContain('/Users')
  expect(text).not.toContain('argv')
  expect(text).not.toContain('outputTail')
})

it('classifies a confirmed timed-out command without recording a missing exit code as zero or pass', () => {
  const timeout = verificationAttempt({
    report: {
      commands: [
        {
          label: 'slow',
          argv: ['secret'],
          exitCode: null,
          timedOut: true,
          outputTail: 'secret output',
        },
        { label: 'later', argv: ['secret'], exitCode: 2, timedOut: false },
      ],
    },
  })
  expect(sanitizeVerificationRounds([timeout])).toEqual([
    {
      candidateVersion: 1,
      attemptNumber: 1,
      candidateSha256: CANDIDATE_A,
      verdict: 'block',
      failureKind: 'timeout',
      commandCount: 2,
      exitCodes: [null, 2],
      timedOutCommands: 1,
      reportSha256: REPORT_SHA,
    },
  ])
})

it('does not invent command records when they were not observed', () => {
  const missing = verificationAttempt({
    report: {
      commands: undefined,
      failureKind: 'implementation_defect',
    },
  })
  const unobserved = sanitizeVerificationRounds([missing])[0]
  expect(unobserved).toEqual({
    candidateVersion: 1,
    attemptNumber: 1,
    candidateSha256: CANDIDATE_A,
    verdict: 'block',
    failureKind: 'implementation_defect',
    reportSha256: REPORT_SHA,
  })
  expect(unobserved).not.toHaveProperty('commandCount')
  expect(unobserved).not.toHaveProperty('exitCodes')
  expect(unobserved).not.toHaveProperty('timedOutCommands')
  const malformed = verificationAttempt({
    row: { failure_kind: '', report_json: '{broken' },
  })
  const noEvidence = sanitizeVerificationRounds([malformed])[0]
  expect(noEvidence).toEqual({
    candidateVersion: 1,
    attemptNumber: 1,
    candidateSha256: CANDIDATE_A,
    verdict: 'block',
    reportSha256: REPORT_SHA,
  })
  expect(noEvidence).not.toHaveProperty('commandCount')
})

it('records an observed empty command list as zero and keeps only bounded observed exit codes', () => {
  const empty = verificationAttempt({ report: { commands: [] } })
  expect(sanitizeVerificationRounds([empty])[0]).toMatchObject({
    commandCount: 0,
    exitCodes: [],
    timedOutCommands: 0,
  })
  const invalidCodes = verificationAttempt({
    report: {
      commands: [
        { label: 'secret', exitCode: 0, timedOut: false },
        { label: 'secret', exitCode: 999, timedOut: false },
        { label: 'secret', exitCode: '1', timedOut: false },
        { label: 'secret', exitCode: -17, timedOut: false },
      ],
    },
  })
  expect(sanitizeVerificationRounds([invalidCodes])[0]).toMatchObject({
    commandCount: 4,
    exitCodes: [0, null, null, -17],
    timedOutCommands: 0,
  })
})

it('does not bind an old verification report to a new candidate or another attempt', () => {
  const staleCandidate = verificationAttempt({
    row: {
      candidate_sha256: CANDIDATE_B,
      candidate_version: 2,
      failure_kind: '',
      report_sha256: 'd'.repeat(64),
    },
    report: {
      candidateSha256: CANDIDATE_A,
      candidateVersion: 1,
      verdict: 'pass',
      failureKind: 'implementation_defect',
      commands: [{ label: 'old', exitCode: 0, timedOut: false }],
    },
  })
  const staleRound = sanitizeVerificationRounds([staleCandidate])[0]
  expect(staleRound).toEqual({
    candidateVersion: 2,
    attemptNumber: 1,
    candidateSha256: CANDIDATE_B,
    verdict: 'block',
  })
  expect(staleRound).not.toHaveProperty('commandCount')
  expect(staleRound).not.toHaveProperty('exitCodes')
  expect(staleRound).not.toHaveProperty('failureKind')
  expect(staleRound).not.toHaveProperty('reportSha256')

  const staleAttempt = verificationAttempt({
    row: { attempt_number: 2 },
    report: {
      attemptNumber: 1,
      commands: [{ label: 'old', exitCode: 0, timedOut: false }],
    },
  })
  expect(sanitizeVerificationRounds([staleAttempt])[0]).not.toHaveProperty('commandCount')
})

it('bounds the number of rounds and ignores malformed command arrays', () => {
  const rows = Array.from({ length: MAX_VERIFICATION_DIAGNOSTIC_ROUNDS + 5 }, (_, index) =>
    verificationAttempt({
      row: { attempt_number: index + 1 },
      report: { attemptNumber: index + 1 },
    }),
  )
  const rounds = sanitizeVerificationRounds(rows)
  expect(rounds).toHaveLength(MAX_VERIFICATION_DIAGNOSTIC_ROUNDS)
  expect(rounds[0]?.['attemptNumber']).toBe(6)
  expect(rounds.at(-1)?.['attemptNumber']).toBe(MAX_VERIFICATION_DIAGNOSTIC_ROUNDS + 5)
  const oversized = verificationAttempt({
    report: {
      commands: Array.from({ length: 31 }, () => ({
        label: 'secret',
        exitCode: 1,
        timedOut: false,
      })),
    },
  })
  const projected = sanitizeVerificationRounds([oversized])[0]
  expect(projected).not.toHaveProperty('commandCount')
  expect(projected).not.toHaveProperty('exitCodes')
})

it('public report projects sanitized rounds and drops raw or malformed diagnostic fields', () => {
  const report = publicSelfReport({
    reqId: 'req-20261215052050-4ac148',
    failures: [
      '执行失败：需求持续阻塞超过 900 秒：独立测试阻断（implementation_defect，候选 abc，尝试 6）：secret /Users/owner/project',
    ],
    verificationRounds: [
      {
        candidateVersion: 1,
        attemptNumber: 1,
        candidateSha256: CANDIDATE_A,
        verdict: 'block',
        failureKind: 'implementation_defect',
        commandCount: 2,
        exitCodes: [1, 0],
        timedOutCommands: 0,
        reportSha256: REPORT_SHA,
        raw: 'secret',
        blocking: ['secret'],
        reportPath: '/Users/owner/secret',
        commands: [{ argv: ['secret'] }],
      },
      {
        verdict: 'passed',
        failureKind: 'secret-kind',
        commandCount: -1,
        exitCodes: [999],
        candidateSha256: 'secret',
      },
      'secret',
    ],
  })
  expect(report.failures).toEqual(['独立验证阻断（implementation_defect）'])
  expect(report.verificationRounds).toEqual([
    {
      candidateVersion: 1,
      attemptNumber: 1,
      candidateSha256: CANDIDATE_A,
      verdict: 'block',
      failureKind: 'implementation_defect',
      commandCount: 2,
      exitCodes: [1, 0],
      timedOutCommands: 0,
      reportSha256: REPORT_SHA,
    },
  ])
  const text = JSON.stringify(report)
  expect(text).not.toContain('secret')
  expect(text).not.toContain('/Users')
})

function withSite<T>(build: (root: string) => void, check: (root: string) => T): T {
  const root = mkdtempSync(join(tmpdir(), 'forgeloop-evidence-'))
  try {
    build(root)
    return check(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

it('selects verification and dev transcripts ahead of other site files', () => {
  const selection = withSite(
    (root) => {
      const records = join(root, 'projects', 'm1-self', 'verifications', 'req-1', 'v1', 'plan')
      mkdirSync(records, { recursive: true })
      writeFileSync(join(records, 'verification-execution.jsonl'), '{"step":1}\n')
      writeFileSync(join(records, 'verification-execution-retry.jsonl'), '{"step":2}\n')
      writeFileSync(join(root, 'projects', 'm1-self', 'records.sqlite'), 'sqlite')
      writeFileSync(join(root, 'notes.txt'), 'other')
    },
    (root) => selectEvidenceFiles(root),
  )
  expect(selection.files.slice(0, 2)).toEqual([
    join(
      'projects',
      'm1-self',
      'verifications',
      'req-1',
      'v1',
      'plan',
      'verification-execution-retry.jsonl',
    ),
    join(
      'projects',
      'm1-self',
      'verifications',
      'req-1',
      'v1',
      'plan',
      'verification-execution.jsonl',
    ),
  ])
  expect(selection.files).toContain(join('projects', 'm1-self', 'records.sqlite'))
  expect(selection.skipped).toEqual([])
})

it('skips a site file that exceeds the whole archive budget instead of truncating it', () => {
  const selection = withSite(
    (root) => {
      writeFileSync(join(root, 'big.jsonl'), 'x'.repeat(2048))
      writeFileSync(join(root, 'small.jsonl'), 'y')
    },
    (root) => selectEvidenceFiles(root, 64),
  )
  expect(selection.files).toEqual(['small.jsonl'])
  expect(selection.skipped).toEqual(['big.jsonl'])
  expect(selection.bytes).toBe(1)
})

it('copies the selected evidence under the report directory', () => {
  const text = withSite(
    (root) => {
      mkdirSync(join(root, 'projects', 'm1-self'), { recursive: true })
      writeFileSync(join(root, 'projects', 'm1-self', 'dev.jsonl'), '{"turn":1}\n')
      const target = join(root, 'out')
      const files = selectEvidenceFiles(root).files
      copyEvidence({ root, targetDir: target, files })
    },
    (root) => {
      const target = join(root, 'out')
      return readFileSync(join(target, 'projects', 'm1-self', 'dev.jsonl'), 'utf8')
    },
  )
  expect(text).toBe('{"turn":1}\n')
})

it('reads only the requested attempt and matches the recorded version even for identical candidates', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(`CREATE TABLE requirement_code_candidates(req_id,plan_version,candidate_version,candidate_sha256);
 CREATE TABLE requirement_verification_attempts(req_id,plan_version,candidate_sha256,attempt_number,verdict,failure_kind,report_sha256,report_json,verified_at);`)
    const row = verificationAttempt()
    for (const req of ['wanted', 'other']) {
      for (const version of [1, 2])
        db.prepare('INSERT INTO requirement_code_candidates VALUES (?,1,?,?)').run(
          req,
          version,
          CANDIDATE_A,
        )
      db.prepare(
        "INSERT INTO requirement_verification_attempts VALUES (?,1,?,1,'block','implementation_defect',?,?,1)",
      ).run(
        req,
        CANDIDATE_A,
        REPORT_SHA,
        String(verificationAttempt({ report: { reqId: req, planVersion: 1 } })['report_json']),
      )
    }
    expect(readVerificationRounds(db, 'wanted')).toEqual(sanitizeVerificationRounds([row]))
    for (const mismatch of [
      { reqId: 'other', candidateVersion: 2 },
      { reqId: 'wanted', candidateVersion: 9 },
    ]) {
      const invalid = verificationAttempt({ report: { planVersion: 1, ...mismatch } })
      db.prepare(
        "UPDATE requirement_verification_attempts SET report_json=? WHERE req_id='wanted'",
      ).run(String(invalid['report_json']))
      expect(readVerificationRounds(db, 'wanted')).toEqual([
        { attemptNumber: 1, candidateSha256: CANDIDATE_A, verdict: 'block' },
      ])
    }
    expect(readVerificationRounds(db, 'missing')).toEqual([])
  } finally {
    db.close()
  }
})

it('keeps the attempt without assigning evidence from a different requirement or plan', () => {
  for (const mismatch of [{ reqId: 'other' }, { planVersion: 4 }]) {
    const row = verificationAttempt({
      row: { req_id: 'wanted', plan_version: 1 },
      report: { reqId: 'wanted', planVersion: 1, ...mismatch },
    })
    expect(sanitizeVerificationRounds([row])[0]).toEqual({
      candidateVersion: 1,
      candidateSha256: CANDIDATE_A,
      attemptNumber: 1,
      verdict: 'block',
    })
  }
})

import { submissionDiagnostic } from '../../../scripts/ts/real-self-evidence.ts'

it.each([
  [1, 'HTTP 401', 'authentication'],
  [1, 'HTTP 429', 'rate_limit'],
  [1, 'HTTP 503', 'upstream'],
  [1, 'ECONNRESET', 'network'],
  [1, 'ETIMEDOUT', 'timeout'],
  [1, 'unknown', 'process'],
  [0, '', 'tool_unobserved'],
  [0, '"tool":"forgeloop_submit_requirement"', 'id_missing'],
  [0, '"tool":"forgeloop_submit_requirement" req-20261215052050-4ac148', 'receipt'],
] as const)('classifies submission %s %s without copying output', (status, stdout, kind) => {
  const result = submissionDiagnostic({
    status,
    stdout,
    stderr: 'sk-private /private',
    signal: null,
  })
  expect(result.kind).toBe(kind)
  expect(JSON.stringify(result)).not.toContain('private')
})

it('publishes only fixed submission and tenant labels', () => {
  expect(
    publicSelfReport({
      failures: [
        '执行失败：需求提交失败：authentication',
        '执行失败：需求提交失败：sk-private',
        '执行失败：协调宿主没有可消费的租户：注册工作区 /private 失败',
      ],
    }).failures,
  ).toEqual(['需求提交失败：authentication', '未分类失败', '工作区注册失败'])
})
