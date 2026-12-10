import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveConfig, type RawConfig, type RawDeploymentTarget } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { CandidatePipeline } from '../src/runtime/candidate-pipeline.js'
import { Deployments } from '../src/runtime/deployments.js'
import { DeploymentService } from '../src/runtime/deployment-service.js'
import { DeliveryHandoff } from '../src/runtime/delivery-handoff.js'
import { candidateDeploymentGate } from '../src/runtime/deployment-gate.js'
import type { TaskPlan } from '../src/domain/task-plan.js'
import {
  realModelDeployConfig,
  realModelProjectSkeleton,
  realOpsRuntimeConfig,
} from '../../../scripts/ts/deploy-fixture-config.ts'
import { parseJsonRecord } from './support/runtime.js'

const REQ = 'req-deploy-fixture-1'
const CANDIDATE = 'c'.repeat(64)
const NOW = '2026-12-10T10:00:00.000Z'
const PACKAGE_JSON = 'packages/forgeloop/package.json'

let root = ''
let project = ''
let recordsRoot = ''

function writeFixtureProject(): void {
  writeFileSync(
    join(project, 'package.json'),
    `${JSON.stringify(
      { name: 'deploy-fixture', private: true, version: '1.0.0', type: 'module' },
      null,
      2,
    )}\n`,
  )
  mkdirSync(join(project, 'scripts'), { recursive: true })
  writeFileSync(
    join(project, 'scripts', 'package.mjs'),
    [
      "import { createHash } from 'node:crypto'",
      "import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'",
      "import { resolve } from 'node:path'",
      "mkdirSync('dist', { recursive: true })",
      "const tarball = resolve('dist/bundle.tgz')",
      "writeFileSync(tarball, 'fixture-bundle')",
      "const sha256 = createHash('sha256').update(readFileSync(tarball)).digest('hex')",
      "const pkg = JSON.parse(readFileSync('package.json', 'utf8'))",
      "writeFileSync('dist/artifact.json', JSON.stringify({ version: pkg.version, sha256, tarball, files: ['package.json'], gitHead: '' }))",
    ].join('\n'),
  )
  writeFileSync(join(project, 'README.md'), '# deploy fixture\n')
}

function writeTool(projectName: string): string {
  const toolRoot = join(recordsRoot, 'projects', projectName, 'deployments', 'tools')
  mkdirSync(toolRoot, { recursive: true })
  const toolPath = join(toolRoot, 'install.py')
  writeFileSync(toolPath, 'fixture tool\n')
  return toolPath
}

function opsCheckScript(): string {
  const path = join(root, 'ops', 'check.mjs')
  mkdirSync(join(root, 'ops'), { recursive: true })
  writeFileSync(path, 'process.exit(0)\n')
  return path
}

function plan(): TaskPlan {
  return {
    taskPlanId: `plan-${REQ}-1`,
    requirementId: REQ,
    project: 'deploy-fixture',
    planVersion: 1,
    requirementVersion: 1,
    tasks: [
      {
        taskId: 'a',
        goal: '写文档',
        files: ['docs/a.md'],
        acceptance: '存在',
        testCommand: ['node', '-e', 'process.exit(0)'],
        dependsOn: [],
        limits: { limitSeconds: -1, maxFailureRounds: -1 },
        authorizationSource: 'system-admission:test',
      },
    ],
    createdAt: NOW,
  }
}

