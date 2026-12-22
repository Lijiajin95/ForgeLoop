import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { taskEvidenceChains } from '../src/records/architecture-evidence-chain.js'
import { AdvancePipeline, type AdvancePipelineDeps } from '../src/runtime/advance-pipeline.js'
import type { TaskPlan } from '../src/domain/task-plan.js'

const NOW = '2026-12-21T12:00:00.000Z'
const SHA = (value: string) => createHash('sha256').update(value).digest('hex')

function isAdvanceDeps(value: unknown): value is AdvancePipelineDeps {
  return typeof value === 'object' && value !== null
}

let root = ''
let projectPath = ''
let workspace = ''
let base = ''
let db: Database
let repo: Repository

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function plan(): TaskPlan {
  return {
    taskPlanId: 'plan-r1-1',
    requirementId: 'r1',
    project: 'p',
    planVersion: 1,
    requirementVersion: 1,
    tasks: [
      {
        taskId: 't1',
        goal: 'write a',
        files: ['src/a.ts'],
        acceptance: 'a exists',
        testCommand: ['node', '-e', 'process.exit(0)'],
        dependsOn: [],
        limits: { limitSeconds: 60, maxFailureRounds: 1 },
        authorizationSource: 'plan-approval:r1:v1:owner',
      },
    ],
    createdAt: NOW,
  }
}

function pipeline(): AdvancePipeline {
  const config = resolveConfig({
    project: 'p',
    projectPath,
    recordsRoot: join(root, 'records'),
    agent: { timeoutSeconds: 10 },
    autonomy: {
      allowCodeCommit: false,
      commitCheckCommand: ['node', '-e', 'process.exit(0)'],
    },
  })
  const deps: unknown = { config, repo, now: () => NOW }
  if (!isAdvanceDeps(deps)) throw new Error('pipeline deps must be an object')
  return new AdvancePipeline(deps)
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-evidence-producers-'))
  projectPath = join(root, 'project')
  workspace = join(root, 'workspace')
  mkdirSync(join(projectPath, 'src'), { recursive: true })
  git(projectPath, 'init', '-q')
  git(projectPath, 'config', 'user.email', 'test@example.com')
  git(projectPath, 'config', 'user.name', 'Test')
  writeFileSync(join(projectPath, '.gitignore'), '.forgeloop/\n')
  writeFileSync(join(projectPath, 'src/a.ts'), 'export const a = 1\n')
  git(projectPath, 'add', '-A')
  git(projectPath, 'commit', '-qm', 'base')
  base = git(projectPath, 'rev-parse', 'HEAD')
  git(root, 'clone', '-q', projectPath, workspace)
  git(workspace, 'config', 'user.email', 'test@example.com')
  git(workspace, 'config', 'user.name', 'Test')
  db = Database.open(join(root, 'records.sqlite'))
  repo = new Repository(db)
  db.handle
    .prepare(
      'INSERT INTO requirements(req_id,project,created_at,status,blocked_reason) VALUES(?,?,?,?,?)',
    )
    .run('r1', 'p', NOW, 'developing', '')
  repo.recordTaskPlan(plan())
})

