import { existsSync, readFileSync } from 'node:fs'
import type { Repository } from '../records/repository.js'
import { publishStateSnapshot, type PublishStateResult } from './state-storage.js'

/** 运维事实的一类来源：宿主自己写下的日志、以及系统登记的外部告警与运维记录。 */
export interface OpsFactsInput {
  readonly recordsRoot: string
  readonly repo: Repository
  readonly logPath: string
  readonly snapshotId: string
  readonly project: string
  readonly capturedAt: string
  readonly now: string
}

export type OpsFactsResult =
  | {
      readonly ok: true
      readonly snapshotId: string
      readonly errorLines: number
      readonly alerts: number
    }
  | { readonly ok: false; readonly reason: string }

const MAX_FACT_LINES = 40
const MAX_LINE_CHARS = 200
const ERROR_MARKERS = ['ERROR', 'WARN']

/** 采集一次运维事实并落成状态快照；同一快照 id 只登记一次。 */
export function captureOpsFacts(input: OpsFactsInput): OpsFactsResult {
  if (input.repo.stateStore.list(1000).some((row) => row.snapshotId === input.snapshotId)) {
    return { ok: false, reason: `状态快照已存在：${input.snapshotId}` }
  }
  const log = readLogFacts(input.logPath)
  const external = input.repo.listOpsEvents(input.project, 50).flatMap((event) => {
    const observations = input.repo.opsObservations(event.eventId)
    return observations
      .filter((observation) => isExternalAlert(observation.kind))
      .map((observation) => ({ event, observation }))
  })
  const body = renderFacts({
    project: input.project,
    capturedAt: input.capturedAt,
    log,
    external,
  })
  const published = publishStateSnapshot({
    recordsRoot: input.recordsRoot,
    repo: input.repo,
    snapshotId: input.snapshotId,
    at: input.now,
    kind: 'ops-facts',
    summary: summarize(log, external),
    body,
  })
  if (!published.ok) return wrapFailure(published)
  return {
    ok: true,
    snapshotId: input.snapshotId,
    errorLines: log.errors.length,
    alerts: external.length,
  }
}

interface LogFacts {
  readonly readable: boolean
  readonly errors: readonly string[]
}

function readLogFacts(path: string): LogFacts {
  if (!path || !existsSync(path)) return { readable: false, errors: [] }
  const text = readFileSync(path, 'utf8')
  const errors = text
    .split(/\r?\n/)
    .filter((line) => ERROR_MARKERS.some((marker) => line.includes(marker)))
    .map((line) => line.trim().slice(0, MAX_LINE_CHARS))
    .slice(-MAX_FACT_LINES)
  return { readable: true, errors }
}

interface ExternalFact {
  readonly event: { readonly eventId: string; readonly title: string; readonly state: string }
  readonly observation: { readonly at: string; readonly kind: string; readonly summary: string }
}

function isExternalAlert(kind: string): boolean {
  return kind.startsWith('alert') || kind.startsWith('external')
}

function renderFacts(input: {
  project: string
  capturedAt: string
  log: LogFacts
  external: readonly ExternalFact[]
}): string {
  const lines: string[] = [
    '# 运维事实',
    '',
    `- 项目：${input.project}`,
    `- 采集时间：${input.capturedAt}`,
  ]
  if (!input.log.readable) {
    lines.push('- 日志文件不可读：未提供路径或文件不存在')
  } else if (input.log.errors.length === 0) {
    lines.push('- 宿主日志没有任何错误行')
  } else {
    lines.push('', `## 宿主日志错误行（${input.log.errors.length}）`, '')
    for (const line of input.log.errors) lines.push(`- ${line}`)
  }
  if (input.external.length === 0) {
    lines.push('', '## 外部告警', '', '- 没有任何错误行或外部告警记录')
  } else {
    lines.push('', `## 外部告警（${input.external.length}）`, '')
    for (const item of input.external) {
      lines.push(
        `- ${item.observation.at}｜${item.event.eventId}｜${item.event.state}｜${item.observation.summary}`,
      )
    }
  }
  return `${lines.join('\n')}\n`
}

function summarize(log: LogFacts, external: readonly ExternalFact[]): string {
  const parts = [
    log.readable ? `日志错误行 ${log.errors.length}` : '日志不可读',
    `外部告警 ${external.length}`,
  ]
  return `运维事实：${parts.join('，')}`.slice(0, 200)
}

function wrapFailure(result: PublishStateResult): OpsFactsResult {
  if (result.ok) return { ok: true, snapshotId: '', errorLines: 0, alerts: 0 }
  return { ok: false, reason: result.reason }
}
