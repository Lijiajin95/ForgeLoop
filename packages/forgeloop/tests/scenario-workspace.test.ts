import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { applyDiffFile } from '../src/runtime/diff-apply.js'
import {
  publishStateSnapshot,
  readStateSnapshot,
  stateBodyPath,
} from '../src/runtime/state-storage.js'

let dir = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fl-scenario-workspace-'))
})

afterEach(() => {
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('workspace runtime boundaries', () => {
  it.skipIf(process.platform === 'win32')(
    'applies a fuzzy patch through the fallback and removes the temporary patch',
    async () => {
      execFileSync('git', ['init', '-q'], { cwd: dir })
      writeFileSync(join(dir, 'a.txt'), 'alpha\nbeta\ngamma changed\n')
      const diffPath = join(dir, 'change.diff')
      writeFileSync(
        diffPath,
        [
          'diff --git a/a.txt b/a.txt',
          '--- a/a.txt',
          '+++ b/a.txt',
          '@@ -1,3 +1,3 @@',
          ' alpha',
          '-beta',
          '+BETA',
          ' gamma',
          '',
        ].join('\n'),
      )

      const result = await applyDiffFile(dir, diffPath, 'fuzzy', '42')

      expect(result.ok).toBe(true)
      expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('alpha\nBETA\ngamma changed\n')
      expect(existsSync(join(dir, '.apply-42-fuzzy.diff'))).toBe(false)
    },
  )

  it('rolls back and reports a non-Error state registration failure as retryable', () => {
    const records = join(dir, 'records')
    mkdirSync(records, { recursive: true })
    const repo = new Repository(Database.open(join(records, 'records.sqlite')))
    try {
      const original = repo.stateStore.append.bind(repo.stateStore)
      repo.stateStore.append = () => {
        throw '磁盘写入被拒绝'
      }
      const failed = publishStateSnapshot({
        recordsRoot: records,
        repo,
        snapshotId: 'retryable-snapshot',
        at: '2026-12-08T00:00:00.000Z',
        kind: 'status',
        summary: '当前状态',
        body: '正文内容',
      })

      expect(failed).toEqual({
        ok: false,
        reason: '登记状态快照失败：磁盘写入被拒绝',
      })
      expect(existsSync(stateBodyPath(records, 'retryable-snapshot'))).toBe(false)
      expect(() => readStateSnapshot(records, repo, 'retryable-snapshot')).toThrow('没有状态快照')

      repo.stateStore.append = original
      const retried = publishStateSnapshot({
        recordsRoot: records,
        repo,
        snapshotId: 'retryable-snapshot',
        at: '2026-12-08T00:00:00.000Z',
        kind: 'status',
        summary: '当前状态',
        body: '正文内容',
      })

      expect(retried.ok).toBe(true)
      expect(readStateSnapshot(records, repo, 'retryable-snapshot')).toBe('正文内容')
    } finally {
      repo.close()
    }
  })
})