function seedCommitted(repo: Repository, projectName: string, diffPath: string): void {
  const evidenceDir = join(root, 'evidence')
  const workspace = join(evidenceDir, 'workspace')
  cpSync(project, workspace, { recursive: true })
  writeFileSync(diffPath, 'diff --git a/README.md b/README.md\n')
  repo.submit({
    reqId: REQ,
    project: projectName,
    text: '自动交付夹具',
    submittedBy: 'owner',
    source: 'test',
    now: NOW,
  })
  repo.recordAdmission({
    requirementId: REQ,
    requirementVersion: 1,
    decision: {
      admit: true,
      code: 'admitted',
      reason: 'ok',
      basis: {
        policyVersion: 'test',
        source: 'test',
        submittedBy: 'owner',
        owner: 'owner',
        project: projectName,
        projectPath: project,
        requirementVersion: 1,
        analysisVersion: 1,
        trustedSource: true,
        allowAnySource: true,
        requireOwner: false,
        codeCommitAllowed: true,
      },
    },
    decidedBy: 'system:admission',
    createdAt: NOW,
  })
  repo.recordTaskPlan(plan())
  repo.recordCodeCandidate({
    requirementId: REQ,
    planVersion: 1,
    candidateVersion: 1,
    candidateSha256: CANDIDATE,
    requirementVersion: 1,
    baselineCommit: 'b'.repeat(40),
    snapshotCommit: 's'.repeat(40),
    diffPath,
    diffSha256: 'd'.repeat(64),
    createdAt: NOW,
  })
  repo.recordVerification({
    requirementId: REQ,
    planVersion: 1,
    candidateSha256: CANDIDATE,
    requirementVersion: 1,
    workspaceSha256: 'w'.repeat(64),
    verdict: 'pass',
    reportJson: '{}',
    reportPath: join(root, 'verification.json'),
    reportSha256: 'r'.repeat(64),
    evidenceDir,
    sessionId: 'session-1',
    verifiedAt: NOW,
  })
  repo.recordBusinessReview({
    requirementId: REQ,
    planVersion: 1,
    candidateSha256: CANDIDATE,
    requirementVersion: 1,
    verificationSha256: 'r'.repeat(64),
    verdict: 'pass',
    reportJson: '{}',
    reportPath: join(root, 'review.json'),
    reportSha256: 'v'.repeat(64),
    sessionId: 'session-1',
    reviewedAt: NOW,
  })
  repo.recordCommit({
    requirementId: REQ,
    planVersion: 1,
    candidateSha256: CANDIDATE,
    commitSha: 'e'.repeat(40),
    commitMessage: '自动交付夹具',
    checkCommand: [],
    checkLogPath: join(root, 'check.log'),
    checkSha256: 'f'.repeat(64),
    files: ['docs/a.md'],
    committedAt: NOW,
  })
  repo.setStatus(REQ, 'committed', '已提交')
}

async function tickUntilIntent(
  raw: RawConfig,
  projectName: string,
): Promise<{ repo: Repository; intents: number; built: boolean }> {
  const dir = recordsRoot
  const database = Database.open(join(dir, 'records.sqlite'))
  const repo = new Repository(database)
  seedCommitted(repo, projectName, join(root, 'candidate.diff'))
  const config = resolveConfig(raw, project)
  const pipeline = new CandidatePipeline({
    config,
    repo,
    now: () => NOW,
    validateBuildMaterials: () =>
      Promise.resolve({
        ok: true,
        diffPath: join(root, 'candidate.diff'),
        protectedFiles: [],
        workspaceSha256: 'w'.repeat(64),
      }),
    currentAdmission: (reqId) => repo.latestAdmission(reqId),
    candidateIdentity: () => 'identity',
    statusBoard: () => {
      throw new Error('unused')
    },
  })
  const deployments = new Deployments({
    config,
    store: repo.deploymentStore,
    gate: candidateDeploymentGate(repo),
    now: () => NOW,
    alert: () => Promise.resolve({ ok: true, error: '' }),
    runTool: (_tool, op) => {
      const artifact = repo.latestCandidateBuild(REQ)?.artifactSha256 ?? ''
      return Promise.resolve({
        exitCode: 0,
        stdout: JSON.stringify({
          ok: true,
          state: op === 'status' ? 'running' : 'ready',
          version: '1.0.0',
          artifactSha256: artifact,
          runningArtifactSha256: artifact,
          runningPid: 4242,
          runningStartedAt: NOW,
          detail: op,
          steps: [],
          restorePoint: 'rp-1',
        }),
        stderr: '',
        timedOut: false,
        truncated: false,
        sha256: 'a'.repeat(64),
        durationMs: 1,
      })
    },
  })
  const service = new DeploymentService({ config, repo, deployments })
  const handoff = new DeliveryHandoff({
    config,
    repo,
    now: () => NOW,
    buildCandidate: (reqId) => pipeline.buildCandidate({ reqId, by: 'system:delivery' }),
    deployments,
    deploymentService: service,
    ops: { recheckFix: async () => {} },
  })
  await handoff.tick()
  return {
    repo,
    intents: deployments.list().length,
    built: (repo.latestCandidateBuild(REQ)?.artifactSha256 ?? '') !== '',
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-deploy-fixture-'))
  project = join(root, 'project')
  recordsRoot = join(root, 'records')
  mkdirSync(project, { recursive: true })
  mkdirSync(recordsRoot, { recursive: true })
  writeFixtureProject()
})

