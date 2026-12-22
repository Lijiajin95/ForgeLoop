import { asRecord } from './json.js'
import {
  observationDefinition,
  type ObservationDefinition,
  type ObservationReading,
  type ObservationScope,
  type ObservationSource,
  type ObservationText,
  type ObservationUnit,
} from './architecture-observation-catalog.js'

export interface ObservationSample {
  readonly id: string
  readonly at: string
  readonly values: Readonly<Record<string, number | null>>
}

export interface ObservationExclusion {
  readonly reason: string
  readonly count: number
}

export interface ObservationBatch {
  readonly metric: string
  readonly cohort: string
  readonly commit?: string
  readonly from: string
  readonly to: string
  readonly source: { readonly kind: ObservationSource; readonly ref: string }
  readonly completeness: 'partial' | 'complete'
  readonly samples: readonly ObservationSample[]
  readonly exclusions?: readonly ObservationExclusion[]
}

export interface ObservationWindow {
  readonly from: string | null
  readonly to: string
  readonly commit: string | null
}

export interface ObservationValue {
  readonly label: ObservationText
  readonly value: number | null
  readonly numerator: number | null
  readonly denominator: number
  readonly unit: ObservationUnit
}

export type ObservationState = 'missing' | 'no-applicable-samples' | 'measured'

export type ObservationCompleteness = 'missing' | 'partial' | 'complete'

export interface ArchitectureObservationView {
  readonly key: string
  readonly scope: ObservationScope
  readonly population: ObservationText
  readonly status: 'missing' | 'partial' | 'measured'
  readonly state: ObservationState
  readonly completeness: ObservationCompleteness
  readonly sources: readonly string[]
  readonly cohort: string | null
  readonly commit: string | null
  readonly from: string | null
  readonly to: string
  readonly samples: number
  readonly exclusions: readonly ObservationExclusion[]
  readonly values: readonly ObservationValue[]
}

const MAX_SAMPLES = 10_000
const MAX_TEXT = 400
const shaPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/

function text(value: unknown, label: string): string {
  if (typeof value === 'string' && value.trim() !== '' && value.length <= MAX_TEXT)
    return value.trim()
  throw new Error('缺少或无效的' + label)
}

function iso(value: unknown, label: string): string {
  const date = Date.parse(text(value, label))
  if (!Number.isFinite(date)) throw new Error('无效的' + label)
  return new Date(date).toISOString()
}

function validNumber(value: unknown): value is number | null {
  return (
    value === null ||
    (typeof value === 'number' &&
      Number.isFinite(value) &&
      value >= 0 &&
      value <= Number.MAX_SAFE_INTEGER)
  )
}

function validateSubset(
  values: Readonly<Record<string, number | null>>,
  reading: ObservationReading,
): void {
  if (reading.unit !== 'ratio' || reading.unbounded === true || reading.denominator === undefined)
    return
  const amount = values[reading.field]
  const base = values[reading.denominator]
  if (amount != null && base != null && amount > base) throw new Error('分子超出有效分母')
}

function sampleOf(
  raw: unknown,
  range: { from: string; to: string },
  definition: ObservationDefinition,
): ObservationSample {
  const row = asRecord(raw)
  const id = text(row?.['id'], '样本身份')
  const at = iso(row?.['at'], '样本时间')
  if (at < range.from || at > range.to) throw new Error('样本不属于证据批次的观察窗口')
  const supplied = asRecord(row?.['values'])
  if (!supplied || Object.keys(supplied).length === 0) throw new Error('样本缺少原始字段')
  const fields = new Set(
    definition.readings.flatMap(({ field, denominator }) =>
      denominator === undefined ? [field] : [field, denominator],
    ),
  )
  const values: Record<string, number | null> = {}
  for (const [key, value] of Object.entries(supplied)) {
    if (!fields.has(key) || !validNumber(value)) throw new Error('无效的样本字段 ' + key)
    values[key] = value
  }
  for (const reading of definition.readings) validateSubset(values, reading)
  return { id, at, values }
}

function sourceOf(raw: unknown, definition: ObservationDefinition): ObservationBatch['source'] {
  const row = asRecord(raw)
  const kind = definition.sources.find((candidate) => candidate === row?.['kind'])
  if (!kind) throw new Error('该来源无法用于本指标的观察对象')
  return { kind, ref: text(row?.['ref'], '原始记录来源') }
}

function batchCommit(raw: unknown, scope: ObservationScope): string | undefined {
  if (typeof raw === 'string' && shaPattern.test(raw)) return raw
  if (scope === 'commit' || raw !== undefined) throw new Error('提交观测需要完整的 Git SHA')
  return undefined
}

export function observationBatchOf(raw: unknown): ObservationBatch {
  const row = asRecord(raw)
  if (!row) throw new Error('观察批次必须是对象')
  const metric = text(row['metric'], '指标键')
  const definition = observationDefinition(metric)
  if (!definition) throw new Error('未登记的架构指标 ' + metric)
  const range = { from: iso(row['from'], '起始时间'), to: iso(row['to'], '结束时间') }
  if (range.from > range.to) throw new Error('观察窗口的起始时间晚于结束时间')
  const exclusions = exclusionsOf(row['exclusions'])
  const sampleList = row['samples']
  if (
    !Array.isArray(sampleList) ||
    sampleList.length > MAX_SAMPLES ||
    (sampleList.length === 0 && exclusions.length === 0)
  ) {
    throw new Error('观察证据批次的样本数应为 1–' + MAX_SAMPLES)
  }
  const samples = sampleList.map((sample: unknown) => sampleOf(sample, range, definition))
  if (new Set(samples.map(({ id }) => id)).size !== samples.length) {
    throw new Error('同一批次包含重复样本身份')
  }
  const completeness = row['completeness']
  if (completeness !== 'complete' && completeness !== 'partial')
    throw new Error('需注明样本覆盖范围')
  const commit = batchCommit(row['commit'], definition.scope)
  return {
    metric,
    cohort: text(row['cohort'], '观察组身份'),
    ...(commit === undefined ? {} : { commit }),
    ...range,
    source: sourceOf(row['source'], definition),
    completeness,
    samples,
    ...(exclusions.length === 0 ? {} : { exclusions }),
  }
}

