import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ForgeLoopRuntime, type AgentLike } from '../src/runtime/service.js'
import { resolveConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { structuredSpecOf, withPromptRequirementSource } from './spec-fixture.js'
import { asyncResult, stringFieldOf } from './support/runtime.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function analysisText(acceptance: string): string {
  return structuredSpecOf({
    goal: '门店订单列表支持按状态筛选',
    scenarios: ['店长在订单列表按状态筛选'],
    acceptance_criteria: [acceptance],
    clarifications: [],
  })
}

function makeRuntime(responses: readonly string[]): ForgeLoopRuntime {
  const root = mkdtempSync(join(tmpdir(), 'forgeloop-history-'))
  roots.push(root)
  const config = resolveConfig(
    {
      project: 'demo',
      projectPath: root,
      recordsRoot: join(root, '.forgeloop'),
      owner: 'owner',
      pollSeconds: 3600,
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
    },
    root,
  )
  let index = 0
  const runner: AgentLike = {
    run(request) {
      return asyncResult(() => {
        const text = responses[Math.min(index, responses.length - 1)] ?? ''
        index += 1
        return {
          status: 'completed',
          text: withPromptRequirementSource(request.prompt, text),
          sessionId: `session-${index}`,
          reason: '',
          transcriptPath: request.transcriptPath,
          durationMs: 1,
          toolCalls: [],
        }
      })
    },
  }
  return new ForgeLoopRuntime({ ctx: {}, config, runner })
}

function submit(runtime: ForgeLoopRuntime): string {
  const submitted = runtime.submit({
    text: '门店订单列表支持按状态筛选',
    by: 'owner',
    source: 'test',
    analyze: false,
  })
  expect(submitted.ok, submitted.message).toBe(true)
  return stringFieldOf(submitted.data, 'reqId')
}

describe('requirement history archive', () => {
  it('archives a spec check for the first analysis and no change impact', async () => {
    const runtime = makeRuntime([analysisText('筛选后只显示匹配状态的订单')])
    try {
      const reqId = submit(runtime)
      const outcome = await runtime.analyzeRequirement(reqId)
      expect(outcome.ok, outcome.message).toBe(true)
      const check = runtime.repo.requirementHistoryStore.specCheck(reqId, 1)
      expect(check?.findings).toEqual([])
      expect(runtime.repo.requirementHistoryStore.changeImpacts(reqId)).toEqual([])
    } finally {
      runtime.close()
    }
  })

  it('archives added and changed acceptance after a revision', async () => {
    const runtime = makeRuntime([
      analysisText('筛选后只显示匹配状态的订单'),
      analysisText('筛选后只显示匹配状态与时间的订单'),
    ])
    try {
      const reqId = submit(runtime)
      expect((await runtime.analyzeRequirement(reqId)).ok).toBe(true)
      runtime.revise({ reqId, text: '第二版：增加时间筛选', by: 'owner', source: 'test' })
      expect((await runtime.analyzeRequirement(reqId)).ok).toBe(true)

      const impacts = runtime.repo.requirementHistoryStore.changeImpacts(reqId)
      expect(impacts).toHaveLength(1)
      expect(impacts[0]).toMatchObject({
        fromAnalysisVersion: 1,
        toAnalysisVersion: 2,
        fromRequirementVersion: 1,
        toRequirementVersion: 2,
        kind: 'invalid',
      })
      expect(impacts[0]?.changedGroups.length).toBeGreaterThan(0)
      expect(impacts[0]?.changes.changedAcceptance).toContain('AC-1')
      expect(runtime.repo.requirementHistoryStore.specCheck(reqId, 2)?.findings).toEqual([])
    } finally {
      runtime.close()
    }
  })

  it('round-trips archived impacts and checks through the repository', () => {
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-history-store-'))
    const database = Database.open(join(dir, 'records.sqlite'))
    try {
      const repository = new Repository(database)
      repository.requirementHistoryStore.recordSpecCheck({
        reqId: 'req-1',
        analysisVersion: 1,
        findings: [],
        checkedAt: '2026-11-25T00:00:00.000Z',
      })
      repository.requirementHistoryStore.recordChangeImpact({
        reqId: 'req-1',
        fromAnalysisVersion: 1,
        toAnalysisVersion: 2,
        fromRequirementVersion: 1,
        toRequirementVersion: 2,
        kind: 'invalid',
        changedGroups: ['acceptance'],
        changes: {
          addedPoints: [],
          changedPoints: [],
          removedPoints: [],
          addedAcceptance: ['AC-2'],
          changedAcceptance: [],
          removedAcceptance: [],
          resolvedClarifications: [],
          remainingClarifications: [],
          newClarifications: [],
          addedAssumptions: [],
          changedAssumptions: [],
        },
        createdAt: '2026-11-25T00:00:00.000Z',
      })
      expect(repository.requirementHistoryStore.specCheck('req-1', 1)).not.toBeNull()
      expect(repository.requirementHistoryStore.changeImpacts('req-1')[0]).toMatchObject({
        kind: 'invalid',
        changes: { addedAcceptance: ['AC-2'] },
      })
    } finally {
      database.close()
      rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
    }
  })
})
