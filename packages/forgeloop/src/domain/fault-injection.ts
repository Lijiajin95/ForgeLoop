export const FAULT_SCENARIOS = [
  { id: 'claim-crash', title: '任务领取后进程崩溃' },
  { id: 'dev-interrupt', title: '研发执行中断' },
  { id: 'candidate-fault', title: '候选工作区缺陷注入' },
  { id: 'verification-script-error', title: '验证脚本异常' },
  { id: 'model-call-failure', title: '模型调用超时、取消和连接失败' },
  { id: 'db-failure', title: '数据库锁竞争、写入失败和事务中断' },
  { id: 'fs-failure', title: '文件系统异常及磁盘空间不足' },
  { id: 'material-mismatch', title: '验证材料缺失、损坏和身份不一致' },
  { id: 'duplicate-request', title: '重复请求与并发执行' },
  { id: 'commit-check-transient', title: '提交检查超时及瞬时失败' },
  { id: 'deploy-host-kill', title: '部署过程中宿主进程被强制终止' },
  { id: 'side-effect-unpersisted', title: '外部副作用已发生但结果尚未持久化' },
  { id: 'recovery-unknown', title: '恢复时副作用可确认和无法确认' },
  { id: 'restart-disconnect', title: '宿主重启、客户端断开和后台持续推进' },
  { id: 'ops-recovery', title: '服务故障后的运维恢复' },
] as const

export const FAULT_INJECTION_LEVELS = [
  'simulated',
  'isolated-real',
  'host-integration',
  'production-record',
] as const

export type FaultInjectionLevel = (typeof FAULT_INJECTION_LEVELS)[number]

export interface FaultInjectionRecord {
  readonly runId: string
  readonly scenarioId: string
  readonly level: string
  readonly commitSha: string
  readonly at: string
  readonly detected: boolean | null
  readonly classifiedCorrectly: boolean | null
  readonly recoveryCorrect: boolean | null
  readonly duplicateSideEffects: number
  readonly consistencyAnomalies: number
  readonly autoRecovered: boolean | null
  readonly recoveryMs: number | null
  readonly failed: boolean | null
  readonly alert: boolean | null
  readonly humanIntervention: boolean | null
  readonly evidence: string
}

export interface FaultScenarioCoverage {
  readonly id: string
  readonly title: string
  readonly level: FaultInjectionLevel | null
  readonly runs: number
  readonly lastAt: string
}

export interface FaultInjectionMetrics {
  readonly scenarios: readonly FaultScenarioCoverage[]
  readonly totalScenarios: number
  readonly coveredScenarios: number
  readonly scenarioCoverageRate: number | null
  readonly records: number
  readonly byLevel: Readonly<Record<string, number>>
  readonly detectionSamples: number
  readonly recoveryCorrectSamples: number
  readonly detectionRate: number | null
  readonly classificationAccuracy: number | null
  readonly recoveryCorrectRate: number | null
  readonly autoRecoverySuccessRate: number | null
  readonly duplicateSideEffects: number
  readonly consistencyAnomalies: number
  readonly recoveryP50Ms: number | null
  readonly recoveryP95Ms: number | null
  readonly recoverySamples: number
  readonly failed: number
  readonly alerts: number
  readonly humanInterventions: number
}

function levelOf(value: string): FaultInjectionLevel | null {
  return FAULT_INJECTION_LEVELS.find((level) => level === value) ?? null
}

function rateOfTrue(
  records: readonly FaultInjectionRecord[],
  pick: (record: FaultInjectionRecord) => boolean | null,
) {
  let trueCount = 0
  let total = 0
  for (const record of records) {
    const value = pick(record)
    if (value === null) continue
    total += 1
    if (value) trueCount += 1
  }
  return { samples: total, rate: total === 0 ? null : Math.round((trueCount / total) * 1000) / 10 }
}

function percentile(values: readonly number[], fraction: number): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((left, right) => left - right)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))
  return Math.round(sorted[index] ?? 0)
}

