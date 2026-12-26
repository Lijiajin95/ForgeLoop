import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from '../src/config.js'
import type { Requirement } from '../src/domain/requirement.js'
import type { StageTransition } from '../src/domain/status.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { setStageTransitionHandler } from '../src/records/stage-transition.js'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { installStagePublisher, publishStageProgress } from '../src/session/stage-progress.js'
import { requireValue, stringFieldOf } from './support/runtime.js'

const AT = '2026-12-10T02:00:00.000Z'

function submitInput(reqId = 'req-1') {
  return {
    reqId,
    project: 'demo',
    text: '订单导出保留 30 天',
    submittedBy: 'owner',
    source: `dsh-session:session-biz:message-${reqId}`,
    now: AT,
  } as const
}

function requirementOf(source = 'dsh-session:session-biz:message-1'): Requirement {
  return {
    reqId: 'req-1',
    project: 'demo',
    status: 'approved',
    blockedReason: '',
    versions: [
      { version: 1, text: '订单导出保留 30 天', createdAt: AT, revisedBy: 'owner', source },
    ],
    submittedBy: 'owner',
    source,
  }
}

const approved = {
  reqId: 'req-1',
  from: 'plan_proposed',
  to: 'approved',
  at: AT,
} satisfies StageTransition

describe('requirement stage transitions', () => {
  it('reports a transition only when the stored stage actually changes', () => {
    const changes: StageTransition[] = []
    const repo = new Repository(Database.open(':memory:'))
    setStageTransitionHandler(repo, (change) => changes.push(change))
    try {
      repo.submit(submitInput())
      repo.setStatus('req-1', 'approved')
      repo.setStatus('req-1', 'approved')
      expect(changes).toHaveLength(1)
      expect(changes[0]).toMatchObject({
        reqId: 'req-1',
        from: 'analysis_pending',
        to: 'approved',
      })
      expect(changes[0]?.at).not.toBe('')
    } finally {
      repo.close()
    }
  })

  it('refuses an unknown requirement without reporting a fake transition', () => {
    const changes: StageTransition[] = []
    const repo = new Repository(Database.open(':memory:'))
    setStageTransitionHandler(repo, (change) => changes.push(change))
    try {
      expect(() => repo.setStatus('req-missing', 'approved')).toThrow('未找到需求')
      expect(changes).toHaveLength(0)
    } finally {
      repo.close()
    }
  })

  it('keeps the status write when the background event channel fails', () => {
    const repo = new Repository(Database.open(':memory:'))
    setStageTransitionHandler(repo, () => {
      throw new Error('event channel down')
    })
    try {
      repo.submit(submitInput())
      expect(() => repo.setStatus('req-1', 'approved')).not.toThrow()
      expect(repo.getRequirement('req-1')?.status).toBe('approved')
    } finally {
      repo.close()
    }
  })

  it('writes the stage without a registered background publisher', () => {
    const repo = new Repository(Database.open(':memory:'))
    try {
      repo.submit(submitInput())
      repo.setStatus('req-1', 'developing')
      expect(repo.getRequirement('req-1')?.status).toBe('developing')
    } finally {
      repo.close()
    }
  })
})

