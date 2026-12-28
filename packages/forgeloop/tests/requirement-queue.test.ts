import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MemoryRequirementQueueStore, RequirementQueue } from '../src/domain/requirement-queue.js'
import { NotFoundError, RuleViolationError } from '../src/domain/errors.js'
import { Database } from '../src/records/db.js'
import { SqliteRequirementQueueStore } from '../src/records/requirement-queue.js'
import { requireValue } from './support/runtime.js'

const FIXED_NOW = () => new Date('2026-10-31T12:00:00.000Z')

function enqueue(
  queue: RequirementQueue,
  requirementId: string,
  enqueuedAt: string,
  project = 'forgeloop',
) {
  return queue.enqueue({ requirementId, project, enqueuedAt })
}

/** 依次领取并完成，返回实际领取顺序；队列忙或为空时立即停止。 */
function drain(queue: RequirementQueue): string[] {
  const claimed: string[] = []
  for (let entry = queue.claimNext(); entry; entry = queue.claimNext()) {
    claimed.push(entry.requirementId)
    queue.complete(entry.requirementId)
  }
  return claimed
}

describe('requirement queue (memory)', () => {
  it('accepts an enqueue immediately while another requirement is still in development', () => {
    const queue = new RequirementQueue(new MemoryRequirementQueueStore(), FIXED_NOW)
    enqueue(queue, 'req-a', '2026-10-31T08:00:00.000Z')
    expect(queue.claimNext()?.requirementId).toBe('req-a')

    const accepted = enqueue(queue, 'req-b', '2026-10-31T08:30:00.000Z')

    expect(accepted.state).toBe('queued')
    expect(queue.inFlight()?.requirementId).toBe('req-a')
    expect(queue.pending().map((entry) => entry.requirementId)).toEqual(['req-b'])
    // 研发仍忙：新需求已入队，但不会被同时领取。
    expect(queue.claimNext()).toBeNull()
  })

  it('claims requirements by proposed time ascending regardless of enqueue order', () => {
    const queue = new RequirementQueue(new MemoryRequirementQueueStore(), FIXED_NOW)
    enqueue(queue, 'req-late', '2026-10-31T10:00:00.000Z')
    enqueue(queue, 'req-early', '2026-10-31T08:00:00.000Z')
    enqueue(queue, 'req-middle', '2026-10-31T09:00:00.000Z')

    expect(drain(queue)).toEqual(['req-early', 'req-middle', 'req-late'])
  })

  it('keeps insertion order stable when proposed times are identical', () => {
    const queue = new RequirementQueue(new MemoryRequirementQueueStore(), FIXED_NOW)
    const sameTime = '2026-10-31T08:00:00.000Z'
    enqueue(queue, 'req-b', sameTime)
    enqueue(queue, 'req-a', sameTime)
    enqueue(queue, 'req-c', sameTime)

    expect(drain(queue)).toEqual(['req-b', 'req-a', 'req-c'])
  })

  it('claims at most one requirement at a time and returns null for an empty queue', () => {
    const queue = new RequirementQueue(new MemoryRequirementQueueStore(), FIXED_NOW)
    expect(queue.claimNext()).toBeNull()

    enqueue(queue, 'req-a', '2026-10-31T08:00:00.000Z')
    enqueue(queue, 'req-b', '2026-10-31T09:00:00.000Z')
    expect(queue.claimNext()?.requirementId).toBe('req-a')
    expect(queue.claimNext()).toBeNull()

    expect(queue.complete('req-a').requirementId).toBe('req-a')
    expect(queue.claimNext()?.requirementId).toBe('req-b')
    expect(queue.complete('req-b').requirementId).toBe('req-b')
    expect(queue.claimNext()).toBeNull()
  })

  it('excludes the claimed requirement from pending and reports the single in-flight entry', () => {
    const queue = new RequirementQueue(new MemoryRequirementQueueStore(), FIXED_NOW)
    enqueue(queue, 'req-a', '2026-10-31T08:00:00.000Z')
    enqueue(queue, 'req-b', '2026-10-31T09:00:00.000Z')
    expect(queue.inFlight()).toBeNull()

    const claimed = queue.claimNext()
    expect(claimed).toMatchObject({
      requirementId: 'req-a',
      state: 'claimed',
      claimedAt: '2026-10-31T12:00:00.000Z',
    })
    expect(queue.inFlight()?.requirementId).toBe('req-a')
    expect(queue.pending().map((entry) => entry.requirementId)).toEqual(['req-b'])
  })

  it('rejects a duplicate requirement id until that requirement completes', () => {
    const queue = new RequirementQueue(new MemoryRequirementQueueStore(), FIXED_NOW)
    enqueue(queue, 'req-a', '2026-10-31T08:00:00.000Z')
    expect(() => enqueue(queue, 'req-a', '2026-10-31T09:00:00.000Z')).toThrow(RuleViolationError)

    queue.claimNext()
    expect(() => enqueue(queue, 'req-a', '2026-10-31T09:00:00.000Z')).toThrow(RuleViolationError)

    queue.complete('req-a')
    expect(enqueue(queue, 'req-a', '2026-10-31T09:00:00.000Z').state).toBe('queued')
  })

  it('rejects empty identities and unparseable proposed times', () => {
    const queue = new RequirementQueue(new MemoryRequirementQueueStore(), FIXED_NOW)
    expect(() => enqueue(queue, '  ', '2026-10-31T08:00:00.000Z')).toThrow(RuleViolationError)
    expect(() => queue.enqueue({ requirementId: 'req-a', project: ' ' })).toThrow(
      RuleViolationError,
    )
    expect(() => enqueue(queue, 'req-a', 'not-a-time')).toThrow(RuleViolationError)
    expect(queue.pending()).toEqual([])
  })

  it('uses the current clock and accepts Date instances when no explicit time is supplied', () => {
    const live = new RequirementQueue(new MemoryRequirementQueueStore())
    const before = Date.now()
    const entry = live.enqueue({ requirementId: 'req-now', project: 'forgeloop' })
    const after = Date.now()
    const enqueued = Date.parse(entry.enqueuedAt)
    expect(enqueued).toBeGreaterThanOrEqual(before)
    expect(enqueued).toBeLessThanOrEqual(after)
    const claimed = live.claimNext()
    expect(claimed?.requirementId).toBe('req-now')
    expect(Date.parse(requireValue(claimed).claimedAt)).toBeGreaterThanOrEqual(enqueued)

    const datedQueue = new RequirementQueue(new MemoryRequirementQueueStore())
    const explicit = new Date('2026-10-31T08:00:00.000Z')
    const dated = datedQueue.enqueue({
      requirementId: 'req-date',
      project: 'forgeloop',
      enqueuedAt: explicit,
    })
    expect(dated.enqueuedAt).toBe(explicit.toISOString())
  })

  it('refuses to complete an unknown or still-queued requirement', () => {
    const queue = new RequirementQueue(new MemoryRequirementQueueStore(), FIXED_NOW)
    enqueue(queue, 'req-a', '2026-10-31T08:00:00.000Z')
    expect(() => queue.complete('req-missing')).toThrow(NotFoundError)
    expect(() => queue.complete('req-a')).toThrow(RuleViolationError)
    expect(queue.pending().map((entry) => entry.requirementId)).toEqual(['req-a'])
  })

  it('normalizes proposed times to UTC so text order equals chronological order', () => {
    const queue = new RequirementQueue(new MemoryRequirementQueueStore(), FIXED_NOW)
    enqueue(queue, 'req-beijing', '2026-10-31T17:00:00+08:00')
    enqueue(queue, 'req-utc', '2026-10-31T08:30:00.000Z')

    expect(queue.pending().map((entry) => entry.enqueuedAt)).toEqual([
      '2026-10-31T08:30:00.000Z',
      '2026-10-31T09:00:00.000Z',
    ])
    expect(drain(queue)).toEqual(['req-utc', 'req-beijing'])
  })

  it('keeps claim order stable when enqueues run concurrently with the same proposed time', async () => {
    const queue = new RequirementQueue(new MemoryRequirementQueueStore(), FIXED_NOW)
    const sameTime = '2026-10-31T08:00:00.000Z'
    const submitted = Array.from(
      { length: 20 },
      (_, index) => `req-${String(index).padStart(2, '0')}`,
    )

    await Promise.all(
      submitted.map((requirementId) =>
        Promise.resolve().then(() => enqueue(queue, requirementId, sameTime)),
      ),
    )

    expect(drain(queue)).toEqual(submitted)
  })
})

