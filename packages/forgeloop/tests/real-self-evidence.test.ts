import { execFileSync } from 'node:child_process'
import { documentViolations } from '../../../scripts/ts/document-policy.ts'
import { DatabaseSync } from 'node:sqlite'
import {
  readVerificationRounds,
  MAX_VERIFICATION_DIAGNOSTIC_ROUNDS,
  sanitizeVerificationRounds,
} from '../../../scripts/ts/real-self-evidence.ts'
import { expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  REQUIREMENT,
  REQUIREMENT_DOC,
  writeSelfBaseline,
  checkSelfRequirement,
  copyEvidence,
  publicSelfReport,
  archiveBuildArtifact,
  archiveSuccessorEvidence,
  archiveSummaryArtifacts,
  archivedArtifactProblems,
  evidenceDiskProblems,
  safeDiagnostic,
  selectEvidenceFiles,
} from '../../../scripts/ts/real-self-evidence.ts'

it('accepts the exact FL-001 request recorded in the isolated baseline', () => {
  expect(REQUIREMENT_DOC).toContain(REQUIREMENT)
  expect(REQUIREMENT).toContain('FL-001')
  expect(REQUIREMENT).toContain('packages/forgeloop/src/runtime/coordinator.ts')
  expect(checkSelfRequirement(REQUIREMENT)).toEqual({ source: true, exact: true })
})