describe('background stage progress event', () => {
  const roots: string[] = []
  const runtimes: ForgeLoopRuntime[] = []

  afterEach(() => {
    for (const runtime of runtimes.splice(0)) runtime.close()
    for (const root of roots.splice(0)) {
      rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
    }
  })

  function runtimeWithSession(
    appended: Array<{ type: string; data: Record<string, unknown> }>,
    liveSessionId = 'session-biz',
  ) {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-stage-progress-'))
    roots.push(root)
    const session = {
      append: (type: string, data: Record<string, unknown>) => {
        appended.push({ type, data })
        return {}
      },
    }
    const ctx = {
      agents: {
        get: (sessionId: string) => (sessionId === liveSessionId ? { session } : undefined),
      },
    }
    const runtime = new ForgeLoopRuntime({
      ctx,
      config: resolveConfig(
        {
          project: 'demo',
          projectPath: root,
          recordsRoot: join(root, '.forgeloop'),
          owner: 'owner',
          agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
        },
        root,
      ),
    })
    runtimes.push(runtime)
    installStagePublisher(ctx, runtime)
    return runtime
  }

  it('does not publish progress for a requirement removed between transition and notification', () => {
    const events: Array<{ type: string; data: Record<string, unknown> }> = []
    const runtime = runtimeWithSession(events)
    const result = runtime.submit({
      text: '更新导出格式',
      by: 'owner',
      source: 'dsh-session:session-biz:message-1',
      analyze: false,
    })
    const reqId = stringFieldOf(result.data, 'reqId')
    const count = events.length
    runtime.repo.db.handle.exec(
      'CREATE TEMP TRIGGER remove_on_update AFTER UPDATE OF status ON requirements BEGIN DELETE FROM requirements WHERE req_id=NEW.req_id; END',
    )
    runtime.repo.setStatus(reqId, 'developing')
    expect(runtime.repo.getRequirement(reqId)).toBeNull()
    expect(events).toHaveLength(count)
  })

  it('appends the actual requirement and stage to the business session', () => {
    const appended: Array<{ type: string; data: Record<string, unknown> }> = []
    const runtime = runtimeWithSession(appended)
    const submitted = runtime.submit({
      text: '订单导出保留 30 天',
      by: 'owner',
      source: 'dsh-session:session-biz:message-1',
      analyze: false,
    })
    expect(submitted.ok).toBe(true)
    const reqId = stringFieldOf(submitted.data, 'reqId')

    runtime.repo.setStatus(reqId, 'developing')

    const event = requireValue(appended.at(-1), '后台阶段事件')
    expect(event.type).toBe('plugin:forgeloop/stage')
    expect(event.data).toMatchObject({
      reqId,
      stage: 'developing',
      previousStage: 'analysis_pending',
      title: '订单导出保留 30 天',
    })
    expect(stringFieldOf(event.data, 'eventId')).toContain(reqId)
    expect(stringFieldOf(event.data, 'at')).not.toBe('')
  })

  it('stays quiet when the stage did not change', () => {
    const appended: Array<{ type: string; data: Record<string, unknown> }> = []
    const runtime = runtimeWithSession(appended)
    const submitted = runtime.submit({
      text: '订单导出保留 30 天',
      by: 'owner',
      source: 'dsh-session:session-biz:message-1',
      analyze: false,
    })
    const reqId = stringFieldOf(submitted.data, 'reqId')

    runtime.repo.setStatus(reqId, 'analysis_pending')
    expect(appended).toHaveLength(0)

    runtime.repo.setStatus(reqId, 'verifying')
    expect(appended).toHaveLength(1)
  })

  it('does not invent a live business session for a transition', () => {
    const appended: Array<{ type: string; data: Record<string, unknown> }> = []
    const runtime = runtimeWithSession(appended, 'another-session')
    const submitted = runtime.submit({
      text: '订单导出保留 30 天',
      by: 'owner',
      source: 'dsh-session:session-biz:message-1',
      analyze: false,
    })
    const reqId = stringFieldOf(submitted.data, 'reqId')

    runtime.repo.setStatus(reqId, 'verifying')
    expect(appended).toHaveLength(0)
  })
})

describe('stage progress publisher guards', () => {
  const appended: Array<{ type: string; data: Record<string, unknown> }> = []
  const session = {
    append: (type: string, data: Record<string, unknown>) => {
      appended.push({ type, data })
      return {}
    },
  }

  afterEach(() => {
    appended.length = 0
  })

  it('reads the live agent through the host service getter', () => {
    publishStageProgress(
      {
        get: (name: string) =>
          name === 'agents'
            ? { get: (id: string) => (id === 'session-biz' ? { session } : {}) }
            : {},
      },
      requirementOf(),
      approved,
    )
    expect(appended).toHaveLength(1)
    expect(appended[0]?.type).toBe('plugin:forgeloop/stage')
  })

  it('skips a source that has no DSH business session', () => {
    publishStageProgress({}, requirementOf('dsh-tool:session-x:message-1'), approved)
    expect(appended).toHaveLength(0)
  })

  it('tolerates a host without an agents service or live session lookup', () => {
    publishStageProgress({}, requirementOf(), approved)
    expect(appended).toHaveLength(0)
    publishStageProgress({ agents: {} }, requirementOf(), approved)
    expect(appended).toHaveLength(0)
    publishStageProgress({ agents: { get: () => ({}) } }, requirementOf(), approved)
    expect(appended).toHaveLength(0)
  })
})