describe('requirement queue (sqlite records)', () => {
  let dir = ''
  let path = ''
  let db: Database | null = null

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'forgeloop-requirement-queue-'))
    path = join(dir, 'records.sqlite')
    db = Database.open(path)
  })

  afterEach(() => {
    db?.close()
    db = null
    rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
  })

  function sqliteQueue(database: Database): RequirementQueue {
    return new RequirementQueue(new SqliteRequirementQueueStore(database), FIXED_NOW)
  }

  it('persists proposed order and claim state across a reopen', () => {
    const queue = sqliteQueue(requireValue(db))
    enqueue(queue, 'req-late', '2026-10-31T10:00:00.000Z')
    enqueue(queue, 'req-early', '2026-10-31T08:00:00.000Z')
    expect(queue.claimNext()?.requirementId).toBe('req-early')

    requireValue(db).close()
    db = Database.open(path)
    const reopened = sqliteQueue(db)

    // 已领取的需求在重启后仍占用研发位，不会被第二个需求同时领取。
    expect(reopened.claimNext()).toBeNull()
    expect(reopened.inFlight()).toMatchObject({ requirementId: 'req-early', state: 'claimed' })
    reopened.complete('req-early')
    expect(drain(reopened)).toEqual(['req-late'])
  })

  it('claims by proposed time ascending with a stable tie-break', () => {
    const queue = sqliteQueue(requireValue(db))
    const sameTime = '2026-10-31T08:00:00.000Z'
    enqueue(queue, 'req-3', '2026-10-31T09:00:00.000Z')
    enqueue(queue, 'req-2', sameTime)
    enqueue(queue, 'req-1', sameTime)

    expect(drain(queue)).toEqual(['req-2', 'req-1', 'req-3'])
  })

  it('returns null for an empty queue and refuses duplicate ids', () => {
    const queue = sqliteQueue(requireValue(db))
    expect(queue.claimNext()).toBeNull()

    enqueue(queue, 'req-a', '2026-10-31T08:00:00.000Z')
    expect(() => enqueue(queue, 'req-a', '2026-10-31T09:00:00.000Z')).toThrow(RuleViolationError)
    expect(drain(queue)).toEqual(['req-a'])
  })

  it('records claimedAt and refuses to complete a still-queued requirement', () => {
    const queue = sqliteQueue(requireValue(db))
    enqueue(queue, 'req-a', '2026-10-31T08:00:00.000Z')
    expect(() => queue.complete('req-a')).toThrow(RuleViolationError)
    expect(() => queue.complete('req-missing')).toThrow(NotFoundError)

    expect(queue.claimNext()).toMatchObject({
      requirementId: 'req-a',
      state: 'claimed',
      claimedAt: '2026-10-31T12:00:00.000Z',
    })
  })

  it('keeps claim order stable when enqueues run concurrently with the same proposed time', async () => {
    const queue = sqliteQueue(requireValue(db))
    const sameTime = '2026-10-31T08:00:00.000Z'
    const submitted = Array.from(
      { length: 20 },
      (_, index) => `req-${String(index).padStart(2, '0')}`,
    )

    await Promise.all(
      submitted.map((requirementId) =>
        Promise.resolve().then(() => enqueue(queue, requirementId, sameTime)),
      ),
    )

    expect(drain(queue)).toEqual(submitted)
  })
})

