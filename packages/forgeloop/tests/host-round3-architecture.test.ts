import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import * as workspace from '../src/runtime/workspace.js'
import { assessCandidateArchitecture } from '../src/runtime/architecture-governance.js'
import {
  architectureProgress,
  cancelArchitectureEvaluation,
  evaluateArchitecture,
} from '../src/runtime/architecture-evaluation.js'

const commit = 'a'.repeat(40)
let dir: string
let repo: Repository

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fl-architecture-cancel-'))
  repo = new Repository(Database.open(join(dir, 'records.sqlite')))
})

afterEach(() => {
  vi.restoreAllMocks()
  repo.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

describe('architecture assessment eligibility and late cancellations', () => {
  it('returns unavailable without attempting to read candidate material when governance is absent', async () => {
    const config = resolveConfig(
      { project: 'test', projectPath: dir, recordsRoot: join(dir, 'records') },
      dir,
    )
    const candidate = {
      reqId: 'req-1',
      planVersion: 1,
      candidateVersion: 1,
      candidateSha256: 'b'.repeat(64),
      requirementVersion: 1,
      baselineCommit: commit,
      snapshotCommit: commit,
      diffPath: join(dir, 'not-present.diff'),
      diffSha256: 'c'.repeat(64),
      createdAt: '2026-12-01T00:00:00Z',
    }
    await expect(
      assessCandidateArchitecture({ config, candidate, phase: 'integration', workspace: dir }),
    ).resolves.toEqual({ status: 'unavailable', details: ['架构治理未配置'] })
  })

  it('does not start history collection when cancelled while HEAD is being rechecked', async () => {
    const config = { project: 'test', projectPath: dir, recordsRoot: dir }
    const ticket = 'work-1'
    const result = {
      commit,
      committedAt: '2026-12-01T00:00:00Z',
      measurementSha256: 'd'.repeat(64),
      observations: { propagationCost: 0.5 },
      fitnessFunctions: [{ id: 'layers', status: 'passed', observed: 0, threshold: 0 }],
    }
    const runner = vi
      .spyOn(workspace, 'runCommand')
      .mockResolvedValue({ code: 0, stdout: JSON.stringify(result), stderr: '' })
    const reading = Promise.withResolvers<void>()
    const head = Promise.withResolvers<string>()
    vi.spyOn(workspace, 'headCommit')
      .mockResolvedValueOnce(commit)
      .mockImplementationOnce(() => {
        reading.resolve()
        return head.promise
      })
    const evaluation = evaluateArchitecture(repo, config, commit, ticket)
    await reading.promise
    expect(architectureProgress(repo, commit, ticket)).toEqual({ phase: 'scan' })
    expect(cancelArchitectureEvaluation(repo, commit, ticket)).toBe(true)
    head.resolve(commit)
    await expect(evaluation).resolves.toMatchObject({ ok: false, code: 'cancelled' })
    expect(runner).toHaveBeenCalledOnce()
    expect(repo.architectureMetrics.history('test')).toEqual([])
    expect(repo.architectureP1.snapshots('test')).toEqual([])
    expect(architectureProgress(repo, commit, ticket)).toBeNull()
  })
})
