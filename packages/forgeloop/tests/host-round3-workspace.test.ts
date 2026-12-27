import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveConfig } from '../src/config.js'
import { prepareCommand } from '../src/runtime/command-launch.js'
import { applyDiffFile } from '../src/runtime/diff-apply.js'
import { runFormalTest } from '../src/runtime/formal-test.js'
import { resolveProjectDoc } from '../src/runtime/project-docs.js'
import { captureCandidate, runCommand } from '../src/runtime/workspace.js'
import { linkDependencyLayout } from '../src/runtime/workspace-modules.js'
import { WorkspaceTenants } from '../src/runtime/workspace-tenants.js'

const race = vi.hoisted(() => ({ link: '', target: '', offline: false, dependency: '' }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    existsSync(path: import('node:fs').PathLike) {
      if (race.offline) return false
      if (race.link !== '' && path === race.link) {
        race.link = ''
        actual.symlinkSync(race.target, path, 'junction')
        return false
      }
      return actual.existsSync(path)
    },
    symlinkSync(...args: Parameters<typeof actual.symlinkSync>) {
      if (args[1] === race.dependency) {
        actual.symlinkSync(args[0], args[1], 'junction')
      }
      return actual.symlinkSync(...args)
    },
  }
})

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fl-round3-ws-'))
})
afterEach(() => {
  race.link = ''
  race.target = ''
  race.dependency = ''
  race.offline = false
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

describe('workspace command boundaries', () => {
  it('leaves a missing Windows search path unresolved and never launches an empty command', () => {
    const exists = vi.fn(() => true)
    const options = { platform: 'win32' as const, env: {}, exists }
    expect(prepareCommand(['check', '--status'], options)).toEqual({
      argv: ['check', '--status'],
      windowsVerbatimArguments: false,
    })
    expect(prepareCommand([], options).argv).toEqual([])
    expect(prepareCommand(['', '--flag'], options).argv).toEqual(['', '--flag'])
    expect(exists).not.toHaveBeenCalled()
  })

  it('terminates a command submitted with an already aborted signal', async () => {
    const controller = new AbortController()
    controller.abort()
    const result = await runCommand(
      process.execPath,
      ['-e', "setTimeout(()=>console.log('too late'),3000)"],
      dir,
      { signal: controller.signal, timeoutMs: 5000 },
    )
    expect(result.code).not.toBe(0)
    expect(result.stdout).not.toContain('too late')
  })

  it('rejects an unavailable executable without a configured timeout', async () => {
    const result = await runCommand(join(dir, 'missing-executable'), [], dir, 0)
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('ENOENT')
  })

  it('rejects an empty formal command before writing a success log', async () => {
    const logPath = join(dir, 'formal.log')
    await expect(
      runFormalTest({ argv: [], cwd: dir, timeoutMs: 1000, logPath }),
    ).rejects.toMatchObject({ code: 'ERR_INVALID_ARG_VALUE' })
    expect(existsSync(logPath)).toBe(false)
  })

  it('does not publish a candidate when the configured Git diff converter is unavailable', async () => {
    execFileSync('git', ['init', '-q', '-b', 'work'], { cwd: dir })
    const path = join(dir, 'candidate.diff')
    writeFileSync(join(dir, 'change.txt'), 'local')
    writeFileSync(join(dir, '.gitattributes'), '*.txt diff=unavailable\n')
    execFileSync(
      'git',
      ['config', 'diff.unavailable.textconv', 'forgeloop-nonexistent-converter'],
      { cwd: dir },
    )
    await expect(captureCandidate({ worktreePath: dir, diffPath: path })).rejects.toThrow(
      '生成候选 diff 失败',
    )
    expect(existsSync(path)).toBe(false)
  })

  it('applies a patch without a trailing newline once and removes temporary patches after each call', async () => {
    const diffPath = join(dir, 'original.diff')
    const patch = [
      'diff --git a/a.txt b/a.txt',
      '--- a/a.txt',
      '+++ b/a.txt',
      '@@ -1 +1 @@',
      '-before',
      '+after',
    ].join('\n')
    writeFileSync(join(dir, 'a.txt'), 'before\n')
    writeFileSync(diffPath, patch)
    await expect(applyDiffFile(dir, diffPath, 'edit', 'test')).resolves.toMatchObject({ ok: true })
    await expect(applyDiffFile(dir, diffPath, 'edit', 'test')).resolves.toEqual({
      ok: true,
      detail: '变更已存在，跳过重复应用',
    })
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('after\n')
    expect(readFileSync(diffPath, 'utf8')).toBe(patch)
    expect(existsSync(join(dir, '.apply-test-edit.diff'))).toBe(false)
  })
})

describe('host filesystem changes during resolution', () => {
  it('does not claim the root or a non-Markdown directory that appears between path checks', () => {
    const project = join(dir, 'project.md')
    const nested = join(project, 'nested')
    mkdirSync(nested, { recursive: true })
    race.link = join(project, 'root.md')
    race.target = project
    expect(resolveProjectDoc(project, 'root.md')).toEqual({
      ok: false,
      reason: '文档路径超出项目目录',
    })
    race.link = join(project, 'folder.md')
    race.target = nested
    expect(resolveProjectDoc(project, 'folder.md')).toEqual({
      ok: false,
      reason: '只允许读写 Markdown 文档（.md）',
    })
  })
  it('rejects a new file if no existing ancestor is visible after a volume goes offline', () => {
    race.offline = true
    const result = resolveProjectDoc(dir, 'docs/new.md')
    race.offline = false
    expect(result).toEqual({ ok: false, reason: '文档路径无法解析' })
  })

  it('keeps a link installed by a concurrent dependency setup', () => {
    const target = join(dir, 'target')
    const dep = join(dir, 'node_modules', 'local')
    mkdirSync(dep, { recursive: true })
    race.dependency = join(target, 'node_modules', 'local')
    expect(linkDependencyLayout(dir, target)).toBe('')
    expect(realpathSync(race.dependency)).toBe(realpathSync(dep))
  })

  it('does not mirror a non-directory dependency path as a package', () => {
    writeFileSync(join(dir, 'node_modules'), 'stale')
    const target = join(dir, 'target')
    expect(linkDependencyLayout(dir, target)).toBe('')
    expect(existsSync(join(target, 'node_modules', 'stale'))).toBe(false)
  })
})

describe('workspace registry host boundaries', () => {
  function tenantRegistry() {
    const raw = {
      project: 'legacy',
      projectPath: join(dir, 'Project'),
      recordsRoot: join(dir, '.records'),
    }
    const messages: string[] = []
    const tenants = new WorkspaceTenants({
      raw,
      cwd: dir,
      base: resolveConfig(raw, dir),
      legacy: { project: 'legacy', projectPath: raw.projectPath },
      workspaces: {
        list: vi.fn().mockRejectedValue('host disconnected'),
        byPath: () => Promise.resolve(undefined),
      },
      sessionCwd: () => Promise.resolve(undefined),
      create: () => {
        throw new Error('registry unavailable')
      },
      log: (line) => messages.push(line),
    })
    return { tenants, messages }
  }

  it('keeps diagnostics from a registry rejection without an Error object', async () => {
    const { tenants, messages } = tenantRegistry()
    await tenants.reconcile()
    expect(messages).toEqual(['[forgeloop] 工作区列表读取失败：host disconnected'])
    expect(tenants.list()).toEqual([])
  })

  it('matches legacy Windows paths ignoring case and keeps another project separate', () => {
    const { tenants } = tenantRegistry()
    const host = new Proxy(process, {
      get(target, key): unknown {
        return key === 'platform' ? 'win32' : Reflect.get(target, key)
      },
    })
    vi.stubGlobal('process', host)
    const legacy = tenants.configFor({ id: 'old', title: 'Legacy', path: join(dir, 'PROJECT') })
    const other = tenants.configFor({ id: 'other', title: 'Other', path: join(dir, 'different') })
    expect(legacy.project).toBe('legacy')
    expect(other.project).toBe('ws-other')
  })

  it('treats a null project ops section as no project override when host monitoring is disabled', () => {
    const { tenants } = tenantRegistry()
    const path = join(dir, 'other')
    mkdirSync(path)
    writeFileSync(join(path, '.forgeloop.json'), '{"ops":null}')
    const config = tenants.configFor({ id: 'other', title: 'Other', path })
    expect(config.ops.enabled).toBe(false)
    expect(config.project).toBe('ws-other')
  })
})