it.each(['memory', 'sqlite'])(
  'reuses the queue position only for the same project on revision with %s',
  (kind) => {
    const db = Database.open(':memory:')
    try {
      const store =
        kind === 'memory' ? new MemoryRequirementQueueStore() : new SqliteRequirementQueueStore(db)
      const queue = new RequirementQueue(store, FIXED_NOW)
      const older = {
        requirementId: 'earlier',
        project: 'p',
        enqueuedAt: '2026-10-31T10:00:00.000Z',
      }
      queue.enqueueRevision(older)
      queue.enqueue({ ...older, requirementId: 'next' })
      const first = queue.claimNext()
      expect(first).toMatchObject({ requirementId: 'earlier', state: 'claimed' })
      expect(() => queue.enqueueRevision({ ...older, project: 'other' })).toThrow('不能重复入队')
      expect(queue.inFlight()).toEqual(first)
      queue.enqueueRevision({ ...older, enqueuedAt: '2026-11-01T10:00:00.000Z' })
      expect(queue.pending()[0]).toEqual({ ...first, state: 'queued', claimedAt: '' })
      expect(() => queue.enqueue(older)).toThrow('不能重复入队')
      expect(drain(queue)).toEqual(['earlier', 'next'])
    } finally {
      db.close()
    }
  },
)

