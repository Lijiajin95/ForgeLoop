import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import * as logging from '../src/runtime/log.js'
import { CandidatePipeline } from '../src/runtime/candidate-pipeline.js'
import { resolveConfig, type ForgeLoopConfig } from '../src/config.js'
import { parseJsonObject } from '../src/domain/json.js'
import type { TaskPlan } from '../src/domain/task-plan.js'
import type { CodeCandidateRecord, VerificationRecord } from '../src/records/rows.js'
import { Repository } from '../src/records/repository.js'
import { Database } from '../src/records/db.js'
import { BuildMaterialValidator } from '../src/runtime/build-materials.js'
import { buildStatusBoard } from '../src/runtime/board.js'
import { asyncResult, parseJsonRecord } from './support/runtime.js'

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return { ...fs, symlinkSync: vi.fn(fs.symlinkSync) }
})

const NOW = '2026-11-03T10:00:00.000Z'

let root = ''
let config: ForgeLoopConfig
let pipeline: CandidatePipeline

function pipelineFor(runtimeConfig: ForgeLoopConfig): CandidatePipeline {
  const repo = new Repository(Database.open(':memory:'))
  const materials = new BuildMaterialValidator(runtimeConfig.projectPath)
  return new CandidatePipeline({
    config: runtimeConfig,
    repo,
    now: () => NOW,
    validateBuildMaterials: (input) => materials.validateBuildMaterials(input),
    currentAdmission: (reqId) => repo.latestAdmission(reqId),
    candidateIdentity: () => 'candidate-identity',
    statusBoard: (limit, query) =>
      buildStatusBoard({
        repository: repo,
        project: runtimeConfig.project,
        limit,
        query,
      }),
  })
}

function plan(): TaskPlan {
  return {
    taskPlanId: 'plan-1',
    requirementId: 'req-1',
    project: 'demo',
    planVersion: 1,
    requirementVersion: 1,
    tasks: [],
    createdAt: NOW,
  }
}

function candidate(diffPath: string): CodeCandidateRecord {
  return {
    requirementId: 'req-1',
    planVersion: 1,
    candidateVersion: 1,
    candidateSha256: 'c'.repeat(64),
    requirementVersion: 1,
    baselineCommit: 'b'.repeat(40),
    snapshotCommit: 's'.repeat(40),
    diffPath,
    diffSha256: 'd'.repeat(64),
    createdAt: NOW,
  }
}

function verification(evidenceDir: string): VerificationRecord {
  return {
    requirementId: 'req-1',
    planVersion: 1,
    candidateSha256: 'c'.repeat(64),
    requirementVersion: 1,
    workspaceSha256: 'w'.repeat(64),
    verdict: 'pass',
    reportJson: '{}',
    reportPath: join(evidenceDir, 'verification.json'),
    reportSha256: 'r'.repeat(64),
    evidenceDir,
    sessionId: 'session-1',
    verifiedAt: NOW,
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-candidate-pipeline-'))
  config = resolveConfig({
    project: 'demo',
    projectPath: root,
    recordsRoot: join(root, '.forgeloop'),
    formalTestTimeoutSeconds: 10,
    candidateBuildCommand: ['node', '-e', 'process.exit(0)'],
    candidatePackageCommand: ['node', '-e', 'process.exit(0)'],
    candidateArtifactPath: 'artifact.json',
  })
  pipeline = pipelineFor(config)
})