export function computeFaultInjectionMetrics(
  records: readonly FaultInjectionRecord[],
): FaultInjectionMetrics {
  const byLevel: Record<string, number> = {}
  const byScenario = new Map<string, FaultScenarioCoverage>()
  for (const scenario of FAULT_SCENARIOS) {
    byScenario.set(scenario.id, {
      id: scenario.id,
      title: scenario.title,
      level: null,
      runs: 0,
      lastAt: '',
    })
  }
  for (const record of records) {
    byLevel[record.level] = (byLevel[record.level] ?? 0) + 1
    const current = byScenario.get(record.scenarioId)
    if (current === undefined) continue
    const level = levelOf(record.level)
    const currentLevelIndex =
      current.level === null ? -1 : FAULT_INJECTION_LEVELS.indexOf(current.level)
    const nextLevel =
      level !== null && FAULT_INJECTION_LEVELS.indexOf(level) > currentLevelIndex
        ? level
        : current.level
    byScenario.set(record.scenarioId, {
      ...current,
      level: nextLevel,
      runs: current.runs + 1,
      lastAt: record.at > current.lastAt ? record.at : current.lastAt,
    })
  }
  const detection = rateOfTrue(records, (record) => record.detected)
  const recovery = rateOfTrue(records, (record) => record.recoveryCorrect)
  const scenarios = [...byScenario.values()]
  const coveredScenarios = scenarios.filter((scenario) => scenario.runs > 0).length
  const recoveryValues = records
    .map((record) => record.recoveryMs)
    .filter((value): value is number => value !== null)
  return {
    scenarios,
    totalScenarios: FAULT_SCENARIOS.length,
    coveredScenarios,
    scenarioCoverageRate:
      records.length === 0
        ? null
        : Math.round((coveredScenarios / FAULT_SCENARIOS.length) * 1000) / 10,
    records: records.length,
    byLevel,
    detectionRate: detection.rate,
    detectionSamples: detection.samples,
    classificationAccuracy: rateOfTrue(records, (record) => record.classifiedCorrectly).rate,
    recoveryCorrectRate: recovery.rate,
    recoveryCorrectSamples: recovery.samples,
    autoRecoverySuccessRate: rateOfTrue(records, (record) => record.autoRecovered).rate,
    duplicateSideEffects: records.reduce((total, record) => total + record.duplicateSideEffects, 0),
    consistencyAnomalies: records.reduce((total, record) => total + record.consistencyAnomalies, 0),
    recoveryP50Ms: percentile(recoveryValues, 0.5),
    recoveryP95Ms: percentile(recoveryValues, 0.95),
    recoverySamples: recoveryValues.length,
    failed: records.filter((record) => record.failed === true).length,
    alerts: records.filter((record) => record.alert === true).length,
    humanInterventions: records.filter((record) => record.humanIntervention === true).length,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function flagOf(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

function nullableCountOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function countOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function archiveRecordOf(item: unknown): FaultInjectionRecord | null {
  if (!isRecord(item)) return null
  const runId = textOf(item['runId'])
  const scenarioId = textOf(item['scenarioId'])
  const level = textOf(item['level'])
  if (runId === '' || scenarioId === '' || level === '') return null
  return {
    runId,
    scenarioId,
    level,
    commitSha: textOf(item['commitSha']),
    at: textOf(item['at']),
    detected: flagOf(item['detected']),
    classifiedCorrectly: flagOf(item['classifiedCorrectly']),
    recoveryCorrect: flagOf(item['recoveryCorrect']),
    duplicateSideEffects: countOf(item['duplicateSideEffects']),
    consistencyAnomalies: countOf(item['consistencyAnomalies']),
    autoRecovered: flagOf(item['autoRecovered']),
    recoveryMs: nullableCountOf(item['recoveryMs']),
    failed: flagOf(item['failed']),
    alert: flagOf(item['alert']),
    humanIntervention: flagOf(item['humanIntervention']),
    evidence: textOf(item['evidence']),
  }
}

/** 读取 reports 里的故障注入归档台账（只含从原始 summary 可核对字段）；损坏返回 null。 */
export function parseFaultInjectionArchive(value: unknown): readonly FaultInjectionRecord[] | null {
  if (!isRecord(value) || !Array.isArray(value['records'])) return null
  const records: FaultInjectionRecord[] = []
  for (const item of value['records']) {
    const record = archiveRecordOf(item)
    if (record === null) return null
    records.push(record)
  }
  return records
}
