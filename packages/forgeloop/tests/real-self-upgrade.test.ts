import { expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  configSnapshot,
  committedFiles,
  committedScopeProblems,
  continuityDigest,
  fl002ModuleFiles,
  fl002TestFiles,
  readSuccessorEvidence,
  successorIdentityProblems,
  tarballProblems,
  upgradeApplyProblems,
  upgradeIdentityProblems,
  waitForFollowupAcceptance,
  workspaceOfRequirement,
  type SuccessorEvidence,
} from '../../../scripts/ts/real-self-upgrade.ts'

const CANDIDATE = 'a'.repeat(64)
const COMMIT = 'b'.repeat(40)
const BUILD = 'c'.repeat(64)

function evidence(): SuccessorEvidence {
  return {
    requirement: { status: 'committed' },
    candidate: { candidate_sha256: CANDIDATE, plan_version: 1, requirement_version: 1 },
    commit: { candidate_sha256: CANDIDATE, commit_sha: COMMIT },
    build: {
      candidate_sha256: CANDIDATE,
      artifact_sha256: BUILD,
      package_version: '0.0.2',
      tarball: '/tmp/fl-002.tgz',
    },
    review: {
      verdict: 'pass',
      candidate_sha256: CANDIDATE,
      verification_sha256: BUILD,
      requirement_version: 1,
      report_sha256: 'f'.repeat(64),
      report_ok: true,
    },
    verification: {
      verdict: 'pass',
      candidate_sha256: CANDIDATE,
      verification_sha256: BUILD,
      requirement_version: 1,
      report_sha256: BUILD,
      report_ok: true,
    },
    admission: { decision: 'admit', requirement_version: 1 },
    planVersion: 1,
    requirementVersionCount: 1,
  }
}

const successor = { commitSha: COMMIT, buildSha: BUILD, tarball: '/tmp/fl-002.tgz' }

it('accepts matching FL-002 identities and names each mismatch', () => {
  expect(successorIdentityProblems(successor, evidence())).toEqual([])

  const wrongCommit = successorIdentityProblems(successor, {
    ...evidence(),
    commit: { candidate_sha256: 'd'.repeat(64), commit_sha: COMMIT },
  })
  expect(wrongCommit).toEqual([expect.stringContaining('受控提交的候选与最终候选不一致')])

  const notCommitted = successorIdentityProblems(successor, {
    ...evidence(),
    requirement: { status: 'developing' },
  })
  expect(notCommitted).toEqual([expect.stringContaining('需求状态不是 committed')])

  const wrongReview = successorIdentityProblems(successor, {
    ...evidence(),
    review: { ...evidence().review, verdict: 'block' },
  })
  expect(wrongReview).toEqual([expect.stringContaining('业务终审')])

  expect(successorIdentityProblems({ ...successor, buildSha: 'e'.repeat(64) }, evidence())).toEqual(
    [expect.stringContaining('buildSha')],
  )
})

it('rejects a business review bound to another verification, requirement version or report file', () => {
  const base = evidence()
  expect(
    successorIdentityProblems(successor, {
      ...base,
      review: { ...base.review, verification_sha256: 'd'.repeat(64) },
    }),
  ).toEqual([expect.stringContaining('业务终审绑定的验证与当前验证不一致')])
  expect(
    successorIdentityProblems(successor, {
      ...base,
      review: { ...base.review, requirement_version: 2 },
    }),
  ).toEqual([expect.stringContaining('业务终审绑定的需求版本已过期')])
  expect(
    successorIdentityProblems(successor, {
      ...base,
      review: { ...base.review, report_ok: false },
    }),
  ).toEqual([expect.stringContaining('业务终审报告文件缺失或摘要不一致')])
  expect(
    successorIdentityProblems(successor, {
      ...base,
      review: undefined,
    }),
  ).toEqual([expect.stringContaining('没有针对最终候选的业务终审 pass')])
})

it('rejects verification bound to another requirement version or an unreadable report', () => {
  const base = evidence()
  expect(
    successorIdentityProblems(successor, {
      ...base,
      verification: { ...base.verification, requirement_version: 2 },
    }),
  ).toEqual([expect.stringContaining('独立测试绑定的需求版本已过期')])
  expect(
    successorIdentityProblems(successor, {
      ...base,
      verification: { ...base.verification, report_ok: false },
    }),
  ).toEqual([expect.stringContaining('独立测试报告文件缺失或摘要不一致')])
  expect(
    successorIdentityProblems(successor, {
      ...base,
      admission: { decision: 'admit', requirement_version: 2 },
    }),
  ).toEqual([expect.stringContaining('系统准入绑定的需求版本已过期')])
})

