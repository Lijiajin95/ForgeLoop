import { describe, expect, it } from 'vitest'
import { classifyDialogue, dialogueParts } from '../src/domain/dialogue.js'
import { stageEvidenceOf } from '../src/domain/dialogue-stage.js'
import { parseMonitorReport } from '../src/domain/monitor.js'
import { parseOpsDiagnosisFields } from '../src/domain/ops.js'
import { parseSubagentModelSetting } from '../src/domain/subagent-models.js'
import { requirementEvidence } from '../src/domain/requirement-evidence.js'
import { parseTaskPlanDraft } from '../src/domain/task-plan.js'
import { buildImpactFacts } from '../src/domain/impact.js'

const start = '2026-12-01T00:00:00Z'
const end = '2026-12-02T00:00:00Z'

describe('dialogue routing and evidence under partial records', () => {
  it('separates an actual assignment from a quoted operation', () => {
    expect(dialogueParts('「删除订单」；请尽快修改账单')).toEqual([
      { kind: 'handover', text: '请尽快修改账单' },
    ])
    expect(classifyDialogue('请尽快修改账单')).toMatchObject({ write: true, shape: 'handover' })
    expect(classifyDialogue('请尽快反馈')).toMatchObject({ write: false, shape: 'statement' })
  })

  it('keeps an external verdict distinct from a verified pass', () => {
    expect(
      stageEvidenceOf(
        { verificationHistory: [{ verdict: 'external', verifiedAt: end }] },
        'verification',
      ),
    ).toBe('验证：结论 external（2026-12-02T00:00:00Z）')
  })

  it('keeps deployment checks, runtime observations and material evidence separate', () => {
    const material = { candidateSha256: 'abcdef0987654321' }
    const deployment = { verified: 1, latest: { targetId: 'staging', state: 'verified' } }
    expect(stageEvidenceOf({ material, deployment }, 'delivery')).toBe(
      '交付：已核对 1 个目标、待核对 0 个；最近 staging 状态 verified；缺少当前运行观测；交付材料候选 abcdef0',
    )
    expect(stageEvidenceOf({ material: {} }, 'delivery')).toBe('交付：尚无已登记部署意图')
  })

  it('avoids presenting an older ops event as current if the latest event lacks an identifier', () => {
    const latest = { updatedAt: end }
    const earlier = { eventId: 'previous', updatedAt: start }
    expect(stageEvidenceOf({ opsEvents: [latest, null, earlier] }, 'ops')).toBe('运维：3 条')
  })
})

describe('validation of partial or malformed external inputs', () => {
  it('rejects non-object monitoring reports and names a malformed issue by index', () => {
    expect(() => parseMonitorReport('[]')).toThrow('主动监控报告必须是 JSON 对象')
    expect(() =>
      parseMonitorReport(
        JSON.stringify({ status: 'critical', summary: 'timeout', issues: [null] }),
      ),
    ).toThrow('问题[0]必须是对象')
  })

  it('does not infer a repair request from a proposed action alone', () => {
    const diagnosis = parseOpsDiagnosisFields({
      impact: 'timeout',
      facts: ['gateway timeout'],
      decision_required: false,
      summary: 'inspect logs',
      proposed_action: { action_id: 'inspect' },
    })
    expect(diagnosis).toMatchObject({
      proposedAction: { actionId: 'inspect', params: {} },
      hypotheses: [],
      fixRequired: false,
    })
  })

  it('rejects scalar subagent model lists before any route can be selected', () => {
    expect(() => parseSubagentModelSetting({ enabled: true, allowedModels: 'model' })).toThrow(
      'agent.subagentModels.allowedModels 必须是对象数组',
    )
  })
})

describe('cross-version evidence ordering', () => {
  it('prefers a newer commit timestamp to insertion order', () => {
    const latest = {
      commitSha: 'abc1234',
      committedAt: end,
      commitMessage: 'publish',
      files: ['src/task.ts'],
    }
    const result = requirementEvidence({
      admissions: [],
      commits: [latest, { ...latest, commitSha: 'cde5678', committedAt: start }],
    })
    expect(result.commit).toEqual(latest)
  })

  it('associates approvals, outputs and requests with the correct plan despite reverse insertion order', () => {
    const project = 'demo'
    const requirementId = 'req1'
    const versions = [2, 1]
    const plans = versions.map((planVersion) =>
      parseTaskPlanDraft(
        {
          tasks: [
            {
              taskId: 'update',
              goal: 'update total',
              files: ['src/task.ts'],
              acceptance: 'totals match',
              testCommand: ['node', 'verify.js'],
              limits: { limit_seconds: 20 },
            },
          ],
        },
        { project, requirementId, planVersion, requirementVersion: 1, now: start },
      ),
    )
    expect(plans[0]?.tasks[0]?.limits).toEqual({ limitSeconds: 20, maxFailureRounds: -1 })
    const facts = buildImpactFacts({
      requirement: {
        reqId: requirementId,
        project,
        status: 'approved',
        blockedReason: '',
        versions: [
          {
            version: 1,
            text: 'update total',
            createdAt: start,
            revisedBy: 'owner',
            source: 'test',
          },
        ],
        submittedBy: 'owner',
        source: 'test',
      },
      plans,
      approvals: versions.map((planVersion) => ({
        requirementId,
        planVersion,
        approvedBy: 'owner',
        approvedAt: end,
        source: 'test',
      })),
      deliveries: versions.map((planVersion) => ({
        requirementId,
        planVersion,
        taskId: 'update',
        candidateSha256: String(planVersion).repeat(64),
        testEvidenceSha256: 'b'.repeat(64),
        reviewSha256: 'c'.repeat(64),
        acceptance: 'accepted',
        authorizationSource: 'plan-approval:req1:v' + planVersion + ':owner',
        recordedAt: end,
        baselineCommit: 'abc1234',
      })),
      requests: [
        { requestId: 'unspecified', action: 'advance', state: 'done', planVersion: 1 },
        { requestId: 'latest', action: 'advance', state: 'done', planVersion: 2, createdAt: end },
      ],
    })
    expect(facts.approvals.map((item) => item.planVersion)).toEqual([1, 2])
    expect(facts.currentApprovalPlanVersion).toBe(2)
    expect(facts.deliveries.map((item) => item.planVersion)).toEqual([1, 2])
    expect(facts.requests.map((item) => item.requestId)).toEqual(['unspecified', 'latest'])
    expect(facts.coverage).toMatchObject({ approved: true, fullyDelivered: true })
  })
})
