import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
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
  it('preserves the failed check output by digest after a successful retry', async () => {
    const project = await repo()
    const { record } = await candidate(project)
    const input = base(project, record)
    const failed = await integrateCandidate({
      ...input,
      checkCommand: ['node', '-e', "console.error('first-attempt');process.exit(4)"],
    })
    expect(failed.ok).toBe(false)
    const original = readFileSync(failed.checkLogPath, 'utf8')
    expect(original).toContain('exit_code: 4')
    const passed = await integrateCandidate({
      ...input,
      checkCommand: ['git', 'rev-parse', 'HEAD'],
    })
    expect(passed.ok).toBe(true)
    expect(readFileSync(passed.checkLogPath, 'utf8')).not.toContain('first-attempt')
    expect(
      readFileSync(join(input.evidenceDir, failed.checkSha256 + '-commit-check.log'), 'utf8'),
    ).toBe(original)
  })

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
    const hookLog = readFileSync(blocked.checkLogPath, 'utf8')
    expect(hookLog).toContain('[git commit] exit_code: 0')
    expect(existsSync(lock)).toBe(true)
    rmSync(lock, { force: true })

    const refused = await integrateCandidate({
      ...input,
      checkCommand: ['node', '--version'],
      preWrite: () => ({ ok: false, detail: '需求已修订' }),
    })
    expect(refused).toMatchObject({ ok: false, commitSha: blocked.commitSha, detail: '需求已修订' })
    expect(git(project, ['rev-parse', 'HEAD'])).toBe(record.baselineCommit)
    expect(existsSync(join(project, 'docs/a.md'))).toBe(false)

    const recovered = await integrateCandidate({
      ...input,
      checkCommand: ['node', '-e', 'process.exit(0)'],
    })
    expect(recovered.ok).toBe(true)
    expect(recovered.commitSha).toBe(blocked.commitSha)
    expect(readFileSync(blocked.checkLogPath, 'utf8')).toBe(hookLog)
    expect(readFileSync(recovered.checkLogPath, 'utf8')).not.toContain('[git commit]')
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
    const original = readFileSync(first.checkLogPath, 'utf8')
    expect(original).toContain('[git commit] exit_code: 0')

    const again = await integrateCandidate({
      ...input,
      checkCommand: ['node', '-e', 'process.exit(0)'],
    })
    expect(again.ok).toBe(true)
    expect(again.commitSha).toBe(first.commitSha)
    const second = readFileSync(again.checkLogPath, 'utf8')
    expect(second).not.toContain('[git commit]')
    const refused = await integrateCandidate({
      ...input,
      checkCommand: ['node', '-e', 'process.exit(3)'],
    })
    expect(refused.ok).toBe(false)
    expect(readFileSync(refused.checkLogPath, 'utf8')).toContain('exit_code: 3')
    expect(readFileSync(first.checkLogPath, 'utf8')).toBe(original)
    expect(readFileSync(again.checkLogPath, 'utf8')).toBe(second)
    expect(git(project, ['rev-list', '--count', 'HEAD'])).toBe('2')
  })
})

it('refuses recovery of a differently scoped commit that carries the same candidate label', async () => {
  const project = await repo()
  const { record } = await candidate(project)
  const input = base(project, record)
  const branch = git(project, ['branch', '--show-current'])
  git(project, ['switch', '-q', '-c', 'other'])
  writeFileSync(join(project, 'unexpected.txt'), 'out-of-scope')
  git(project, ['add', 'unexpected.txt'])
  git(project, ['commit', '-qm', input.commitMessage])
  git(project, ['switch', branch])
  const outcome = await integrateCandidate({ ...input, checkCommand: ['node', '--version'] })
  expect(outcome.ok).toBe(false)
  expect(outcome.ok ? '' : outcome.detail).toContain('候选差异')
  expect(git(project, ['rev-parse', 'HEAD'])).toBe(record.baselineCommit)
  expect(existsSync(join(project, 'unexpected.txt'))).toBe(false)
})

it.each(['pre-commit', 'post-commit'])(
  'uses the configured budget and reconciles a timed out %s hook',
  async (hook) => {
    const project = await repo()
    const { record } = await candidate(project)
    const input = {
      ...base(project, record),
      checkCommand: ['git', 'rev-parse', 'HEAD'],
      timeoutMs: 1500,
    }
    const path = join(project, '.git', 'hooks', hook)
    writeFileSync(path, '#!/bin/sh\necho gate-started >&2\nsleep 5\n')
    chmodSync(path, 0o755)
    const first = await integrateCandidate(input)
    expect(first.ok).toBe(false)
    expect(first.checkPassed).toBe(true)
    expect(first.detail).toContain('命令超时（1500 毫秒）')
    const original = readFileSync(first.checkLogPath, 'utf8')
    expect(original).toContain('gate-started')
    expect(original).toContain('[git commit] exit_code: 1')
    expect(git(project, ['rev-parse', 'HEAD'])).toBe(record.baselineCommit)
    if (hook === 'post-commit') {
      expect(first.commitSha).toMatch(/^[a-f0-9]{40}$/)
      expect(git(project, ['rev-parse', 'refs/forgeloop/candidates/' + first.commitSha])).toBe(
        first.commitSha,
      )
    } else expect(first.commitSha).toBe('')
    writeFileSync(path, '#!/bin/sh\nexit 0\n')
    const second = await integrateCandidate(input)
    expect(second.ok, second.detail).toBe(true)
    expect(readFileSync(first.checkLogPath, 'utf8')).toBe(original)
    expect(
      readFileSync(join(input.evidenceDir, 'commit-failed-' + first.checkSha256 + '.log'), 'utf8'),
    ).toBe(original)
    if (hook === 'post-commit') expect(second.commitSha).toBe(first.commitSha)
    expect(git(project, ['rev-list', '--count', 'HEAD'])).toBe('2')
  },
)

it('refuses to report delivery if the hook replaced the candidate before git returned', async () => {
  const project = await repo()
  const { record } = await candidate(project)
  const hook = join(project, '.git/hooks/pre-commit')
  writeFileSync(hook, '#!/bin/sh\necho unapproved > extra.txt\ngit add -- extra.txt\n', {
    mode: 0o755,
  })
  const input = base(project, record)
  const first = await integrateCandidate({ ...input, checkCommand: ['git', 'rev-parse', 'HEAD'] })
  expect(first.ok).toBe(false)
  expect(first.detail).toContain('候选差异')
  expect(readFileSync(first.checkLogPath, 'utf8')).toContain('候选差异')
  expect(git(project, ['rev-parse', 'HEAD'])).toBe(record.baselineCommit)
  expect(existsSync(join(project, 'extra.txt'))).toBe(false)
})
