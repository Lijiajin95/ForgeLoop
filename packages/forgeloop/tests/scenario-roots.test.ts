import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { CandidatePipeline } from '../src/runtime/candidate-pipeline.js'
import { DeliveryHandoff } from '../src/runtime/delivery-handoff.js'
import { Deployments } from '../src/runtime/deployments.js'
import { DeploymentService } from '../src/runtime/deployment-service.js'
import { fail } from '../src/runtime/operation-result.js'
import { resolveConfig, type ForgeLoopConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import type { TaskPlan } from '../src/domain/task-plan.js'
import { parseJsonRecord, recordOf, stringFieldOf } from './support/runtime.js'

const NOW = '2026-11-03T10:00:00.000Z',
  PROJECT = 'demo',
  REQ = 'req-scenario-roots'
const CANDIDATE = 'c'.repeat(64)
const VERIFICATION = 'r'.repeat(64)
const PACKAGE_SCRIPT = [
  "const fs=require('node:fs'),crypto=require('node:crypto'),path=require('node:path')",
  "fs.mkdirSync('dist',{recursive:true})",
  "const t=path.resolve('dist/artifact.tar.gz')",
  "fs.writeFileSync(t,'artifact-bytes')",
  "const s=crypto.createHash('sha256').update(fs.readFileSync(t)).digest('hex')",
  "const p=JSON.parse(fs.readFileSync('packages/forgeloop/package.json','utf8'))",
  "fs.writeFileSync('artifact.json',JSON.stringify({version:p.version,sha256:s,tarball:t,files:['lib/index.js'],gitHead:'head-sha',builtAt:'2026-01-01T00:00:00.000Z'}))",
].join(';')

let root = ''
let repo: Repository

function plan(): TaskPlan {
  const tasks = [
    {
      taskId: 'a',
      goal: '写文档',
      files: ['README.md'],
      acceptance: '文档存在',
      testCommand: ['node', '-e', 'process.exit(0)'],
      dependsOn: [],
      limits: { limitSeconds: -1, maxFailureRounds: -1 },
      authorizationSource: 'test',
    },
  ]
  return {
    taskPlanId: `plan-${REQ}-1`,
    requirementId: REQ,
    project: PROJECT,
    planVersion: 1,
    requirementVersion: 1,
    tasks,
    createdAt: NOW,
  }
}

function seed(withCommit: boolean): { evidenceDir: string; diffPath: string } {
  const evidenceDir = join(root, 'evidence')
  const workspace = join(evidenceDir, 'workspace')
  mkdirSync(join(workspace, 'packages/forgeloop'), { recursive: true })
  const manifest = JSON.stringify({ name: 'forgeloop-dsh', version: '1.0.0' })
  writeFileSync(join(workspace, 'packages/forgeloop/package.json'), manifest, 'utf8')
  const diffPath = join(root, 'candidate.diff')
  writeFileSync(diffPath, 'diff --git a/README.md b/README.md\n', 'utf8')
  repo.submit({
    reqId: REQ,
    project: PROJECT,
    text: '候选构建与交付边界',
    submittedBy: 'owner',
    source: 'test',
    now: NOW,
  })
  repo.recordAdmission({
    requirementId: REQ,
    requirementVersion: 1,
    createdAt: NOW,
    decidedBy: 'system:admission',
    decision: {
      admit: true,
      code: 'admitted',
      reason: 'ok',
      basis: {
        policyVersion: 'test',
        source: 'test',
        submittedBy: 'owner',
        owner: 'owner',
        project: PROJECT,
        projectPath: root,
        requirementVersion: 1,
        analysisVersion: 1,
        trustedSource: true,
        allowAnySource: false,
        requireOwner: false,
        codeCommitAllowed: true,
      },
    },
  })
  repo.recordTaskPlan(plan())
  const common = {
    requirementId: REQ,
    planVersion: 1,
    candidateSha256: CANDIDATE,
    requirementVersion: 1,
  }
  repo.recordCodeCandidate({
    ...common,
    candidateVersion: 1,
    baselineCommit: 'b'.repeat(40),
    snapshotCommit: 's'.repeat(40),
    diffPath,
    diffSha256: 'd'.repeat(64),
    createdAt: NOW,
  })
  repo.recordVerification({
    ...common,
    workspaceSha256: 'w'.repeat(64),
    verdict: 'pass',
    reportJson: '{}',
    reportPath: join(evidenceDir, 'verification.json'),
    reportSha256: VERIFICATION,
    evidenceDir,
    sessionId: 'session-1',
    verifiedAt: NOW,
  })
  repo.recordBusinessReview({
    ...common,
    verificationSha256: VERIFICATION,
    verdict: 'pass',
    reportJson: '{}',
    reportPath: join(evidenceDir, 'review.json'),
    reportSha256: 'v'.repeat(64),
    sessionId: 'session-1',
    reviewedAt: NOW,
  })
  if (withCommit) {
    repo.recordCommit({
      ...common,
      commitSha: 'e'.repeat(40),
      commitMessage: 'feat: demo',
      checkCommand: [],
      checkLogPath: '',
      checkSha256: '',
      files: ['README.md'],
      committedAt: NOW,
    })
    repo.setStatus(REQ, 'committed', '已提交')
  }
  return { evidenceDir, diffPath }
}
function candidateConfig(): ForgeLoopConfig {
  return resolveConfig(
    {
      project: PROJECT,
      projectPath: root,
      recordsRoot: join(root, '.forgeloop'),
      formalTestTimeoutSeconds: 10,
      candidateBuildCommand: ['node', '-e', 'process.exit(0)'],
      candidatePackageCommand: ['node', '-e', PACKAGE_SCRIPT],
      candidateArtifactPath: 'artifact.json',
    },
    root,
  )
}
function deliveryConfig(): ForgeLoopConfig {
  const toolDir = join(root, '.forgeloop', 'projects', PROJECT, 'deployments', 'tools')
  mkdirSync(toolDir, { recursive: true })
  const tool = join(toolDir, 'tool.py')
  writeFileSync(tool, '')
  return resolveConfig(
    {
      project: PROJECT,
      projectPath: root,
      recordsRoot: join(root, '.forgeloop'),
      deployments: {
        enabled: true,
        alerts: { webhook: 'https://example.invalid/hook' },
        tools: [
          {
            id: 'tool',
            kind: 'python',
            path: tool,
            capabilities: ['preflight', 'apply', 'status'],
            timeoutSeconds: 10,
          },
        ],
        targets: [
          {
            id: 'owner',
            toolId: 'tool',
            approval: 'owner',
            autoDeliver: true,
            rollback: { keep: 1 },
          },
        ],
      },
    },
    root,
  )
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-scenario-roots-'))
  repo = new Repository(Database.open(':memory:'))
})
afterEach(() => {
  repo.close()
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})
describe('scenario root boundary paths', () => {
  it('records an empty commit binding when material validation accepts no commit', async () => {
    const { diffPath } = seed(false)
    const pipeline = new CandidatePipeline({
      config: candidateConfig(),
      repo,
      now: () => NOW,
      validateBuildMaterials: () =>
        Promise.resolve({
          ok: true,
          diffPath,
          protectedFiles: [],
          workspaceSha256: 'w'.repeat(64),
        }),
      currentAdmission: (reqId) => repo.latestAdmission(reqId),
      candidateIdentity: () => CANDIDATE,
    })
    const result = await pipeline.buildCandidate({ reqId: REQ, by: 'owner' })
    expect(result.ok, result.message).toBe(true)
    const data = recordOf(result.data)
    expect(stringFieldOf(data, 'commitSha')).toBe('')
    expect(parseJsonRecord(readFileSync(stringFieldOf(data, 'recordPath'), 'utf8'))).toMatchObject({
      reqId: REQ,
      planVersion: 1,
      candidateSha256: CANDIDATE,
      verificationSha256: VERIFICATION,
      packageVersion: '1.0.0',
      commitSha: '',
      sourceWorkspace: join(root, 'evidence', 'workspace'),
    })
    expect(repo.latestCandidateBuild(REQ)).toMatchObject({
      reqId: REQ,
      planVersion: 1,
      candidateSha256: CANDIDATE,
      verificationSha256: VERIFICATION,
      packageVersion: '1.0.0',
      artifactSha256: stringFieldOf(data, 'sha256'),
      evidenceDir: stringFieldOf(data, 'evidenceDir'),
    })
  })
  it.each(['', 'f'.repeat(64)])(
    'withholds owner auto delivery for an unbound fingerprint %j',
    async (fingerprint) => {
      seed(true)
      const config = deliveryConfig()
      repo.recordCandidateBuild({
        reqId: REQ,
        planVersion: 1,
        candidateSha256: CANDIDATE,
        verificationSha256: VERIFICATION,
        packageVersion: '1.0.0',
        artifactSha256: 'a'.repeat(64),
        tarball: join(root, 'artifact.tgz'),
        files: ['lib/index.js'],
        gitHead: 'head-sha',
        builtAt: NOW,
        evidenceDir: join(root, 'evidence'),
      })
      repo.recordAcceptance({
        reqId: REQ,
        acceptedBy: 'owner',
        source: 'test',
        fingerprint,
        now: NOW,
      })
      const deployments = new Deployments({
        config,
        store: repo.deploymentStore,
        gate: () => ({ ok: true, reason: '' }),
        now: () => NOW,
      })
      const handoff = new DeliveryHandoff({
        config,
        repo,
        now: () => NOW,
        buildCandidate: () => Promise.resolve(fail('unexpected', '已有构建不应再次触发构建')),
        deployments,
        deploymentService: new DeploymentService({ config, repo, deployments }),
        ops: { recheckFix: () => Promise.resolve() },
      })
      expect(await handoff.tick()).toEqual({
        built: 0,
        awaiting: 1,
        proposed: 0,
        applied: 0,
        verified: 0,
        failed: 0,
      })
      expect(deployments.list()).toHaveLength(0)
      expect(repo.deliveryStore.handoff(REQ, CANDIDATE, 'owner')?.state).toBe('awaiting_acceptance')
    },
  )
})
