/** 分析提示词的版本号；提示词语义变化时必须递增并同步测试。 */
export const ANALYSIS_PROMPT_VERSION = 'analysis-v12'

/** 同一需求版本允许的自动分析调用总数（含轮内定向补正）。 */
export const MAX_AUTO_ANALYSIS_RETRIES = 20

/** 单次分析运行最多两次模型调用：首次输出 + 一次定向补正。 */
export const MAX_ANALYSIS_MODEL_CALLS = 2

export const BUSINESS_CONTEXT_DOC = 'docs/product/business-context.md'

export const PRODUCT_TOOL_ALLOWLIST: readonly string[] = [
  'forgeloop_read_library_entry',
  'forgeloop_read_project_doc',
  'forgeloop_write_project_doc',
  'forgeloop_web_search',
  'forgeloop_web_fetch',
]

export type AnalysisMode = 'initial' | 'auto' | 'manual'

export type AnalysisOutcome = 'done' | 'failed' | 'stale'

/**
 * 失败类别：structural 表示模型输出未通过结构校验（一次定向补正后仍失败就停止自动排队）；
 * transient 表示可确认的暂态故障（沿用自动额度与退避）。
 */
export type AnalysisFailureKind = 'structural' | 'transient' | ''

export interface AnalysisInvalidation {
  readonly reqId: string
  readonly analysisVersion: number
  readonly fromRequirementVersion: number
  readonly toRequirementVersion: number
  readonly reason: string
  readonly createdAt: string
}

export interface AnalysisAttempt {
  readonly reqId: string
  readonly requirementVersion: number
  readonly attempt: number
  readonly kind: AnalysisMode
  readonly outcome: AnalysisOutcome
  readonly detail: string
  readonly model: string
  readonly promptVersion: string
  readonly transcriptPath: string
  readonly toolCalls: readonly string[]
  readonly libraryDigest?: string
  readonly libraryReview?: string
  readonly libraryWarnings?: readonly string[]
  /** 空串表示成功、过期或历史记录未记录类别。 */
  readonly failureKind?: AnalysisFailureKind
  readonly failureCode?: string
  /** 原生子 Agent 的子会话身份；历史记录或旧宿主路径为空。 */
  readonly childSessionId?: string
  readonly createdAt: string
}

export function clarificationQuestionId(analysisVersion: number, index: number): string {
  return `Q${analysisVersion}-${index + 1}`
}

export interface ClarificationQuestion {
  readonly reqId: string
  readonly analysisVersion: number
  readonly questionIndex: number
  readonly questionId: string
  readonly text: string
  readonly status: 'open' | 'resolved'
  readonly resolution: string
  readonly resolvedAnalysisVersion: number | null
  readonly resolvedRequirementVersion: number | null
  readonly createdAt: string
}

export interface ClarificationAnswer {
  readonly reqId: string
  readonly analysisVersion: number
  readonly requirementVersion: number
  readonly answeredVersion: number
  readonly questionId: string
  readonly answerSeq: number
  readonly answer: string
  readonly source: string
  readonly answeredAt: string
}

export interface ClarificationUpdate {
  readonly questionId: string
  readonly status: 'resolved' | 'open'
  readonly resolution: string
  readonly reason: string
}
