import { asRecord } from '../domain/json.js'
import type { Requirement, RequirementAnalysis } from '../domain/requirement.js'
import { resolveParentAgent, parseParentSessionId } from '../runtime/parent-session.js'
import {
  FORGELOOP_ANALYSIS_EVENT,
  FORGELOOP_ERROR_EVENT,
  analysisEventData,
  appendSessionEvent,
} from './events.js'

export interface RecoveryRuntime {
  readonly repo: { latestAnalysis(reqId: string): RequirementAnalysis | null }
  now(): string
  recoveredAnalysisPublisher?:
    | ((
        requirement: Requirement,
        outcome: { state: 'done' | 'failed'; detail: string },
      ) => Promise<void>)
    | undefined
}

/** 把恢复结果的回放器挂到运行时；工作区租户与单项目运行时共用同一实现。 */
export function installRecoveredPublisher(
  ctx: Record<string, unknown>,
  runtime: RecoveryRuntime,
): void {
  runtime.recoveredAnalysisPublisher = (requirement, outcome) =>
    publishRecoveredAnalysis(ctx, runtime, requirement, outcome)
}

/** 重启恢复完成后，把结果或错误回放到原业务会话；会话不可用时只记日志，不改变分析结论。 */
export async function publishRecoveredAnalysis(
  ctx: Record<string, unknown>,
  runtime: RecoveryRuntime,
  requirement: Requirement,
  outcome: { readonly state: 'done' | 'failed'; readonly detail: string },
): Promise<void> {
  const parentSessionId = parseParentSessionId(requirement.source)
  if (parentSessionId === undefined) return
  const resolved = await resolveParentAgent(ctx, parentSessionId, new AbortController().signal)
  try {
    const session = asRecord(resolved.agent)?.['session']
    const at = runtime.now()
    if (outcome.state === 'done') {
      const analysis = runtime.repo.latestAnalysis(requirement.reqId)
      if (analysis !== null) {
        appendSessionEvent(
          session,
          FORGELOOP_ANALYSIS_EVENT,
          analysisEventData(requirement.reqId, analysis, at),
        )
      }
      return
    }
    appendSessionEvent(session, FORGELOOP_ERROR_EVENT, {
      eventId: `forgeloop:error:${requirement.reqId}:recovery:${at}`,
      reqId: requirement.reqId,
      message: outcome.detail,
      kind: 'analysis',
      at,
    })
  } finally {
    await resolved.owned?.dispose().catch(() => undefined)
  }
}
