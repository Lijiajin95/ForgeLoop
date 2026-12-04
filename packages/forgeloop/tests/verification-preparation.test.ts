import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'

const NOW = '2026-11-27T05:00:00.000Z'
let dir = ''
let repository: Repository

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-verification-preparation-'))
  repository = new Repository(Database.open(join(dir, 'records.sqlite')))
})

afterEach(() => {
  repository.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('verification attempt preparation', () => {
  it('persists the attempt before workspace preparation and records the failure location', () => {
    const attemptId = `verification-v1-${'c'.repeat(12)}-a1`
    repository.verifications.beginPreparation({
      attemptId,
      reqId: 'req-1',
      planVersion: 1,
      candidateSha256: 'c'.repeat(64),
      attemptNumber: 1,
      requirementVersion: 2,
      requestId: 'req-advance-1',
      sessionId: 'session-verify',
      evidenceDir: '/tmp/evidence',
      startedAt: NOW,
    })
    expect(repository.verifications.preparation(attemptId)).toMatchObject({
      attemptId,
      state: 'preparing',
      requestId: 'req-advance-1',
      candidateSha256: 'c'.repeat(64),
      sessionId: 'session-verify',
      firstFailurePath: '',
    })

    repository.verifications.updatePreparation(attemptId, {
      state: 'failed',
      detail: '测试工作区准备命令失败（退出码 3）',
      firstFailurePath: '/tmp/evidence/workspace-prepare.log',
      firstFailureLabel: '测试工作区准备命令失败',
      updatedAt: NOW,
    })
    expect(repository.verifications.preparation(attemptId)).toMatchObject({
      state: 'failed',
      firstFailurePath: '/tmp/evidence/workspace-prepare.log',
    })
    expect(repository.verifications.preparation('missing-attempt')).toBeNull()
  })
})
