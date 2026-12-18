import { expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  continuityDigest,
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
    review: { verdict: 'pass', candidate_sha256: CANDIDATE },
    verification: { verdict: 'pass', candidate_sha256: CANDIDATE },
    admission: { decision: 'admit' },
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
    review: { verdict: 'block', candidate_sha256: CANDIDATE },
  })
  expect(wrongReview).toEqual([expect.stringContaining('业务终审')])

  expect(successorIdentityProblems({ ...successor, buildSha: 'e'.repeat(64) }, evidence())).toEqual(
    [expect.stringContaining('buildSha')],
  )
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
