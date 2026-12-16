import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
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
    const dir = temp('forgeloop-worktree-')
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
  const workspace = temp('forgeloop-worktree-candidate-')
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
    outputPath: join(temp('forgeloop-worktree-evidence-'), 'candidate.diff'),
    now: 'now',
  })
  return { record }
}

it('mirrors per-package dependency links so committed checks can typecheck', async () => {
  const project = await repo()
  mkdirSync(join(project, 'packages/app/node_modules/dep'), { recursive: true })
  writeFileSync(join(project, '.gitignore'), '**/node_modules\n')
  git(project, ['add', '.gitignore'])
  git(project, ['commit', '-qm', 'ignore deps'])
  const { record } = await candidate(project)
  const result = await integrateCandidate({
    projectPath: project,
    candidateDiffPath: record.diffPath,
    candidateBaseline: record.baselineCommit,
    expectedDiffSha256: record.diffSha256,
    checkCommand: [
      'node',
      '-e',
      "process.exit(require('fs').existsSync('packages/app/node_modules/dep') ? 0 : 3)",
    ],
    commitMessage: 'feat: worktree deps',
    evidenceDir: temp('forgeloop-worktree-evidence-'),
    timeoutMs: 30_000,
  })
  expect(result.ok, result.detail).toBe(true)
})

it('mirrors package dependencies from the shared install root into the check worktree', async () => {
  const store = temp('forgeloop-worktree-store-')
  mkdirSync(join(store, 'node_modules'), { recursive: true })
  mkdirSync(join(store, 'packages/app/node_modules/shared-dep'), { recursive: true })
  const project = await repo()
  symlinkSync(join(store, 'node_modules'), join(project, 'node_modules'), 'dir')
  writeFileSync(join(project, '.gitignore'), 'node_modules\n')
  mkdirSync(join(project, 'packages/app/src'), { recursive: true })
  writeFileSync(join(project, 'packages/app/src/index.ts'), 'export const value = 1\n')
  git(project, ['add', '-A'])
  git(project, ['commit', '-qm', 'packages'])
  const { record } = await candidate(project)
  const result = await integrateCandidate({
    projectPath: project,
    candidateDiffPath: record.diffPath,
    candidateBaseline: record.baselineCommit,
    expectedDiffSha256: record.diffSha256,
    checkCommand: [
      'node',
      '-e',
      "process.exit(require('fs').existsSync('packages/app/node_modules/shared-dep') ? 0 : 4)",
    ],
    commitMessage: 'feat: shared package deps',
    evidenceDir: temp('forgeloop-worktree-evidence-'),
    timeoutMs: 30_000,
  })
  expect(result.ok, result.detail).toBe(true)
})

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('controlled commit in the integration worktree', () => {
  it('runs pre-commit hooks inside the integration worktree', async () => {
    const project = await repo()
    const hookLog = join(temp('forgeloop-worktree-hook-'), 'hook.log')
    const hooks = join(project, '.githooks')
    mkdirSync(hooks, { recursive: true })
    writeFileSync(
      join(hooks, 'pre-commit'),
      `#!/bin/sh\ngit rev-parse --show-toplevel >> "${hookLog.replaceAll('\\', '/')}"\n`,
    )
    chmodSync(join(hooks, 'pre-commit'), 0o755)
    git(project, ['add', '.githooks/pre-commit'])
    git(project, ['update-index', '--chmod=+x', '.githooks/pre-commit'])
    git(project, ['commit', '-qm', 'hooks'])
    git(project, ['config', 'core.hooksPath', '.githooks'])
    const { record } = await candidate(project)
    const evidenceDir = temp('forgeloop-worktree-evidence-')
    const result = await integrateCandidate({
      projectPath: project,
      candidateDiffPath: record.diffPath,
      candidateBaseline: record.baselineCommit,
      expectedDiffSha256: record.diffSha256,
      checkCommand: ['node', '-e', 'process.exit(0)'],
      commitMessage: 'feat: worktree commit',
      evidenceDir,
      timeoutMs: 30_000,
    })
    expect(result.ok, result.detail).toBe(true)
    expect(git(project, ['rev-parse', 'HEAD'])).toBe(result.commitSha)
    expect(existsSync(join(project, 'docs/a.md'))).toBe(true)
    const landings = readFileSync(hookLog, 'utf8').trim()
    expect(landings).toContain(join(evidenceDir, 'check-worktree').replaceAll('\\', '/'))
    expect(landings).not.toContain(project.replaceAll('\\', '/'))
    expect(existsSync(join(evidenceDir, 'check-worktree'))).toBe(false)
  })
})
