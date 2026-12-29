import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { sha256OfText } from '../domain/delivery.js'
import { changedPathsFromDiff } from '../domain/self-verification.js'
import { RuleViolationError, errorMessage } from '../domain/errors.js'
import { redactText } from './log.js'
import { git, requireGit, runCommand } from './workspace.js'
import { linkDependencyLayout } from './workspace-modules.js'

export interface CandidateFile {
  readonly reqId: string
  readonly planVersion: number
  readonly candidateVersion: number
  readonly candidateSha256: string
  readonly requirementVersion: number
  readonly baselineCommit: string
  readonly snapshotCommit: string
  readonly diffPath: string
  readonly diffSha256: string
  readonly createdAt: string
  readonly architectureSourceSha256?: string
}

export function candidateIdentity(input: {
  readonly reqId: string
  readonly planVersion: number
  readonly requirementVersion: number
  readonly baselineCommit: string
  readonly snapshotCommit: string
  readonly diffSha256: string
}): string {
  return sha256OfText(
    JSON.stringify({
      reqId: input.reqId,
      planVersion: input.planVersion,
      requirementVersion: input.requirementVersion,
      baselineCommit: input.baselineCommit,
      snapshotCommit: input.snapshotCommit,
      diffSha256: input.diffSha256,
    }),
  )
}

export async function exportCandidate(input: {
  readonly workspace: string
  readonly snapshotCommit: string
  readonly baselineCommit: string
  readonly reqId: string
  readonly planVersion: number
  readonly requirementVersion: number
  readonly candidateVersion: number
  readonly outputPath: string
  readonly now: string
}): Promise<CandidateFile> {
  const status = await requireGit(input.workspace, [
    'status',
    '--porcelain=v1',
    '--untracked-files=all',
  ])
  if (status.trim()) throw new RuleViolationError('研发工作区仍有未提交改动；不能生成候选')
  const diffResult = await git(input.workspace, [
    'diff',
    `${input.snapshotCommit}..HEAD`,
    '--binary',
  ])
  if (diffResult.code !== 0) {
    throw new RuleViolationError(
      `读取候选 diff 失败：${diffResult.stderr.trim() || diffResult.stdout.trim()}`,
    )
  }
  const diff = diffResult.stdout
  await mkdir(join(input.outputPath, '..'), { recursive: true })
  await writeFile(input.outputPath, diff, 'utf8')
  const diffSha256 = sha256OfText(diff)
  return {
    reqId: input.reqId,
    planVersion: input.planVersion,
    candidateVersion: input.candidateVersion,
    candidateSha256: candidateIdentity({
      reqId: input.reqId,
      planVersion: input.planVersion,
      requirementVersion: input.requirementVersion,
      baselineCommit: input.baselineCommit,
      snapshotCommit: input.snapshotCommit,
      diffSha256,
    }),
    requirementVersion: input.requirementVersion,
    baselineCommit: input.baselineCommit,
    snapshotCommit: input.snapshotCommit,
    diffPath: input.outputPath,
    diffSha256,
    createdAt: input.now,
  }
}

export interface IntegrationResult {
  readonly ok: boolean
  readonly checkPassed: boolean
  readonly commitSha: string
  readonly files: readonly string[]
  readonly checkLogPath: string
  readonly checkSha256: string
  readonly detail: string
}

async function worktreeAdd(projectPath: string, path: string, commit: string): Promise<void> {
  const result = await runCommand(
    'git',
    ['worktree', 'add', '--detach', path, commit],
    projectPath,
    30_000,
  )
  if (result.code !== 0)
    throw new RuleViolationError(
      `创建提交检查工作树失败：${result.stderr.trim() || result.stdout.trim()}`,
    )
}

async function worktreeRemove(projectPath: string, path: string): Promise<void> {
  await runCommand('git', ['worktree', 'remove', '--force', path], projectPath, 30_000)
  await runCommand('git', ['worktree', 'prune'], projectPath, 30_000)
}