it('requires a real tarball whose recomputed sha256 matches the candidate build', () => {
  const ok = tarballProblems({
    tarball: '/tmp/fl-002.tgz',
    existence: true,
    actualSha256: BUILD,
    expectedSha256: BUILD,
    bytes: 100,
  })
  expect(ok).toEqual([])

  expect(
    tarballProblems({
      tarball: '/tmp/fl-002.tgz',
      existence: true,
      actualSha256: 'd'.repeat(64),
      expectedSha256: BUILD,
      bytes: 100,
    }),
  ).toEqual([expect.stringContaining('sha256 不符')])

  expect(
    tarballProblems({
      tarball: '',
      existence: false,
      actualSha256: '',
      expectedSha256: BUILD,
      bytes: 0,
    }),
  ).toEqual([expect.stringContaining('不存在')])
})

const expected = { buildSha256: BUILD, version: '0.0.2', previousPid: 1111 }

function applied(): Record<string, unknown> {
  return {
    ok: true,
    state: 'applied',
    artifactSha256: BUILD,
    runningArtifactSha256: BUILD,
    version: '0.0.2',
    runningPid: 4321,
    runningStartedAt: '2026-12-18T12:00:00.000Z',
  }
}

it('requires the second install to swap the host process and the running artifact digest', () => {
  expect(upgradeApplyProblems(applied(), expected)).toEqual([])

  expect(upgradeApplyProblems({ ...applied(), ok: false, detail: '安装失败' }, expected)).toEqual([
    expect.stringContaining('apply 未成功'),
  ])
  expect(upgradeApplyProblems({ ...applied(), runningPid: 1111 }, expected)).toEqual([
    expect.stringContaining('runningPid 与升级前相同'),
  ])
  expect(
    upgradeApplyProblems({ ...applied(), runningArtifactSha256: 'e'.repeat(64) }, expected),
  ).toEqual([expect.stringContaining('运行身份摘要')])
})

function status(): Record<string, unknown> {
  const digest = 'f'.repeat(64)
  return {
    ok: true,
    state: 'running',
    version: '0.0.2',
    installedVersion: '0.0.2',
    identityVersion: '0.0.2',
    identityKind: 'forgeloop-runtime-identity',
    artifactSha256: BUILD,
    runningArtifactSha256: BUILD,
    runningPid: 4321,
    hostPid: 4321,
    port: 4444,
    indexSha256: digest,
    installedIndexSha256: digest,
    serviceSha256: digest,
    installedServiceSha256: digest,
    clientSha256: digest,
    installedClientSha256: digest,
  }
}

it('requires the running module identity to match installed content and the new process', () => {
  expect(upgradeIdentityProblems(status(), expected)).toEqual([])

  expect(
    upgradeIdentityProblems({ ...status(), installedIndexSha256: 'e'.repeat(64) }, expected),
  ).toEqual([expect.stringContaining('indexSha256')])
  expect(upgradeIdentityProblems({ ...status(), hostPid: 999 }, expected)).toEqual([
    expect.stringContaining('hostPid'),
  ])
  expect(
    upgradeIdentityProblems({ ...status(), runningPid: 1111, hostPid: 1111 }, expected),
  ).toEqual([expect.stringContaining('升级前的进程')])
  expect(upgradeIdentityProblems({ ...status(), identityVersion: '0.0.1' }, expected)).toEqual([
    expect.stringContaining('identityVersion'),
  ])
})

function recordsDb(): { dir: string; path: string } {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-upgrade-records-'))
  const path = join(dir, 'records.sqlite')
  const db = new DatabaseSync(path)
  db.exec(`
    CREATE TABLE requirements (req_id TEXT, status TEXT, blocked_reason TEXT, source TEXT);
    CREATE TABLE requirement_versions (req_id TEXT);
    CREATE TABLE requirement_code_candidates (req_id TEXT);
    CREATE TABLE requirement_commits (req_id TEXT);
    CREATE TABLE requirement_candidate_builds (req_id TEXT);
    CREATE TABLE requirement_verification_attempts (req_id TEXT);
    CREATE TABLE requirement_business_reviews (req_id TEXT);
    CREATE TABLE requirement_task_artifacts (req_id TEXT);
    CREATE TABLE requirement_admissions (req_id TEXT);
    CREATE TABLE requirement_dev_sessions (req_id TEXT, workspace TEXT, assigned_at TEXT);
  `)
  db.close()
  return { dir, path }
}

