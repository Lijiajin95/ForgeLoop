import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CandidatePipeline, type AdmittedDelivery } from '../src/runtime/candidate-pipeline.js'
import type { BuildMaterialsInput, BuildMaterialsResult } from '../src/runtime/build-materials.js'
import { buildStatusBoard } from '../src/runtime/board.js'
import { resolveConfig, type ForgeLoopConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import type {
  AdmissionRecord,
  BusinessReviewRecord,
  CodeCandidateRecord,
  RequirementCommitRecord,
  VerificationRecord,
} from '../src/records/rows.js'
import type { TaskPlan } from '../src/domain/task-plan.js'
import { asyncResult } from './support/runtime.js'

const NOW = '2026-11-04T00:00:00.000Z'

function baseConfig(): ForgeLoopConfig {
  return resolveConfig({
    project: 'demo',
    projectPath: '/tmp/demo',
    recordsRoot: '/tmp/demo/.forgeloop',
    candidateBuildCommand: ['node'],
    candidatePackageCommand: ['node'],
    candidateArtifactPath: 'artifact.json',
  })
}

function admissionRecord(): AdmissionRecord {
  return {
    admissionId: 'adm-1',
    requirementId: 'req-1',
    requirementVersion: 1,
    decision: 'admit',
    code: 'admit',
    reason: '系统准入',
    basis: {
      policyVersion: 'test-policy',
      source: 'test',
      submittedBy: 'owner',
      owner: 'owner',
      project: 'demo',
      projectPath: '/tmp/demo',
      requirementVersion: 1,
      analysisVersion: 1,
      trustedSource: true,
      allowAnySource: false,
      requireOwner: true,
      codeCommitAllowed: true,
    },
    policyVersion: 'test-policy',
    decidedBy: 'system',
    createdAt: NOW,
  }
}

interface PipelineOptions {
  readonly config?: ForgeLoopConfig
  readonly repo?: Record<string, unknown>
  readonly currentAdmission?: (reqId: string) => AdmissionRecord | null
  readonly validateBuildMaterials?: (
    input: BuildMaterialsInput,
  ) => Promise<BuildMaterialsResult> | BuildMaterialsResult
}

function pipeline(options: PipelineOptions = {}): CandidatePipeline {
  const config = options.config ?? baseConfig()
  const repo = Object.assign(new Repository(Database.open(':memory:')), options.repo ?? {})
  const validate = options.validateBuildMaterials
  return new CandidatePipeline({
    config,
    repo,
    now: () => NOW,
    validateBuildMaterials: (input) =>
      Promise.resolve(
        validate === undefined
          ? { ok: true, diffPath: '', protectedFiles: [], workspaceSha256: 'w'.repeat(64) }
          : validate(input),
      ),
    currentAdmission: options.currentAdmission ?? (() => admissionRecord()),
    candidateIdentity: () => 'identity',
    statusBoard: (limit, query) =>
      buildStatusBoard({ repository: repo, project: config.project, limit, query }),
  })
}

function planRecord(overrides: Partial<TaskPlan> = {}): TaskPlan {
  return {
    taskPlanId: 'plan-1',
    requirementId: 'req-1',
    project: 'demo',
    planVersion: 1,
    requirementVersion: 1,
    tasks: [],
    createdAt: NOW,
    ...overrides,
  }
}

function candidateRecord(overrides: Partial<CodeCandidateRecord> = {}): CodeCandidateRecord {
  return {
    requirementId: 'req-1',
    planVersion: 1,
    candidateVersion: 1,
    candidateSha256: 'c'.repeat(64),
    requirementVersion: 1,
    baselineCommit: 'b'.repeat(40),
    snapshotCommit: 's'.repeat(40),
    diffPath: '',
    diffSha256: 'd'.repeat(64),
    createdAt: NOW,
    ...overrides,
  }
}

function verificationRecord(overrides: Partial<VerificationRecord> = {}): VerificationRecord {
  return {
    requirementId: 'req-1',
    planVersion: 1,
    candidateSha256: 'c'.repeat(64),
    requirementVersion: 1,
    workspaceSha256: 'w'.repeat(64),
    verdict: 'pass',
    reportJson: '{}',
    reportPath: '',
    reportSha256: 'r'.repeat(64),
    evidenceDir: '',
    sessionId: 'session-1',
    verifiedAt: NOW,
    ...overrides,
  }
}

function reviewRecord(overrides: Partial<BusinessReviewRecord> = {}): BusinessReviewRecord {
  return {
    requirementId: 'req-1',
    planVersion: 1,
    candidateSha256: 'c'.repeat(64),
    requirementVersion: 1,
    verificationSha256: 'r'.repeat(64),
    verdict: 'pass',
    reportJson: '{}',
    reportPath: '',
    reportSha256: 'b'.repeat(64),
    sessionId: 'session-1',
    reviewedAt: NOW,
    ...overrides,
  }
}

function commitRecord(overrides: Partial<RequirementCommitRecord> = {}): RequirementCommitRecord {
  return {
    requirementId: 'req-1',
    planVersion: 1,
    candidateSha256: 'c'.repeat(64),
    commitSha: 's'.repeat(40),
    commitMessage: 'feat: test',
    checkCommand: [],
    checkLogPath: '',
    checkSha256: 'k'.repeat(64),
    files: [],
    committedAt: NOW,
    ...overrides,
  }
}

function delivery(overrides: Partial<AdmittedDelivery> = {}): AdmittedDelivery {
  return {
    plan: planRecord(),
    candidate: candidateRecord(),
    verification: verificationRecord(),
    review: reviewRecord(),
    commit: commitRecord(),
    ...overrides,
  }
}

describe('candidate build readiness', () => {
  it('requires passing verification and business review', () => {
    const p = pipeline()
    expect(p['buildReadiness'](delivery({ candidate: null }), undefined)).toMatchObject({
      ok: false,
      code: 'verification_required',
      message: '候选没有通过的独立测试；不能构建',
    })
    expect(
      p['buildReadiness'](
        delivery({ verification: verificationRecord({ verdict: 'block' }) }),
        undefined,
      ),
    ).toMatchObject({
      code: 'verification_required',
    })
    expect(p['buildReadiness'](delivery({ review: null }), undefined)).toMatchObject({
      code: 'business_review_required',
      message: '候选没有通过的业务验收；不能构建',
    })
    expect(
      p['buildReadiness'](delivery({ review: reviewRecord({ verdict: 'block' }) }), undefined),
    ).toMatchObject({
      code: 'business_review_required',
    })
  })

  it('requires configured build/package commands and artifact path', () => {
    const config = resolveConfig({
      projectPath: '/tmp/demo',
      recordsRoot: '/tmp/demo/.forgeloop',
      candidateBuildCommand: [],
    })
    const p = pipeline({ config })
    expect(p['buildReadiness'](delivery(), undefined)).toMatchObject({
      code: 'candidate_not_configured',
      message: '未配置 candidateBuildCommand / candidatePackageCommand / candidateArtifactPath',
    })
  })

  it('validates optional candidate versions', () => {
    const p = pipeline()
    expect(p['buildReadiness'](delivery(), undefined)).toBeNull()
    expect(p['buildReadiness'](delivery(), '1.2.3')).toBeNull()
    expect(p['buildReadiness'](delivery(), '1.2')).toMatchObject({
      code: 'version_invalid',
      message: '候选版本必须是 x.y.z，实际 "1.2"',
    })
    expect(p['buildReadiness'](delivery(), '1.2.3.4')).toMatchObject({
      code: 'version_invalid',
    })
    expect(p['buildReadiness'](delivery(), '1.2.3-beta')).toMatchObject({
      code: 'version_invalid',
    })
  })
})

describe('admitted delivery lookup', () => {
  it('requires an admission before listing plans', () =>
    asyncResult(() => {
      const p = pipeline({ currentAdmission: () => null })
      expect(p['admittedDelivery']('req-1')).toBeNull()
    }))

  it('scans plans newest first and returns the first with a candidate', () =>
    asyncResult(() => {
      const calls: number[] = []
      const p = pipeline({
        repo: {
          taskPlans: () => [{ planVersion: 1 }, { planVersion: 2 }],
          latestCodeCandidate: (_req: string, version: number) => {
            calls.push(version)
            return version === 1 ? { candidateSha256: 'c'.repeat(64) } : null
          },
          verificationForCandidate: () => ({ verdict: 'pass' }),
          businessReviewForCandidate: () => ({ verdict: 'pass' }),
          commitForCandidate: () => ({ commitSha: 's' }),
        },
      })
      expect(p['admittedDelivery']('req-1')).toMatchObject({ plan: { planVersion: 1 } })
      expect(calls).toEqual([2, 1])
      const none = pipeline({
        repo: {
          taskPlans: () => [{ planVersion: 1 }],
          latestCodeCandidate: () => null,
          verificationForCandidate: () => null,
          businessReviewForCandidate: () => null,
          commitForCandidate: () => null,
        },
      })
      expect(none['admittedDelivery']('req-1')).toBeNull()
    }))
})

describe('protected file hashing', () => {
  it('hashes existing files, marks missing ones empty and reports changes', () =>
    asyncResult(() => {
      const dir = mkdtempSync(join(tmpdir(), 'forgeloop-candidate-gap-'))
      try {
        writeFileSync(join(dir, 'a.txt'), 'a')
        const p = pipeline()
        const hashes = p['protectedFileHashes'](dir, ['a.txt', 'missing.txt'])
        expect(hashes.get('a.txt')).toMatch(/^[0-9a-f]{64}$/)
        expect(hashes.get('missing.txt')).toBe('')
        expect(p['protectedFilesChanged'](dir, hashes, [])).toEqual([])
        writeFileSync(join(dir, 'a.txt'), 'changed')
        expect(p['protectedFilesChanged'](dir, hashes, [])).toEqual(['a.txt'])
        expect(p['protectedFilesChanged'](dir, hashes, ['a.txt'])).toEqual([])
        expect(p['protectedFilesChanged'](dir, hashes, ['a.txt', 'missing.txt'])).toEqual([])
      } finally {
        rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
      }
    }))
})

describe('build entry failures', () => {
  it('reports a missing candidate before touching materials', async () => {
    const p = pipeline({ currentAdmission: () => null })
    expect(await p['buildAdmittedCandidate']({ reqId: 'req-1', by: 'owner' })).toMatchObject({
      ok: false,
      code: 'candidate_missing',
      message: '需求 req-1 没有可构建的新链路候选',
    })
  })

  it('propagates material validation failures', async () => {
    const p = pipeline({
      validateBuildMaterials: () => ({
        ok: false,
        code: 'material_mismatch',
        message: '材料不一致',
      }),
      repo: {
        taskPlans: () => [{ planVersion: 1 }],
        latestCodeCandidate: () => ({ candidateSha256: 'c'.repeat(64) }),
        verificationForCandidate: () => ({ verdict: 'pass', reportSha256: 'r'.repeat(64) }),
        businessReviewForCandidate: () => ({ verdict: 'pass' }),
        commitForCandidate: () => ({ commitSha: 's' }),
      },
    })
    expect(await p['buildAdmittedCandidate']({ reqId: 'req-1', by: 'owner' })).toMatchObject({
      ok: false,
      code: 'material_mismatch',
      message: '材料不一致',
    })
  })
})