afterEach(() => {
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function realOpsRaw(): RawConfig {
  return realOpsRuntimeConfig({
    projectPath: project,
    recordsRoot,
    serverLog: join(root, 'server.log'),
    targetDir: join(root, 'target'),
    installScript: writeTool('real-ops'),
    checkScript: opsCheckScript(),
    restartScript: opsCheckScript(),
    agentProvider: 'fake',
    agentModel: 'fake',
    toolKind: 'python',
    interrupt: false,
  })
}

function realModelRaw(): RawConfig {
  return {
    project: 'forgeloop-real-model',
    projectPath: project,
    recordsRoot,
    pollSeconds: 1,
    owner: 'test',
    agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
    ...realModelDeployConfig({
      toolPath: writeTool('forgeloop-real-model'),
      targetDir: join(root, 'target'),
      rollbackKeep: 3,
      toolKind: 'python',
    }),
  }
}

function withoutVersionFile(raw: RawConfig): RawConfig {
  const copy: RawConfig = { ...raw }
  delete copy.candidateVersionFile
  return copy
}

describe('deployment fixture configuration', () => {
  it('does not deploy automatically when no target opts into autoDeliver', async () => {
    const raw = realModelRaw()
    const targets: RawDeploymentTarget[] = (raw.deployments?.targets ?? []).map((target) => ({
      ...(target.id === undefined ? {} : { id: target.id }),
      ...(target.toolId === undefined ? {} : { toolId: target.toolId }),
      ...(target.requirementId === undefined ? {} : { requirementId: target.requirementId }),
      ...(target.params === undefined ? {} : { params: target.params }),
      ...(target.approval === undefined ? {} : { approval: target.approval }),
      ...(target.rollback === undefined ? {} : { rollback: target.rollback }),
    }))
    const withoutAuto: RawConfig = { ...raw, deployments: { ...raw.deployments, targets } }
    expect(resolveConfig(withoutAuto, project).deployments.targets[0]?.autoDeliver).toBe(false)
    const outcome = await tickUntilIntent(withoutAuto, 'forgeloop-real-model')
    try {
      expect(outcome.intents).toBe(0)
    } finally {
      outcome.repo.close()
    }
  })

  it('creates a deployment intent after commit for a real-ops style config', async () => {
    const raw = realOpsRaw()
    expect(resolveConfig(raw, project).candidateVersionFile).toBe('package.json')
    const outcome = await tickUntilIntent(raw, 'real-ops')
    try {
      expect(outcome.built).toBe(true)
      expect(outcome.intents).toBe(1)
      expect(outcome.repo.deploymentStore.deploymentIntentsForRequirement(REQ)[0]?.targetId).toBe(
        'ops-target',
      )
    } finally {
      outcome.repo.close()
    }
  })

  it('creates a deployment intent after commit for a real-model style config', async () => {
    const raw = realModelRaw()
    const config = resolveConfig(raw, project)
    expect(config.candidateVersionFile).toBe('package.json')
    const skeleton = join(root, 'model-skeleton')
    mkdirSync(skeleton, { recursive: true })
    realModelProjectSkeleton(skeleton)
    const manifest = parseJsonRecord(readFileSync(join(skeleton, 'package.json'), 'utf8'))
    expect(manifest['version']).toBe('1.0.0')
    const outcome = await tickUntilIntent(raw, 'forgeloop-real-model')
    try {
      expect(outcome.built).toBe(true)
      expect(outcome.intents).toBe(1)
      expect(outcome.repo.deploymentStore.deploymentIntentsForRequirement(REQ)[0]?.targetId).toBe(
        'real-model-target',
      )
    } finally {
      outcome.repo.close()
    }
  })

  it('does not create an intent when the version file is absent', async () => {
    const raw = withoutVersionFile(realOpsRaw())
    expect(resolveConfig(raw, project).candidateVersionFile).toBe(PACKAGE_JSON)
    const outcome = await tickUntilIntent(raw, 'real-ops')
    try {
      expect(outcome.built).toBe(false)
      expect(outcome.intents).toBe(0)
      expect(outcome.repo.deliveryStore.handoff(REQ, CANDIDATE, '')?.state).toBe('build_failed')
    } finally {
      outcome.repo.close()
    }
  })

  it('does not create an intent when the real-model version file is absent', async () => {
    const raw = withoutVersionFile(realModelRaw())
    expect(resolveConfig(raw, project).candidateVersionFile).toBe(PACKAGE_JSON)
    const outcome = await tickUntilIntent(raw, 'forgeloop-real-model')
    try {
      expect(outcome.built).toBe(false)
      expect(outcome.intents).toBe(0)
      expect(outcome.repo.deliveryStore.handoff(REQ, CANDIDATE, '')?.state).toBe('build_failed')
    } finally {
      outcome.repo.close()
    }
  })

  it('still requires a webhook for auto approval targets', () => {
    for (const build of [realOpsRaw, realModelRaw]) {
      const raw = build()
      const deployments = { ...(raw.deployments ?? {}) }
      delete deployments.alerts
      const missing: RawConfig = { ...raw, deployments }
      expect(() => resolveConfig(missing, project)).toThrow('deployments.alerts.webhook')
    }
  })
})