function exclusionsOf(raw: unknown): readonly ObservationExclusion[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > 64) throw new Error('排除原因必须是数组且不超过 64 项')
  const result: ObservationExclusion[] = []
  for (const value of raw) {
    const item = asRecord(value)
    const reason = item?.['reason']
    const count = item?.['count']
    if (
      typeof reason !== 'string' ||
      reason.trim() === '' ||
      reason.length > MAX_TEXT ||
      typeof count !== 'number' ||
      !Number.isSafeInteger(count) ||
      count < 0
    ) {
      throw new Error('排除原因需要非空原因和有效数量')
    }
    result.push({ reason: reason.trim(), count })
  }
  return result
}

function scalarValue(kind: ObservationReading['kind'], values: readonly number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((left, right) => left - right)
  const total = () => sorted.reduce((sum, value) => sum + value, 0)
  if (kind === 'sum') return total()
  if (kind === 'mean') return total() / sorted.length
  if (kind === 'max') return sorted.at(-1) ?? null
  if (kind === 'p95' || kind === 'p99') {
    return sorted[Math.ceil(sorted.length * (kind === 'p95' ? 0.95 : 0.99)) - 1] ?? null
  }
  const left = sorted[Math.floor((sorted.length - 1) / 2)]
  const right = sorted[Math.floor(sorted.length / 2)]
  return left === undefined || right === undefined ? null : (left + right) / 2
}

function ratioValue(samples: readonly ObservationSample[], field: string, base: string) {
  let numerator = 0
  let denominator = 0
  let known = 0
  for (const { values } of samples) {
    const value = values[field]
    const weight = values[base]
    if (value == null || weight == null) continue
    numerator += value
    denominator += weight
    known += 1
  }
  return {
    value: denominator === 0 ? null : numerator / denominator,
    numerator,
    denominator,
    known,
  }
}

function summarize(reading: ObservationReading, samples: readonly ObservationSample[]) {
  if (reading.denominator !== undefined)
    return ratioValue(samples, reading.field, reading.denominator)
  const values = samples.flatMap(({ values: fields }) => {
    const value = fields[reading.field]
    return value == null ? [] : [value]
  })
  return {
    value: scalarValue(reading.kind, values),
    numerator: null,
    denominator: values.length,
    known: values.length,
  }
}

function missingStatus(
  values: readonly { value: number | null; known: number }[],
  n: number,
  partial: boolean,
) {
  if (values.every(({ value }) => value === null)) return 'missing'
  return partial || values.some(({ value, known }) => value === null || known !== n)
    ? 'partial'
    : 'measured'
}

function observationState(
  batches: readonly ObservationBatch[],
  samples: number,
  ranked: readonly { known: number }[],
): ObservationState {
  if (batches.length === 0) return 'missing'
  if (samples === 0 || ranked.every(({ known }) => known === 0)) return 'no-applicable-samples'
  return 'measured'
}

function observationCompleteness(batches: readonly ObservationBatch[]): ObservationCompleteness {
  if (batches.length === 0) return 'missing'
  return batches.some(({ completeness }) => completeness === 'partial') ? 'partial' : 'complete'
}

function exclusionsOfBatches(
  batches: readonly ObservationBatch[],
): readonly ObservationExclusion[] {
  const counts = new Map<string, number>()
  for (const batch of batches) {
    for (const item of batch.exclusions ?? []) {
      counts.set(item.reason, (counts.get(item.reason) ?? 0) + item.count)
    }
  }
  return [...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([reason, count]) => ({ reason, count }))
}

function uniqueSamples(batches: readonly ObservationBatch[]): readonly ObservationSample[] {
  const byId = new Map<string, ObservationSample>()
  for (const batch of batches) {
    for (const sample of batch.samples) {
      if (!byId.has(sample.id)) byId.set(sample.id, sample)
    }
  }
  return [...byId.values()]
}

export function observationView(
  key: string,
  definition: ObservationDefinition,
  requested: ObservationWindow,
  batches: readonly ObservationBatch[],
): ArchitectureObservationView {
  const first = batches[0]
  const samples = uniqueSamples(batches)
  const ranked = definition.readings.map((item) => summarize(item, samples))
  const fixed =
    definition.scope === 'commit' ||
    definition.scope === 'scenario' ||
    definition.scope === 'experiment'
  return {
    key,
    scope: definition.scope,
    population: definition.population,
    status: missingStatus(
      ranked,
      samples.length,
      batches.some(({ completeness }) => completeness === 'partial'),
    ),
    state: observationState(batches, samples.length, ranked),
    completeness: observationCompleteness(batches),
    cohort: first?.cohort ?? null,
    commit: first?.commit ?? (definition.scope === 'commit' ? requested.commit : null),
    sources: [...new Set(batches.map(({ source }) => source.ref))].slice(0, 8),
    from: fixed ? (first?.from ?? null) : requested.from,
    to: fixed ? (first?.to ?? requested.to) : requested.to,
    samples: samples.length,
    exclusions: exclusionsOfBatches(batches),
    values: definition.readings.map(({ label, unit }, i) => ({
      label,
      unit,
      value: ranked[i]?.value ?? null,
      numerator: ranked[i]?.numerator ?? null,
      denominator: ranked[i]?.denominator ?? 0,
    })),
  }
}
