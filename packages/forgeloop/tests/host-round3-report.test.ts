import { expect, it, vi } from 'vitest'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { ReliabilityDashboard } from '../src/runtime/reliability.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

it('orders open operations by timestamp, rejects invalid and future dates, and handles legacy rows without closedAt', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fl-ops-history-'))
  const repo = new Repository(Database.open(':memory:'))
  const now = new Date('2026-11-03T12:00:00Z')
  try {
    const common = { state: 'open', recoveredAt: '' }
    vi.spyOn(repo, 'reliabilityOpsEvents').mockReturnValue([
      { ...common, eventId: 'invalid', title: 'Invalid', openedAt: 'malformed' },
      { ...common, eventId: 'first', title: 'First', openedAt: '2026-11-03T16:00:00+08:00' },
      {
        ...common,
        eventId: 'closed',
        title: 'Closed',
        openedAt: '2026-11-03T08:00:00Z',
        closedAt: '2026-11-03T10:00:00Z',
      },
      { ...common, eventId: 'latest', title: 'Latest', openedAt: '2026-11-03T09:00:00Z' },
      { ...common, eventId: 'future', title: 'Future', openedAt: '2026-11-04T00:00:00Z' },
    ])
    const dashboard = new ReliabilityDashboard({
      repository: repo,
      project: 'test',
      projectPath: dir,
      currentHead: () => Promise.resolve(null),
      now: () => now,
    })
    const result = await dashboard.report('all')
    expect(result.runtime.recentEvents.map((event) => event.title)).toEqual(['Latest', 'First'])
    expect(result.runtime.recentEvents.map((event) => event.kind)).toEqual(['ops', 'ops'])
  } finally {
    vi.restoreAllMocks()
    repo.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})
