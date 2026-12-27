import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { linkDependencyLayout } from '../src/runtime/workspace-modules.js'
import { prepareSnapshotWorkspace } from '../src/runtime/workspace.js'

const dirs: string[] = []

function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function project(): string {
  const dir = temp('forgeloop-modules-')
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir })
  const store = temp('forgeloop-modules-store-')
  mkdirSync(join(store, 'node_modules/root-dep'), { recursive: true })
  mkdirSync(join(store, 'packages/app/node_modules/app-dep'), { recursive: true })
  mkdirSync(join(dir, 'packages/app/src'), { recursive: true })
  symlinkSync(join(store, 'node_modules'), join(dir, 'node_modules'), 'dir')
  writeFileSync(join(dir, 'packages/app/src/index.ts'), 'export const value = 1\n')
  writeFileSync(join(dir, '.gitignore'), 'node_modules\n')
  execFileSync('git', ['add', '-A'], { cwd: dir })
  execFileSync('git', ['commit', '-qm', 'base'], { cwd: dir })
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('dependency layout mirroring', () => {
  it('keeps the host package out of a dependency-free snapshot while retaining local dependencies', () => {
    const host = temp('forgeloop-host-')
    const source = temp('forgeloop-source-')
    const target = temp('forgeloop-target-')
    const packagePath = 'packages/forgeloop'
    const localPath = 'packages/other/node_modules/local-dep'
    mkdirSync(join(host, packagePath, 'node_modules/host-only'), { recursive: true })
    mkdirSync(join(source, packagePath), { recursive: true })
    mkdirSync(join(source, localPath), { recursive: true })
    const helper = new URL('../src/runtime/workspace-modules.ts', import.meta.url)
    const result = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        'const {linkDependencyLayout}=await import(process.argv[1]);process.stdout.write(linkDependencyLayout(process.argv[2],process.argv[3]))',
        helper.href,
        source,
        target,
      ],
      { cwd: host, encoding: 'utf8' },
    )
    expect(result).toBe('')
    expect(existsSync(join(target, packagePath, 'node_modules'))).toBe(false)
    expect(existsSync(join(target, localPath))).toBe(true)
  })

  it('links the root and every package-level node_modules', () => {
    const source = project()
    const target = temp('forgeloop-modules-target-')
    expect(linkDependencyLayout(source, target)).toBe('')
    expect(lstatSync(join(target, 'node_modules')).isDirectory()).toBe(true)
    expect(lstatSync(join(target, 'node_modules')).isSymbolicLink()).toBe(false)
    expect(existsSync(join(target, 'packages/app/node_modules/app-dep'))).toBe(true)
    expect(linkDependencyLayout(source, target)).toBe('')
  })

  it('leaves pnpm internal entries for pnpm itself to recreate', () => {
    const source = project()
    mkdirSync(join(source, 'node_modules/.pnpm'), { recursive: true })
    writeFileSync(join(source, 'node_modules/.modules.yaml'), 'layoutVersion: 5\n')
    mkdirSync(join(source, 'node_modules/.bin'), { recursive: true })
    const target = temp('forgeloop-modules-internal-')
    expect(linkDependencyLayout(source, target)).toBe('')
    expect(existsSync(join(target, 'node_modules/root-dep'))).toBe(true)
    expect(existsSync(join(target, 'node_modules/.pnpm'))).toBe(false)
    expect(existsSync(join(target, 'node_modules/.modules.yaml'))).toBe(false)
    expect(existsSync(join(target, 'node_modules/.bin'))).toBe(false)
  })

  it('replaces a symlinked node_modules with a real directory', () => {
    const source = project()
    const target = temp('forgeloop-modules-linked-')
    symlinkSync(join(source, 'node_modules'), join(target, 'node_modules'), 'dir')
    expect(lstatSync(join(target, 'node_modules')).isSymbolicLink()).toBe(true)
    expect(linkDependencyLayout(source, target)).toBe('')
    expect(lstatSync(join(target, 'node_modules')).isSymbolicLink()).toBe(false)
    expect(existsSync(join(target, 'node_modules/root-dep'))).toBe(true)
  })

  it('prepares the verification snapshot with package-level dependencies', async () => {
    const source = project()
    const baseline = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: source, encoding: 'utf8' })
    const workspace = temp('forgeloop-modules-snapshot-')
    const result = await prepareSnapshotWorkspace({
      projectPath: source,
      workspacePath: workspace,
      baselineCommit: baseline.trim(),
    })
    expect(result.fileCount).toBeGreaterThan(0)
    expect(existsSync(join(workspace, 'packages/app/node_modules/app-dep'))).toBe(true)
    expect(existsSync(join(workspace, 'node_modules/root-dep'))).toBe(true)
  })
})

it('mirrors package dependencies into a fresh verification worktree', () => {
  const source = project()
  const worktree = temp('forgeloop-modules-worktree-')
  execFileSync('git', ['worktree', 'add', '--detach', worktree, 'HEAD'], { cwd: source })
  const error = linkDependencyLayout(source, worktree)
  expect(error).toBe('')
  expect(existsSync(join(worktree, 'node_modules/root-dep'))).toBe(true)
  expect(existsSync(join(worktree, 'packages/app/node_modules/app-dep'))).toBe(true)
})
