import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { exportCandidate, integrateCandidate } from '../src/runtime/integration.js'
import { sha256OfText } from '../src/domain/delivery.js'
import { asyncResult, parseJsonRecord, requireValue } from './support/runtime.js'
import { candidatesDir, resolveConfig } from '../src/config.js'
import { assessCandidateArchitecture } from '../src/runtime/architecture-governance.js'

const dirs: string[] = []

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function repo(): Promise<string> {
  return asyncResult(() => {
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-integration-'))
    dirs.push(dir)
    git(dir, ['init', '-q'])
    git(dir, ['config', 'user.email', 'test@example.com'])
    git(dir, ['config', 'user.name', 'Test'])
    writeFileSync(join(dir, 'README.md'), 'base\n')
    writeFileSync(join(dir, '.gitignore'), 'node_modules/\n')
    mkdirSync(join(dir, 'node_modules'), { recursive: true })
    writeFileSync(join(dir, 'node_modules/marker'), 'installed\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'base'])
    return dir
  })
}

function evidence(): string {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-integration-evidence-'))
  dirs.push(dir)
  return dir
}

function noCheckCommands(): string[] {
  return []
}

async function candidate(repoPath: string) {
  const workspace = mkdtempSync(join(tmpdir(), 'forgeloop-candidate-'))
  dirs.push(workspace)
  const baseline = git(repoPath, ['rev-parse', 'HEAD'])
  git(workspace, ['clone', '-q', repoPath, '.'])
  git(workspace, ['config', 'user.email', 'test@example.com'])
  git(workspace, ['config', 'user.name', 'Test'])
  const snapshot = git(workspace, ['rev-parse', 'HEAD'])
  mkdirSync(join(workspace, 'docs'), { recursive: true })
  writeFileSync(join(workspace, 'docs/a.md'), 'change\n')
  git(workspace, ['add', '-A'])
  git(workspace, ['commit', '-qm', 'candidate'])
  const out = join(evidence(), 'candidate.diff')
  const record = await exportCandidate({
    workspace,
    snapshotCommit: snapshot,
    baselineCommit: baseline,
    reqId: 'req-1',
    planVersion: 1,
    requirementVersion: 1,
    candidateVersion: 1,
    outputPath: out,
    now: 'now',
  })
  return { workspace, baseline, record }
}

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('candidate export and controlled integration', () => {
  it('refuses to export a dirty workspace and exports a committed candidate', async () => {
    const project = await repo()
    const { workspace, record } = await candidate(project)
    expect(record.diffSha256).toHaveLength(64)
    expect(readFileSync(record.diffPath, 'utf8')).toContain('docs/a.md')
    writeFileSync(join(workspace, 'dirty.txt'), 'dirty\n')
    await expect(
      exportCandidate({
        workspace,
        snapshotCommit: record.snapshotCommit,
        baselineCommit: record.baselineCommit,
        reqId: 'req-1',
        planVersion: 1,
        requirementVersion: 1,
        candidateVersion: 2,
        outputPath: join(workspace, 'candidate-2.diff'),
        now: 'now',
      }),
    ).rejects.toThrow('未提交改动')
  })

  it('rejects missing diffs, digest mismatches, dirty projects and a changed baseline', async () => {
    const project = await repo()
    const { record } = await candidate(project)
    const base = {
      projectPath: project,
      candidateDiffPath: record.diffPath,
      candidateBaseline: record.baselineCommit,
      expectedDiffSha256: record.diffSha256,
      checkCommand: noCheckCommands(),
      commitMessage: 'feat: test',
      evidenceDir: evidence(),
      timeoutMs: 30_000,
    }
    expect(
      (await integrateCandidate({ ...base, candidateDiffPath: join(project, 'missing.diff') }))
        .detail,
    ).toContain('缺失')
    expect(
      (await integrateCandidate({ ...base, expectedDiffSha256: '0'.repeat(64) })).detail,
    ).toContain('摘要不一致')
    writeFileSync(join(project, 'README.md'), 'dirty\n')
    expect((await integrateCandidate(base)).detail).toContain('未提交改动')
    git(project, ['checkout', '--', 'README.md'])
    writeFileSync(join(project, 'extra.txt'), 'extra\n')
    git(project, ['add', 'extra.txt'])
    git(project, ['commit', '-qm', 'extra'])
    expect((await integrateCandidate(base)).detail).toContain('HEAD 已从候选基线')
  })

  it('refuses a failing commit check without committing anything', async () => {
    const project = await repo()
    const { record } = await candidate(project)
    const before = git(project, ['rev-parse', 'HEAD'])
    const result = await integrateCandidate({
      projectPath: project,
      candidateDiffPath: record.diffPath,
      candidateBaseline: record.baselineCommit,
      expectedDiffSha256: record.diffSha256,
      checkCommand: ['node', '-e', 'process.exit(1)'],
      commitMessage: 'feat: test',
      evidenceDir: evidence(),
      timeoutMs: 30_000,
    })
    expect(result.ok).toBe(false)
    expect(result.checkPassed).toBe(false)
    expect(result.detail).toContain('退出码 1')
    expect(git(project, ['rev-parse', 'HEAD'])).toBe(before)
    expect(git(project, ['status', '--porcelain'])).toBe('')
  })

  it('reports an empty candidate and a patch that cannot be applied', async () => {
    const project = await repo()
    const { record } = await candidate(project)
    const base = {
      projectPath: project,
      candidateBaseline: record.baselineCommit,
      checkCommand: noCheckCommands(),
      commitMessage: 'feat: test',
      evidenceDir: evidence(),
      timeoutMs: 30_000,
    }
    const empty = join(evidence(), 'empty.diff')
    writeFileSync(empty, '')
    expect(
      (
        await integrateCandidate({
          ...base,
          candidateDiffPath: empty,
          expectedDiffSha256: sha256OfText(''),
        })
      ).detail,
    ).toContain('没有产生可提交的文件改动')
    const broken = join(evidence(), 'broken.diff')
    writeFileSync(broken, 'not a patch\n')
    expect(
      (
        await integrateCandidate({
          ...base,
          candidateDiffPath: broken,
          expectedDiffSha256: sha256OfText('not a patch\n'),
        })
      ).detail,
    ).toContain('无法应用')
  })

  it('reports a commit hook failure and refuses an empty check command', async () => {
    const project = await repo()
    const { record } = await candidate(project)
    const hook = join(project, '.git/hooks/pre-commit')
    writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    const failed = await integrateCandidate({
      projectPath: project,
      candidateDiffPath: record.diffPath,
      candidateBaseline: record.baselineCommit,
      expectedDiffSha256: record.diffSha256,
      checkCommand: ['node', '-e', 'process.exit(0)'],
      commitMessage: 'feat: test',
      evidenceDir: evidence(),
      timeoutMs: 30_000,
    })
    expect(failed.ok).toBe(false)
    expect(failed.detail).toContain('创建提交失败')
    expect(git(project, ['status', '--porcelain'])).toBe('')
    rmSync(hook)
    git(project, ['reset', '--hard', 'HEAD'])
    git(project, ['clean', '-fd'])
    const passed = await integrateCandidate({
      projectPath: project,
      candidateDiffPath: record.diffPath,
      candidateBaseline: record.baselineCommit,
      expectedDiffSha256: record.diffSha256,
      checkCommand: [],
      commitMessage: 'feat: test',
      evidenceDir: evidence(),
      timeoutMs: 30_000,
    })
    expect(passed.ok).toBe(false)
    expect(passed.detail).toContain('未配置提交检查命令')
    expect(git(project, ['status', '--porcelain'])).toBe('')
  })

  it('commits only the candidate diff after the check passes', async () => {
    const project = await repo()
    const { record } = await candidate(project)
    const result = await integrateCandidate({
      projectPath: project,
      candidateDiffPath: record.diffPath,
      candidateBaseline: record.baselineCommit,
      expectedDiffSha256: record.diffSha256,
      checkCommand: ['node', '-e', 'process.exit(0)'],
      commitMessage: 'feat: test',
      evidenceDir: evidence(),
      timeoutMs: 30_000,
    })
    expect(result.ok).toBe(true)
    expect(result.files).toEqual(['docs/a.md'])
    expect(result.commitSha).toHaveLength(40)
    expect(git(project, ['status', '--porcelain'])).toBe('')
    expect(git(project, ['show', '--name-only', '--pretty=format:', result.commitSha])).toBe(
      'docs/a.md',
    )
    expect(result.checkLogPath).toContain('commit-check.log')
    expect(result.checkSha256).toHaveLength(64)
  })
  it('reports a staging failure after the check passes', async () => {
    const project = await repo()
    const { record } = await candidate(project)
    const result = await integrateCandidate({
      projectPath: project,
      candidateDiffPath: record.diffPath,
      candidateBaseline: record.baselineCommit,
      expectedDiffSha256: record.diffSha256,
      checkCommand: [
        'node',
        '-e',
        `const{execSync}=require('node:child_process');const fs=require('node:fs');const p=execSync('git rev-parse --git-path index.lock',{encoding:'utf8'}).trim();fs.writeFileSync(p,'')`,
      ],
      commitMessage: 'feat: test',
      evidenceDir: evidence(),
      timeoutMs: 30_000,
    })
    expect(result.ok).toBe(false)
    expect(result.detail).toContain('暂存候选失败')
  })

  it('reports a diff read failure instead of exporting a broken candidate', async () => {
    const project = await repo()
    const { workspace } = await candidate(project)
    await expect(
      exportCandidate({
        workspace,
        snapshotCommit: 'deadbeef',
        baselineCommit: 'deadbeef',
        reqId: 'req-1',
        planVersion: 1,
        requirementVersion: 1,
        candidateVersion: 2,
        outputPath: join(workspace, 'bad.diff'),
        now: 'now',
      }),
    ).rejects.toThrow('读取候选 diff 失败')
  })

  it('fails closed when the check worktree cannot be created or patched', async () => {
    const project = await repo()
    const { record } = await candidate(project)
    const conflict = evidence()
    writeFileSync(join(conflict, 'check-worktree'), 'file blocks worktree\n')
    await expect(
      integrateCandidate({
        projectPath: project,
        candidateDiffPath: record.diffPath,
        candidateBaseline: record.baselineCommit,
        expectedDiffSha256: record.diffSha256,
        checkCommand: [],
        commitMessage: 'feat: test',
        evidenceDir: conflict,
        timeoutMs: 30_000,
      }),
    ).rejects.toThrow('创建提交检查工作树失败')
    const broken = join(evidence(), 'broken.diff')
    writeFileSync(broken, 'this is not a patch\n')
    const failed = await integrateCandidate({
      projectPath: project,
      candidateDiffPath: broken,
      candidateBaseline: record.baselineCommit,
      expectedDiffSha256: sha256OfText('this is not a patch\n'),
      checkCommand: [],
      commitMessage: 'feat: test',
      evidenceDir: evidence(),
      timeoutMs: 30_000,
    })
    expect(failed.ok).toBe(false)
    expect(failed.detail).toContain('无法应用到提交检查工作树')
  })

  it('shares installed dependencies with the check worktree', async () => {
    const project = await repo()
    const { record } = await candidate(project)
    const result = await integrateCandidate({
      projectPath: project,
      candidateDiffPath: record.diffPath,
      candidateBaseline: record.baselineCommit,
      expectedDiffSha256: record.diffSha256,
      checkCommand: ['node', '-e', "require('node:fs').accessSync('node_modules/marker')"],
      commitMessage: 'feat: test',
      evidenceDir: evidence(),
      timeoutMs: 30_000,
    })
    expect(result.ok).toBe(true)
    expect(result.checkPassed).toBe(true)
  })

  it('blocks when another process stages unrelated work during the check', async () => {
    const project = await repo()
    const { record } = await candidate(project)
    const before = git(project, ['rev-parse', 'HEAD'])
    const unrelated = JSON.stringify(join(project, 'unrelated.txt'))
    // 用 Node 造“检查期间有人暂存了无关改动”，不依赖 POSIX shell。
    const script = [
      `const fs = require('node:fs')`,
      `fs.writeFileSync(${unrelated}, 'other work\\n')`,
      `require('node:child_process').execFileSync('git', ['-C', ${JSON.stringify(project)}, 'add', 'unrelated.txt'])`,
    ].join('; ')
    const result = await integrateCandidate({
      projectPath: project,
      candidateDiffPath: record.diffPath,
      candidateBaseline: record.baselineCommit,
      expectedDiffSha256: record.diffSha256,
      checkCommand: [process.execPath, '-e', script],
      commitMessage: 'feat: test',
      evidenceDir: evidence(),
      timeoutMs: 30_000,
    })
    expect(result.ok).toBe(false)
    expect(result.detail).toContain('检查期间项目工作树、暂存区或 HEAD 发生变化')
    expect(git(project, ['rev-parse', 'HEAD'])).toBe(before)
    expect(git(project, ['diff', '--cached', '--name-only'])).toBe('unrelated.txt')
    expect(existsSync(join(project, 'docs/a.md'))).toBe(false)
  })

  it('refuses a second concurrent ForgeLoop commit while the lock is held', async () => {
    const project = await repo()
    const { record } = await candidate(project)
    mkdirSync(join(project, '.git/forgeloop-commit.lock'))
    const result = await integrateCandidate({
      projectPath: project,
      candidateDiffPath: record.diffPath,
      candidateBaseline: record.baselineCommit,
      expectedDiffSha256: record.diffSha256,
      checkCommand: ['node', '-e', 'process.exit(0)'],
      commitMessage: 'feat: test',
      evidenceDir: evidence(),
      timeoutMs: 30_000,
    })
    expect(result.ok).toBe(false)
    expect(result.detail).toContain('另一个 ForgeLoop 提交正在进行')
    rmSync(join(project, '.git/forgeloop-commit.lock'), {
      maxRetries: 10,
      retryDelay: 50,
      recursive: true,
      force: true,
    })
  })
})

describe('architecture gate evidence', () => {
  it('requires a trusted absolute checker path and a pinned rule configuration', async () => {
    const projectPath = await repo()
    const trusted = evidence()
    const checkerPath = join(trusted, 'scripts/ts/contracts.mjs')
    mkdirSync(join(trusted, 'scripts/ts'), { recursive: true })
    mkdirSync(join(trusted, 'contracts'))
    writeFileSync(checkerPath, '')
    writeFileSync(join(trusted, 'contracts/architecture.json'), '{}')
    const config = {
      projectPath,
      architectureGovernance: {
        checkerPath,
        policySha256: 'a'.repeat(64),
        checkerSha256: 'b'.repeat(64),
      },
    }
    expect(() => resolveConfig(config)).toThrow('生效架构规则摘要与配置不符')
    expect(() =>
      resolveConfig({
        ...config,
        architectureGovernance: { ...config.architectureGovernance, checkerPath: 'contracts.mjs' },
      }),
    ).toThrow('绝对路径')
    expect(() =>
      resolveConfig({
        ...config,
        architectureGovernance: {
          ...config.architectureGovernance,
          checkerPath: join(projectPath, 'README.md'),
        },
      }),
    ).toThrow('受管项目之外')
    expect(() =>
      resolveConfig({
        ...config,
        architectureGovernance: { ...config.architectureGovernance, checkerSha256: 'bad' },
      }),
    ).toThrow('SHA-256')
  })

  it.each([
    { name: 'no report', stdout: 'not JSON', exit: 1, status: 'unavailable' },
    {
      name: 'stale checker',
      report: { checkerSha256: 'b'.repeat(64) },
      exit: 0,
      status: 'unavailable',
    },
    { name: 'missing findings', report: { violations: null }, exit: 0, status: 'unavailable' },
    { name: 'no snapshot', report: { sourceSha256: null }, exit: 2, status: 'unavailable' },
    { name: 'inconsistent exit', report: {}, exit: 1, status: 'unavailable' },
    {
      name: 'missing detail',
      report: { status: 'violations', violations: [{}] },
      exit: 1,
      status: 'unavailable',
    },
    {
      name: 'executable rule',
      report: { status: 'violations', violations: [{ message: 'domain-to-runtime' }] },
      exit: 1,
      status: 'violations',
    },
    { name: 'valid report', report: {}, exit: 0, status: 'passed' },
  ])('records $name without assuming a successful exit', async (example) => {
    const project = await repo()
    const { workspace, record } = await candidate(project)
    const trusted = evidence()
    const checkerPath = join(trusted, 'scripts/ts/contracts.mjs')
    const policy = '{"schema_version":3}'
    const policySha256 = sha256OfText(policy)
    const checkerSha256 = 'a'.repeat(64)
    const report = {
      kind: 'architecture-report',
      schemaVersion: 1,
      status: 'passed',
      policySha256,
      checkerSha256,
      sourceSha256: '1'.repeat(64),
      violations: [],
      ...example.report,
    }
    mkdirSync(join(trusted, 'scripts/ts'), { recursive: true })
    mkdirSync(join(trusted, 'contracts'))
    writeFileSync(join(trusted, 'contracts/architecture.json'), policy)
    writeFileSync(
      checkerPath,
      'console.log(' +
        JSON.stringify(example.stdout ?? JSON.stringify(report)) +
        ')\n' +
        'process.exit(' +
        String(example.exit) +
        ')\n',
    )
    const config = resolveConfig({
      projectPath: project,
      recordsRoot: evidence(),
      architectureGovernance: { checkerPath, policySha256, checkerSha256 },
    })
    const assessment = await assessCandidateArchitecture({
      config,
      candidate: record,
      workspace,
      phase: 'candidate',
    })
    expect(assessment.status).toBe(example.status)
    const dir = join(candidatesDir(config, record.reqId, record.planVersion), 'architecture')
    const artifact = requireValue(readdirSync(dir)[0])
    expect(parseJsonRecord(readFileSync(join(dir, artifact), 'utf8'))).toMatchObject({
      candidateSha256: record.candidateSha256,
      diffSha256: record.diffSha256,
      result: { status: example.status },
    })
  })

  it('blocks changed evidence and an unauthorized policy update before running the checker', async () => {
    const project = await repo()
    const { workspace, record } = await candidate(project)
    const config = {
      ...resolveConfig({ projectPath: project, recordsRoot: evidence() }),
      architectureGovernance: {
        checkerPath: '/no-checker-is-needed.mjs',
        policySha256: 'a'.repeat(64),
        checkerSha256: 'b'.repeat(64),
        policyText: '{}',
      },
    }
    const diff = 'diff --git a/contracts/architecture.json b/contracts/architecture.json\n'
    writeFileSync(record.diffPath, diff)
    const changed = await assessCandidateArchitecture({
      config,
      candidate: record,
      workspace,
      phase: 'candidate',
    })
    expect(changed).toMatchObject({
      status: 'unavailable',
      details: ['候选 diff 内容与登记摘要不符'],
    })
    const changedPolicy = await assessCandidateArchitecture({
      config,
      candidate: { ...record, diffSha256: sha256OfText(diff) },
      workspace,
      phase: 'candidate',
    })
    expect(changedPolicy).toMatchObject({
      status: 'unavailable',
      details: ['候选修改架构规则或检查器，等待所有者决定：contracts/architecture.json'],
    })
  })

  it('refuses a governance check after the candidate has been applied to the integration tree', async () => {
    const project = await repo()
    const { record } = await candidate(project)
    const result = await integrateCandidate({
      projectPath: project,
      candidateDiffPath: record.diffPath,
      candidateBaseline: record.baselineCommit,
      expectedDiffSha256: record.diffSha256,
      checkCommand: ['node', '-e', 'process.exit(0)'],
      commitMessage: 'feat: candidate',
      evidenceDir: evidence(),
      timeoutMs: 30_000,
      checkArchitecture: (workspace) =>
        asyncResult(() => {
          expect(readFileSync(join(workspace, 'docs/a.md'), 'utf8')).toBe('change\n')
          return { ok: false as const, detail: 'verified architecture snapshot differs' }
        }),
    })
    expect(result.ok).toBe(false)
    expect(result.detail).toBe('verified architecture snapshot differs')
    expect(git(project, ['rev-parse', 'HEAD'])).toBe(record.baselineCommit)
  })
})

describe('business context doc tolerance', () => {
  it('tolerates the program-synced business context doc', async () => {
    const project = await repo()
    const { record } = await candidate(project)
    const base = {
      projectPath: project,
      candidateDiffPath: record.diffPath,
      candidateBaseline: record.baselineCommit,
      expectedDiffSha256: record.diffSha256,
      checkCommand: ['node', '-e', 'process.exit(0)'],
      commitMessage: 'feat: doc tolerance',
      evidenceDir: evidence(),
      timeoutMs: 30_000,
      projectDocPath: 'docs/product/business-context.md',
    }
    mkdirSync(join(project, 'docs/product'), { recursive: true })
    writeFileSync(join(project, 'docs/product/business-context.md'), 'context\n')
    const integrated = await integrateCandidate(base)
    expect(integrated.ok).toBe(true)
    expect(git(project, ['status', '--porcelain=v1', '--untracked-files=all'])).toContain(
      'docs/product/business-context.md',
    )

    writeFileSync(join(project, 'extra.txt'), 'extra\n')
    expect((await integrateCandidate(base)).detail).toContain('未提交改动')
  })
})
