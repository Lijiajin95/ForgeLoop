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
type Definition = { id: string; ref: string; block: Record<string, unknown> }
type VersionBinding = {
  readonly id: string
  readonly ref: string
  readonly sha256: string
  readonly version: number
  readonly latestEditedVersion: number
  readonly latestConfirmedVersion: number
  readonly pendingVersion: number
  readonly status: string
  readonly confirmed: boolean
  readonly confirmationBasis: string
}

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
    const details = value.issues.map((item) => item.message)
    return {
      id: row.id,
      ref,
      sha: value.sha256,
      body: value.entry.body,
      confirmed: value.confirmed,
      issues: details,
      status: value.entry.status,
      currentVersion: value.currentVersion,
      latestEditedVersion: value.latestEditedVersion,
      latestConfirmedVersion: value.latestConfirmedVersion,
      pendingVersion: value.pendingVersion,
      confirmedVersions: value.confirmedVersions,
      confirmationBasis: value.confirmationBasis,
    }
  }
  const ref = row.id + '@' + row.entryVersion
  const file = readProjectDoc(context.projectPath, row.path)
  if (!file.ok || file.truncated) throw new Error('缺少版本和可核对的条目正文')
  const entry = parseLibraryEntry(file.content, row.path)
  if (entry.ref || entry.id !== row.id || digest(entry.body) !== row.sha256)
    throw new Error('索引与正文摘要不符')
  return {
    id: row.id,
    ref,
    sha: row.sha256,
    body: entry.body,
    confirmed: false,
    issues: [],
    status: entry.status,
    currentVersion: row.entryVersion,
    latestEditedVersion: row.entryVersion,
    latestConfirmedVersion: 0,
    pendingVersion: 0,
    confirmedVersions: [],
    confirmationBasis: '',
  }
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

function shortCommit(commit: string): string {
  return commit.slice(0, 8)
}

function mappingFiles(block: Record<string, unknown>): string[] {
  const components = block['components']
  if (!Array.isArray(components)) return []
  return components.flatMap((item: unknown) => {
    const files = asRecord(item)?.['files']
    return Array.isArray(files)
      ? files.filter((file: unknown): file is string => typeof file === 'string')
      : []
  })
}

function renamedFiles(workspace: string, from: string, to: string): Map<string, string> {
  try {
    const output = execFileSync(
      'git',
      [
        '--no-replace-objects',
        'diff',
        '--name-status',
        '-z',
        '-M',
        '--no-ext-diff',
        '--no-textconv',
        from,
        to,
      ],
      {
        cwd: workspace,
        encoding: 'utf8',
        timeout: 5000,
        maxBuffer: 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    const tokens = output.split('\0')
    const renames = new Map<string, string>()
    for (let index = 0; index + 2 < tokens.length;) {
      const status = tokens[index] ?? ''
      if (status.startsWith('R') || status.startsWith('C')) {
        renames.set(tokens[index + 1] ?? '', tokens[index + 2] ?? '')
        index += 3
      } else {
        index += 2
      }
    }
    return renames
  } catch {
    return new Map()
  }
}

function staleMappingDetail(input: {
  readonly entryRef: string
  readonly block: Record<string, unknown>
  readonly commit: string
  readonly nodes: ReadonlySet<string>
  readonly workspace: string
  readonly renames: Map<string, string>
}): Detail | null {
  const { entryRef, block, commit, nodes, renames } = input
  const declaredCommit = block['commit']
  if (typeof declaredCommit !== 'string') return null
  const missing = mappingFiles(block).filter((file) => !nodes.has(file))
  if (missing.length === 0) return null
  const renamed = missing.flatMap((file) => {
    const target = renames.get(file)
    return target === undefined ? [] : [file + ' → ' + target]
  })
  const target = shortCommit(commit)
  return {
    label: [entryRef + ' · 已失效映射', entryRef + ' · stale mapping'],
    value:
      '声明适用于提交 ' +
      shortCommit(declaredCommit) +
      '；当前提交 ' +
      target +
      ' 缺少文件：' +
      missing.join('、') +
      (renamed.length === 0 ? '' : '；已重命名：' + renamed.join('、')) +
      ' / declared for ' +
      shortCommit(declaredCommit) +
      '; missing in this commit ' +
      target +
      ': ' +
      missing.join(', ') +
      (renamed.length === 0 ? '' : '; renamed: ' + renamed.join(', ')),
  }
}

type DeclarationEntry = Awaited<ReturnType<typeof bodyOf>>

function declarationBlocks(input: {
  readonly entry: DeclarationEntry
  readonly commit: string
  readonly nodes: ReadonlySet<string>
  readonly workspace: string
  readonly renames: Map<string, Map<string, string>>
}): { readonly definitions: Definition[]; readonly details: Detail[] } {
  const { entry, commit, nodes, workspace, renames } = input
  const identity = entry.ref + ' · SHA256 ' + entry.sha
  const definitions: Definition[] = []
  const details: Detail[] = []
  for (const block of blocks(entry.body)) {
    if (block['commit'] === commit) {
      if (entry.confirmed) definitions.push({ id: entry.id, ref: identity, block })
      else
        details.push({
          label: [entry.ref, entry.ref],
          value: '候选 · 需要已确认的版本正文 / Confirmed version required',
        })
      continue
    }
    const declaredCommit = block['commit']
    if (typeof declaredCommit !== 'string') continue
    if (!mappingFiles(block).some((file) => !nodes.has(file))) continue
    const key = declaredCommit + '..' + commit
    let renamed = renames.get(key)
    if (renamed === undefined) {
      renamed = renamedFiles(workspace, declaredCommit, commit)
      renames.set(key, renamed)
    }
    const stale = staleMappingDetail({
      entryRef: entry.ref,
      block,
      commit,
      nodes,
      workspace,
      renames: renamed,
    })
    if (stale) details.push(stale)
  }
  return { definitions, details }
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
  const bindings: VersionBinding[] = []
  const renames = new Map<string, Map<string, string>>()
  let readable = 0
  let cited = 0
  let missing = 0
  for (const row of repo.libraryStore.list()) {
    if (row.missing) {
      missing++
      continue
    }
    try {
      const entry = bodyOf(repo, context, row)
      if (entry.status === 'superseded') continue
      readable++
      for (const item of entry.confirmedVersions) {
        confirmed.set(row.id + '@' + item.version, item.sha256)
      }
      if (entry.confirmed) confirmed.set(entry.ref, entry.sha)
      bindings.push({
        id: row.id,
        ref: entry.ref,
        sha256: entry.sha,
        version: entry.currentVersion,
        latestEditedVersion: entry.latestEditedVersion,
        latestConfirmedVersion: entry.latestConfirmedVersion,
        pendingVersion: entry.pendingVersion,
        status: entry.status,
        confirmed: entry.confirmed,
        confirmationBasis: entry.confirmationBasis,
      })
      const identity = entry.ref + ' · SHA256 ' + entry.sha
      for (const issue of entry.issues) {
        details.push({
          label: [entry.ref + ' · 版本核对', entry.ref + ' · version check'],
          value: issue,
        })
      }
      const citations = citedFiles(entry.body, nodes, context.projectPath)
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
      const declared = declarationBlocks({
        entry,
        commit,
        nodes,
        workspace: context.projectPath,
        renames,
      })
      definitions.push(...declared.definitions)
      details.push(...declared.details)
    } catch (error) {
      details.push({
        label: [row.id, row.id],
        value: error instanceof Error ? error.message : '条目不可用',
      })
    }
  }
  return { details, definitions, confirmed, bindings, missing, readable, cited, candidates }
}

function stringList(raw: unknown, allowEmpty: boolean): string[] | null {
  if (!Array.isArray(raw)) return null
  if (!allowEmpty && raw.length === 0) return null
  const values: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || item.trim() === '' || values.includes(item)) return null
    values.push(item)
  }
  return values
}