afterEach(() => {
  db.close()
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('architecture evidence producers', () => {
  it('records task diff files and links candidate identities across a repair', async () => {
    writeFileSync(join(workspace, 'src/a.ts'), 'export const a = 2\n')
    git(workspace, 'add', '-A')
    git(workspace, 'commit', '-qm', 'task t1')
    const taskDiff = execFileSync('git', ['diff', base + '..HEAD', '--binary'], {
      cwd: workspace,
      encoding: 'utf8',
    })
    const taskDiffSha = SHA(taskDiff)
    const taskDiffPath = join(root, 'task-t1.diff')
    writeFileSync(taskDiffPath, taskDiff)
    repo.recordTaskArtifact({
      requirementId: 'r1',
      planVersion: 1,
      taskId: 't1',
      candidateSha256: taskDiffSha,
      testEvidenceSha256: SHA('test'),
      reviewSha256: SHA('review'),
      acceptance: 'a exists',
      authorizationSource: 'system-admission:adm-1',
      recordedAt: NOW,
      baselineCommit: base,
      diffFiles: ['src/a.ts'],
    })
    repo.recordEvidence({
      requirementId: 'r1',
      planVersion: 1,
      taskId: 't1',
      baselineCommit: base,
      workspacePath: workspace,
      candidatePath: taskDiffPath,
      testLogPath: '',
      reviewPath: '',
      devSession: '',
      reviewSession: '',
      recordedAt: NOW,
    })
    repo.recordTaskRun({
      requirementId: 'r1',
      planVersion: 1,
      taskId: 't1',
      state: 'delivered',
      reason: '',
      executedSeconds: 10,
      updatedAt: NOW,
    })
    expect(repo.taskArtifact('r1', 1, 't1')?.diffFiles).toEqual(['src/a.ts'])

    const advance = pipeline()
    const first = await advance.finalizeCandidate({
      reqId: 'r1',
      plan: plan(),
      workspace,
      baselineCommit: base,
      snapshotCommit: base,
    })
    expect(first.diffSha256).toBe(taskDiffSha)
    expect(repo.taskEvidence.taskCandidateLinks('r1', 1, 't1')).toMatchObject([
      {
        taskDiffSha256: taskDiffSha,
        candidateSha256: first.candidateSha256,
        relation: 'direct',
        requirementVersion: 1,
        baselineCommit: base,
      },
    ])
    expect(repo.taskEvidence.candidateLineage('r1', 1)).toEqual([])
    expect(repo.taskEvidence.taskChangeEvidence('r1', 1, 't1')).toMatchObject([
      {
        candidateSha256: first.candidateSha256,
        level: 'diff',
        state: 'full',
        filesTotal: 1,
        filesRetained: 1,
        addedTotal: 1,
        addedRetained: 1,
        algorithmVersion: 'retention-diff-v1',
      },
    ])

    writeFileSync(join(workspace, 'src/a.ts'), 'export const a = 3\n')
    git(workspace, 'add', '-A')
    git(workspace, 'commit', '-qm', 'repair')
    const repaired = await advance.finalizeCandidate({
      reqId: 'r1',
      plan: plan(),
      workspace,
      baselineCommit: base,
      snapshotCommit: base,
      predecessorCandidateSha256: first.candidateSha256,
      lineageSource: 'verification-repair',
    })
    expect(repaired.candidateSha256).not.toBe(first.candidateSha256)
    expect(repo.taskEvidence.candidateLineage('r1', 1)).toMatchObject([
      {
        predecessorCandidateSha256: first.candidateSha256,
        successorCandidateSha256: repaired.candidateSha256,
        relation: 'repair',
        source: 'verification-repair',
      },
    ])
    expect(repo.taskEvidence.taskCandidateLinks('r1', 1, 't1')).toContainEqual(
      expect.objectContaining({
        taskDiffSha256: taskDiffSha,
        candidateSha256: repaired.candidateSha256,
        relation: 'integration',
      }),
    )

    expect(repo.taskEvidence.taskChangeEvidence('r1', 1, 't1')).toContainEqual(
      expect.objectContaining({
        candidateSha256: repaired.candidateSha256,
        level: 'diff',
        state: 'overwritten',
        filesTotal: 1,
        filesRetained: 1,
        addedTotal: 1,
        addedRetained: 0,
      }),
    )
    repo.recordCommit({
      requirementId: 'r1',
      planVersion: 1,
      candidateSha256: repaired.candidateSha256,
      commitSha: 'c'.repeat(40),
      commitMessage: 'delivery',
      checkCommand: ['node', '-e', 'process.exit(0)'],
      checkLogPath: '',
      checkSha256: '',
      files: ['src/a.ts'],
      committedAt: NOW,
    })
    const chains = taskEvidenceChains(db.handle, { project: 'p', from: null, to: NOW })
    expect(chains).toMatchObject([
      {
        requirementId: 'r1',
        taskId: 't1',
        commitSha: 'c'.repeat(40),
        linkedCandidateSha256: repaired.candidateSha256,
        files: ['src/a.ts'],
        reasons: [],
      },
    ])
  })
})
