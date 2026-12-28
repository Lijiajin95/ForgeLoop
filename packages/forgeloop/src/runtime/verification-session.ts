import { errorMessage } from '../domain/errors.js'
import type { Requirement } from '../domain/requirement.js'
import type { TaskPlan } from '../domain/task-plan.js'
import { AGENT_VERIFY } from '../domain/agents.js'
import type { AgentOpenRequest, AgentSession } from './agent-runner.js'
import {
  VERIFICATION_CHECK_TOOL,
  VERIFICATION_EVIDENCE_TOOL,
  VERIFICATION_MATERIAL_TOOL,
} from './verification-checks.js'

export interface MutableVerificationSession {
  session: AgentSession
  sessionId: string
  candidateVersion?: number
  close(): Promise<void>
}

export function openVerificationSession(input: {
  reqId: string
  requirement: Requirement
  plan: TaskPlan
  generation: string
  projectPath: string
  openAgent: (request: AgentOpenRequest) => Promise<AgentSession>
}): Promise<AgentSession> {
  return input.openAgent({
    role: AGENT_VERIFY,
    cwd: input.projectPath,
    permission: 'workspace-write',
    allowTools: [VERIFICATION_CHECK_TOOL, VERIFICATION_MATERIAL_TOOL, VERIFICATION_EVIDENCE_TOOL],
    reqId: input.reqId,
    source: input.requirement.source,
    workKey: `verify-session:${input.reqId}:v${input.plan.planVersion}:${input.generation}`,
    phase: 'verify',
  })
}

export async function alignVerificationSession(input: {
  session: MutableVerificationSession
  candidateVersion: number
  open: () => Promise<AgentSession>
}): Promise<{ ok: true } | { ok: false; detail: string }> {
  const session = input.session
  if (session.candidateVersion === undefined) {
    session.candidateVersion = input.candidateVersion
    return { ok: true }
  }
  if (session.candidateVersion === input.candidateVersion) return { ok: true }
  try {
    const next = await input.open()
    const previous = session.session
    session.session = next
    session.sessionId = next.sessionId
    session.candidateVersion = input.candidateVersion
    await previous.close()
    return { ok: true }
  } catch (error) {
    return { ok: false, detail: `独立测试会话无法建立：${errorMessage(error)}` }
  }
}

export async function reviewWithRecovery<T extends { readonly ok: boolean }>(input: {
  session: MutableVerificationSession
  review: () => Promise<T>
  open: () => Promise<AgentSession>
  isOverflow: (outcome: T) => boolean
  onUnavailable: (detail: string) => T
}): Promise<T> {
  const first = await input.review()
  if (!input.isOverflow(first)) return first
  let next: AgentSession
  try {
    next = await input.open()
  } catch (error) {
    return input.onUnavailable(errorMessage(error))
  }
  const previous = input.session.session
  input.session.session = next
  input.session.sessionId = next.sessionId
  await previous.close()
  return input.review()
}
