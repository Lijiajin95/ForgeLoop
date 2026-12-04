import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import type { SessionLineageStore, SessionLinkInput } from '../src/records/session-lineage-store.js'

const T1 = '2026-11-01T00:00:00.000Z'
const T2 = '2026-11-01T00:01:00.000Z'
const T3 = '2026-11-01T00:02:00.000Z'

let dir = ''
let database: Database
let repository: Repository
let lineage: SessionLineageStore

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-lineage-store-'))
  database = Database.open(join(dir, 'records.sqlite'))
  repository = new Repository(database)
  lineage = repository.lineage
})

afterEach(() => {
  repository.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function baseLink(overrides: Partial<SessionLinkInput> = {}): SessionLinkInput {
  return {
    childSessionId: 'child-1',
    parentSessionId: 'parent-1',
    project: 'demo',
    role: 'dev',
    reqId: 'req-1',
    requirementVersion: 2,
    attempt: 1,
    phase: 'implement',
    workKey: 'work-1',
    candidateSha256: 'candidate-sha',
    provider: 'provider-a',
    model: 'model-a',
    transcriptPath: '/tmp/child-1.log',
    state: 'running',
    detail: 'working',
    now: T1,
    ...overrides,
  }
}

describe('work parent records', () => {
  it('returns null before any parent is recorded for the work', () => {
    expect(lineage.workParent('work-1')).toBeNull()
  })

  it('records the first parent and only refreshes updated_at when recorded again', () => {
    const first = lineage.recordWorkParent({
      workKey: 'work-1',
      project: 'demo',
      parentSessionId: 'parent-1',
      now: T1,
    })
    expect(first).toEqual({
      workKey: 'work-1',
      project: 'demo',
      parentSessionId: 'parent-1',
      createdAt: T1,
      updatedAt: T1,
    })

    const again = lineage.recordWorkParent({
      workKey: 'work-1',
      project: 'other',
      parentSessionId: 'parent-2',
      now: T2,
    })
    expect(again).toEqual({
      workKey: 'work-1',
      project: 'demo',
      parentSessionId: 'parent-1',
      createdAt: T1,
      updatedAt: T2,
    })
    expect(lineage.workParent('work-1')).toEqual(again)
  })
})

describe('session link records', () => {
  it('returns null for an unknown child session', () => {
    expect(lineage.sessionLink('child-missing')).toBeNull()
  })

  it('records every field and reads the link back', () => {
    const record = lineage.recordSessionLink(baseLink())
    expect(record).toEqual({
      childSessionId: 'child-1',
      parentSessionId: 'parent-1',
      project: 'demo',
      role: 'dev',
      reqId: 'req-1',
      requirementVersion: 2,
      attempt: 1,
      phase: 'implement',
      workKey: 'work-1',
      candidateSha256: 'candidate-sha',
      provider: 'provider-a',
      model: 'model-a',
      transcriptPath: '/tmp/child-1.log',
      state: 'running',
      detail: 'working',
      createdAt: T1,
      settledAt: '',
    })
    expect(lineage.sessionLink('child-1')).toEqual(record)
  })

  it('defaults optional fields when only identity and state are supplied', () => {
    const record = lineage.recordSessionLink({
      childSessionId: 'child-2',
      parentSessionId: 'parent-1',
      project: 'demo',
      role: 'verify',
      state: 'dispatching',
      now: T1,
    })
    expect(record).toEqual({
      childSessionId: 'child-2',
      parentSessionId: 'parent-1',
      project: 'demo',
      role: 'verify',
      reqId: '',
      requirementVersion: 0,
      attempt: 0,
      phase: '',
      workKey: '',
      candidateSha256: '',
      provider: '',
      model: '',
      transcriptPath: '',
      state: 'dispatching',
      detail: '',
      createdAt: T1,
      settledAt: '',
    })
  })

  it('upserts the mutable fields without changing creation identity', () => {
    lineage.recordSessionLink(baseLink({ state: 'dispatching', detail: 'start' }))
    lineage.settleSessionLink({
      childSessionId: 'child-1',
      state: 'completed',
      detail: 'done',
      transcriptPath: '/tmp/settled.log',
      now: T2,
    })

    const updated = lineage.recordSessionLink(
      baseLink({
        parentSessionId: 'parent-2',
        role: 'verify',
        reqId: 'req-2',
        requirementVersion: 3,
        attempt: 9,
        phase: 'verify',
        workKey: 'work-2',
        candidateSha256: 'candidate-2',
        provider: 'provider-b',
        model: 'model-b',
        transcriptPath: '/tmp/retry.log',
        state: 'running',
        detail: 'retry',
        now: T3,
      }),
    )

    expect(updated).toEqual({
      childSessionId: 'child-1',
      parentSessionId: 'parent-2',
      project: 'demo',
      role: 'dev',
      reqId: 'req-1',
      requirementVersion: 2,
      attempt: 1,
      phase: 'implement',
      workKey: 'work-1',
      candidateSha256: 'candidate-sha',
      provider: 'provider-a',
      model: 'model-a',
      transcriptPath: '/tmp/retry.log',
      state: 'running',
      detail: 'retry',
      createdAt: T1,
      settledAt: '',
    })
  })

  it('settles a link, keeping the stored transcript until a non-empty one is given', () => {
    lineage.recordSessionLink(baseLink())

    lineage.settleSessionLink({
      childSessionId: 'child-1',
      state: 'failed',
      detail: 'boom',
      now: T2,
    })
    expect(lineage.sessionLink('child-1')).toMatchObject({
      state: 'failed',
      detail: 'boom',
      transcriptPath: '/tmp/child-1.log',
      settledAt: T2,
    })

    lineage.settleSessionLink({
      childSessionId: 'child-1',
      state: 'timeout',
      transcriptPath: '/tmp/late.log',
      now: T3,
    })
    expect(lineage.sessionLink('child-1')).toMatchObject({
      state: 'timeout',
      detail: '',
      transcriptPath: '/tmp/late.log',
      settledAt: T3,
    })
  })

  it('finds the newest link for a work attempt', () => {
    lineage.recordSessionLink(baseLink({ childSessionId: 'child-1', now: T1 }))
    lineage.recordSessionLink(baseLink({ childSessionId: 'child-2', now: T3 }))
    lineage.recordSessionLink(baseLink({ childSessionId: 'child-3', attempt: 2, now: T2 }))

    expect(lineage.sessionLinkForWork('work-1', 1)?.childSessionId).toBe('child-2')
    expect(lineage.sessionLinkForWork('work-1', 2)?.childSessionId).toBe('child-3')
    expect(lineage.sessionLinkForWork('work-1', 3)).toBeNull()
    expect(lineage.sessionLinkForWork('work-missing', 1)).toBeNull()
  })

  it('lists requirement links in creation order and skips other requirements', () => {
    lineage.recordSessionLink(baseLink({ childSessionId: 'child-b', now: T2 }))
    lineage.recordSessionLink(baseLink({ childSessionId: 'child-a', now: T1 }))
    lineage.recordSessionLink(baseLink({ childSessionId: 'child-c', reqId: 'req-2', now: T3 }))
    lineage.recordSessionLink(baseLink({ childSessionId: 'child-d', reqId: '', now: T3 }))

    expect(lineage.sessionLinksForRequirement('req-1').map((link) => link.childSessionId)).toEqual([
      'child-a',
      'child-b',
    ])
    expect(lineage.sessionLinksForRequirement('req-2').map((link) => link.childSessionId)).toEqual([
      'child-c',
    ])
    expect(lineage.sessionLinksForRequirement('req-missing')).toEqual([])
  })

  it('maps an unrecognised stored state to failed', () => {
    database
      .prepare(
        `INSERT INTO session_links
           (child_session_id, parent_session_id, project, role, state, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run('child-raw', 'parent-1', 'demo', 'dev', 'not-a-state', T1)

    expect(lineage.sessionLink('child-raw')).toMatchObject({
      childSessionId: 'child-raw',
      state: 'failed',
    })
  })
})

describe('recovery claims', () => {
  it('lets one owner claim once and allows a new host to take over', () => {
    expect(lineage.claimRecovery('req-1', 'analysis', 'owner-a', T1)).toBe(true)
    expect(lineage.claimRecovery('req-1', 'analysis', 'owner-a', T1)).toBe(false)
    expect(lineage.claimRecovery('req-1', 'review', 'owner-a', T1)).toBe(true)
    expect(lineage.claimRecovery('req-1', 'analysis', 'owner-b', T1)).toBe(true)
    expect(lineage.claimRecovery('req-1', 'analysis', 'owner-b', T1)).toBe(false)
  })
})
