import type { DatabaseSync } from 'node:sqlite'
import { asRecord } from '../domain/json.js'
import type {
  ObservationBatch,
  ObservationExclusion,
  ObservationSample,
} from '../domain/architecture-observations.js'
import { taskEvidenceChains, type TaskEvidenceChain } from './architecture-evidence-chain.js'

type Definition = { ref: string; block: Record<string, unknown> }
type Selection = { project: string; commit: string; at: string }

function countExclusions(reasons: Iterable<string>): ObservationExclusion[] {
  const counts = new Map<string, number>()
  for (const reason of reasons) counts.set(reason, (counts.get(reason) ?? 0) + 1)
  return [...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([reason, count]) => ({ reason, count }))
}

type BatchInput = {
  readonly metric: string
  readonly ref: string
  readonly selection: Selection
  readonly samples: readonly ObservationSample[]
  readonly exclusions?: readonly ObservationExclusion[]
}

function batch(input: BatchInput): ObservationBatch[] {
  const exclusions = input.exclusions ?? []
  const samples = input.samples
    .filter((sample) => sample.at <= input.selection.at)
    .sort((a, b) => a.at.localeCompare(b.at))
  if (samples.length === 0 && exclusions.length === 0) return []
  if (new Set(samples.map((sample) => sample.id)).size !== samples.length) return []
  return [
    {
      metric: input.metric,
      cohort: '需求库 / ' + input.metric,
      source: { kind: 'workflow', ref: 'Library / ' + input.ref },
      commit: input.selection.commit,
      from: samples.at(0)?.at ?? input.selection.at,
      to: samples.at(-1)?.at ?? input.selection.at,
      completeness: 'partial',
      samples,
      ...(exclusions.length === 0 ? {} : { exclusions }),
    },
  ]
}

function ownershipOf(components: unknown) {
  const ownership = new Map<string, string>()
  if (!Array.isArray(components)) return ownership
  for (const value of components) {
    const item = asRecord(value)
    if (typeof item?.['id'] !== 'string' || !Array.isArray(item['files'])) continue
    for (const file of item['files']) if (typeof file === 'string') ownership.set(file, item['id'])
  }
  return ownership
}

function impactEvidence(
  chains: readonly TaskEvidenceChain[],
  components: unknown,
): { samples: ObservationSample[]; exclusions: ObservationExclusion[] } {
  const ownership = ownershipOf(components)
  if (ownership.size === 0) return { samples: [], exclusions: [] }
  const samples: ObservationSample[] = []
  const reasons: string[] = []
  for (const chain of chains) {
    if (chain.reasons.length > 0) {
      reasons.push(...chain.reasons)
      continue
    }
    const files =
      chain.files.length > 0 ? chain.files : chain.singleTaskDirect ? chain.commitFiles : []
    if (files.length === 0) {
      reasons.push('task-files-unrecorded')
      continue
    }
    if (!files.every((file) => ownership.has(file))) {
      reasons.push('unmapped-task-files')
      continue
    }
    const n = new Set(files.map((file) => ownership.get(file))).size
    samples.push({
      id: chain.id,
      at: chain.at,
      values: {
        components: n,
        eligible: 1,
        cross: Number(n > 1),
        touchedFiles: new Set(files).size,
      },
    })
  }
  return { samples, exclusions: countExclusions(reasons) }
}

function validDuration(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max
}

function validCostDeclaration(
  item: Record<string, unknown> | undefined,
): item is Record<string, unknown> {
  return (
    item !== undefined &&
    typeof item['reason'] === 'string' &&
    item['reason'].trim() !== '' &&
    typeof item['requirement'] === 'string' &&
    typeof item['planVersion'] === 'number' &&
    typeof item['task'] === 'string'
  )
}

function costSample(
  chain: TaskEvidenceChain,
  item: Record<string, unknown>,
  cutoff: string,
): { readonly sample?: ObservationSample; readonly reason?: string } {
  const seconds = chain.runSeconds
  const rework = item['reworkMs']
  const debt = item['debtMs']
  if (
    seconds === null ||
    seconds <= 0 ||
    !validDuration(rework, seconds * 1000) ||
    (debt !== undefined && !validDuration(debt, rework))
  )
    return { reason: 'invalid-rework-duration' }
  const at = chain.runAt ?? chain.at
  if (at > cutoff) return { reason: 'cost-after-window' }
  return {
    sample: {
      id: chain.id,
      at,
      values: {
        totalMs: seconds * 1000,
        reworkMs: rework,
        ...(typeof debt === 'number' ? { debtMs: debt } : {}),
      },
    },
  }
}