function failure(detail: string, extra: Partial<IntegrationResult> = {}): IntegrationResult {
  return {
    ok: false,
    checkPassed: false,
    commitSha: '',
    files: [],
    checkLogPath: '',
    checkSha256: '',
    ...extra,
    detail,
  }
}

export type CommitLockFailure = 'conflict' | 'permission' | 'path'

export function classifyCommitLockError(error: unknown): CommitLockFailure {
  const code =
    typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : ''
  if (code === 'EEXIST') return 'conflict'
  if (code === 'EACCES' || code === 'EPERM') return 'permission'
  return 'path'
}

async function gitCommonDir(
  projectPath: string,
): Promise<{ ok: true; dir: string } | IntegrationResult> {
  const result = await runCommand(
    'git',
    ['rev-parse', '--path-format=absolute', '--git-common-dir'],
    projectPath,
    30_000,
  )
  const dir = result.stdout.trim()
  if (result.code !== 0 || !dir) {
    return failure(
      `无法定位 Git 公共目录：${result.stderr.trim() || result.stdout.trim() || 'git rev-parse 失败'}`,
    )
  }
  return { ok: true, dir }
}

export function acquireCommitLock(lockPath: string): IntegrationResult | null {
  try {
    mkdirSync(lockPath)
    return null
  } catch (error) {
    const kind = classifyCommitLockError(error)
    if (kind === 'conflict') {
      return failure('另一个 ForgeLoop 提交正在进行；保留双方现场，等待锁释放')
    }
    if (kind === 'permission') {
      return failure(`提交锁目录不可写（权限错误）：${errorMessage(error)}`)
    }
    return failure(`提交锁路径不可用：${errorMessage(error)}`)
  }
}

async function readCandidateDiff(input: {
  readonly candidateDiffPath: string
  readonly expectedDiffSha256: string
}): Promise<string | IntegrationResult> {
  if (!existsSync(input.candidateDiffPath)) return failure('候选 diff 文件缺失')
  const diff = await readFile(input.candidateDiffPath, 'utf8')
  if (!diff.trim()) return failure('候选没有产生可提交的文件改动', { checkPassed: true })
  if (sha256OfText(diff) !== input.expectedDiffSha256) {
    return failure('候选 diff 摘要不一致')
  }
  return diff
}

