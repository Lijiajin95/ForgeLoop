import { asRecord } from './json.js'

type AnyRecord = Record<string, unknown>

const LABEL = /^[a-z0-9][a-z0-9-]{0,63}$/u
const MAX_LABELS = 8

export interface VerificationToolActivity {
  readonly totalCalls: number
  readonly checkCalls: number
  readonly otherCalls: number
  readonly attemptedLabels: readonly string[]
  readonly missingRequirementId: number
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function argumentsOf(value: unknown): AnyRecord | undefined {
  if (typeof value !== 'string') return asRecord(value)
  try {
    const parsed: unknown = JSON.parse(value)
    return asRecord(parsed)
  } catch {
    return undefined
  }
}

export function summarizeVerificationToolCalls(
  events: readonly AnyRecord[],
  checkTool: string,
): VerificationToolActivity {
  let totalCalls = 0
  let checkCalls = 0
  let otherCalls = 0
  let missingRequirementId = 0
  const attemptedLabels = new Set<string>()
  for (const event of events) {
    if (event['type'] !== 'tool/call') continue
    totalCalls += 1
    const data = asRecord(event['data'])
    if (textOf(data?.['name']) !== checkTool) {
      otherCalls += 1
      continue
    }
    checkCalls += 1
    const args = argumentsOf(data?.['arguments'])
    const label = textOf(args?.['label'])
    if (LABEL.test(label)) attemptedLabels.add(label)
    if (textOf(args?.['req_id']) === '') missingRequirementId += 1
  }
  return {
    totalCalls,
    checkCalls,
    otherCalls,
    attemptedLabels: [...attemptedLabels].slice(0, MAX_LABELS),
    missingRequirementId,
  }
}

/**
 * 把测试会话这一轮的工具调用收敛成可上传的诊断句：模型是否调用了检查工具、
 * 带没带 req_id、试了哪些合法 label、其中多少没有落到方案执行记录里。
 * 只输出方案 label 与固定文案，不输出模型自由文本。
 */
export function describeVerificationToolActivity(
  activity: VerificationToolActivity,
  executedLabels: readonly string[],
  checkTool: string,
): string {
  if (activity.totalCalls === 0) return '本轮没有调用任何工具'
  if (activity.checkCalls === 0) {
    return `本轮调用了 ${String(activity.otherCalls)} 次其他工具，但没有调用 ${checkTool}`
  }
  const parts = [`本轮调用 ${checkTool} ${String(activity.checkCalls)} 次`]
  if (activity.missingRequirementId > 0) {
    parts.push(`其中 ${String(activity.missingRequirementId)} 次缺少 req_id`)
  }
  if (activity.attemptedLabels.length === 0) {
    parts.push('没有携带合法 label')
  } else {
    parts.push(`尝试的 label：${activity.attemptedLabels.join('、')}`)
    const executed = new Set(executedLabels)
    const notExecuted = activity.attemptedLabels.filter((label) => !executed.has(label))
    if (notExecuted.length > 0) {
      parts.push(`其中 ${String(notExecuted.length)} 个 label 未在方案中执行`)
    }
  }
  return parts.join('；')
}
