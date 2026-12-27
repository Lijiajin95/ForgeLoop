import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { applyDiffFile } from '../src/runtime/diff-apply.js'
import { asyncResult } from './support/runtime.js'

let dir = ''

function git(args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
}

function commit(message: string): Promise<void> {
  return asyncResult(() => {
    git(['add', '-A'])
    git(['commit', '-qm', message])
  })
}

beforeEach(() =>
  asyncResult(() => {
    dir = mkdtempSync(join(tmpdir(), 'forgeloop-diff-apply-'))
    git(['init', '-q'])
    git(['config', 'user.email', 'test@example.com'])
    git(['config', 'user.name', 'Test'])
  }),
)

afterEach(() => {
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('idempotent upstream diff application', () => {
  it('treats an already-applied diff as success', async () => {
    writeFileSync(join(dir, 'a.txt'), 'one\n')
    await commit('base')
    writeFileSync(join(dir, 'a.txt'), 'two\n')
    const patchPath = join(dir, 'change.patch')
    writeFileSync(patchPath, `${git(['diff'])}\n`)
    git(['checkout', '--', 'a.txt'])

    expect(await applyDiffFile(dir, patchPath, 'a', '1')).toMatchObject({ ok: true })
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('two\n')

    const second = await applyDiffFile(dir, patchPath, 'a', '2')
    expect(second).toMatchObject({ ok: true })
    expect(second.detail).toContain('已存在')
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('two\n')
  })

  it('is idempotent for a newly added file', async () => {
    writeFileSync(join(dir, 'base.txt'), 'base\n')
    await commit('base')
    writeFileSync(join(dir, 'new.txt'), 'new\n')
    git(['add', '-N', 'new.txt'])
    const patchPath = join(dir, 'new.patch')
    writeFileSync(patchPath, `${git(['diff'])}\n`)
    rmSync(join(dir, 'new.txt'))

    expect(await applyDiffFile(dir, patchPath, 'n', '1')).toMatchObject({ ok: true })
    expect(readFileSync(join(dir, 'new.txt'), 'utf8')).toBe('new\n')
    expect(await applyDiffFile(dir, patchPath, 'n', '2')).toMatchObject({ ok: true })
    expect(readFileSync(join(dir, 'new.txt'), 'utf8')).toBe('new\n')
  })

  it('still rejects a genuinely conflicting change', async () => {
    writeFileSync(join(dir, 'a.txt'), 'one\n')
    await commit('base')
    writeFileSync(join(dir, 'a.txt'), 'two\n')
    const patchPath = join(dir, 'conflict.patch')
    writeFileSync(patchPath, `${git(['diff'])}\n`)
    writeFileSync(join(dir, 'a.txt'), 'conflict\n')

    const result = await applyDiffFile(dir, patchPath, 'c', '1')
    expect(result.ok).toBe(false)
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('conflict\n')
  })
})

it('keeps the normalized input on conflict, then removes it only after the same patch applies', async () => {
  const path = join(dir, 'file.txt')
  writeFileSync(path, 'old\n')
  await commit('base')
  writeFileSync(path, 'new\n')
  const change = git(['diff'])
  const input = join(dir, 'retry.patch')
  const retained = join(dir, '.apply-trial-update.diff')
  writeFileSync(input, change)
  writeFileSync(path, 'intervening change\n')
  expect((await applyDiffFile(dir, input, 'update', 'trial')).ok).toBe(false)
  expect(readFileSync(retained, 'utf8')).toBe(change + '\n')
  expect(readFileSync(path, 'utf8')).toBe('intervening change\n')
  writeFileSync(path, 'old\n')
  expect((await applyDiffFile(dir, input, 'update', 'trial')).ok).toBe(true)
  expect(readFileSync(path, 'utf8')).toBe('new\n')
  expect(existsSync(retained)).toBe(false)
  expect((await applyDiffFile(dir, input, 'update', 'trial')).detail).toContain('跳过重复应用')
  expect(existsSync(retained)).toBe(false)
})