function costs(
  linked: readonly TaskEvidenceChain[],
  all: readonly TaskEvidenceChain[],
  raw: unknown,
  cutoff: string,
): { samples: ObservationSample[]; exclusions: ObservationExclusion[] } {
  if (!Array.isArray(raw)) return { samples: [], exclusions: [] }
  const linkedById = new Map(linked.map((chain) => [chain.id, chain]))
  const allById = new Map(all.map((chain) => [chain.id, chain]))
  const samples: ObservationSample[] = []
  const reasons: string[] = []
  const seen = new Set<string>()
  for (const value of raw) {
    const item = asRecord(value)
    if (!validCostDeclaration(item)) {
      reasons.push('invalid-cost-declaration')
      continue
    }
    const id = item['requirement'] + '/' + String(item['planVersion']) + '/' + item['task']
    const chain = linkedById.get(id)
    if (chain === undefined) {
      reasons.push(allById.has(id) ? 'unlinked-task' : 'unknown-task')
      continue
    }
    if (seen.has(id)) {
      reasons.push('duplicate-cost-declaration')
      continue
    }
    seen.add(id)
    const outcome = costSample(chain, item, cutoff)
    if (outcome.reason !== undefined) {
      reasons.push(outcome.reason)
      continue
    }
    if (outcome.sample !== undefined) samples.push(outcome.sample)
  }
  return { samples, exclusions: countExclusions(reasons) }
}

function releaseEntry(value: unknown) {
  const item = asRecord(value),
    units = asRecord(item?.['units']),
    required = item?.['requiredTogether']
  if (
    !units ||
    typeof required !== 'boolean' ||
    typeof item?.['requirement'] !== 'string' ||
    typeof item['reason'] !== 'string' ||
    !item['reason'].trim()
  )
    return undefined
  const intents = Object.values(units)
  if (
    !intents.length ||
    (required && intents.length < 2) ||
    new Set(intents).size !== intents.length
  )
    return undefined
  return { intents, required, requirement: item['requirement'] }
}
function releases(db: DatabaseSync, project: string, commit: string, raw: unknown) {
  if (!Array.isArray(raw)) return []
  const verify =
    db.prepare(`SELECT i.updated_at,i.requirement_id,i.artifact_sha256 FROM deployment_intents i
    WHERE i.project=? AND i.intent_id=? AND i.state='verified' AND EXISTS (
      SELECT 1 FROM requirement_installable_deliveries d WHERE d.req_id=i.requirement_id AND d.project=i.project
        AND d.artifact_sha256=i.artifact_sha256 AND d.commit_sha=?)`)
  const seen = new Set<string>()
  return raw.flatMap((value: unknown) => {
    const entry = releaseEntry(value)
    if (!entry) return []
    const { intents, requirement, required } = entry
    const times: string[] = []
    const artifacts = new Set<string>()
    for (const intent of intents) {
      if (typeof intent !== 'string' || seen.has(intent)) return []
      const row = verify.get(project, intent, commit)
      if (
        !row ||
        row['requirement_id'] !== requirement ||
        typeof row['updated_at'] !== 'string' ||
        typeof row['artifact_sha256'] !== 'string'
      )
        return []
      times.push(row['updated_at'])
      artifacts.add(row['artifact_sha256'])
    }
    if (required && artifacts.size < 2) return []
    for (const intent of intents) seen.add(String(intent))
    const last = times.sort().at(-1)
    if (last === undefined) return []
    return [
      {
        id: JSON.stringify(intents.sort()),
        at: last,
        values: {
          coordinated: Number(required),
          releases: 1,
        },
      },
    ]
  })
}

export function libraryWorkflowEvidence(
  db: DatabaseSync,
  selection: Selection,
  binding: { definitions: readonly Definition[]; components: unknown; componentRef: string },
) {
  const { project, commit } = selection
  const { definitions, components, componentRef } = binding
  if (!definitions.length) return []
  const all = taskEvidenceChains(db, { project, from: null, to: selection.at })
  const linked = all.filter((chain) => chain.commitSha === commit)
  const batches: ObservationBatch[] = []
  const impact = impactEvidence(linked, components)
  batches.push(
    ...batch({
      metric: 'task-impact',
      ref: componentRef,
      selection,
      samples: impact.samples,
      exclusions: impact.exclusions,
    }),
  )
  for (const [key, metric] of [
    ['taskCosts', 'change-burden-debt'],
    ['releases', 'coordinated-release'],
  ] as const) {
    const matches = definitions.filter((definition) => Object.hasOwn(definition.block, key))
    const match = matches[0]
    if (!match || matches.length !== 1) continue
    if (key === 'taskCosts') {
      const outcome = costs(linked, all, match.block[key], selection.at)
      batches.push(
        ...batch({
          metric,
          ref: match.ref,
          selection,
          samples: outcome.samples,
          exclusions: outcome.exclusions,
        }),
      )
    } else {
      batches.push(
        ...batch({
          metric,
          ref: match.ref,
          selection,
          samples: releases(db, project, commit, match.block[key]).filter(
            (sample) => sample.at <= selection.at,
          ),
        }),
      )
    }
  }
  return batches
}
