import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { asRecord } from '../domain/json.js'
import { parseLibraryEntry } from '../domain/library.js'
import {
  declaredArchitectureObservations,
  declaredPolicyExceptions,
  type ObservationNode,
} from '../domain/architecture-declarations.js'
import { observationBatchOf, type ObservationBatch } from '../domain/architecture-observations.js'
import type { ArchitectureMetricEvidence } from '../domain/reliability.js'
import type { LibraryEntryRow } from '../records/library-store.js'
import type { Repository } from '../records/repository.js'
import { readProjectDoc } from './project-docs.js'
import { resolveLibraryVersion } from './library-versions.js'
import type { ForgeLoopConfig } from '../config.js'
import { libraryWorkflowEvidence } from '../records/architecture-library-workflow.js'

type Context = Pick<ForgeLoopConfig, 'project' | 'projectPath' | 'recordsRoot'>
type Snapshot = { graph: readonly ObservationNode[]; commit: string; at: string; isHead: boolean }
type Detail = { label: readonly [string, string]; value: string }
type Definition = { ref: string; block: Record<string, unknown> }

function digest(text: string) {
  return createHash('sha256').update(text).digest('hex')
}

function bodyOf(repo: Repository, context: Context, row: LibraryEntryRow) {
  if (repo.libraryStore.latestVersion(row.id) > 0) {
    const resolution = resolveLibraryVersion({
      recordsRoot: context.recordsRoot,
      library: repo.libraryStore,
      row,
    })
    if (!resolution.ok) throw new Error(resolution.issues[0]?.message ?? '版本正文摘要不符')
    const value = resolution.value
    const ref = row.id + '@' + value.currentVersion
    const details = value.issues
      .filter((item) => item.kind !== 'confirmation-metadata-missing')
      .map((item) => item.message)
    return {
      ref,
      sha: value.sha256,
      body: value.entry.body,
      confirmed: value.confirmed,
      issues: details,
    }
  }
  const ref = row.id + '@' + row.entryVersion
  const file = readProjectDoc(context.projectPath, row.path)
  if (!file.ok || file.truncated) throw new Error('缺少版本和可核对的条目正文')
  const entry = parseLibraryEntry(file.content, row.path)
  if (entry.ref || entry.id !== row.id || digest(entry.body) !== row.sha256)
    throw new Error('索引与正文摘要不符')
  return { ref, sha: row.sha256, body: entry.body, confirmed: false, issues: [] }
}

function citedFiles(body: string, nodes: ReadonlySet<string>, workspace: string) {
  const refs = new Map<string, string>()
  for (const match of body.matchAll(/\[git\]\s+([a-f0-9]{40}|[a-f0-9]{64})\s*·\s*([^·\n]+)/g)) {
    for (const path of (match[2] ?? '').split(',').map((value) => value.trim())) {
      if (nodes.has(path) && !/[\r\n\0]/.test(path)) refs.set(match[1] + ':' + path, path)
    }
  }
  if (refs.size === 0) return []
  const result = execFileSync(
    'git',
    ['--no-replace-objects', 'cat-file', '--batch-check=%(objecttype)'],
    {
      cwd: workspace,
      input: [...refs.keys()].join('\n') + '\n',
      encoding: 'utf8',
      timeout: 5000,
      maxBuffer: 1024 * 1024,
    },
  )
    .trimEnd()
    .split('\n')
  return [...refs.entries()].flatMap(([git, path], index) =>
    result[index] === 'blob' ? [{ git, path }] : [],
  )
}