afterEach(() => {
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('candidate pipeline defensive paths', () => {
  it('rejects an artifact whose version disagrees with the package', () =>
    asyncResult(() => {
      const dir = join(root, 'build')
      mkdirSync(dir, { recursive: true })
      const tarball = join(dir, 'artifact.tgz')
      writeFileSync(tarball, 'artifact', 'utf8')
      writeFileSync(
        join(dir, 'artifact.json'),
        JSON.stringify({ sha256: sha(tarball), tarball, version: '2.0.0' }),
        'utf8',
      )
      const result = pipeline['readCandidateArtifact'](dir, '1.0.0')
      expect(result).toMatchObject({
        ok: false,
        result: { ok: false, code: 'artifact_version_mismatch' },
      })
    }))

  it('rejects an artifact whose digest disagrees with the manifest', () =>
    asyncResult(() => {
      const dir = join(root, 'build')
      mkdirSync(dir, { recursive: true })
      const tarball = join(dir, 'artifact.tgz')
      writeFileSync(tarball, 'artifact', 'utf8')
      writeFileSync(
        join(dir, 'artifact.json'),
        JSON.stringify({ sha256: 'f'.repeat(64), tarball, version: '1.0.0' }),
        'utf8',
      )
      const result = pipeline['readCandidateArtifact'](dir, '1.0.0')
      expect(result).toMatchObject({
        ok: false,
        result: { ok: false, code: 'artifact_mismatch' },
      })
    }))

  it('accepts a matching artifact manifest', () =>
    asyncResult(() => {
      const dir = join(root, 'build')
      mkdirSync(dir, { recursive: true })
      const tarball = join(dir, 'artifact.tgz')
      writeFileSync(tarball, 'artifact', 'utf8')
      writeFileSync(
        join(dir, 'artifact.json'),
        JSON.stringify({ sha256: sha(tarball), tarball, version: '1.0.0', files: ['lib/a.js'] }),
        'utf8',
      )
      expect(pipeline['readCandidateArtifact'](dir, '1.0.0')).toMatchObject({
        ok: true,
        value: { tarball, files: ['lib/a.js'] },
      })
    }))

  it('writes the requested version into the candidate package', () =>
    asyncResult(() => {
      const dir = join(root, 'build')
      mkdirSync(join(dir, 'packages/forgeloop'), { recursive: true })
      writeFileSync(
        join(dir, 'packages/forgeloop/package.json'),
        JSON.stringify({ name: 'forgeloop-dsh', version: '1.0.0' }),
        'utf8',
      )
      expect(pipeline['patchCandidateVersion'](dir, undefined)).toBeNull()
      expect(pipeline['patchCandidateVersion'](dir, '1.2.3')).toBeNull()
      const manifest = parseJsonObject(
        readFileSync(join(dir, 'packages/forgeloop/package.json'), 'utf8'),
      )
      expect(manifest['version']).toBe('1.2.3')
    }))

  it('rejects a version patch when the package manifest is missing', () =>
    asyncResult(() => {
      const dir = join(root, 'build')
      mkdirSync(dir, { recursive: true })
      expect(pipeline['patchCandidateVersion'](dir, '1.2.3')).toMatchObject({
        ok: false,
        code: 'package_missing',
      })
    }))

  it('rejects a candidate copy without a package manifest', async () => {
    const evidenceDir = join(root, 'evidence')
    const workspace = join(evidenceDir, 'workspace')
    mkdirSync(workspace, { recursive: true })
    const diffPath = join(root, 'candidate.diff')
    writeFileSync(diffPath, 'diff', 'utf8')
    const result = await pipeline['prepareCandidateBuild'](
      { reqId: 'req-1' },
      {
        plan: plan(),
        candidate: candidate(diffPath),
        verification: verification(evidenceDir),
        materials: { diffPath, protectedFiles: [] },
      },
    )
    expect(result).toMatchObject({
      ok: false,
      result: { code: 'package_missing' },
    })
  })

  it('rewrites the configured version file instead of a fixed package path', async () => {
    const custom = resolveConfig({
      project: 'demo',
      projectPath: root,
      recordsRoot: join(root, '.forgeloop'),
      candidateBuildCommand: ['node', '-e', 'process.exit(0)'],
      candidatePackageCommand: ['node', '-e', 'process.exit(0)'],
      candidateArtifactPath: 'artifact.json',
      candidateVersionFile: 'package.json',
    })
    const evidenceDir = join(root, 'evidence-custom')
    const workspace = join(evidenceDir, 'workspace')
    mkdirSync(workspace, { recursive: true })
    writeFileSync(
      join(workspace, 'package.json'),
      JSON.stringify({ name: 'other-app', version: '1.0.0' }),
      'utf8',
    )
    mkdirSync(join(workspace, '.git'), { recursive: true })
    const diffPath = join(root, 'candidate-custom.diff')
    writeFileSync(diffPath, 'diff', 'utf8')
    const customPipeline = pipelineFor(custom)
    const prepared = await customPipeline['prepareCandidateBuild'](
      { reqId: 'req-1', version: '9.9.9' },
      {
        plan: plan(),
        candidate: candidate(diffPath),
        verification: verification(evidenceDir),
        materials: { diffPath, protectedFiles: [] },
      },
    )
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return
    expect(prepared.packageVersion).toBe('9.9.9')
    const written = parseJsonRecord(readFileSync(join(prepared.dir, 'package.json'), 'utf8'))
    expect(written['version']).toBe('9.9.9')
  })

  it('skips the version file entirely when none is configured', () =>
    asyncResult(() => {
      const noVersion = resolveConfig({
        project: 'demo',
        projectPath: root,
        recordsRoot: join(root, '.forgeloop'),
        candidateBuildCommand: [],
        candidateVersionFile: '',
      })
      const dir = join(root, 'noversion')
      mkdirSync(dir, { recursive: true })
      const pipelineWithout = pipelineFor(noVersion)
      expect(pipelineWithout['patchCandidateVersion'](dir, '9.9.9')).toBeNull()
      expect(pipelineWithout['candidateVersionOf'](dir, '3.0.0')).toEqual({
        ok: true,
        packageVersion: '3.0.0',
      })
    }))

  it('rejects a candidate with an empty build command', async () => {
    const evidenceDir = join(root, 'evidence')
    const workspace = join(evidenceDir, 'workspace')
    mkdirSync(join(workspace, 'packages/forgeloop'), { recursive: true })
    writeFileSync(
      join(workspace, 'packages/forgeloop/package.json'),
      JSON.stringify({ name: 'forgeloop-dsh', version: '1.0.0' }),
      'utf8',
    )
    const diffPath = join(root, 'candidate.diff')
    writeFileSync(diffPath, 'diff', 'utf8')
    const broken = pipelineFor({ ...config, candidateBuildCommand: [''] })
    const result = await broken['prepareCandidateBuild'](
      { reqId: 'req-1' },
      {
        plan: plan(),
        candidate: candidate(diffPath),
        verification: verification(evidenceDir),
        materials: { diffPath, protectedFiles: [] },
      },
    )
    expect(result).toMatchObject({
      ok: false,
      result: { code: 'candidate_command_missing' },
    })
  })

  it('reports a failing candidate command and writes its log', async () => {
    const evidenceDir = join(root, 'evidence')
    const workspace = join(evidenceDir, 'workspace')
    mkdirSync(join(workspace, 'packages/forgeloop'), { recursive: true })
    writeFileSync(
      join(workspace, 'packages/forgeloop/package.json'),
      JSON.stringify({ name: 'forgeloop-dsh', version: '1.0.0' }),
      'utf8',
    )
    const diffPath = join(root, 'candidate.diff')
    writeFileSync(diffPath, 'diff', 'utf8')
    const brokenConfig = resolveConfig(
      {
        project: 'demo',
        projectPath: root,
        recordsRoot: join(root, '.forgeloop'),
        formalTestTimeoutSeconds: 10,
        candidateBuildCommand: ['node', '-e', 'process.exit(7)'],
        candidatePackageCommand: ['node', '-e', 'process.exit(0)'],
        candidateArtifactPath: 'artifact.json',
      },
      root,
    )
    const broken = pipelineFor(brokenConfig)
    const result = await broken['prepareCandidateBuild'](
      { reqId: 'req-1' },
      {
        plan: plan(),
        candidate: candidate(diffPath),
        verification: verification(evidenceDir),
        materials: { diffPath, protectedFiles: [] },
      },
    )
    expect(result).toMatchObject({
      ok: false,
      result: { code: 'candidate_build_failed' },
    })
  })

  it('links shared node_modules into the build copy', async () => {
    const evidenceDir = join(root, 'evidence')
    const workspace = join(evidenceDir, 'workspace')
    mkdirSync(join(workspace, 'packages/forgeloop'), { recursive: true })
    writeFileSync(
      join(workspace, 'packages/forgeloop/package.json'),
      JSON.stringify({ name: 'forgeloop-dsh', version: '1.0.0' }),
      'utf8',
    )
    mkdirSync(join(root, 'node_modules'), { recursive: true })
    const diffPath = join(root, 'candidate.diff')
    writeFileSync(diffPath, 'diff', 'utf8')
    const result = await pipeline['prepareCandidateBuild'](
      { reqId: 'req-1' },
      {
        plan: plan(),
        candidate: candidate(diffPath),
        verification: verification(evidenceDir),
        materials: { diffPath, protectedFiles: [] },
      },
    )
    expect(result).toMatchObject({ ok: true, packageVersion: '1.0.0' })
  })
})

function sha(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

describe('candidate preparation and manifest boundaries', () => {
  function context(version?: number) {
    const evidenceDir = join(root, 'verification')
    const workspace = join(evidenceDir, 'workspace')
    mkdirSync(join(workspace, 'packages', 'forgeloop'), { recursive: true })
    if (version !== undefined)
      writeFileSync(
        join(workspace, 'packages', 'forgeloop', 'package.json'),
        JSON.stringify({ version }),
      )
    const diffPath = join(root, 'candidate.diff')
    writeFileSync(diffPath, 'diff')
    return {
      plan: plan(),
      candidate: candidate(diffPath),
      verification: verification(evidenceDir),
      materials: { diffPath, protectedFiles: [] },
    }
  }

  it('rejects a requested version change when the source package manifest is absent', async () => {
    const outcome = await pipeline.prepareCandidateBuild(
      { reqId: 'req-1', version: '1.2.3' },
      context(),
    )
    expect(outcome).toMatchObject({ ok: false, result: { code: 'package_missing' } })
    if (!outcome.ok) expect(outcome.result.message).toContain('缺少版本清单')
  })

  it('rejects a numeric package version before executing a build', async () => {
    const outcome = await pipeline.prepareCandidateBuild({ reqId: 'req-1' }, context(123))
    expect(outcome).toMatchObject({ ok: false, result: { code: 'package_missing' } })
    if (!outcome.ok) expect(outcome.result.message).toContain('缺少版本号')
  })

  it('does not report an unavailable dependency as a source build failure', async () => {
    mkdirSync(join(root, 'node_modules', 'dependency'), { recursive: true })
    vi.mocked(symlinkSync).mockImplementationOnce(() => {
      throw new Error('dependency volume is read-only')
    })
    const outcome = await pipeline.prepareCandidateBuild({ reqId: 'req-1' }, context())
    expect(outcome).toMatchObject({ ok: false, result: { code: 'candidate_env_unavailable' } })
    if (!outcome.ok) expect(outcome.result.message).toContain('无法链接依赖 dependency')
  })

  it('logs both build results for a project without a version file and keeps the version empty', async () => {
    const settings = {
      ...config,
      candidateVersionFile: '',
      logging: { ...config.logging, level: 'debug' as const },
    }
    const messages: string[] = []
    const logger = logging.createPluginLogger(settings, {
      destination: {
        write: (line: string) => {
          messages.push(line)
        },
      },
    })
    const factory = vi.spyOn(logging, 'loggerFor').mockReturnValue(logger)
    try {
      const outcome = await pipelineFor(settings).prepareCandidateBuild(
        { reqId: 'req-1' },
        context(),
      )
      expect(outcome).toMatchObject({ ok: true, packageVersion: '' })
      const records = messages.map((line) => parseJsonRecord(line))
      expect(records).toMatchObject([
        { event: 'command.end', label: 'build', exitCode: 0 },
        { event: 'command.end', label: 'package', exitCode: 0 },
      ])
    } finally {
      factory.mockRestore()
    }
  })

  it.each([
    { sha256: 1, tarball: 'artifact.tgz' },
    { sha256: 'abc', tarball: null },
  ])('rejects non-text artifact identities in $sha256 / $tarball', (manifest) => {
    writeFileSync(join(root, 'artifact.json'), JSON.stringify(manifest))
    expect(pipeline.readCandidateArtifact(root, '1.0.0')).toMatchObject({
      ok: false,
      result: { code: 'artifact_malformed' },
    })
  })
})
