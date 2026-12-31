import { architectureAlerts, type ArchitectureAlerts } from '../domain/architecture-alerts.js'
import { architectureSyncStatus } from '../records/architecture-mainline.js'
import type { RiskHistory } from '../domain/architecture-risk-history.js'
import { asRecord } from '../domain/json.js'
import { comparableRiskSnapshots, readRiskHistory } from '../records/architecture-risk-history.js'
import type { Repository } from '../records/repository.js'

import {
  asArray,
  stringOf,
  fileRow,
  seriesPoint,
  numberOrNull,
  riskRow,
  windowView,
  propagationView,
  semanticView,
  type SnapshotRow,
  type ArchitectureP1Summary,
  type ArchitectureP1FunctionRow,
  type ArchitectureP1RiskRow,
} from '../domain/architecture-history-view.js'
export type {
  ArchitectureP1SeriesPoint,
  ArchitectureP1FileRow,
  ArchitectureP1FunctionRow,
  ArchitectureP1RiskRow,
  ArchitectureP1WindowView,
  ArchitectureP1PropagationView,
  ArchitectureP1SemanticView,
} from '../domain/architecture-history-view.js'
export interface ArchitectureP1View extends ArchitectureP1Summary {
  readonly riskHistory?: RiskHistory | undefined
  readonly riskAlerts?: (ArchitectureAlerts & { comparable: boolean }) | undefined
}

function seriesThrough(rows: readonly SnapshotRow[], end: SnapshotRow) {
  const bySha = new Map(rows.map((row) => [row.commitSha, row]))
  const history: SnapshotRow[] = []
  let cursor: SnapshotRow | undefined = end
  if (!Object.hasOwn(asRecord(end.payload) ?? {}, 'parent'))
    return rows.slice(0, rows.indexOf(end) + 1)
  while (cursor && history.length < 90) {
    history.push(cursor)
    bySha.delete(cursor.commitSha)
    cursor = bySha.get(stringOf(asRecord(cursor.payload)?.['parent']))
  }
  return history.reverse()
}

function rankingsFor(
  store: Repository['architectureP1'],
  project: string,
  head: string,
  full: boolean,
) {
  const files = store.files(project, head).map((raw) => fileRow(asRecord(raw) ?? {}))
  const functions: readonly ArchitectureP1FunctionRow[] = store
    .functions(project, head)
    .slice()
    .sort(
      (left, right) =>
        right.cyclomatic - left.cyclomatic ||
        right.cognitive - left.cognitive ||
        left.path.localeCompare(right.path) ||
        left.startLine - right.startLine,
    )
    .slice(0, full ? undefined : 150)
  const riskRows: readonly ArchitectureP1RiskRow[] = store
    .risks(project, head)
    .map(riskRow)
    .filter((row) => row.status !== 'resolved' && row.status !== 'unobserved')
  const riskSorted = riskRows
    .slice()
    .sort(
      (left, right) =>
        right.confidence.max - left.confidence.max ||
        left.kind.localeCompare(right.kind) ||
        left.detectionObject.localeCompare(right.detectionObject),
    )
  return {
    files,
    functions,
    risks: full ? riskSorted : riskSorted.slice(0, 80),
    riskTotal: riskRows.length,
  }
}

function selectedHistory(
  store: Repository['architectureP1'],
  project: string,
  history: SnapshotRow[],
  selected: string | undefined,
) {
  if (
    selected === undefined ||
    !history.every((row) => Object.hasOwn(asRecord(row.payload) ?? {}, 'parent'))
  )
    return undefined
  const selectedRow = history.at(-1)
  const summary = asRecord(asRecord(asRecord(selectedRow?.payload)?.['riskSummary'])?.['summary'])
  const active = numberOrNull(summary?.['active'])
  if (active === null) return undefined
  const result = readRiskHistory(store.db, project, history)
  return result.instances.filter((item) => item.rightTruncated).length === active
    ? result
    : undefined
}

function applyHistory(
  row: ArchitectureP1RiskRow,
  instance: RiskHistory['instances'][number] | undefined,
) {
  if (!instance) return row
  const status =
    instance.state === 'worsening' || instance.state === 'improving' || instance.state === 'mixed'
      ? 'persisting'
      : instance.state
  return { ...row, status, sustainedCommitCount: instance.activeCommits }
}

function historySeries(rows: SnapshotRow[], history: RiskHistory | undefined) {
  if (!history) return rows.map(seriesPoint)
  const added = new Map<string, number>()
  for (const event of history.events) {
    if (event.state === 'new') added.set(event.commit, (added.get(event.commit) ?? 0) + 1)
  }
  return rows.map((row, index) => {
    const point = seriesPoint(row)
    return {
      ...point,
      riskNew: index === 0 || point.riskNew === null ? null : (added.get(row.commitSha) ?? 0),
    }
  })
}

function visibleSnapshots(
  store: Repository['architectureP1'],
  project: string,
): readonly SnapshotRow[] {
  const progress = architectureSyncStatus(store.db, project)
  const synchronized = progress?.state === 'ready' || progress?.lastSuccessAt !== undefined
  return store.snapshots(project, synchronized)
}

function alertsAt(history: SnapshotRow[], risk: RiskHistory | undefined, head: string) {
  if (!risk) return undefined
  return { ...architectureAlerts(risk, head), comparable: comparableRiskSnapshots(history) }
}

export function architectureP1View(
  repository: Repository,
  project: string,
  selected?: string,
): ArchitectureP1View | null {
  const store = repository.architectureP1
  const snapshots = visibleSnapshots(store, project)
  const latest =
    selected === undefined
      ? snapshots.at(-1)
      : snapshots.findLast((row) => row.commitSha === selected)
  if (latest === undefined) return null
  const head = latest.commitSha
  const payload = asRecord(latest.payload) ?? {}
  const [run] = store.runs(project, head)
  const runPayload = asRecord(run?.payload) ?? {}
  const history = seriesThrough(snapshots, latest)
  const riskHistory = selectedHistory(store, project, history, selected)
  const instances = new Map(riskHistory?.instances.map((item) => [item.id, item]))
  const rankings = rankingsFor(store, project, head, selected !== undefined)
  const windows = store
    .evolutionWindows(project, head)
    .map((row) => windowView(asRecord(row.payload) ?? {}))
  const defaultWindow = 'last-90-commits'
  const propagation = store.propagationWindows(project, head, [
    defaultWindow,
    ...windows.map((row) => row.key),
  ])
  const view = (key: string) => propagationView(asRecord(propagation.get(key)) ?? null, key)
  const semanticRaw = asRecord(store.semanticMapping(project, head))
  return {
    head,
    generatedAt: latest.generatedAt,
    algorithmVersion:
      typeof payload['algorithmVersion'] === 'string' ? payload['algorithmVersion'] : null,
    algorithms: runPayload['algorithms'] ?? null,
    layerOrder: asArray(runPayload['layerOrder']).map((item) => String(item)),
    timingsMs: runPayload['timingsMs'] ?? null,
    counts: runPayload['counts'] ?? null,
    series: historySeries(history, riskHistory),
    riskHistory,
    riskAlerts: alertsAt(history, riskHistory, head),
    complexity: payload['complexity'] ?? null,
    decoupling: payload['decoupling'] ?? null,
    riskSummary: payload['riskSummary'] ?? null,
    ...rankings,
    risks: rankings.risks.map((row) => applyHistory(row, instances.get(row.id))),
    windows,
    propagationByWindow: Object.fromEntries(windows.map(({ key }) => [key, view(key)])),
    propagation: view(defaultWindow),
    semantic: semanticView(semanticRaw ?? null),
  }
}
