import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { exportCandidate, integrateCandidate } from '../src/runtime/integration.js'
import { commitBindingDecision, type CommitBindingFacts } from '../src/domain/commit-binding.js'
import { asyncResult } from './support/runtime.js'

const dirs: string[] = []

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function repo(): Promise<string> {
  return asyncResult(() => {
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-commit-recheck-'))
    dirs.push(dir)
    git(dir, ['init', '-q'])
    git(dir, ['config', 'user.email', 'test@example.com'])
    git(dir, ['config', 'user.name', 'Test'])
    writeFileSync(join(dir, 'README.md'), 'base\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'base'])
    return dir
  })
}

async function candidate(repoPath: string) {
  const workspace = mkdtempSync(join(tmpdir(), 'forgeloop-commit-candidate-'))
  dirs.push(workspace)
  const baseline = git(repoPath, ['rev-parse', 'HEAD'])
  git(workspace, ['clone', '-q', repoPath, '.'])
  git(workspace, ['config', 'user.email', 'test@example.com'])
  git(workspace, ['config', 'user.name', 'Test'])
  const snapshot = git(workspace, ['rev-parse', 'HEAD'])
  writeFileSync(join(workspace, 'feature.txt'), 'feature\n')
  git(workspace, ['add', '-A'])
  git(workspace, ['commit', '-qm', 'candidate'])
  const outputPath = join(workspace, 'candidate.diff')
  const record = await exportCandidate({
    workspace,
    snapshotCommit: snapshot,
    baselineCommit: baseline,
    reqId: 'req-1',
    planVersion: 1,
    requirementVersion: 1,
    candidateVersion: 1,
    outputPath,
    now: 'now',
  })
  return { record }
}

function evidence(): string {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-commit-evidence-'))
  dirs.push(dir)
  return dir
}

function binding(overrides: Partial<CommitBindingFacts> = {}): CommitBindingFacts {
  return {
    requirementExists: true,
    status: 'verifying',
    stopped: false,
    requirementVersion: 2,
    planVersion: 2,
    planRequirementVersion: 2,
    candidateRequirementVersion: 2,
    authorizedPlanVersion: 2,
    authorizationDetail: '',
    latestCandidateSha256: 'c'.repeat(64),
    candidateSha256: 'c'.repeat(64),
    ...overrides,
  }
}

function blockedDetail(facts: CommitBindingFacts): string {
  const decision = commitBindingDecision(facts)
  if (decision.ok) throw new Error('expected the commit binding to be rejected')
  return decision.detail
}

describe('提交写入前的业务复核判定', () => {
  it('同一版本、同一候选且已授权时放行', () => {
    expect(commitBindingDecision(binding()).ok).toBe(true)
  })

  it('需求消失、取消、终态或收到停止时拒绝', () => {
    expect(blockedDetail(binding({ requirementExists: false }))).toContain('不存在')
    expect(blockedDetail(binding({ status: 'cancelled' }))).toContain('已取消')
    expect(blockedDetail(binding({ status: 'committed' }))).toContain('终态')
    expect(blockedDetail(binding({ stopped: true }))).toContain('停止')
  })

  it('版本变化、授权失效、任务包被替换或候选被更新时拒绝', () => {
    expect(blockedDetail(binding({ planRequirementVersion: 1 }))).toContain('需求版本已变化')
    expect(blockedDetail(binding({ candidateRequirementVersion: 1 }))).toContain('需求版本已变化')
    expect(
      blockedDetail(binding({ authorizedPlanVersion: null, authorizationDetail: '准入已过期' })),
    ).toContain('准入已过期')
    expect(blockedDetail(binding({ authorizedPlanVersion: 3 }))).toContain('已被新版本替换')
    expect(blockedDetail(binding({ latestCandidateSha256: 'd'.repeat(64) }))).toContain(
      '已有更新的候选',
    )
  })
})

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('提交检查后、写入前的业务复核', () => {
  it('同版本对照：复核通过后正常提交并推进 HEAD', async () => {
    const project = await repo()
    const { record } = await candidate(project)
    const before = git(project, ['rev-parse', 'HEAD'])
    const result = await integrateCandidate({
      projectPath: project,
      candidateDiffPath: record.diffPath,
      candidateBaseline: record.baselineCommit,
      expectedDiffSha256: record.diffSha256,
      checkCommand: ['node', '-e', 'process.exit(0)'],
      commitMessage: 'feat: test',
      evidenceDir: evidence(),
      timeoutMs: 30_000,
      preWrite: () => ({ ok: true }),
    })
    expect(result.ok, result.detail).toBe(true)
    expect(result.commitSha).not.toBe(before)
    expect(readFileSync(join(project, 'feature.txt'), 'utf8')).toBe('feature\n')
  })

  it('提交检查期间发生修订时，不提交、不动工作树、暂存区与 HEAD', async () => {
    const project = await repo()
    const { record } = await candidate(project)
    const before = git(project, ['rev-parse', 'HEAD'])
    const dir = evidence()
    const marker = join(dir, 'revision-during-check')
    const result = await integrateCandidate({
      projectPath: project,
      candidateDiffPath: record.diffPath,
      candidateBaseline: record.baselineCommit,
      expectedDiffSha256: record.diffSha256,
      checkCommand: ['node', '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, '1')`],
      commitMessage: 'feat: test',
      evidenceDir: dir,
      timeoutMs: 30_000,
      preWrite: () =>
        readFileSync(marker, 'utf8') === '1'
          ? { ok: false, detail: '需求已修订：旧候选不能写入工作树或提交' }
          : { ok: true },
    })
    expect(result.ok).toBe(false)
    expect(result.checkPassed).toBe(true)
    expect(result.detail).toContain('需求已修订')
    expect(result.commitSha).toBe('')
    expect(git(project, ['rev-parse', 'HEAD'])).toBe(before)
    expect(git(project, ['status', '--porcelain'])).toBe('')
    expect(git(project, ['diff', '--cached', '--name-only'])).toBe('')
  })
})
