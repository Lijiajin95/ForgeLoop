export type SubagentPhase = 'analysis' | 'review'

export type SubagentRunStatus =
  'running' | 'completed' | 'aborted' | 'timeout' | 'error' | 'recovered' | 'interrupted'

/** 一次后台子 Agent 执行：按需求版本、阶段与尝试号定位，run_id 即子会话 ID。 */
export interface SubagentRun {
  readonly runId: string
  readonly reqId: string
  readonly requirementVersion: number
  readonly phase: SubagentPhase
  readonly attempt: number
  readonly parentSessionId: string
  readonly provider: string
  readonly model: string
  readonly startedAt: string
  readonly endedAt: string
  readonly status: SubagentRunStatus
  readonly detail: string
}

export interface SubagentRunStart {
  readonly runId: string
  readonly reqId: string
  readonly requirementVersion: number
  readonly phase: SubagentPhase
  readonly attempt: number
  readonly parentSessionId: string
  readonly provider: string
  readonly model: string
  readonly startedAt: string
}
