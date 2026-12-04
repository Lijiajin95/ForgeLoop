import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { exportCandidate, integrateCandidate } from '../src/runtime/integration.js'
import { asyncResult } from './support/runtime.js'

const dirs: string[] = []

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function repo(): Promise<string> {
  return asyncResult(() => {
    const dir = temp('forgeloop-recovery-')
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
  const workspace = temp('forgeloop-recovery-candidate-')
  const baseline = git(repoPath, ['rev-parse', 'HEAD'])
  git(workspace, ['clone', '-q', repoPath, '.'])
  git(workspace, ['config', 'user.email', 'test@example.com'])
  git(workspace, ['config', 'user.name', 'Test'])
  const snapshot = git(workspace, ['rev-parse', 'HEAD'])
  mkdirSync(join(workspace, 'docs'), { recursive: true })
  writeFileSync(join(workspace, 'docs/a.md'), 'change\n')
  git(workspace, ['add', '-A'])
  git(workspace, ['commit', '-qm', 'candidate'])
  const record = await exportCandidate({
    workspace,
    snapshotCommit: snapshot,
    baselineCommit: baseline,
    reqId: 'req-1',
    planVersion: 1,
    requirementVersion: 1,
    candidateVersion: 1,
    outputPath: join(temp('forgeloop-recovery-evidence-'), 'candidate.diff'),
    now: 'now',
  })
  return { record }
}

function base(project: string, record: Awaited<ReturnType<typeof candidate>>['record']) {
  return {
    projectPath: project,
    candidateDiffPath: record.diffPath,
    candidateBaseline: record.baselineCommit,
    expectedDiffSha256: record.diffSha256,
    commitMessage: [
      'feat: recovery',
      '',
      `ForgeLoop requirement: req-1`,
      `Candidate: ${record.candidateSha256}`,
    ].join('\n'),
    evidenceDir: temp('forgeloop-recovery-evidence-'),
    timeoutMs: 30_000,
  }
}

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('candidate commit recovery', () => {
  it('fast-forwards an already created but unmerged commit instead of committing twice', async () => {
    const project = await repo()
    const { record } = await candidate(project)
    const input = base(project, record)
    const lock = join(project, '.git/index.lock')
    const blocked = await integrateCandidate({
      ...input,
      checkCommand: ['node', '-e', `require('node:fs').writeFileSync(${JSON.stringify(lock)}, '')`],
    })
    expect(blocked.ok).toBe(false)
    expect(blocked.commitSha).not.toBe('')
    expect(blocked.detail).toContain('目标分支快进失败')
    expect(existsSync(lock)).toBe(true)
    rmSync(lock, { force: true })

    const recovered = await integrateCandidate({
      ...input,
      checkCommand: ['node', '-e', 'process.exit(0)'],
    })
    expect(recovered.ok).toBe(true)
    expect(recovered.commitSha).toBe(blocked.commitSha)
    expect(git(project, ['rev-parse', 'HEAD'])).toBe(blocked.commitSha)
    expect(git(project, ['rev-list', '--count', 'HEAD'])).toBe('2')
    expect(readFileSync(join(project, 'docs/a.md'), 'utf8')).toBe('change\n')
  })

  it('reports an already merged candidate without creating another commit', async () => {
    const project = await repo()
    const { record } = await candidate(project)
    const input = base(project, record)
    const first = await integrateCandidate({
      ...input,
      checkCommand: ['node', '-e', 'process.exit(0)'],
    })
    expect(first.ok).toBe(true)

    const again = await integrateCandidate({
      ...input,
      checkCommand: ['node', '-e', 'process.exit(0)'],
    })
    expect(again.ok).toBe(true)
    expect(again.commitSha).toBe(first.commitSha)
    expect(git(project, ['rev-list', '--count', 'HEAD'])).toBe('2')
  })
})
