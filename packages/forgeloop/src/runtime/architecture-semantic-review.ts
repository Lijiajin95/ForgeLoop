import { createHash } from 'node:crypto'
import { asRecord } from '../domain/json.js'
import { architectureCommitSha } from '../records/architecture-metrics.js'
import {
  appendReview,
  reviewHistory,
  reviewKey,
  reviewedMappings,
  type ReviewKey,
  type SemanticReview,
} from '../records/architecture-semantic-reviews.js'
import type { Repository } from '../records/repository.js'
import type { ForgeLoopConfig } from '../config.js'
import { libraryVersionAt } from './library-versions.js'
import {
  analyzeSemanticMapping,
  type LibraryEntrySnapshot,
} from '../domain/architecture-semantic-mapping.js'

type Context = Pick<ForgeLoopConfig, 'project' | 'recordsRoot'>
type Payload = Record<string, unknown>

function field(value: unknown, max = 240) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\r\n\t]/.test(value))
    throw new Error('复核字段为空或无效')
  return value.trim()
}

function citation(raw: unknown): ReviewKey[] {
  const item = asRecord(raw)
  const source = asRecord(item?.['from'])
  const file = asRecord(item?.['to'])
  const evidence = item?.['evidence']
  if (source?.['kind'] !== 'requirement' || file?.['kind'] !== 'file' || !Array.isArray(evidence))
    return []
  for (const line of evidence) {
    if (typeof line !== 'string') continue
    const match = /^library:([a-z0-9._-]+)@(\d+)#([a-f0-9]{64})$/.exec(line)
    if (match && source['id'] === match[1] && typeof file['path'] === 'string')
      return [
        {
          id: String(match[1]),
          version: Number(match[2]),
          digest: String(match[3]),
          path: file['path'],
        },
      ]
  }
  return []
}

function currentEntry(repo: Repository, context: Context, key: ReviewKey, now: string) {
  const library = repo.libraryStore
  const row = library.byId(key.id)
  if (!row || row.missing || row.status === 'superseded') return 'stale'
  const value = libraryVersionAt({
    library,
    recordsRoot: context.recordsRoot,
    row,
    cutoff: Date.parse(now),
  })
  if (typeof value === 'string' || value.version !== key.version || value.digest !== key.digest)
    return 'stale'
  return value.confirmed ? 'confirmed' : 'draft'
}

function reviewedKeys(raw: unknown, history: readonly SemanticReview[]) {
  const proof = new Set<unknown>()
  if (Array.isArray(raw)) {
    for (const row of raw) {
      const evidence = asRecord(row)?.['evidence']
      if (Array.isArray(evidence)) for (const value of evidence) proof.add(value)
    }
  }
  return history
    .filter((row) => proof.has('manual:review:' + row.revision + '@' + row.commit))
    .map(({ id, version, digest, path }) => ({ id, version, digest, path }))
}

function candidatesAt(repo: Repository, context: Context, commit: string, now: string) {
  const snapshot = asRecord(repo.architectureP1.semanticMapping(context.project, commit))
  const mappings = asRecord(snapshot?.['mappings'])
  const candidates = mappings?.['gitHistoryCandidates']
  const paths = snapshot?.['productionFiles']
  if (!Array.isArray(candidates) || !Array.isArray(paths)) throw new Error('所选提交缺少语义快照')
  const production = paths.filter((path: unknown): path is string => typeof path === 'string')
  const history = reviewHistory(repo.libraryStore.db.handle, context.project, now)
  const inherited = reviewedKeys(mappings?.['confirmedFormal'], history)
  const existing = new Set(inherited.map(reviewKey))
  const latest = new Map(
    history
      .filter((row) => row.commit === commit || existing.has(reviewKey(row)))
      .map((row) => [reviewKey(row), row]),
  )
  const keys = new Map<string, { key: ReviewKey; raw: unknown }>()
  for (const raw of candidates)
    for (const key of citation(raw)) keys.set(reviewKey(key), { key, raw })
  for (const key of inherited) keys.set(reviewKey(key), { key, raw: key })
  const items = [...keys.values()].map(({ key, raw }) => {
    const digest = createHash('sha256')
      .update(JSON.stringify([context.project, commit, raw]))
      .digest('hex')
    const status = currentEntry(repo, context, key, now)
    const decision = latest.get(reviewKey(key))
    const ruleEligible =
      status === 'confirmed' && repo.libraryStore.version(key.id, key.version)?.domain === 'rule'
    return { digest, status, key, decision, ruleEligible }
  })
  return { production, items }
}

type Selection = ReturnType<typeof candidatesAt>

