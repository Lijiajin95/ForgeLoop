import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveConfig, type RawConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { OpsRuntime } from '../src/runtime/ops.js'
import { OPS_AWAITING_DECISION, OPS_RECOVERED, OPS_UNRESOLVED } from '../src/domain/ops.js'
import { parseJsonRecord, requireValue } from './support/runtime.js'

const PROJECT = 'forgeloop'
const CLOCK = new Date('2026-11-05T08:00:00.000Z')

let dir = ''
let repository: Repository

function diagnosisText(): string {
  return JSON.stringify({
    impact: '页面不可用',
    facts: ['健康检查失败'],
    hypotheses: [{ statement: '进程退出', confidence: 'medium' }],
    proposed_action: { action_id: 'restart-web', params: {} },
    decision_required: false,
    fix_required: true,
    summary: '处置后复核',
  })
}

const unusedRunner = { run: () => Promise.reject(new Error('runner must not be called')) }

function makeOps(
  checkCommand: string[],
  checkTimeoutSeconds: number,
  actionCommand: string[],
  actionTimeoutSeconds: number,
): OpsRuntime {
  const raw: RawConfig = {
    project: PROJECT,
    ops: {
      enabled: true,
      intervalSeconds: 60,
      resources: [{ id: 'web', kind: 'app', label: '页面' }],
      checks: [
        {
          id: 'web-health',
          resourceId: 'web',
          command: checkCommand,
          timeoutSeconds: checkTimeoutSeconds,
          severity: 'major',
        },
      ],
      actions: [
        {
          id: 'restart-web',
          resourceId: 'web',
          command: actionCommand,
          params: [],
          timeoutSeconds: actionTimeoutSeconds,
          auto: true,
          verifyCheckId: 'web-health',
        },
      ],
    },
  }
  const config = resolveConfig(raw, dir)
  return new OpsRuntime({ config, repo: repository, runner: unusedRunner, now: () => CLOCK })
}

function seedApproved(eventId: string): void {
  const at = CLOCK.toISOString()
  repository.createOpsEvent({
    eventId,
    project: PROJECT,
    resourceId: 'web',
    checkId: 'web-health',
    signature: `signature-${eventId}`,
    severity: 'major',
    state: OPS_AWAITING_DECISION,
    title: '页面不可用',
    openedAt: at,
    updatedAt: at,
  })
  repository.updateOpsEvent(eventId, {
    diagnosisJson: diagnosisText(),
    decision: 'approved',
    decisionBy: 'owner',
    decisionSource: 'test:scenario',
  })
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-scenario-diagnostic-'))
  repository = new Repository(Database.open(join(dir, '.forgeloop', 'records.sqlite')))
})

afterEach(() => {
  repository.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('ops recovery verification timeout', () => {
  it('keeps the event unresolved and records the timeout fact when recovery verification hangs', async () => {
    const ops = makeOps(
      ['node', '-e', 'setTimeout(() => {}, 60000)'],
      0.2,
      ['node', '-e', 'process.exit(0)'],
      5,
    )
    const eventId = 'ops-recovery-timeout'
    seedApproved(eventId)
    repository.setMeta('ops_check_at:web-health', CLOCK.toISOString())

    const outcome = await ops.tick()
    expect(outcome).toMatchObject({
      skipped: false,
      checked: 0,
      executed: 1,
      recovered: 0,
      unresolved: 1,
      errors: [],
    })

    const event = requireValue(repository.opsEvent(eventId))
    expect(event.state).toBe(OPS_UNRESOLVED)
    expect(event.fixRequirementId).toMatch(/^req-/)

    const attempt = requireValue(repository.opsActionAttempts(eventId)[0])
    expect(attempt).toMatchObject({ state: 'succeeded', exitCode: 0 })

    const recovery = requireValue(
      repository.opsObservations(eventId).find((item) => item.kind === 'recovery'),
    )
    expect(recovery.summary).toMatch(/^恢复复核未通过：web-health 退出码 \d+（超时）$/)
    const detail = parseJsonRecord(recovery.detailJson)
    expect(detail['checkId']).toBe('web-health')
    expect(detail['timedOut']).toBe(true)
    expect(typeof detail['exitCode']).toBe('number')
    expect(recovery.evidencePath.endsWith('recovery-1.log')).toBe(true)
    expect(readFileSync(recovery.evidencePath, 'utf8')).toContain('timed_out: true')

    const requirement = requireValue(repository.getRequirement(event.fixRequirementId))
    expect(requirement.source).toBe(`ops:${eventId}`)
    expect(requireValue(requirement.versions[0]).text).toContain(
      '已执行处置：restart-web（succeeded，退出码 0）',
    )
  })

  it('files the fix requirement from the unresolved action timeout before later recovery passes', async () => {
    const ops = makeOps(
      ['node', '-e', 'process.exit(0)'],
      5,
      ['node', '-e', 'setTimeout(() => {}, 60000)'],
      0.2,
    )
    const eventId = 'ops-action-timeout-fix'
    seedApproved(eventId)
    repository.setMeta('ops_check_at:web-health', CLOCK.toISOString())

    const outcome = await ops.tick()
    expect(outcome).toMatchObject({
      checked: 0,
      executed: 1,
      recovered: 1,
      unresolved: 0,
      errors: [],
    })

    const event = requireValue(repository.opsEvent(eventId))
    expect(event.state).toBe(OPS_RECOVERED)
    expect(event.recoveredAt).toBe(CLOCK.toISOString())
    expect(event.fixRequirementId).toMatch(/^req-/)

    const attempt = requireValue(repository.opsActionAttempts(eventId)[0])
    expect(attempt).toMatchObject({ state: 'failed', exitCode: null })
    expect(attempt.detail).toContain('动作超时')

    const requirement = requireValue(repository.getRequirement(event.fixRequirementId))
    expect(requirement.source).toBe(`ops:${eventId}`)
    const text = requireValue(requirement.versions[0]).text
    expect(text).toContain('当前状态：unresolved')
    expect(text).toContain('已执行处置：restart-web（failed）')
  })
})
