import { asRecord } from '../domain/json.js'
import type { Requirement } from '../domain/requirement.js'
import type { StageTransition } from '../domain/status.js'
import { requirementTitle } from '../runtime/board.js'
import { parseParentSessionId } from '../runtime/parent-session.js'
import type { ForgeLoopRuntime } from '../runtime/service.js'
import { setStageTransitionHandler } from '../records/stage-transition.js'
import { FORGELOOP_STAGE_EVENT, appendSessionEvent } from './events.js'

export interface StageProgressEventData {
  readonly eventId: string
  readonly reqId: string
  readonly title: string
  readonly stage: string
  readonly previousStage: string
  readonly at: string
}

export function stageProgressEventData(
  requirement: Requirement,
  transition: StageTransition,
): StageProgressEventData {
  return {
    eventId: `forgeloop:stage:${transition.reqId}:${transition.to}:${transition.at}`,
    reqId: transition.reqId,
    title: requirementTitle(requirement),
    stage: transition.to,
    previousStage: transition.from,
    at: transition.at,
  }
}

function liveSessionOf(ctx: Record<string, unknown>, sessionId: string): unknown {
  const getter = ctx['get']
  const agents =
    typeof getter === 'function'
      ? asRecord(Reflect.apply(getter, ctx, ['agents']))
      : asRecord(ctx['agents'])
  const get = agents?.['get']
  if (typeof get !== 'function') return undefined
  return asRecord(Reflect.apply(get, agents, [sessionId]))?.['session']
}

export function publishStageProgress(
  ctx: Record<string, unknown>,
  requirement: Requirement,
  transition: StageTransition,
): void {
  const parentSessionId = parseParentSessionId(requirement.source)
  if (parentSessionId === undefined) return
  const session = liveSessionOf(ctx, parentSessionId)
  if (session === undefined) return
  appendSessionEvent(
    session,
    FORGELOOP_STAGE_EVENT,
    stageProgressEventData(requirement, transition),
  )
}

export function installStagePublisher(
  ctx: Record<string, unknown>,
  runtime: ForgeLoopRuntime,
): void {
  setStageTransitionHandler(runtime.repo, (transition) => {
    const requirement = runtime.repo.getRequirement(transition.reqId)
    if (requirement !== null) publishStageProgress(ctx, requirement, transition)
  })
}
