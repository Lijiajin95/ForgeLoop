import { expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  REQUIREMENT,
  REQUIREMENT_DOC,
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
