import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { requirementDetailExtras } from '../src/runtime/requirement-detail.js'

const T1 = '2026-11-01T00:01:00.000Z'
const T2 = '2026-11-01T00:02:00.000Z'
const T3 = '2026-11-01T00:03:00.000Z'

let dir = ''
let repository: Repository

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-requirement-lineage-'))
  repository = new Repository(Database.open(join(dir, 'records.sqlite')))
})

afterEach(() => {
  repository.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function submit(reqId: string): void {
  repository.submit({
    reqId,
    project: 'testproj',
    text: '需求正文',
    submittedBy: 'owner',
    source: 'test',
    now: T1,
  })
}

function recordLink(input: {
  childSessionId: string
  reqId: string
  attempt: number
  state: 'running' | 'dispatching'
  detail: string
  now: string
}): void {
  repository.lineage.recordSessionLink({
    childSessionId: input.childSessionId,
    parentSessionId: 'parent-1',
    project: 'testproj',
    role: 'dev',
    reqId: input.reqId,
    requirementVersion: 1,
    attempt: input.attempt,
    phase: 'implement',
    workKey: 'work-1',
    candidateSha256: 'candidate-sha',
    provider: 'provider-a',
    model: 'model-a',
    transcriptPath: `/tmp/${input.childSessionId}.log`,
    state: input.state,
    detail: input.detail,
    now: input.now,
  })
}

describe('requirement detail session lineage', () => {
  it('maps the requirement session links in creation order', () => {
    submit('req-1')
    recordLink({
      childSessionId: 'child-2',
      reqId: 'req-1',
      attempt: 2,
      state: 'running',
      detail: '执行中',
      now: T2,
    })
    recordLink({
      childSessionId: 'child-1',
      reqId: 'req-1',
      attempt: 1,
      state: 'dispatching',
      detail: '已派发',
      now: T1,
    })
    repository.lineage.settleSessionLink({
      childSessionId: 'child-1',
      state: 'completed',
      detail: '完成',
      transcriptPath: '/tmp/child-1.settled.log',
      now: T3,
    })
    recordLink({
      childSessionId: 'child-other',
      reqId: 'req-2',
      attempt: 1,
      state: 'running',
      detail: '其他需求',
      now: T3,
    })

    const extras = requirementDetailExtras(repository, 'req-1')

    expect(extras.sessionLineage).toEqual([
      {
        childSessionId: 'child-1',
        parentSessionId: 'parent-1',
        role: 'dev',
        attempt: 1,
        phase: 'implement',
        workKey: 'work-1',
        state: 'completed',
        detail: '完成',
        createdAt: T1,
        settledAt: T3,
      },
      {
        childSessionId: 'child-2',
        parentSessionId: 'parent-1',
        role: 'dev',
        attempt: 2,
        phase: 'implement',
        workKey: 'work-1',
        state: 'running',
        detail: '执行中',
        createdAt: T2,
        settledAt: '',
      },
    ])
  })

  it('returns an empty lineage for a requirement without session links', () => {
    submit('req-empty')

    expect(requirementDetailExtras(repository, 'req-empty').sessionLineage).toEqual([])
  })
})