function componentProblems(
  raw: unknown,
  confirmed: ReadonlyMap<string, string>,
  known: ReadonlySet<string>,
): string[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return ['缺少 components 声明 / components declaration required']
  }
  const problems = new Set<string>()
  const ids = new Set<string>()
  const claimed = new Set<string>()
  for (const item of raw) {
    const component = asRecord(item)
    if (!component) {
      problems.add('组件声明必须是对象 / component must be an object')
      continue
    }
    for (const problem of componentProblemsOf({ component, confirmed, known, ids, claimed }))
      problems.add(problem)
  }
  return [...problems]
}

function componentProblemsOf(input: {
  readonly component: Record<string, unknown>
  readonly confirmed: ReadonlyMap<string, string>
  readonly known: ReadonlySet<string>
  readonly ids: Set<string>
  readonly claimed: Set<string>
}): string[] {
  const { component, confirmed, known, ids, claimed } = input
  const problems: string[] = []
  const id = component['id']
  if (typeof id !== 'string' || id.trim() === '' || ids.has(id)) {
    problems.push('组件 id 缺失或重复 / missing or duplicate component id')
  } else {
    ids.add(id)
  }
  const capabilities = stringList(component['capabilities'], false)
  if (capabilities === null) {
    problems.push('组件能力声明无效 / invalid component capabilities')
  } else {
    for (const ref of capabilities) {
      if (!confirmed.has(ref)) {
        problems.push('能力引用未确认或版本不存在：' + ref + ' / unconfirmed capability reference')
      }
    }
  }
  const files = stringList(component['files'], false)
  if (files === null) {
    problems.push('组件文件声明无效 / invalid component files')
    return problems
  }
  const publicFiles = stringList(component['publicFiles'], true)
  if (publicFiles === null || publicFiles.some((file) => !files.includes(file))) {
    problems.push('publicFiles 必须属于组件 files / publicFiles must be a subset of files')
  }
  for (const file of files) {
    if (!known.has(file)) {
      problems.push('文件不在当前提交的生产源码图：' + file + ' / file not in current commit graph')
    }
    if (claimed.has(file)) {
      problems.push('文件被多个组件声明：' + file + ' / file claimed by multiple components')
    }
    claimed.add(file)
  }
  return problems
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
function capabilityDetails(
  input: unknown,
  confirmed: ReadonlyMap<string, string>,
  effective: ReadonlySet<string>,
): Detail[] {
  const refs = new Set<string>()
  for (const component of Array.isArray(input) ? input : []) {
    const capabilities = asRecord(component)?.['capabilities']
    if (Array.isArray(capabilities))
      for (const cap of capabilities) if (typeof cap === 'string') refs.add(cap)
  }
  return [...refs].map((cap) => ({
    label: [cap, cap],
    value:
      'SHA256 ' +
      confirmed.get(cap) +
      (effective.has(cap) ? '' : ' · historical confirmed version'),
  }))
}
function declaredProblems(
  key: string,
  input: unknown,
  confirmed: ReadonlyMap<string, string>,
  known: ReadonlySet<string>,
): string[] {
  if (key === 'components') return componentProblems(input, confirmed, known)
  if (key === 'weights')
    return validWeights(input, known) ? [] : ['声明不符合口径 / declaration is invalid']
  return []
}

function collectMappedCapabilities(input: unknown, mapped: Set<string>): void {
  for (const component of Array.isArray(input) ? input : []) {
    const capabilities = asRecord(component)?.['capabilities']
    if (Array.isArray(capabilities))
      for (const cap of capabilities) if (typeof cap === 'string') mapped.add(cap)
  }
}

function declaredResult(input: {
  readonly graph: readonly ObservationNode[]
  readonly entry: Definition
  readonly key: string
  readonly value: unknown
  readonly at: string
  readonly metric: string
}) {
  const { graph, entry, key, value, at, metric } = input
  const observed =
    key === 'exceptions'
      ? declaredPolicyExceptions(entry.block, at)
      : declaredArchitectureObservations(graph, { revision: entry.ref, [key]: value })
  return observed.find((item) => item.metric === metric)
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
  const mappedCapabilities = new Set<string>()
  let confirmedMappings = 0
  const effectiveRefs = new Set(
    ctx.bindings.filter((binding) => binding.confirmed).map((binding) => binding.ref),
  )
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
    const problems = declaredProblems(key, input, ctx.confirmed, known)
    if (problems.length > 0) {
      ctx.details.push({
        label: [entry.ref + ' · 映射无效', entry.ref + ' · ineligible mapping'],
        value: problems.join('；'),
      })
      ctx.details.push({
        label: [metric, metric],
        value: entry.ref + ' · 缺少有效映射、版本、样本或完整分区 / Ineligible definition',
      })
      continue
    }
    const result = declaredResult({ graph, entry, key, value: input, at, metric })
    if (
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
      confirmedMappings += 1
      collectMappedCapabilities(input, mappedCapabilities)
      ctx.details.push(...capabilityDetails(input, ctx.confirmed, effectiveRefs))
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
  return {
    batches,
    components,
    componentRef,
    mappedCapabilities: [...mappedCapabilities].sort(),
    confirmedMappings,
  }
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
    status: 'candidate',
    confirmed: false,
    components: [...components.entries()].map(([id, { files, capabilities }]) => ({
      id,
      files: files.sort(),
      publicFiles: [],
      capabilities: [...capabilities].sort(),
    })),
  }
}

function versionBindingDetail(input: {
  readonly commit: string
  readonly bindings: readonly VersionBinding[]
  readonly definitions: readonly Definition[]
  readonly mappedCapabilities: readonly string[]
}): Detail {
  const usedIds = new Set<string>()
  for (const definition of input.definitions) usedIds.add(definition.id)
  for (const capability of input.mappedCapabilities) {
    const separator = capability.indexOf('@')
    usedIds.add(separator < 0 ? capability : capability.slice(0, separator))
  }
  const versions = input.bindings
    .filter((binding) => usedIds.has(binding.id) || binding.pendingVersion > 0)
    .map(
      (binding) =>
        binding.ref +
        ' · SHA256 ' +
        binding.sha256 +
        (binding.pendingVersion > 0 ? ' · pending v' + binding.pendingVersion : ''),
    )
    .join(' · ')
  return {
    label: ['需求库版本绑定', 'Library version binding'],
    value: 'commit=' + input.commit + (versions === '' ? '' : ' · ' + versions),
  }
}

export function libraryArchitectureEvidence(repo: Repository, config: Context, snapshot: Snapshot) {
  const { commit, at, graph } = snapshot
  const library = readDeclarations(repo, config, productionPaths(graph), commit)
  const { batches, components, componentRef, mappedCapabilities, confirmedMappings } =
    collectDefinitions(library, snapshot)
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
  library.details.push(
    versionBindingDetail({
      commit,
      bindings: library.bindings,
      definitions: library.definitions,
      mappedCapabilities,
    }),
  )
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
        ' 项，已确认的组件职责映射 ' +
        confirmedMappings +
        ' 份，已映射业务能力 ' +
        mappedCapabilities.length +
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
        confirmedMappings +
        ' confirmed component mappings, ' +
        mappedCapabilities.length +
        ' mapped capabilities, ' +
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