function docOnlyStatus(statusText: string, projectDocPath: string): boolean {
  const target = projectDocPath.replaceAll('\\', '/').replace(/^\.\//u, '')
  const entries = statusText
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 3)
    .map((line) => line.slice(3))
    .flatMap((entry) => (entry.includes(' -> ') ? entry.split(' -> ') : [entry]))
    .map((entry) => entry.replace(/^"|"$/gu, '').replace(/^\.\//u, ''))
  return entries.length > 0 && entries.every((entry) => entry === target)
}

async function preflightProject(input: {
  readonly projectPath: string
  readonly candidateBaseline: string
  readonly projectDocPath?: string
}): Promise<IntegrationResult | null> {
  const status = await git(input.projectPath, ['status', '--porcelain=v1', '--untracked-files=all'])
  const dirty = status.code !== 0 || status.stdout.trim() !== ''
  const tolerated =
    dirty &&
    status.code === 0 &&
    input.projectDocPath !== undefined &&
    docOnlyStatus(status.stdout, input.projectDocPath)
  if (dirty && !tolerated) {
    return failure('真实项目工作树有未提交改动；不能把本次需求与其他改动混入同一提交')
  }
  const head = (await requireGit(input.projectPath, ['rev-parse', 'HEAD'])).trim()
  if (head !== input.candidateBaseline) {
    return failure(
      `真实项目 HEAD 已从候选基线 ${input.candidateBaseline.slice(0, 12)} 变为 ${head.slice(0, 12)}；需重新研发`,
    )
  }
  return null
}

async function recheckBeforeCommit(
  input: {
    readonly projectPath: string
    readonly candidateBaseline: string
    readonly projectDocPath?: string
  },
  checkPath: string,
  checkOutput: string,
): Promise<IntegrationResult | null> {
  const status = await git(input.projectPath, ['status', '--porcelain=v1', '--untracked-files=all'])
  const head = (await requireGit(input.projectPath, ['rev-parse', 'HEAD'])).trim()
  const index = await git(input.projectPath, ['diff', '--cached', '--name-only'])
  const docPath = input.projectDocPath?.replace(/^\.\//u, '')
  const toleratedIndex =
    docPath !== undefined &&
    index.code === 0 &&
    index.stdout.trim() !== '' &&
    index.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')
      .every((line) => line === docPath)
  const changed =
    status.code !== 0 ||
    (Boolean(status.stdout.trim()) && !docOnlyStatus(status.stdout, input.projectDocPath ?? '')) ||
    index.code !== 0 ||
    (Boolean(index.stdout.trim()) && !toleratedIndex) ||
    head !== input.candidateBaseline
  if (!changed) return null
  const content = `${checkOutput}\n提交前复核失败：工作树/暂存区/HEAD 在检查期间发生变化。\n`
  await writeFile(checkPath, content, 'utf8')
  return failure('检查期间项目工作树、暂存区或 HEAD 发生变化；保留双方现场，未提交', {
    checkPassed: true,
    checkLogPath: checkPath,
    checkSha256: sha256OfText(content),
  })
}

async function applyAndCheck(
  input: {
    readonly projectPath: string
    readonly candidateDiffPath: string
    readonly candidateBaseline: string
    readonly checkCommand: readonly string[]
    readonly timeoutMs: number
    readonly checkArchitecture?: IntegrateCandidateInput['checkArchitecture']
  },
  worktree: string,
  checkPath: string,
): Promise<{ ok: true; checkOutput: string; checkSha256: string } | IntegrationResult> {
  await worktreeAdd(input.projectPath, worktree, input.candidateBaseline)
  linkDependencyLayout(input.projectPath, worktree)
  const applied = await runCommand(
    'git',
    ['apply', '--binary', input.candidateDiffPath],
    worktree,
    60_000,
  )
  if (applied.code !== 0) {
    const detail = `候选 diff 无法应用到提交检查工作树：${applied.stderr.trim() || applied.stdout.trim()}`
    const content = `${detail}\n`
    await writeFile(checkPath, content, 'utf8')
    return failure(detail, {
      checkLogPath: checkPath,
      checkSha256: sha256OfText(content),
    })
  }
  const [executable, ...args] = input.checkCommand
  if (executable === undefined) {
    const detail = '未配置提交检查命令；不能提交。请先配置 autonomy.commitCheckCommand 并修复问题'
    const checkOutput = `${detail}\n`
    await writeFile(checkPath, checkOutput, 'utf8')
    return failure(detail, {
      checkLogPath: checkPath,
      checkSha256: sha256OfText(checkOutput),
    })
  }
  const check = await runCommand(executable, args, worktree, input.timeoutMs)
  const checkPassed = check.code === 0
  const checkDetail = `提交检查退出码 ${check.code}`
  const checkOutput = redactText(
    `${JSON.stringify(input.checkCommand)}\nexit_code: ${check.code}\n${check.stdout}\n${check.stderr}\n`,
  )
  await writeFile(checkPath, checkOutput, 'utf8')
  const checkSha256 = sha256OfText(checkOutput)
  if (!checkPassed) return failure(checkDetail, { checkLogPath: checkPath, checkSha256 })
  const architecture = await input.checkArchitecture?.(worktree)
  if (architecture?.ok === false) {
    return failure(architecture.detail, { checkLogPath: checkPath, checkSha256 })
  }
  return { ok: true, checkOutput, checkSha256 }
}

async function preWriteRefusal(
  input: {
    readonly projectPath: string
    readonly candidateDiffPath: string
    readonly preWrite?: () => { ok: true } | { ok: false; detail: string }
    readonly checkArchitecture?: (
      worktree: string,
    ) => Promise<{ ok: true } | { ok: false; detail: string }>
  },
  files: readonly string[],
  checkLogPath: string,
  checkSha256: string,
): Promise<IntegrationResult | null> {
  const guard = input.preWrite?.()
  if (!guard || guard.ok) return null
  if (files.length > 0) {
    await runCommand('git', ['reset'], input.projectPath, 30_000)
    await runCommand(
      'git',
      ['apply', '-R', '--binary', input.candidateDiffPath],
      input.projectPath,
      30_000,
    )
  }
  return {
    ok: false,
    checkPassed: true,
    commitSha: '',
    files: [...files],
    checkLogPath,
    checkSha256,
    detail: guard.detail,
  }
}

export interface IntegrateCandidateInput {
  readonly projectPath: string
  readonly candidateDiffPath: string
  readonly candidateBaseline: string
  readonly expectedDiffSha256: string
  readonly checkCommand: readonly string[]
  readonly commitMessage: string
  readonly evidenceDir: string
  readonly timeoutMs: number
  readonly projectDocPath?: string
  readonly preWrite?: () => { ok: true } | { ok: false; detail: string }
  readonly checkArchitecture?: (
    worktree: string,
  ) => Promise<{ ok: true } | { ok: false; detail: string }>
}

async function saveCommitCheck(dir: string, content: string, digest: string): Promise<string> {
  const path = join(dir, digest + '-commit-check.log')
  await writeFile(path, content, 'utf8')
  return path
}

async function commitInWorktree(input: {
  readonly input: IntegrateCandidateInput
  readonly worktree: string
  readonly files: readonly string[]
  readonly checkPath: string
  readonly checkSha256: string
}): Promise<IntegrationResult> {
  const { worktree, files, checkPath, checkSha256 } = input
  const add = await runCommand('git', ['add', '--', ...files], worktree, 60_000)
  if (add.code !== 0) {
    return failure(`暂存候选失败：${add.stderr.trim() || add.stdout.trim()}`, {
      checkPassed: true,
      checkLogPath: checkPath,
      checkSha256,
    })
  }
  const stagedDiff = await git(worktree, ['diff', '--cached', '--binary'])
  if (stagedDiff.code !== 0 || sha256OfText(stagedDiff.stdout) !== input.input.expectedDiffSha256) {
    await runCommand('git', ['reset'], worktree, 30_000)
    return failure('暂存内容与获准候选不一致；已撤销本次暂存，未提交', {
      checkPassed: true,
      files: [...files],
      checkLogPath: checkPath,
      checkSha256,
    })
  }
  const target = { ...input.input, projectPath: worktree }
  const earlyRefusal = await preWriteRefusal(target, [], checkPath, checkSha256)
  if (earlyRefusal) return earlyRefusal
  const lateRefusal = await preWriteRefusal(target, files, checkPath, checkSha256)
  if (lateRefusal) return lateRefusal
  const commit = await runCommand('git', ['commit', '-m', input.input.commitMessage], worktree, {
    timeoutMs: input.input.timeoutMs,
    captureStderr: true,
  })
  const head = await requireGit(worktree, ['rev-parse', 'HEAD'])
  const created = head !== input.input.candidateBaseline
  if (created) await requireGit(worktree, ['update-ref', `refs/forgeloop/candidates/${head}`, head])
  const mismatch =
    commit.code === 0 && !(await matchesCandidate(input.input, head))
      ? '提交后的基线或候选差异与获准材料不符，保留现场，不自动归并'
      : ''
  const log =
    (await readFile(checkPath, 'utf8')) +
    redactText(
      `\n[git commit] exit_code: ${commit.code}\n${commit.stdout}\n${commit.stderr}\n${mismatch}`,
    )
  const digest = sha256OfText(log)
  await writeFile(checkPath, log, 'utf8')
  if (commit.code !== 0 || mismatch) {
    const failurePath = join(input.input.evidenceDir, 'commit-failed-' + digest + '.log')
    await writeFile(failurePath, log, 'utf8')
    const detail =
      mismatch ||
      `创建提交失败：${redactText(commit.stderr.trim() || commit.stdout.trim()).slice(0, 2000)}`
    return failure(detail, {
      commitSha: created ? head : '',
      checkPassed: true,
      files: [...files],
      checkLogPath: failurePath,
      checkSha256: digest,
    })
  }
  const commitSha = head
  return {
    ok: true,
    checkPassed: true,
    commitSha,
    files,
    checkLogPath: await saveCommitCheck(input.input.evidenceDir, log, digest),
    checkSha256: digest,
    detail: `已提交 ${commitSha.slice(0, 12)}（${files.length} 个文件）`,
  }
}

async function fastForwardTarget(
  input: IntegrateCandidateInput,
  result: IntegrationResult,
): Promise<IntegrationResult | null> {
  const status = await git(input.projectPath, ['status', '--porcelain=v1', '--untracked-files=all'])
  const head = (await requireGit(input.projectPath, ['rev-parse', 'HEAD'])).trim()
  const dirty = status.code !== 0 || status.stdout.trim() !== ''
  const tolerated =
    dirty &&
    status.code === 0 &&
    input.projectDocPath !== undefined &&
    docOnlyStatus(status.stdout, input.projectDocPath)
  if ((dirty && !tolerated) || head !== input.candidateBaseline) {
    return {
      ...result,
      ok: false,
      detail: `提交 ${result.commitSha.slice(0, 12)} 已创建，但目标工作树或 HEAD 已变化；未归并，保留现场`,
    }
  }
  const binding = input.preWrite?.()
  if (binding && !binding.ok) return { ...result, ok: false, detail: binding.detail }
  const merge = await runCommand(
    'git',
    ['merge', '--ff-only', result.commitSha],
    input.projectPath,
    60_000,
  )
  if (merge.code !== 0) {
    return {
      ...result,
      ok: false,
      detail: `提交 ${result.commitSha.slice(0, 12)} 已创建，但目标分支快进失败：${merge.stderr.trim() || merge.stdout.trim()}`,
    }
  }
  return null
}

function candidateTrailer(commitMessage: string): string {
  const line = commitMessage
    .split('\n')
    .map((item) => item.trim())
    .find((item) => item.startsWith('Candidate: '))
  return line === undefined ? '' : line.slice('Candidate: '.length).trim()
}

async function findCandidateCommit(
  projectPath: string,
  commitMessage: string,
): Promise<string | null> {
  const trailer = candidateTrailer(commitMessage)
  if (!trailer) return null
  const found = await git(projectPath, [
    'log',
    '--all',
    '--fixed-strings',
    '--grep',
    `Candidate: ${trailer}`,
    '--format=%H',
    '-n',
    '1',
  ])
  if (found.code !== 0) return null
  return found.stdout.trim() || null
}

async function commitFiles(projectPath: string, commitSha: string): Promise<string[]> {
  const listed = await git(projectPath, ['show', '--name-only', '--pretty=format:', commitSha])
  if (listed.code !== 0) return []
  return listed.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

async function commitMerged(projectPath: string, commitSha: string): Promise<boolean> {
  const check = await git(projectPath, ['merge-base', '--is-ancestor', commitSha, 'HEAD'])
  return check.code === 0
}

async function matchesCandidate(
  input: IntegrateCandidateInput,
  existing: string,
): Promise<boolean> {
  const parent = await git(input.projectPath, ['show', '-s', '--format=%P', existing])
  const diff = await git(input.projectPath, ['diff', input.candidateBaseline, existing, '--binary'])
  return (
    parent.code === 0 &&
    parent.stdout.trim() === input.candidateBaseline &&
    diff.code === 0 &&
    sha256OfText(diff.stdout) === input.expectedDiffSha256
  )
}

async function recoverExistingCommit(
  input: IntegrateCandidateInput,
  existing: string,
  checkPath: string,
  checkSha256: string,
): Promise<IntegrationResult> {
  if (!(await matchesCandidate(input, existing))) {
    return failure('已有提交的基线或候选差异与当前获准材料不符，保留现场，不自动归并', {
      commitSha: existing,
      checkPassed: true,
      checkLogPath: checkPath,
      checkSha256,
    })
  }
  const files = await commitFiles(input.projectPath, existing)
  const dropRef = async (): Promise<void> => {
    await runCommand(
      'git',
      ['update-ref', '-d', `refs/forgeloop/candidates/${existing}`],
      input.projectPath,
      30_000,
    )
  }
  if (await commitMerged(input.projectPath, existing)) {
    await dropRef()
    return {
      ok: true,
      checkPassed: true,
      commitSha: existing,
      files,
      checkLogPath: checkPath,
      checkSha256,
      detail: `候选已提交并已归并 ${existing.slice(0, 12)}（${files.length} 个文件）`,
    }
  }
  const blocked = await fastForwardTarget(input, {
    ok: true,
    checkPassed: true,
    commitSha: existing,
    files,
    checkLogPath: checkPath,
    checkSha256,
    detail: '',
  })
  if (blocked) return blocked
  await dropRef()
  return {
    ok: true,
    checkPassed: true,
    commitSha: existing,
    files,
    checkLogPath: checkPath,
    checkSha256,
    detail: `候选提交已存在，已快进 ${existing.slice(0, 12)}（${files.length} 个文件）`,
  }
}

export async function integrateCandidate(
  input: IntegrateCandidateInput,
): Promise<IntegrationResult> {
  const diff = await readCandidateDiff(input)
  if (typeof diff !== 'string') return diff
  const common = await gitCommonDir(input.projectPath)
  if (!('dir' in common)) return common
  const lockPath = join(common.dir, 'forgeloop-commit.lock')
  const held = acquireCommitLock(lockPath)
  if (held) return held
  try {
    const recoverable = await findCandidateCommit(input.projectPath, input.commitMessage)
    if (recoverable === null) {
      const preflight = await preflightProject(input)
      if (preflight) return preflight
    }
    mkdirSync(input.evidenceDir, { recursive: true })
    const checkPath = join(input.evidenceDir, 'commit-check.log')
    const worktree = join(input.evidenceDir, 'check-worktree')
    try {
      const checked = await applyAndCheck(input, worktree, checkPath)
      if (!('checkOutput' in checked)) {
        await saveCommitCheck(
          input.evidenceDir,
          await readFile(checkPath, 'utf8'),
          checked.checkSha256,
        )
        return checked
      }
      const { checkOutput, checkSha256 } = checked
      const existing = await findCandidateCommit(input.projectPath, input.commitMessage)
      if (existing !== null) {
        const receipt = await saveCommitCheck(input.evidenceDir, checkOutput, checkSha256)
        return await recoverExistingCommit(input, existing, receipt, checkSha256)
      }
      const recheck = await recheckBeforeCommit(input, checkPath, checkOutput)
      if (recheck) return recheck
      const applies = await runCommand(
        'git',
        ['apply', '--check', '--binary', input.candidateDiffPath],
        input.projectPath,
        30_000,
      )
      if (applies.code !== 0) {
        return failure(
          `提交前候选无法干净应用：${applies.stderr.trim() || applies.stdout.trim()}`,
          { checkPassed: true, checkLogPath: checkPath, checkSha256 },
        )
      }
      const files = changedPathsFromDiff(await readFile(input.candidateDiffPath, 'utf8'))
      const committed = await commitInWorktree({ input, worktree, files, checkPath, checkSha256 })
      if (!committed.ok) return committed
      const blocked = await fastForwardTarget(input, committed)
      if (blocked) return blocked
      await runCommand(
        'git',
        ['update-ref', '-d', `refs/forgeloop/candidates/${committed.commitSha}`],
        input.projectPath,
        30_000,
      )
      return {
        ...committed,
        detail: `已提交并快进 ${committed.commitSha.slice(0, 12)}（${files.length} 个文件）`,
      }
    } finally {
      await worktreeRemove(input.projectPath, worktree)
    }
  } finally {
    rmSync(lockPath, { recursive: true, force: true })
  }
}