it('keeps the exact self requirement in the isolated records archive and out of the baseline index', () => {
  const root = mkdtempSync(join(tmpdir(), 'fl-self-document-'))
  try {
    const project = join(root, 'project')
    const records = join(root, 'records')
    const recordDir = join(records, 'projects', 'm1-self')
    const git = (...args: string[]) => execFileSync('git', args, { cwd: project, encoding: 'utf8' })
    mkdirSync(project)
    git('init', '-q')
    for (const file of documentViolations([])) {
      mkdirSync(join(project, file, '..'), { recursive: true })
      writeFileSync(join(project, file), 'fixture')
    }
    writeSelfBaseline(project, recordDir, { check: 'check', pack: 'pack' })
    git('add', '-A')
    const files = git('ls-files', '-z').split('\0').filter(Boolean)
    expect(files).not.toContain('docs/m1-self-requirement.md')
    expect(documentViolations(files)).toEqual([])
    expect(files).toContain('scripts/m1-check.mjs')
    expect(files).toContain('scripts/m1-package.mjs')
    const requirement = join('projects', 'm1-self', 'documents', 'm1-self-requirement.md')
    expect(readFileSync(join(records, requirement), 'utf8')).toBe(REQUIREMENT_DOC)
    writeFileSync(join(recordDir, 'dev.jsonl'), 'x'.repeat(Buffer.byteLength(REQUIREMENT_DOC)))
    const selection = selectEvidenceFiles(records, Buffer.byteLength(REQUIREMENT_DOC))
    expect(selection.files).toEqual([requirement])
    expect(selection.skipped).toContain(join('projects', 'm1-self', 'dev.jsonl'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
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

it('keeps the sanitized tool activity next to the verification classification', () => {
  const reason =
    '测试未通过（test_error）：测试 Agent 没有通过工具执行方案中的命令：v4-s1-acceptance-check；' +
    '本轮调用 forgeloop_run_verification_check 2 次；尝试的 label：v4-s1-acceptance-check；其中 1 个 label 未在方案中执行'
  expect(safeDiagnostic(reason)).toBe(
    '独立验证未执行方案命令；检查工具调用 2 次；尝试的 label：v4-s1-acceptance-check；其中 1 个 label 未在方案中执行',
  )
})

it('reports a turn that used only other tools', () => {
  expect(
    safeDiagnostic(
      '测试 Agent 没有通过工具执行方案中的命令：ok；本轮调用了 3 次其他工具，但没有调用 forgeloop_run_verification_check',
    ),
  ).toBe('独立验证未执行方案命令；本轮调用 3 次其他工具')
})

it('reports a turn that used no tools at all', () => {
  expect(safeDiagnostic('测试 Agent 没有通过工具执行方案中的命令：ok；本轮没有调用任何工具')).toBe(
    '独立验证未执行方案命令；本轮没有调用任何工具',
  )
})

it('drops label text that is not a plan label from the activity summary', () => {
  expect(
    safeDiagnostic(
      '测试 Agent 没有通过工具执行方案中的命令：ok；本轮调用 forgeloop_run_verification_check 1 次；尝试的 label：把结果写在回答里',
    ),
  ).toBe('独立验证未执行方案命令；检查工具调用 1 次')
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

it.each(['m1-self', 'm1-self-target'])(
  'retains the %s command and review chain ahead of bulky traces and workspace copies',
  (project) => {
    const base = join('projects', project)
    const requirement = 'req-20261226082848-3b5040'
    const candidate = '98735209ad4a1440'
    const attempt = join(base, 'verifications', requirement, 'v1', candidate, 'attempt-2')
    const integration = join(base, 'integrations', requirement, candidate)
    const receipts = [
      join(base, 'records.sqlite'),
      join(integration, 'commit-check.log'),
      join(attempt, 'verification.json'),
      join(attempt, 'verification-3-s1-accept.log'),
      join(attempt, 'verification-refused-' + 'd'.repeat(64) + '.log'),
      join(attempt, 'business-review.json'),
    ]
    const trace = join(attempt, 'verification-execution.jsonl')
    const duplicate = join(base, 'candidates', requirement, 'verification.json')
    const selection = withSite(
      (root) => {
        mkdirSync(join(root, attempt), { recursive: true })
        mkdirSync(join(root, integration), { recursive: true })
        mkdirSync(join(root, base, 'candidates', requirement), { recursive: true })
        for (const receipt of receipts) writeFileSync(join(root, receipt), '12345678')
        writeFileSync(join(root, trace), 'x'.repeat(38))
        writeFileSync(join(root, duplicate), '{}')
      },
      (root) => selectEvidenceFiles(root, receipts.length * 8),
    )
    expect(selection.files.slice().sort()).toEqual(receipts.slice().sort())
    expect(selection.bytes).toBe(48)
    expect(selection.skipped.slice().sort()).toEqual([trace, duplicate].sort())
  },
)

it('leaves transient host locks out of the evidence archive', () => {
  const selection = withSite(
    (root) => {
      const project = join(root, 'projects', 'm1-self')
      mkdirSync(join(project, 'host.lock'), { recursive: true })
      writeFileSync(join(project, 'host.lock', 'owner.json'), '{}')
      writeFileSync(join(project, 'dev.jsonl'), '{"turn":1}\n')
    },
    (root) => selectEvidenceFiles(root),
  )
  expect(selection.files).toEqual([join('projects', 'm1-self', 'dev.jsonl')])
})

it('skips a selected file that disappears before it is copied', () => {
  const copied = withSite(
    (root) => {
      mkdirSync(join(root, 'projects', 'm1-self'), { recursive: true })
      writeFileSync(join(root, 'projects', 'm1-self', 'dev.jsonl'), 'x')
    },
    (root) =>
      copyEvidence({
        root,
        targetDir: join(root, 'out'),
        files: ['projects/m1-self/gone.jsonl', 'projects/m1-self/dev.jsonl'],
      }),
  )
  expect(copied).toEqual(['projects/m1-self/dev.jsonl'])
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

it('archives a candidate tarball and recomputes its digest', () => {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-artifact-'))
  try {
    const tarball = join(dir, 'forgeloop-dsh-0.0.2.tgz')
    writeFileSync(tarball, 'tarball-bytes')
    const expected = createHash('sha256').update('tarball-bytes').digest('hex')
    const archiveDir = join(dir, 'archive')
    const record = archiveBuildArtifact({
      label: 'fl-002',
      tarball,
      expectedSha256: expected,
      archiveDir,
    })

    expect(record.ok).toBe(true)
    expect(record.sha256).toBe(expected)
    expect(record.expectedSha256).toBe(expected)
    expect(record.file).toBe('artifacts/fl-002-forgeloop-dsh-0.0.2.tgz')
    expect(readFileSync(join(archiveDir, record.file), 'utf8')).toBe('tarball-bytes')

    const mismatch = archiveBuildArtifact({
      label: 'fl-002',
      tarball,
      expectedSha256: '0'.repeat(64),
      archiveDir,
    })
    expect(mismatch.ok).toBe(false)
    expect(mismatch.detail).toContain('不一致')

    const missing = archiveBuildArtifact({
      label: 'fl-002',
      tarball: join(dir, 'missing.tgz'),
      expectedSha256: expected,
      archiveDir,
    })
    expect(missing.ok).toBe(false)
    expect(missing.detail).toContain('不存在')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('writes the archived artifact records back into the run summary', () => {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-artifact-summary-'))
  try {
    const first = join(dir, 'first.tgz')
    const second = join(dir, 'second.tgz')
    writeFileSync(first, 'first-bytes')
    writeFileSync(second, 'second-bytes')
    const sha = (text: string) => createHash('sha256').update(text).digest('hex')
    const summary: Record<string, unknown> = {
      values: { tarball: first, buildSha: sha('first-bytes') },
      successor: { tarball: second, buildSha: sha('second-bytes') },
    }
    const records = archiveSummaryArtifacts(summary, join(dir, 'archive'))

    expect(records.map((record) => record.ok)).toEqual([true, true])
    expect(summary['archivedArtifacts']).toEqual(records)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('turns a failed candidate artifact archive into an explicit acceptance problem', () => {
  const problems = archivedArtifactProblems([
    {
      label: 'fl-001',
      file: 'artifacts/fl-001-a.tgz',
      sha256: 'a'.repeat(64),
      expectedSha256: 'a'.repeat(64),
      ok: true,
      detail: '已归档并复算摘要一致',
    },
    {
      label: 'fl-002',
      file: 'artifacts/fl-002-b.tgz',
      sha256: '',
      expectedSha256: 'b'.repeat(64),
      ok: false,
      detail: '候选 tarball 不存在：/tmp/x.tgz',
    },
  ])

  expect(problems).toHaveLength(1)
  expect(problems[0]).toContain('fl-002')
  expect(problems[0]).toContain('候选 tarball 不存在')
})

it('fails the archive when free disk space is below the required reserve', () => {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-evidence-disk-'))
  try {
    expect(evidenceDiskProblems(dir, 0)).toEqual([])
    const problems = evidenceDiskProblems(dir, Number.MAX_SAFE_INTEGER)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('剩余空间')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('archives successor evidence beyond the coordinator 24MB cap so plan and dev sessions survive', () => {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-successor-archive-'))
  try {
    const sessions = join(dir, 'target', 'records', 'projects', 'm1-self-target', 'sessions')
    mkdirSync(sessions, { recursive: true })
    for (let index = 1; index <= 4; index += 1) {
      writeFileSync(join(sessions, `execution-${index}.jsonl`), 'x'.repeat(7 * 1024 * 1024))
    }
    writeFileSync(join(sessions, 'plan.jsonl'), 'small plan transcript')
    const summary: Record<string, unknown> = {}

    archiveSuccessorEvidence({
      targetDir: join(dir, 'target'),
      archiveDir: join(dir, 'archive'),
      summary,
    })

    expect(summary['successorEvidence']).toMatchObject({ files: 5, skipped: 0 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('supplies the same task test command to the coordinator and its successor without the commit flag', () => {
  const source = readFileSync(
    new URL('../../../scripts/ts/real-self-e2e.ts', import.meta.url),
    'utf8',
  )
  expect(source.match(/engineeringFacts: SELF_ENGINEERING_FACTS,/g)).toHaveLength(2)
  const facts = source.split('const SELF_ENGINEERING_FACTS = [')[1]?.split('\n]')[0]
  expect(facts).toContain('["node","scripts/m1-check.mjs"]')
  expect(facts).not.toContain('--workspace')
  expect(facts).not.toContain('--commit')
})

it('builds the verification workspace before package test checks run there', () => {
  const source = readFileSync(
    new URL('../../../scripts/ts/real-self-e2e.ts', import.meta.url),
    'utf8',
  )
  const matches = source.match(
    /worktreePrepareCommand: \['pnpm', '--filter', 'forgeloop-dsh', 'run', 'build'\]/g,
  )
  expect(matches).toHaveLength(2)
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