function describeCandidate({
  key,
  digest,
  status,
  decision,
  ruleEligible,
}: Selection['items'][number]) {
  const state = decision ?? {
    action: 'pending',
    revision: 0,
    target: key.path,
    capability: '',
    component: '',
    reason: '',
    reviewedAt: null,
    ruleImplementation: false,
  }
  return {
    digest,
    status,
    id: key.id,
    ruleEligible,
    ruleImplementation: state.ruleImplementation === true,
    ruleAttribution: decision?.ruleAttribution === true,
    path: key.path,
    version: key.version,
    action: state.action,
    revision: state.revision,
    target: state.target,
    capability: state.capability,
    component: state.component,
    reason: state.reason,
    reviewedAt: state.reviewedAt,
  }
}

function multiFileRules(active: readonly SemanticReview[]) {
  const rules = new Map<string, Set<string>>()
  for (const review of active) {
    if (review.ruleImplementation !== true) continue
    const paths = rules.get(review.id) ?? new Set<string>()
    paths.add(review.target)
    rules.set(review.id, paths)
  }
  return [...rules.values()].filter((paths) => paths.size > 1).length
}

function readback(snapshot: Selection) {
  const active: SemanticReview[] = []
  const entries: LibraryEntrySnapshot[] = []
  const candidates = snapshot.items.map((item) => {
    const { key, status, decision } = item
    if (status === 'confirmed' && decision?.action === 'confirm') {
      active.push(decision)
      entries.push({
        id: key.id,
        status: 'confirmed',
        versions: [{ version: key.version, status: 'confirmed' }],
      })
    }
    return describeCandidate(item)
  })
  const formal = analyzeSemanticMapping({
    library: [...new Map(entries.map((e) => [e.id, e])).values()],
    mappings: active.flatMap(reviewedMappings),
    productionFiles: snapshot.production,
  }).formal
  return {
    candidates,
    confirmed: active.length,
    multiFileRules: multiFileRules(active),
    componentsPerCapability: formal.summary.componentsPerCapability.value,
    capabilitiesPerComponent: formal.summary.capabilitiesPerComponent.value,
  }
}

const allowed = new Set([
  'endpoint',
  'sessionId',
  'commit',
  'action',
  'digest',
  'revision',
  'target',
  'capability',
  'component',
  'reason',
  'ruleImplementation',
  'ruleAttribution',
])

function implementationRole(body: Payload, candidate: Selection['items'][number]) {
  const direct = body['ruleAttribution']
  if (direct !== undefined && (direct !== true || body['ruleImplementation'] !== true))
    throw new Error('直接归属需要同时确认规则实现')
  if (body['ruleImplementation'] === undefined) return {}
  if (
    body['ruleImplementation'] !== true ||
    body['action'] !== 'confirm' ||
    !candidate.ruleEligible
  )
    throw new Error('只能将已确认版本的规则条目标记为规则实现')
  return {
    ruleImplementation: true as const,
    ...(direct === true ? { ruleAttribution: true as const } : {}),
  }
}

function addDecision(
  input: { repo: Repository; context: Context; commit: string; now: string },
  body: Payload,
  snapshot: Selection,
  sessionId: string,
) {
  const { repo, context, commit, now } = input
  const candidate = snapshot.items.find((item) => item.digest === body['digest'])
  if (!candidate || candidate.status === 'stale')
    throw new Error('候选或条目版本已变化，请重新评估')
  if ((candidate.decision?.revision ?? 0) !== body['revision'])
    throw new Error('复核状态已变化，请刷新后重试')
  const action = body['action']
  if (action !== 'confirm' && action !== 'reject') throw new Error('复核操作无效')
  const accepted = action === 'confirm'
  if (accepted && candidate.status !== 'confirmed')
    throw new Error('只能确认具有有效确认依据的需求版本')
  const target = accepted ? field(body['target'], 1024) : candidate.key.path
  if (
    !snapshot.production.includes(target) ||
    /(?:^|\/)(?:tests?|__tests__|fixtures)\/|\.(?:spec|test)\./.test(target)
  )
    throw new Error('所选版本未收录这个生产文件')
  appendReview(
    repo.libraryStore.db.handle,
    context.project,
    {
      ...candidate.key,
      ...implementationRole(body, candidate),
      commit,
      action,
      target,
      reason: field(body['reason'], 500),
      reviewedAt: now,
      capability: accepted ? field(body['capability']) : '',
      component: accepted ? field(body['component']) : '',
    },
    { candidate: candidate.digest, sessionId },
  )
}

export function reviewSemanticMapping(
  repo: Repository,
  context: Context,
  body: Payload,
  now: string,
) {
  const commit = body['commit']
  const sessionId = field(body['sessionId'])
  if (
    !architectureCommitSha(commit) ||
    !/^[-a-zA-Z0-9._]+$/.test(sessionId) ||
    sessionId === 'unknown-session' ||
    Object.keys(body).some((key) => !allowed.has(key))
  )
    throw new Error('无效的会话、提交或来源')
  const snapshot = () => candidatesAt(repo, context, commit, now)
  if (body['action'] === 'list') return readback(snapshot())
  return repo.libraryStore.db.transaction(() => {
    addDecision({ repo, context, commit, now }, body, snapshot(), sessionId)
    return readback(snapshot())
  })
}