it.each(['memory', 'sqlite'])(
  'retains the original queue position and project on %s revisions',
  (kind) => {
    const db = kind === 'sqlite' ? Database.open(':memory:') : undefined
    try {
      const queue = new RequirementQueue(
        db ? new SqliteRequirementQueueStore(db) : new MemoryRequirementQueueStore(),
        FIXED_NOW,
      )
      const entry = { requirementId: 'earlier', project: 'alpha' }
      queue.rescheduleRevision(entry, true)
      const follower = enqueue(queue, 'later', FIXED_NOW().toISOString(), 'beta')
      const before = queue.pending()
      expect(before).toMatchObject([{ ...entry, state: 'queued', claimedAt: '' }, follower])
      expect(queue.claimNext()).toMatchObject({ ...entry, state: 'claimed' })
      const wrong = { ...entry, project: 'beta' }
      expect(() => queue.rescheduleRevision(wrong, true)).toThrow(/属于项目 alpha/)
      queue.rescheduleRevision(wrong, false)
      expect(queue.inFlight()).toMatchObject({ ...entry, state: 'claimed' })
      queue.rescheduleRevision({ ...entry, enqueuedAt: '2026-11-28T00:00:00Z' }, true)
      expect(queue.inFlight()).toBeNull()
      expect(queue.pending()).toEqual(before)
      expect(() => queue.complete('earlier')).toThrow(/尚未领取/)
      expect(() => queue.enqueue(entry)).toThrow(/重复入队/)
      queue.rescheduleRevision(entry, false)
      expect(drain(queue)).toEqual(['later'])
    } finally {
      db?.close()
    }
  },
)

it.each(['memory', 'sqlite'])(
  'keeps one queue position and one claim through repeated revisions on %s',
  (kind) => {
    const db = kind === 'sqlite' ? Database.open(':memory:') : undefined
    try {
      const queue = new RequirementQueue(
        db ? new SqliteRequirementQueueStore(db) : new MemoryRequirementQueueStore(),
        FIXED_NOW,
      )
      const original = {
        requirementId: 'earlier',
        project: 'alpha',
        enqueuedAt: '2026-10-31T08:00:00.000Z',
      }
      queue.rescheduleRevision(original, true)
      const follower = enqueue(queue, 'later', '2026-10-31T09:00:00.000Z', 'beta')
      for (const enqueuedAt of [
        '2026-11-01T00:00:00.000Z',
        '2026-11-02T00:00:00.000Z',
        '2026-11-03T00:00:00.000Z',
      ]) {
        queue.rescheduleRevision({ ...original, enqueuedAt }, true)
      }
      const before = queue.pending()
      expect(before).toEqual([
        { ...original, sequence: 1, state: 'queued', claimedAt: '' },
        follower,
      ])
      const first = queue.claimNext()
      expect(first?.requirementId).toBe('earlier')
      expect(queue.claimNext()).toBeNull()

      queue.rescheduleRevision(original, true)
      expect(queue.inFlight()).toBeNull()
      expect(queue.pending()).toEqual(before)
      expect(queue.claimNext()).toEqual(first)
      expect(queue.claimNext()).toBeNull()

      queue.rescheduleRevision(original, false)
      expect(queue.inFlight()).toBeNull()
      expect(drain(queue)).toEqual(['later'])
    } finally {
      db?.close()
    }
  },
)

it('keeps a revised queue entry at its original position across a sqlite reopen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-queue-revision-'))
  const path = join(dir, 'records.sqlite')
  let db: Database | null = null
  try {
    db = Database.open(path)
    const queue = new RequirementQueue(new SqliteRequirementQueueStore(db), FIXED_NOW)
    const original = {
      requirementId: 'earlier',
      project: 'alpha',
      enqueuedAt: '2026-10-31T08:00:00.000Z',
    }
    queue.rescheduleRevision(original, true)
    const follower = enqueue(queue, 'later', '2026-10-31T09:00:00.000Z', 'beta')
    expect(queue.claimNext()?.requirementId).toBe('earlier')
    queue.rescheduleRevision({ ...original, enqueuedAt: '2026-11-28T00:00:00.000Z' }, true)

    db.close()
    db = Database.open(path)
    const reopened = new RequirementQueue(new SqliteRequirementQueueStore(db), FIXED_NOW)
    expect(reopened.inFlight()).toBeNull()
    expect(reopened.pending()).toEqual([
      { ...original, sequence: 1, state: 'queued', claimedAt: '' },
      follower,
    ])
    expect(reopened.claimNext()).toMatchObject({ requirementId: 'earlier', sequence: 1 })
    expect(reopened.claimNext()).toBeNull()
    reopened.complete('earlier')
    expect(drain(reopened)).toEqual(['later'])
  } finally {
    db?.close()
    rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
  }
})
