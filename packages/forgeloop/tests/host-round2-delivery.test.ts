import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { sha256OfText } from '../src/domain/delivery.js'
import {
  acquireCommitLock,
  integrateCandidate,
  exportCandidate,
} from '../src/runtime/integration.js'
import * as commands from '../src/runtime/workspace.js'

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    mkdirSync: (path: string, options?: { recursive?: boolean }) => {
      if (path.endsWith('denied.lock'))
        throw Object.assign(new Error('permission denied'), { code: 'EACCES' })
      return actual.mkdirSync(path, options)
    },
  }
})

const sha = 'a'.repeat(40)
const existing = 'b'.repeat(40)
const patch = [
  'diff --git a/a.ts b/a.ts',
  '--- a/a.ts',
  '+++ b/a.ts',
  '@@ -1 +1 @@',
  '-before',
  '+after',
  '',
].join('\n')
let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fl-integration-'))
  writeFileSync(join(root, 'candidate.diff'), patch)
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

function input() {
  return {
    projectPath: root,
    candidateDiffPath: join(root, 'candidate.diff'),
    candidateBaseline: sha,
    expectedDiffSha256: sha256OfText(patch),
    checkCommand: ['check'],
    commitMessage: 'test: candidate\n\nCandidate: change',
    evidenceDir: join(root, 'evidence'),
    timeoutMs: 5000,
  }
}

function output(stdout = '', code = 0) {
  return Promise.resolve({ code, stdout, stderr: '' })
}

function failingGit(fault: string) {
  vi.spyOn(commands, 'requireGit').mockResolvedValue(sha)
  vi.spyOn(commands, 'git').mockImplementation((_dir, args) => {
    if (args[0] === 'log')
      return fault === 'lookup'
        ? output('missing ref', 1)
        : output(fault.startsWith('recover') ? existing : '')
    if (args[0] === 'show' && args.includes('--format=%P')) return output(sha)
    if (args[0] === 'diff' && args[1] === sha && args[2] === existing) return output(patch)
    if (args[0] === 'show') return output('unavailable', 1)
    if (args[0] === 'merge-base') return output('', 1)
    if (args[0] === 'status' && (fault === 'recover dirty' || fault === 'lookup'))
      return output('R  work.md -> new-name.md\n')
    return output()
  })
  vi.spyOn(commands, 'runCommand').mockImplementation((_cmd, args) => {
    if (args[0] === 'rev-parse') return output(root)
    if (args[0] === 'worktree' && args[1] === 'add' && fault === 'worktree')
      return output('unable to create', 1)
    if (args[0] === 'apply' && args[1] === '--binary' && fault === 'apply')
      return output('bad patch', 1)
    if (args[0] === 'apply' && args[1] === '--check' && fault === 'precommit')
      return output('outdated patch', 1)
    if (args[0] === 'add' && fault === 'stage') return output('broken index', 1)
    if (args[0] === 'merge' && fault === 'recover merge') return output('cannot fast-forward', 1)
    return output()
  })
}

describe('candidate recovery and process failures', () => {
  it('distinguishes denied write access from an occupied lock', () => {
    expect(acquireCommitLock(join(root, 'denied.lock'))).toMatchObject({
      ok: false,
      detail: '提交锁目录不可写（权限错误）：permission denied',
    })
  })

  it('surfaces stdout when exporting a candidate fails with empty stderr', async () => {
    vi.spyOn(commands, 'requireGit').mockResolvedValue('')
    vi.spyOn(commands, 'git').mockResolvedValue({ code: 1, stdout: 'invalid snapshot', stderr: '' })
    const outputPath = join(root, 'export.patch')
    await expect(
      exportCandidate({
        workspace: root,
        snapshotCommit: sha,
        baselineCommit: sha,
        reqId: 'req-1',
        planVersion: 1,
        requirementVersion: 1,
        candidateVersion: 1,
        outputPath,
        now: '2026-01-01T00:00:00Z',
      }),
    ).rejects.toThrow('读取候选 diff 失败：invalid snapshot')
    expect(existsSync(outputPath)).toBe(false)
  })

  it.each(['', 'missing repository'])(
    'reports an unavailable common directory without locking anything (%#)',
    async (diagnostic) => {
      vi.spyOn(commands, 'runCommand').mockResolvedValue({
        code: 1,
        stdout: diagnostic,
        stderr: '',
      })
      const result = await integrateCandidate(input())
      expect(result.detail).toBe('无法定位 Git 公共目录：' + (diagnostic || 'git rev-parse 失败'))
      expect(result.ok).toBe(false)
      expect(existsSync(input().evidenceDir)).toBe(false)
    },
  )

  it('rejects a renamed project document after an unsuccessful history lookup', async () => {
    failingGit('lookup')
    const result = await integrateCandidate({ ...input(), projectDocPath: 'work.md' })
    expect(result.ok).toBe(false)
    expect(result.detail).toContain('真实项目工作树有未提交改动')
    expect(existsSync(input().evidenceDir)).toBe(false)
  })

  it.each([
    ['recover dirty', '目标工作树或 HEAD 已变化'],
    ['recover merge', '目标分支快进失败：cannot fast-forward'],
  ])('retains the previously created commit when %s prevents merging', async (fault, message) => {
    failingGit(fault)
    const result = await integrateCandidate({ ...input(), projectDocPath: 'work.md' })
    expect(result).toMatchObject({ ok: false, commitSha: existing, checkPassed: true, files: [] })
    expect(result.detail).toContain(message)
    expect(existsSync(join(root, 'forgeloop-commit.lock'))).toBe(false)
  })

  it('releases the commit lock when a temporary worktree cannot be created', async () => {
    failingGit('worktree')
    await expect(integrateCandidate(input())).rejects.toThrow(
      '创建提交检查工作树失败：unable to create',
    )
    expect(existsSync(join(root, 'forgeloop-commit.lock'))).toBe(false)
  })

  it.each([
    ['apply', '候选 diff 无法应用到提交检查工作树：bad patch', false],
    ['precommit', '提交前候选无法干净应用：outdated patch', true],
    ['stage', '暂存候选失败：broken index', true],
  ] as const)(
    'preserves diagnostics and the real check state when %s fails',
    async (fault, detail, checkPassed) => {
      failingGit(fault)
      const result = await integrateCandidate(input())
      expect(result).toMatchObject({ ok: false, checkPassed, detail, commitSha: '' })
      expect(existsSync(result.checkLogPath)).toBe(true)
      expect(existsSync(join(root, 'forgeloop-commit.lock'))).toBe(false)
    },
  )
})