function blocks(body: string) {
  const results = []
  for (const match of body.matchAll(
    /^```forgeloop-architecture[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/gm,
  )) {
    const block = asRecord(JSON.parse(match[1] ?? ''))
    if (!block || typeof block['commit'] !== 'string') throw new Error('度量声明缺少提交')
    results.push(block)
  }
  return results
}

function readDeclarations(
  repo: Repository,
  context: Context,
  nodes: ReadonlySet<string>,
  commit: string,
) {
  const details: Detail[] = []
  const definitions: Definition[] = []
  const candidates = new Map<string, Set<string>>()
  const confirmed = new Map<string, string>()
  let readable = 0
  let cited = 0
  let missing = 0
  for (const row of repo.libraryStore.list()) {
    if (row.missing) {
      missing++
      continue
    }
    if (row.status === 'superseded') continue
    try {
      const entry = bodyOf(repo, context, row)
      readable++
      if (entry.confirmed) confirmed.set(entry.ref, entry.sha)
      const identity = entry.ref + ' · SHA256 ' + entry.sha
      for (const issue of entry.issues) {
        details.push({
          label: [entry.ref + ' · 版本核对', entry.ref + ' · version check'],
          value: issue,
        })
      }
      const citations = citedFiles(entry.body, nodes, context.projectPath)
      const declared = blocks(entry.body)
      if (citations.length) {
        cited++
        for (const citation of citations) {
          const refs = candidates.get(citation.path) ?? new Set<string>()
          refs.add(entry.ref)
          candidates.set(citation.path, refs)
        }
      }
      if (citations.length)
        details.push({
          label: [entry.ref + ' · 待复核的源码引用', entry.ref + ' · cited source candidates'],
          value: identity + ' · ' + citations.map((citation) => citation.git).join(' / '),
        })
      for (const block of declared) {
        if (block['commit'] !== commit) continue
        if (entry.confirmed) definitions.push({ ref: identity, block })
        else
          details.push({
            label: [entry.ref, entry.ref],
            value: '候选 · 需要已确认的版本正文 / Confirmed version required',
          })
      }
    } catch (error) {
      details.push({
        label: [row.id, row.id],
        value: error instanceof Error ? error.message : '条目不可用',
      })
    }
  }
  return { details, definitions, confirmed, missing, readable, cited, candidates }
}

function validComponents(
  raw: unknown,
  confirmed: ReadonlyMap<string, string>,
  known: ReadonlySet<string>,
) {
  if (!Array.isArray(raw) || !raw.length) return false
  return raw.every((item: unknown) => {
    const component = asRecord(item)
    const capabilities: unknown = component?.['capabilities']
    const files: unknown = component?.['files']
    return (
      Array.isArray(capabilities) &&
      capabilities.length > 0 &&
      capabilities.every((ref: unknown) => typeof ref === 'string' && confirmed.has(ref)) &&
      Array.isArray(files) &&
      files.length > 0 &&
      files.every((file: unknown) => typeof file === 'string' && known.has(file))
    )
  })
}

function productionPaths(graph: readonly ObservationNode[]) {
  return new Set(
    graph
      .map((node) => node.path)
      .filter(
        (path) =>
          !/(?:^|\/)(?:tests?|__tests__|fixtures)(?:\/)|\.(?:test|spec)\.[^/]+$/i.test(path),
      ),
  )
}
function validWeights(input: unknown, known: ReadonlySet<string>) {
  const weights = asRecord(input)
  return (
    weights !== undefined &&
    Object.entries(weights).every(
      ([path, v]) =>
        known.has(path) && typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1_000_000,
    )
  )
}
function capabilityDetails(input: unknown, confirmed: ReadonlyMap<string, string>): Detail[] {
  const refs = new Set<string>()
  for (const component of Array.isArray(input) ? input : []) {
    const capabilities = asRecord(component)?.['capabilities']
    if (Array.isArray(capabilities))
      for (const cap of capabilities) if (typeof cap === 'string') refs.add(cap)
  }
  return [...refs].map((cap) => ({ label: [cap, cap], value: 'SHA256 ' + confirmed.get(cap) }))
}
function validDeclaredInput(
  key: string,
  input: unknown,
  confirmed: ReadonlyMap<string, string>,
  known: ReadonlySet<string>,
) {
  if (key === 'components') return validComponents(input, confirmed, known)
  if (key === 'weights') return validWeights(input, known)
  return true
}

function collectDefinitions(ctx: ReturnType<typeof readDeclarations>, snapshot: Snapshot) {
  const { graph, commit, at, isHead } = snapshot
  const batches: ObservationBatch[] = []
  const known = productionPaths(graph)
  const schema = {
    components: 'semantic-cohesion',
    weights: 'weighted-propagation',
    designModules: 'decoupling-level',
    exceptions: 'policy-exceptions',
  } as const
  let components: unknown
  let componentRef = ''
  for (const [key, metric] of Object.entries(schema)) {
    const entries = ctx.definitions.filter(({ block }) => Object.hasOwn(block, key))
    const entry = entries[0]
    if (!entry || (key === 'exceptions' && !isHead)) continue
    if (entries.length > 1) {
      ctx.details.push({
        label: [metric, metric],
        value: '同一提交有多个口径，请合并该项声明 / Conflicting definitions for this commit',
      })
      continue
    }
    const input = entry.block[key]
    const eligible = validDeclaredInput(key, input, ctx.confirmed, known)
    const observed =
      key === 'exceptions'
        ? declaredPolicyExceptions(entry.block, at)
        : declaredArchitectureObservations(graph, { revision: entry.ref, [key]: input })
    const result = observed.find((item) => item.metric === metric)
    if (
      !eligible ||
      !result ||
      (key === 'exceptions' && Array.isArray(input) && result.values.length !== input.length)
    ) {
      ctx.details.push({
        label: [metric, metric],
        value: entry.ref + ' · 缺少有效映射、版本、样本或完整分区 / Ineligible definition',
      })
      continue
    }
    if (key === 'components') {
      components = input
      componentRef = entry.ref
      ctx.details.push(...capabilityDetails(input, ctx.confirmed))
    }
    ctx.details.push({ label: [metric, metric], value: entry.ref + ' · ' + JSON.stringify(input) })
    batches.push({
      metric,
      cohort: '需求库 / ' + metric,
      commit,
      from: at,
      to: at,
      source: { kind: 'contract', ref: 'Library / ' + entry.ref },
      completeness: 'partial',
      samples: result.values.map((sample) => ({ ...sample, at })),
    })
  }
  return { batches, components, componentRef }
}

function mappingDraft(
  graph: readonly ObservationNode[],
  citations: ReadonlyMap<string, Set<string>>,
  commit: string,
) {
  const components = new Map<string, { files: string[]; capabilities: Set<string> }>()
  for (const { path, layer } of graph) {
    const refs = citations.get(path)
    if (!refs) continue
    const component = components.get(layer) ?? { files: [], capabilities: new Set<string>() }
    component.files.push(path)
    for (const ref of refs) component.capabilities.add(ref)
    components.set(layer, component)
  }
  return {
    commit,
    components: [...components.entries()].map(([id, { files, capabilities }]) => ({
      id,
      files: files.sort(),
      publicFiles: [],
      capabilities: [...capabilities].sort(),
    })),
  }
}

export function libraryArchitectureEvidence(repo: Repository, config: Context, snapshot: Snapshot) {
  const { commit, at, graph } = snapshot
  const library = readDeclarations(repo, config, productionPaths(graph), commit)
  const { batches, components, componentRef } = collectDefinitions(library, snapshot)
  batches.push(
    ...libraryWorkflowEvidence(
      repo.architectureObservations.db,
      { project: config.project, commit, at },
      { definitions: library.definitions, components, componentRef },
    ),
  )
  for (const def of library.definitions) {
    for (const [field, metric] of [
      ['taskCosts', 'change-burden-debt'],
      ['releases', 'coordinated-release'],
    ] as const) {
      const declared = def.block[field]
      if (!Array.isArray(declared)) continue
      const n =
        batches.find(
          (batch) => batch.metric === metric && batch.source.ref === 'Library / ' + def.ref,
        )?.samples.length ?? 0
      library.details.push({
        label: [metric, metric],
        value:
          def.ref +
          ' · ' +
          n +
          '/' +
          declared.length +
          ' 与业务记录匹配 / matched · ' +
          JSON.stringify(declared),
      })
    }
  }
  if (library.candidates.size) {
    const draft = mappingDraft(graph, library.candidates, commit)
    library.details.push({
      label: ['按架构层生成的候选映射', 'Suggested component mapping'],
      value: '```forgeloop-architecture\n' + JSON.stringify(draft, null, 2) + '\n```',
    })
  }
  const eligible = batches.flatMap((batch) => {
    try {
      return [observationBatchOf(batch)]
    } catch (error) {
      library.details.push({
        label: [batch.metric, batch.metric],
        value: error instanceof Error ? error.message : '无效的度量样本',
      })
      return []
    }
  })
  const review: ArchitectureMetricEvidence = {
    status: 'partial',
    source: 'SQLite / library_entries + library_entry_versions',
    summary: [
      '可读条目中有当前源码引用 ' +
        library.cited +
        '/' +
        library.readable +
        '，已核验的确认版本 ' +
        library.confirmed.size +
        ' 项，匹配本提交的度量声明 ' +
        library.definitions.length +
        ' 份，索引标为缺失 ' +
        library.missing +
        ' 项。',
      library.cited +
        '/' +
        library.readable +
        ' readable entries cite source paths in this commit, ' +
        library.confirmed.size +
        ' verified confirmed versions, ' +
        library.definitions.length +
        ' declarations for this commit, ' +
        library.missing +
        ' missing index entries.',
    ],
    values: library.details,
  }
  return { batches: eligible, review }
}

export function observationGraph(raw: unknown): ObservationNode[] {
  if (!Array.isArray(raw)) return []
  return raw.map((item: unknown) => {
    const row = asRecord(item)
    const path = row?.['path'],
      layer = row?.['layer'],
      dependsOn = row?.['dependsOn']
    if (
      typeof path !== 'string' ||
      typeof layer !== 'string' ||
      !Array.isArray(dependsOn) ||
      !dependsOn.every((node: unknown): node is string => typeof node === 'string')
    )
      throw new Error('无效的提交依赖图')
    return { path, layer, dependsOn }
  })
}
