import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { mainCommitDecision, type MainCommitInput } from '../../../scripts/ts/main-branch-guard.js'
import { prepareSnapshotWorkspace } from '../src/runtime/workspace.js'
import { checkHookInstallation } from '../../../scripts/ts/hook-check.js'

const dirs: string[] = []
const guard = resolve(import.meta.dirname, '../../../scripts/ts/main-branch-guard.ts')
const hook = resolve(import.meta.dirname, '../../../.githooks/post-commit')

function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function repo(): string {
  const dir = temp('forgeloop-main-guard-')
  git(dir, ['init', '-q'])
  git(dir, ['config', 'user.email', 'test@example.com'])
  git(dir, ['config', 'user.name', 'Test'])
  writeFileSync(join(dir, 'README.md'), 'base\n')
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-qm', 'base'])
  return dir
}

function installHook(dir: string): void {
  const hooks = temp('forgeloop-main-guard-hooks-')
  copyFileSync(hook, join(hooks, 'post-commit'))
  git(dir, ['config', 'core.hooksPath', hooks])
}

function commit(dir: string, file: string, content: string, message: string) {
  mkdirSync(join(dir, file, '..'), { recursive: true })
  writeFileSync(join(dir, file), content)
  git(dir, ['add', file])
  return spawnSync('git', ['commit', '--no-verify', '-q', '-m', message], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, FORGELOOP_MAIN_GUARD: guard },
  })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
  }
})

describe('主工作树提交判定', () => {
  const base: MainCommitInput = {
    root: '/repo',
    mainRoot: '/repo',
    parents: 1,
    changed: [],
    previousHead: 'abc',
  }

  it('linked worktree 放行', () => {
    expect(
      mainCommitDecision({
        ...base,
        root: '/repo/.cache/worktrees/task',
        changed: ['packages/forgeloop/src/index.ts'],
      }).action,
    ).toBe('allow')
  })

  it('合并提交放行', () => {
    expect(
      mainCommitDecision({ ...base, parents: 2, changed: ['packages/forgeloop/src/index.ts'] })
        .action,
    ).toBe('allow')
  })

  it('纯文档提交放行', () => {
    expect(mainCommitDecision({ ...base, changed: ['README.md'] }).action).toBe('allow')
  })

  it('主工作树的代码提交要求撤销', () => {
    const result = mainCommitDecision({
      ...base,
      changed: ['README.md', 'scripts/ts/worktree-guard.ts'],
    })
    expect(result.action).toBe('revert')
    expect(result.reason).toContain('主工作树禁止直接提交代码')
  })

  it('Windows 路径分隔符视为同一工作树', () => {
    expect(
      mainCommitDecision({
        ...base,
        root: 'D:\\repo\\',
        mainRoot: 'D:/repo',
        changed: ['packages/x.ts'],
      }).action,
    ).toBe('revert')
  })
})

describe('Hook 安装检查', () => {
  it('指向 .githooks 且两个 Hook 都在时通过', () => {
    const result = checkHookInstallation({
      root: '/repo',
      hooksPath: '.githooks',
      present: ['pre-commit', 'post-commit'],
    })
    expect(result.ok).toBe(true)
  })

  it('未配置 core.hooksPath 时拒绝', () => {
    const result = checkHookInstallation({
      root: '/repo',
      hooksPath: '',
      present: ['pre-commit', 'post-commit'],
    })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('just hooks')
  })

  it('缺少 post-commit 时拒绝', () => {
    expect(
      checkHookInstallation({ root: '/repo', hooksPath: '.githooks', present: ['pre-commit'] }).ok,
    ).toBe(false)
  })
})

describe('post-commit 撤销代码提交', () => {
  it('git commit --no-verify 也会被撤销，改动留在暂存区', () => {
    const dir = repo()
    installHook(dir)
    const base = git(dir, ['rev-parse', 'HEAD'])
    const result = commit(dir, 'packages/a.ts', 'export const a = 1\n', 'code')
    expect(git(dir, ['rev-parse', 'HEAD'])).toBe(base)
    expect(git(dir, ['status', '--porcelain'])).toContain('packages/a.ts')
    expect(`${result.stdout}${result.stderr}`).toContain('主工作树禁止直接提交代码')
  })

  it('纯文档提交在同样的 Hook 下可以落定', () => {
    const dir = repo()
    installHook(dir)
    const result = commit(dir, 'docs/note.md', '# note\n', 'docs')
    expect(result.status).toBe(0)
    expect(git(dir, ['log', '-1', '--format=%s'])).toBe('docs')
  })
})

function checkHooks(cwd: string, ci = '0') {
  return spawnSync(
    process.execPath,
    [resolve(import.meta.dirname, '../../../scripts/ts/hook-check.ts')],
    {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        CI: ci,
        FORGELOOP_VERIFICATION_CONTAINER: '0',
        GIT_CONFIG_GLOBAL: join(cwd, 'empty-config'),
      },
    },
  )
}

function createHookFiles(dir: string): void {
  mkdirSync(join(dir, '.githooks'))
  for (const name of ['pre-commit', 'post-commit']) {
    writeFileSync(join(dir, '.githooks', name), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  }
}

describe('Hook CLI', () => {
  it('requires a real local installation without changing Git configuration', () => {
    const dir = repo()
    createHookFiles(dir)
    const unconfigured = checkHooks(dir)
    expect(unconfigured.status).toBe(1)
    expect(unconfigured.stderr).toContain('just hooks')
    git(dir, ['config', 'user.email', 'forgeloop@localhost'])
    expect(checkHooks(dir).status).toBe(1)
    git(dir, ['config', 'core.hooksPath', '.githooks'])
    expect(checkHooks(dir).status).toBe(0)
    git(dir, ['config', 'core.hooksPath', 'elsewhere'])
    expect(checkHooks(dir).status).toBe(1)
    expect(git(dir, ['config', 'core.hooksPath'])).toBe('elsewhere')
  })

  it('requires both hook files in CI even without local hook installation', () => {
    const dir = repo()
    createHookFiles(dir)
    expect(checkHooks(dir, 'true').status).toBe(0)
    rmSync(join(dir, '.githooks', 'post-commit'))
    const result = checkHooks(dir, 'true')
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('post-commit')
  })

  it('checks a real isolated ForgeLoop snapshot without activating candidate hooks', async () => {
    const source = repo()
    createHookFiles(source)
    const dir = temp('forgeloop-hook-snapshot-')
    await prepareSnapshotWorkspace({
      projectPath: source,
      baselineCommit: git(source, ['rev-parse', 'HEAD']),
      workspacePath: dir,
    })
    const result = checkHooks(dir)
    expect(result.status, result.stderr).toBe(0)
    expect(
      spawnSync('git', ['config', '--local', '--get', 'core.hooksPath'], { cwd: dir }).status,
    ).toBe(1)
    git(dir, ['remote', 'add', 'origin', source])
    expect(checkHooks(dir).status).toBe(1)
    git(dir, ['remote', 'remove', 'origin'])
    rmSync(join(dir, '.githooks', 'pre-commit'))
    expect(checkHooks(dir).status).toBe(1)
  })

  it.runIf(process.platform !== 'win32')('rejects non-executable hook files', () => {
    const dir = repo()
    createHookFiles(dir)
    git(dir, ['config', 'core.hooksPath', '.githooks'])
    chmodSync(join(dir, '.githooks/post-commit'), 0o644)
    const result = checkHooks(dir)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('post-commit')
  })
})
