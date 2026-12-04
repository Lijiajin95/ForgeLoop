import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'

const roots: string[] = []
const repositories: Repository[] = []
afterEach(() => {
  for (const repository of repositories.splice(0)) repository.close()
  for (const root of roots.splice(0))
    rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function repo(): Repository {
  const root = mkdtempSync(join(tmpdir(), 'forgeloop-subagent-runs-'))
  roots.push(root)
  const repository = new Repository(Database.open(join(root, 'records.sqlite')))
  repositories.push(repository)
  return repository
}

describe('subagent run ledger', () => {
  it('records start, lists running runs and finishes with a status', () => {
    const repository = repo()
    repository.subagentRuns.start({
      runId: 'session-fl-product-1',
      reqId: 'req-1',
      requirementVersion: 2,
      phase: 'analysis',
      attempt: 1,
      parentSessionId: 'session-biz',
      provider: 'p',
      model: 'm',
      startedAt: '2026-12-01T00:00:00.000Z',
    })
    expect(repository.subagentRuns.running('req-1', 2, 'analysis')).toMatchObject([
      { runId: 'session-fl-product-1', status: 'running', parentSessionId: 'session-biz' },
    ])
    expect(repository.subagentRuns.running('req-1', 1, 'analysis')).toEqual([])
    expect(repository.subagentRuns.running('req-1', 2, 'review')).toEqual([])
    repository.subagentRuns.finish(
      'session-fl-product-1',
      'completed',
      '',
      '2026-12-01T00:01:00.000Z',
    )
    expect(repository.subagentRuns.list('req-1')[0]).toMatchObject({
      status: 'completed',
      endedAt: '2026-12-01T00:01:00.000Z',
    })
  })

  it('falls back to running and analysis for unknown persisted values', () => {
    const repository = repo()
    repository.subagentRuns.start({
      runId: 'session-fl-product-2',
      reqId: 'req-2',
      requirementVersion: 1,
      phase: 'analysis',
      attempt: 1,
      parentSessionId: 'session-biz',
      provider: '',
      model: '',
      startedAt: '2026-12-01T00:00:00.000Z',
    })
    repository.db
      .prepare("UPDATE requirement_subagent_runs SET status = 'weird', phase = 'x'")
      .run()
    expect(repository.subagentRuns.list('req-2')[0]).toMatchObject({
      status: 'running',
      phase: 'analysis',
    })
  })
})
