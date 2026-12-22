import { describe, expect, it } from 'vitest'
import {
  compareTaskRetention,
  parseUnifiedDiff,
  RETENTION_ALGORITHM_VERSION,
} from '../src/domain/architecture-retention.js'

function diff(files: readonly { path: string; added?: string[]; removed?: string[] }[]): string {
  return files
    .map((file) =>
      [
        `diff --git a/${file.path} b/${file.path}`,
        'index 1111111..2222222 100644',
        `--- a/${file.path}`,
        `+++ b/${file.path}`,
        '@@ -1,2 +1,3 @@',
        ' context',
        ...(file.removed ?? []).map((line) => '-' + line),
        ...(file.added ?? []).map((line) => '+' + line),
      ].join('\n'),
    )
    .join('\n')
}

describe('architecture task retention evidence', () => {
  it('parses modified, added, deleted, renamed and binary diffs without counting headers', () => {
    const text = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,1 +1,2 @@',
      ' export const a = 1',
      '+export const b = 2',
      'diff --git a/src/new.ts b/src/new.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/src/new.ts',
      '@@ -0,0 +1,1 @@',
      '+export const n = 1',
      'diff --git a/src/old.ts b/src/old.ts',
      'deleted file mode 100644',
      '--- a/src/old.ts',
      '+++ /dev/null',
      '@@ -1,1 +0,0 @@',
      '-export const old = 1',
      'diff --git a/src/x.ts b/src/y.ts',
      'similarity index 100%',
      'rename from src/x.ts',
      'rename to src/y.ts',
      'diff --git a/src/blob.bin b/src/blob.bin',
      'Binary files a/src/blob.bin and b/src/blob.bin differ',
    ].join('\n')
    const files = parseUnifiedDiff(text)
    expect(files.map((file) => [file.path, file.kind, file.added.length])).toEqual([
      ['src/a.ts', 'modified', 1],
      ['src/new.ts', 'added', 1],
      ['src/old.ts', 'deleted', 0],
      ['src/y.ts', 'renamed', 0],
      ['src/blob.bin', 'binary', 0],
    ])
    expect(files[0]?.added).toEqual(['export const b = 2'])
    expect(files[2]?.removed).toEqual(['export const old = 1'])
    expect(files[3]?.oldPath).toBe('src/x.ts')
    expect(RETENTION_ALGORITHM_VERSION).toBe('retention-diff-v1')
  })

  it('treats a later hunk line that begins with ++ or -- as content, not a header', () => {
    const text = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,1 +1,1 @@',
      '--- old comment',
      '+++ new comment',
    ].join('\n')
    const files = parseUnifiedDiff(text)
    expect(files).toHaveLength(1)
    expect(files[0]?.added).toEqual(['++ new comment'])
    expect(files[0]?.removed).toEqual(['-- old comment'])
  })

  it('classifies full, partial, overwritten and removed task changes independently', () => {
    const task = diff([{ path: 'src/a.ts', added: ['line-one', 'line-two'] }])
    expect(compareTaskRetention(task, task)).toMatchObject({
      level: 'diff',
      state: 'full',
      filesTotal: 1,
      filesRetained: 1,
      addedTotal: 2,
      addedRetained: 2,
    })
    const partial = compareTaskRetention(
      task,
      diff([{ path: 'src/a.ts', added: ['line-one', 'other'] }]),
    )
    expect(partial).toMatchObject({ state: 'partial', addedRetained: 1, addedTotal: 2 })
    const overwritten = compareTaskRetention(
      task,
      diff([{ path: 'src/a.ts', added: ['replacement'] }]),
    )
    expect(overwritten).toMatchObject({
      state: 'overwritten',
      filesRetained: 1,
      addedRetained: 0,
      files: [{ state: 'overwritten' }],
    })
    const removed = compareTaskRetention(task, diff([{ path: 'src/b.ts', added: ['other'] }]))
    expect(removed).toMatchObject({ state: 'removed', filesRetained: 0, addedRetained: 0 })
    expect(compareTaskRetention(task, '')).toMatchObject({ state: 'removed' })
  })

  it('keeps two tasks that edit the same file separate and detects when a later task overwrites one', () => {
    const first = diff([{ path: 'src/shared.ts', added: ['first-change'] }])
    const second = diff([{ path: 'src/shared.ts', added: ['second-change'] }])
    const candidate = diff([{ path: 'src/shared.ts', added: ['first-change', 'second-change'] }])
    expect(compareTaskRetention(first, candidate)).toMatchObject({ state: 'full' })
    expect(compareTaskRetention(second, candidate)).toMatchObject({ state: 'full' })
    const overwritten = diff([{ path: 'src/shared.ts', added: ['second-change'] }])
    expect(compareTaskRetention(first, overwritten)).toMatchObject({ state: 'overwritten' })
    expect(compareTaskRetention(second, overwritten)).toMatchObject({ state: 'full' })
  })

  it('follows a confirmed rename in the candidate diff and does not guess unconfirmed identities', () => {
    const task = diff([{ path: 'src/old.ts', added: ['kept-line'] }])
    const renamed = [
      'diff --git a/src/old.ts b/src/new.ts',
      'similarity index 90%',
      'rename from src/old.ts',
      'rename to src/new.ts',
      '--- a/src/old.ts',
      '+++ b/src/new.ts',
      '@@ -1,1 +1,1 @@',
      '-old',
      '+kept-line',
    ].join('\n')
    expect(compareTaskRetention(task, renamed)).toMatchObject({
      state: 'full',
      addedRetained: 1,
    })
    expect(
      compareTaskRetention(task, diff([{ path: 'src/new.ts', added: ['kept-line'] }])),
    ).toMatchObject({ state: 'removed' })
  })

  it('reports unknown instead of zero when the task diff has no parseable change', () => {
    expect(compareTaskRetention('', diff([{ path: 'src/a.ts', added: ['x'] }]))).toMatchObject({
      level: 'unknown',
      state: 'unknown',
    })
    expect(compareTaskRetention('not a diff', '')).toMatchObject({
      level: 'unknown',
      state: 'unknown',
    })
  })

  it('treats deletion-only and binary task changes at file level', () => {
    const deletion = [
      'diff --git a/src/gone.ts b/src/gone.ts',
      'deleted file mode 100644',
      '--- a/src/gone.ts',
      '+++ /dev/null',
      '@@ -1,1 +0,0 @@',
      '-export const gone = 1',
    ].join('\n')
    const candidate = diff([{ path: 'src/other.ts', added: ['x'] }])
    const result = compareTaskRetention(deletion, candidate)
    expect(result).toMatchObject({ level: 'file', state: 'removed', addedTotal: 0 })
    expect(compareTaskRetention(deletion, deletion)).toMatchObject({ state: 'full' })
  })
})
