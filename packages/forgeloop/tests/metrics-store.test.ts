import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'

const PROJECT = 'metrics-store'
const NOW = '2026-11-26T00:00:00.000Z'

let dir = ''
let repository: Repository

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-metrics-store-'))
  repository = new Repository(Database.open(join(dir, 'records.sqlite')))
  repository.submit({
    reqId: 'req-a',
    project: PROJECT,
    text: '需求 A',
    submittedBy: 'owner',
    source: 'test',
    now: NOW,
  })
  repository.submit({
    reqId: 'req-b',
    project: 'other',
    text: '需求 B',
    submittedBy: 'owner',
    source: 'test',
    now: NOW,
  })
})

afterEach(() => {
  repository.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('dev metric fact queries', () => {
  it('reads admissions and requests only for the requested project', () => {
    repository.recordRequest({
      requestId: 'rq-a',
      reqId: 'req-a',
      project: PROJECT,
      planVersion: 1,
      action: 'advance',
      requestedBy: 'coordinator:auto-advance',
      source: 'auto-advance',
      now: NOW,
    })

    const facts = repository.devMetricFacts(PROJECT)
    expect(facts.admissions).toEqual([])
    expect(facts.bindings).toEqual([])
    expect(facts.candidates).toEqual([])
    expect(facts.commits).toEqual([])
    expect(facts.attempts).toEqual([])
    expect(facts.interventions).toEqual([])
    expect(facts.requirements).toEqual([
      expect.objectContaining({ reqId: 'req-a', status: 'analysis_pending', createdAt: NOW }),
    ])
    expect(repository.devMetricFacts('other').admissions).toHaveLength(0)

    expect(repository.dispatchFacts(PROJECT)).toEqual([
      { source: 'auto-advance', state: 'pending', at: NOW },
    ])
    expect(repository.dispatchFacts('other')).toHaveLength(0)
    expect(repository.stopResumes(PROJECT)).toEqual([])
  })
})