it('keeps a stable continuity digest until a historical record changes', () => {
  const { dir, path } = recordsDb()
  try {
    const before = continuityDigest(path)
    expect(continuityDigest(path)).toBe(before)
    const db = new DatabaseSync(path)
    db.exec(
      "INSERT INTO requirements (req_id, status, blocked_reason) VALUES ('req-1', 'committed', '已提交')",
    )
    db.close()
    expect(continuityDigest(path)).not.toBe(before)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('finds the FL-002 workspace recorded on the dev session binding', () => {
  const { dir, path } = recordsDb()
  try {
    const db = new DatabaseSync(path)
    db.exec(
      "INSERT INTO requirement_dev_sessions VALUES ('req-2', '/tmp/ws-2', '2026-12-18T10:00:00.000Z')",
    )
    db.close()
    expect(workspaceOfRequirement(path, 'req-2')).toBe('/tmp/ws-2')
    expect(workspaceOfRequirement(path, 'missing')).toBe('')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('recognises a newly submitted requirement as accepted by the upgraded instance', async () => {
  const { dir, path } = recordsDb()
  try {
    const db = new DatabaseSync(path)
    db.exec(
      "INSERT INTO requirements (req_id, status, blocked_reason, source) VALUES ('req-3', 'analysis_pending', '', 'dsh-session:sess:tool')",
    )
    db.close()
    const accepted = await waitForFollowupAcceptance({
      dbPath: path,
      reqId: 'req-3',
      sleep: () => Promise.resolve(),
      timeoutMs: 0,
    })
    expect(accepted).toMatchObject({ reqId: 'req-3', accepted: true, status: 'analysis_pending' })
    const missing = await waitForFollowupAcceptance({
      dbPath: path,
      reqId: 'missing',
      sleep: () => Promise.resolve(),
      timeoutMs: 0,
    })
    expect(missing.accepted).toBe(false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

function successorRecordsDb(): { dir: string; path: string; db: DatabaseSync } {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-upgrade-evidence-'))
  const path = join(dir, 'records.sqlite')
  const db = new DatabaseSync(path)
  db.exec(`
    CREATE TABLE requirements (req_id TEXT, status TEXT);
    CREATE TABLE requirement_versions (req_id TEXT);
    CREATE TABLE requirement_code_candidates (req_id TEXT, plan_version INTEGER, candidate_version INTEGER, candidate_sha256 TEXT, requirement_version INTEGER, snapshot_commit TEXT);
    CREATE TABLE requirement_commits (req_id TEXT, candidate_sha256 TEXT, commit_sha TEXT, committed_at TEXT);
    CREATE TABLE requirement_candidate_builds (req_id TEXT, candidate_sha256 TEXT, artifact_sha256 TEXT, package_version TEXT, tarball TEXT, built_at TEXT);
    CREATE TABLE requirement_verifications (req_id TEXT, plan_version INTEGER, candidate_sha256 TEXT, requirement_version INTEGER, verdict TEXT, report_path TEXT, report_sha256 TEXT, verified_at TEXT);
    CREATE TABLE requirement_business_reviews (req_id TEXT, plan_version INTEGER, candidate_sha256 TEXT, requirement_version INTEGER, verification_sha256 TEXT, verdict TEXT, report_path TEXT, report_sha256 TEXT, reviewed_at TEXT);
    CREATE TABLE requirement_admissions (req_id TEXT, decision TEXT, requirement_version INTEGER, created_at TEXT);
    CREATE TABLE requirement_task_plans (req_id TEXT, plan_version INTEGER);
  `)
  return { dir, path, db }
}

function reportFile(dir: string, name: string, content: string): { path: string; sha256: string } {
  const path = join(dir, name)
  writeFileSync(path, content, 'utf8')
  return { path, sha256: createHash('sha256').update(content).digest('hex') }
}

it('reads the final candidate evidence by time, not by the per-candidate attempt number', () => {
  const { dir, path, db } = successorRecordsDb()
  try {
    const verification3 = reportFile(dir, 'verification-3.json', '{"v":3}')
    const verification4 = reportFile(dir, 'verification-4.json', '{"v":4}')
    const review3 = reportFile(dir, 'review-3.json', '{"r":3}')
    const review4 = reportFile(dir, 'review-4.json', '{"r":4}')
    db.exec(`
      INSERT INTO requirements VALUES ('req-3', 'committed');
      INSERT INTO requirement_versions VALUES ('req-3');
      INSERT INTO requirement_task_plans VALUES ('req-3', 1);
      INSERT INTO requirement_code_candidates VALUES ('req-3', 1, 1, '${'1'.repeat(64)}', 1, 's1');
      INSERT INTO requirement_code_candidates VALUES ('req-3', 1, 2, '${BUILD}', 1, 's2');
      INSERT INTO requirement_commits VALUES ('req-3', '${BUILD}', '${COMMIT}', '2026-12-18T11:07:52.000Z');
      INSERT INTO requirement_candidate_builds VALUES ('req-3', '${BUILD}', '${BUILD}', '0.0.2', '/tmp/fl-002.tgz', '2026-12-18T11:07:57.000Z');
      INSERT INTO requirement_admissions VALUES ('req-3', 'admit', 1, '2026-12-18T10:19:21.000Z');
    `)
    db.prepare('INSERT INTO requirement_verifications VALUES (?,?,?,?,?,?,?,?)').run(
      'req-3',
      1,
      '1'.repeat(64),
      1,
      'pass',
      verification3.path,
      verification3.sha256,
      '2026-12-18T10:59:01.000Z',
    )
    db.prepare('INSERT INTO requirement_verifications VALUES (?,?,?,?,?,?,?,?)').run(
      'req-3',
      1,
      BUILD,
      1,
      'pass',
      verification4.path,
      verification4.sha256,
      '2026-12-18T11:05:59.000Z',
    )
    db.prepare('INSERT INTO requirement_business_reviews VALUES (?,?,?,?,?,?,?,?,?)').run(
      'req-3',
      1,
      '1'.repeat(64),
      1,
      verification3.sha256,
      'pass',
      review3.path,
      review3.sha256,
      '2026-12-18T10:59:37.000Z',
    )
    db.prepare('INSERT INTO requirement_business_reviews VALUES (?,?,?,?,?,?,?,?,?)').run(
      'req-3',
      1,
      BUILD,
      1,
      verification4.sha256,
      'pass',
      review4.path,
      review4.sha256,
      '2026-12-18T11:06:13.000Z',
    )
    const evidence = readSuccessorEvidence(path, 'req-3')
    expect(evidence.candidate?.['candidate_sha256']).toBe(BUILD)
    expect(evidence.verification?.['candidate_sha256']).toBe(BUILD)
    expect(evidence.verification?.['report_ok']).toBe(true)
    expect(evidence.review?.['candidate_sha256']).toBe(BUILD)
    expect(evidence.review?.['verification_sha256']).toBe(verification4.sha256)
    expect(evidence.review?.['report_ok']).toBe(true)
    expect(
      successorIdentityProblems(
        { commitSha: COMMIT, buildSha: BUILD, tarball: '/tmp/fl-002.tgz' },
        evidence,
      ),
    ).toEqual([])
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('does not let the previous candidate review pass for the final candidate', () => {
  const { dir, path, db } = successorRecordsDb()
  try {
    const verification3 = reportFile(dir, 'verification-3.json', '{"v":3}')
    const verification4 = reportFile(dir, 'verification-4.json', '{"v":4}')
    const review3 = reportFile(dir, 'review-3.json', '{"r":3}')
    db.exec(`
      INSERT INTO requirements VALUES ('req-4', 'committed');
      INSERT INTO requirement_versions VALUES ('req-4');
      INSERT INTO requirement_task_plans VALUES ('req-4', 1);
      INSERT INTO requirement_code_candidates VALUES ('req-4', 1, 3, '${'3'.repeat(64)}', 1, 's3');
      INSERT INTO requirement_code_candidates VALUES ('req-4', 1, 4, '${BUILD}', 1, 's4');
      INSERT INTO requirement_commits VALUES ('req-4', '${BUILD}', '${COMMIT}', '2026-12-18T11:07:52.000Z');
      INSERT INTO requirement_candidate_builds VALUES ('req-4', '${BUILD}', '${BUILD}', '0.0.2', '/tmp/fl-002.tgz', '2026-12-18T11:07:57.000Z');
      INSERT INTO requirement_admissions VALUES ('req-4', 'admit', 1, '2026-12-18T10:19:21.000Z');
    `)
    db.prepare('INSERT INTO requirement_verifications VALUES (?,?,?,?,?,?,?,?)').run(
      'req-4',
      1,
      '3'.repeat(64),
      1,
      'pass',
      verification3.path,
      verification3.sha256,
      '2026-12-18T10:59:01.000Z',
    )
    db.prepare('INSERT INTO requirement_verifications VALUES (?,?,?,?,?,?,?,?)').run(
      'req-4',
      1,
      BUILD,
      1,
      'pass',
      verification4.path,
      verification4.sha256,
      '2026-12-18T11:05:59.000Z',
    )
    db.prepare('INSERT INTO requirement_business_reviews VALUES (?,?,?,?,?,?,?,?,?)').run(
      'req-4',
      1,
      '3'.repeat(64),
      1,
      verification3.sha256,
      'pass',
      review3.path,
      review3.sha256,
      '2026-12-18T10:59:37.000Z',
    )
    const evidence = readSuccessorEvidence(path, 'req-4')
    expect(evidence.review).toBeUndefined()
    expect(evidence.verification?.['candidate_sha256']).toBe(BUILD)
    const problems = successorIdentityProblems(
      { commitSha: COMMIT, buildSha: BUILD, tarball: '/tmp/fl-002.tgz' },
      evidence,
    )
    expect(problems).toEqual([expect.stringContaining('没有针对最终候选的业务终审 pass')])
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('reads only review rows bound to the final candidate verification and requirement version', () => {
  const { dir, path, db } = successorRecordsDb()
  try {
    const verification4 = reportFile(dir, 'verification-4.json', '{"v":4}')
    const review4 = reportFile(dir, 'review-4.json', '{"r":4}')
    db.exec(`
      INSERT INTO requirements VALUES ('req-5', 'committed');
      INSERT INTO requirement_versions VALUES ('req-5');
      INSERT INTO requirement_versions VALUES ('req-5');
      INSERT INTO requirement_task_plans VALUES ('req-5', 1);
      INSERT INTO requirement_code_candidates VALUES ('req-5', 1, 4, '${BUILD}', 2, 's4');
      INSERT INTO requirement_commits VALUES ('req-5', '${BUILD}', '${COMMIT}', '2026-12-18T11:07:52.000Z');
      INSERT INTO requirement_candidate_builds VALUES ('req-5', '${BUILD}', '${BUILD}', '0.0.2', '/tmp/fl-002.tgz', '2026-12-18T11:07:57.000Z');
      INSERT INTO requirement_admissions VALUES ('req-5', 'admit', 1, '2026-12-18T10:19:21.000Z');
    `)
    db.prepare('INSERT INTO requirement_verifications VALUES (?,?,?,?,?,?,?,?)').run(
      'req-5',
      1,
      BUILD,
      1,
      'pass',
      verification4.path,
      verification4.sha256,
      '2026-12-18T11:05:59.000Z',
    )
    db.prepare('INSERT INTO requirement_business_reviews VALUES (?,?,?,?,?,?,?,?,?)').run(
      'req-5',
      1,
      BUILD,
      1,
      verification4.sha256,
      'pass',
      review4.path,
      review4.sha256,
      '2026-12-18T11:06:13.000Z',
    )
    const evidence = readSuccessorEvidence(path, 'req-5')
    expect(evidence.verification).toBeUndefined()
    expect(evidence.review).toBeUndefined()
    expect(evidence.admission).toBeUndefined()
    const problems = successorIdentityProblems(
      { commitSha: COMMIT, buildSha: BUILD, tarball: '/tmp/fl-002.tgz' },
      evidence,
    )
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.stringContaining('最新验证'),
        expect.stringContaining('业务终审'),
        expect.stringContaining('系统准入'),
      ]),
    )
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('snapshots the target config and flags a missing autonomy or model route', () => {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-upgrade-config-'))
  const path = join(dir, 'config.json')
  try {
    writeFileSync(
      path,
      JSON.stringify({
        autonomy: { enabled: true, allowCodeCommit: true, commitCheckCommand: ['node', 'x.mjs'] },
        agent: { provider: 'qwen-token-plan-cn', model: 'deepseek-v4.1-flash-1017' },
      }),
    )
    const ok = configSnapshot(path)
    expect(ok.problems).toEqual([])
    expect(ok.digest).toHaveLength(64)

    writeFileSync(path, JSON.stringify({ autonomy: { enabled: false }, agent: {} }))
    const broken = configSnapshot(path)
    expect(broken.problems).toEqual([
      expect.stringContaining('autonomy'),
      expect.stringContaining('commitCheckCommand'),
      expect.stringContaining('模型路由'),
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('derives the FL-002 modules and tests to verify from its committed files', () => {
  const files = [
    'packages/forgeloop/src/domain/advance-block.ts',
    'packages/forgeloop/src/domain/auto-queue.ts',
    'packages/forgeloop/src/runtime/service.ts',
    'packages/forgeloop/src/client/parts/part-02.ts',
    'packages/forgeloop/src/client/types.d.ts',
    'packages/forgeloop/tests/advance-block-reason.test.ts',
    'packages/forgeloop/tests/advance-block-detail.test.ts',
    'packages/forgeloop/tests/__snapshots__/mutation-gap-service.test.ts.snap',
    'scripts/m1-check.mjs',
  ]
  expect(fl002ModuleFiles(files)).toEqual([
    'lib/domain/advance-block.js',
    'lib/domain/auto-queue.js',
    'lib/runtime/service.js',
  ])
  expect(fl002TestFiles(files)).toEqual([
    'tests/advance-block-reason.test.ts',
    'tests/advance-block-detail.test.ts',
  ])
})

it('reads the committed files list from the successor database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-upgrade-commit-files-'))
  const path = join(dir, 'records.sqlite')
  try {
    const db = new DatabaseSync(path)
    db.exec('CREATE TABLE requirement_commits (req_id TEXT, files_json TEXT, committed_at TEXT)')
    db.exec(
      `INSERT INTO requirement_commits VALUES ('req-1', '["packages/forgeloop/src/a.ts"]', '2026-12-19T00:00:00.000Z')`,
    )
    db.close()
    expect(committedFiles(path, 'req-1')).toEqual(['packages/forgeloop/src/a.ts'])
    expect(committedFiles(path, 'missing')).toEqual([])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('rejects committed files outside the requirement declared scope', () => {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-upgrade-scope-'))
  const path = join(dir, 'records.sqlite')
  try {
    const db = new DatabaseSync(path)
    db.exec('CREATE TABLE requirement_versions (req_id TEXT, version INTEGER, text TEXT)')
    db.exec('CREATE TABLE requirement_commits (req_id TEXT, files_json TEXT, committed_at TEXT)')
    db.prepare('INSERT INTO requirement_versions VALUES (?,?,?)').run(
      'req-1',
      1,
      '允许修改的文件（仅限）：\n- packages/forgeloop/src/a.ts\n\n非目标：不改状态机',
    )
    db.prepare('INSERT INTO requirement_commits VALUES (?,?,?)').run(
      'req-1',
      JSON.stringify(['packages/forgeloop/src/a.ts']),
      '2026-12-21T00:00:00.000Z',
    )
    expect(committedScopeProblems(path, 'req-1')).toEqual([])
    db.prepare('INSERT INTO requirement_commits VALUES (?,?,?)').run(
      'req-1',
      JSON.stringify(['packages/forgeloop/src/a.ts', 'packages/forgeloop/package.json']),
      '2026-12-21T00:00:01.000Z',
    )
    expect(committedScopeProblems(path, 'req-1')).toEqual([
      '受控提交超出需求允许修改的文件（req-1）：packages/forgeloop/package.json',
    ])
    db.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('does not constrain committed files when the requirement declares no scope', () => {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-upgrade-scope-none-'))
  const path = join(dir, 'records.sqlite')
  try {
    const db = new DatabaseSync(path)
    db.exec('CREATE TABLE requirement_versions (req_id TEXT, version INTEGER, text TEXT)')
    db.exec('CREATE TABLE requirement_commits (req_id TEXT, files_json TEXT, committed_at TEXT)')
    db.prepare('INSERT INTO requirement_versions VALUES (?,?,?)').run('req-1', 1, '实现一个功能')
    db.prepare('INSERT INTO requirement_commits VALUES (?,?,?)').run(
      'req-1',
      JSON.stringify(['any/file.ts']),
      '2026-12-21T00:00:00.000Z',
    )
    expect(committedScopeProblems(path, 'req-1')).toEqual([])
    db.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
