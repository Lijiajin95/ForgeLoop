import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { publishLibraryEntry } from '../src/runtime/library-storage.js'
import { libraryArchitectureEvidence } from '../src/runtime/architecture-library.js'

const sha = '1'.repeat(40)
const at = '2026-12-10T12:00:00.000Z'
const graph = [
  { path: 'src/a.ts', layer: 'domain', dependsOn: [] },
  { path: 'src/b.ts', layer: 'runtime', dependsOn: ['src/a.ts'] },
]
const bindings = {
  commit: sha,
  components: [
    { id: 'core', files: ['src/a.ts'], publicFiles: [], capabilities: ['product.delivery@1'] },
    { id: 'host', files: ['src/b.ts'], publicFiles: [], capabilities: ['product.delivery@1'] },
  ],
  weights: { 'src/a.ts': 3 },
  designModules: [
    { id: 'core', terminal: false, files: ['src/a.ts'] },
    { id: 'host', terminal: true, files: ['src/b.ts'] },
  ],
  exceptions: [
    {
      id: 'migration',
      approvalRef: 'decision-1',
      approvedAt: '2026-12-01',
      expiresAt: '2026-12-05',
    },
  ],
}
let dir: string
let db: Database
let repo: Repository
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'architecture-library-'))
  db = Database.open(join(dir, 'records.sqlite'))
  repo = new Repository(db)
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})
function publish(id: string, status: 'draft' | 'confirmed', block?: unknown) {
  const header = {
    id,
    status,
    title: id,
    topics: ['governance'],
    summary: id,
    source: status === 'confirmed' ? 'owner-confirm:test' : 'code:test',
    updatedAt: '2026-12-09',
  }
  const body =
    '<!-- library\n' +
    JSON.stringify(header) +
    '\n-->\n\n' +
    (block !== undefined
      ? '```forgeloop-architecture\n' + JSON.stringify(block) + '\n```'
      : 'delivery')
  const result = publishLibraryEntry({
    recordsRoot: dir,
    repo,
    body,
    changeReason: 'test revision',
    changedBy: 'test',
    now: at,
  })
  if (!result.ok) throw new Error(result.reason)
  return result
}
function collect(commit = sha) {
  return libraryArchitectureEvidence(
    repo,
    { recordsRoot: dir, projectPath: dir, project: 'test' },
    { graph, commit, at, isHead: true },
  )
}

it('derives both cohesion denominators and weighted impact from a confirmed library version and the selected Git graph', () => {
  publish('product.delivery', 'confirmed')
  publish('design.map', 'confirmed', bindings)
  const result = collect()
  for (const batch of result.batches) repo.architectureObservations.record('test', batch)
  const views = repo.architectureObservations.read('test', { from: null, to: at, commit: sha })
  const values = (key: string) =>
    views.find((row) => row.key === key)?.values.map((v) => [v.value, v.denominator])
  expect(values('semantic-cohesion')).toEqual([
    [2, 1],
    [1, 2],
  ])
  expect(values('weighted-propagation')?.[0]).toEqual([3, 1])
  expect(values('decoupling-level')?.[0]).toEqual([0.75, 2])
  expect(values('policy-exceptions')?.[1]).toEqual([1, 1])
  expect(JSON.stringify(result.review)).toContain('product.delivery@1')
  expect(JSON.stringify(result.review)).toContain('src/b.ts')
  expect(collect('2'.repeat(40)).batches).toHaveLength(0)
})

it('keeps drafts, unverified bodies and unbound test paths out of the formal population', () => {
  publish('product.delivery', 'confirmed')
  publish('design.map', 'draft', bindings)
  expect(collect().batches).toHaveLength(0)
  const replacement = publish('design.map', 'confirmed', {
    ...bindings,
    components: [
      {
        id: 'test',
        files: ['tests/a.test.ts'],
        publicFiles: [],
        capabilities: ['product.delivery@1'],
      },
    ],
  })
  expect(collect().batches.some((b) => b.metric === 'semantic-cohesion')).toBe(false)
  writeFileSync(replacement.path, 'changed')
  expect(collect().batches).toHaveLength(0)
  expect(JSON.stringify(collect().review)).toContain('摘要')
})

it('joins measured tasks to their exact commit and counts a run without an artifact in the audit denominator', () => {
  publish('product.delivery', 'confirmed')
  publish('design.map', 'confirmed', {
    ...bindings,
    taskCosts: [
      {
        requirement: 'r',
        planVersion: 1,
        task: 't1',
        reason: 'legacy adapter',
        reworkMs: 2000,
        debtMs: 1000,
      },
    ],
  })
  const sql = db.handle
  sql
    .prepare('INSERT INTO requirements(req_id,project,created_at) VALUES(?,?,?)')
    .run('r', 'test', at)
  for (const task of ['t1', 't2'])
    sql
      .prepare(
        'INSERT INTO requirement_task_runs(req_id,plan_version,task_id,state,executed_seconds,updated_at) VALUES(?,1,?,?,10,?)',
      )
      .run('r', task, 'completed', at)
  sql
    .prepare(
      'INSERT INTO requirement_task_artifacts(req_id,plan_version,task_id,candidate_sha256,test_evidence_sha256,review_sha256,authorization_source,recorded_at) VALUES(?,1,?,?,?,?,?,?)',
    )
    .run('r', 't1', 'b'.repeat(64), 'c'.repeat(64), 'd'.repeat(64), 'decision', at)
  sql
    .prepare(
      'INSERT INTO requirement_task_evidence(req_id,plan_version,task_id,baseline_commit,recorded_at) VALUES(?,1,?,?,?)',
    )
    .run('r', 't1', 'e'.repeat(40), at)
  sql
    .prepare('INSERT INTO requirement_commits VALUES(?,1,?,?,?,?,?,?,?,?)')
    .run(
      'r',
      'b'.repeat(64),
      sha,
      'delivery',
      '[]',
      '',
      '',
      JSON.stringify(['src/a.ts', 'src/b.ts']),
      at,
    )
  for (const batch of collect().batches) repo.architectureObservations.record('test', batch)
  const readings = repo.architectureObservations.read('test', { from: null, to: at, commit: sha })
  const reading = (key: string, label: string) =>
    readings
      .filter((row) => row.key === key)
      .flatMap((row) => row.values)
      .find((row) => row.label[1] === label && row.value !== null)
  expect(reading('task-impact', 'Cross-component task rate')).toMatchObject({
    value: 1,
    denominator: 1,
  })
  expect(reading('change-burden-debt', 'Rework time share')).toMatchObject({
    value: 0.2,
    denominator: 10000,
  })
  expect(reading('traceability', 'Complete traceability rate')).toMatchObject({
    value: 0.5,
    denominator: 2,
  })
})

it('counts classified verified releases and excludes an unverified target from the denominator', () => {
  publish('design.release', 'confirmed', {
    commit: sha,
    releases: [
      {
        requirement: 'r',
        reason: 'protocol switch',
        requiredTogether: true,
        units: { plugin: 'one', host: 'two' },
      },
      {
        requirement: 'r',
        reason: 'independent patch',
        requiredTogether: false,
        units: { plugin: 'three' },
      },
      {
        requirement: 'r',
        reason: 'planned change',
        requiredTogether: false,
        units: { plugin: 'pending' },
      },
    ],
  })
  for (const [id, digit] of [
    ['one', '1'],
    ['two', '2'],
    ['three', '3'],
    ['pending', '4'],
  ] as const) {
    const artifact = digit.repeat(64)
    db.handle
      .prepare(
        `INSERT INTO requirement_installable_deliveries VALUES (?, 'r', 1,'test',1,1,'',?,'1',?,'','','',0,'','','','','',?,?, '')`,
      )
      .run(id, sha, artifact, at, at)
    db.handle
      .prepare(
        `INSERT INTO deployment_intents(intent_id,project,target_id,requirement_id,artifact_sha256,artifact_path,state,created_at,updated_at) VALUES(?,'test',?,'r',?,'',?,?,?)`,
      )
      .run(id, id, artifact, id === 'pending' ? 'created' : 'verified', at, at)
  }
  for (const batch of collect().batches) repo.architectureObservations.record('test', batch)
  const views = repo.architectureObservations.read('test', { from: null, to: at, commit: sha })
  expect(
    views
      .flatMap((row) => row.values)
      .find((row) => row.label[1] === 'Coordinated release rate' && row.value !== null),
  ).toMatchObject({ value: 0.5, denominator: 2 })
})

it('reports stale mappings once and ignores old declarations without components or missing files', () => {
  const old = '2'.repeat(40)
  publish('design.weights', 'confirmed', { commit: old, weights: { 'src/a.ts': 1 } })
  publish('design.present', 'confirmed', { ...bindings, commit: old })
  publish('design.missing', 'confirmed', {
    commit: old,
    components: [{ id: 'removed', files: ['src/deleted.ts'] }],
  })
  publish('design.bad', 'confirmed', { commit: 1, components: [] })
  const result = collect()
  const stale = result.review.values?.filter((item) => item.label[1].includes('stale mapping'))
  expect(stale).toHaveLength(1)
  expect(stale?.[0]?.label[0]).toContain('design.missing@1')
  expect(stale?.[0]?.value).toContain('当前提交 11111111 缺少文件：src/deleted.ts')
  expect(result.review.values?.some((item) => item.value === '度量声明缺少提交')).toBe(true)
  expect(result.batches).toEqual([])
})

it('does not publish capability bindings when any component is invalid', () => {
  publish('product.delivery', 'confirmed')
  publish('design.invalid', 'confirmed', {
    commit: sha,
    components: [
      bindings.components[0],
      { id: 'bad', files: ['src/b.ts'], publicFiles: [], capabilities: ['missing@1'] },
    ],
  })
  const result = collect()
  expect(result.batches).toHaveLength(0)
  expect(result.review.summary[0]).toContain('已映射业务能力 0 项')
  expect(result.review.values?.some((item) => item.value.includes('missing@1'))).toBe(true)
  expect(result.review.values?.some((item) => item.label[0] === 'product.delivery@1')).toBe(false)
})

it('reports shared verified capabilities once and keeps the declaration order', () => {
  publish('product.delivery', 'confirmed')
  publish('product.account', 'confirmed')
  publish('design.verified', 'confirmed', {
    ...bindings,
    components: bindings.components.map((item) => ({
      ...item,
      capabilities: ['product.delivery@1', 'product.account@1'],
    })),
  })
  const result = collect()
  expect(result.review.summary[0]).toContain('已映射业务能力 2 项')
  expect(
    result.review.values
      ?.map((item) => item.label[0])
      .filter((item) => item.startsWith('product.')),
  ).toEqual(['product.delivery@1', 'product.account@1'])
})
