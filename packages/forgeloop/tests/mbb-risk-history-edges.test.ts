import { beforeEach, afterEach, expect, it } from 'vitest'
import { Database } from '../src/records/db.js'
import { readRiskHistory } from '../src/records/architecture-risk-history.js'

let db: Database
beforeEach(() => {
  db = Database.open(':memory:')
})
afterEach(() => db.close())

interface Snapshot {
  readonly commitSha: string
  readonly payload: unknown
}

interface RiskRowInput {
  readonly status: string
  readonly kind?: string
  readonly object?: string
  readonly thresholds?: unknown
  readonly evidence?: unknown
  readonly files?: unknown
  readonly commits?: unknown
}

interface FunctionRowInput {
  readonly path: string
  readonly name: string
  readonly ordinal?: number
}

function scoped(...kinds: readonly string[]) {
  return kinds.map((kind) => ({ kind, evaluated: true }))
}

function snapshot(
  commit: string,
  parent: string | null,
  assessments: readonly unknown[],
  extra: Readonly<Record<string, unknown>> = {},
): Snapshot {
  return {
    commitSha: commit,
    payload: {
      parent,
      algorithmVersion: 'v1',
      riskAlgorithm: { id: 'risks', version: '1' },
      riskSummary: { assessments },
      ...extra,
    },
  }
}

function insertRisk(db: Database, project: string, commit: string, input: RiskRowInput): void {
  const kind = input.kind ?? 'god-module'
  const object = input.object ?? 'src/a.ts'
  const id = `${kind}::${object}`
  const payload = {
    id,
    kind,
    object,
    status: input.status,
    thresholds: input.thresholds,
    evidence: input.evidence,
    files: input.files,
    commits: input.commits,
  }
  db.handle
    .prepare(
      `INSERT INTO architecture_risk_instances
        (project,commit_sha,finding_id,kind,detection_object,status,classification,observed_at,payload_json)
       VALUES (?,?,?,?,?,?,'candidate-risk','2026-01-01T00:00:00.000Z',?)`,
    )
    .run(project, commit, id, kind, object, input.status, JSON.stringify(payload))
}

function insertFile(db: Database, project: string, commit: string, path: string): void {
  db.handle
    .prepare(
      `INSERT INTO architecture_file_complexity
        (project,commit_sha,path,layer,sloc,function_count,class_count,interface_count,
         type_alias_count,public_exports,cyclomatic_sum,cognitive_sum,max_nesting_depth,
         huge_function_count,high_complexity_count,high_cognitive_count,payload_json)
       VALUES (?,?,?,NULL,1,0,0,0,0,0,0,0,0,0,0,0,'{}')`,
    )
    .run(project, commit, path)
}

function insertFunction(
  db: Database,
  project: string,
  commit: string,
  input: FunctionRowInput,
): void {
  db.handle
    .prepare(
      `INSERT INTO architecture_function_complexity
        (project,commit_sha,path,ordinal,name,kind,async,start_line,end_line,sloc,
         parameter_count,cyclomatic,cognitive,conditional_branches,max_nesting,return_paths,
         try_catch,direct_calls,state_mutations,huge,high_complexity,high_cognitive)
       VALUES (?,?,?,?,?,'function',0,1,1,1,0,0,0,0,0,0,0,0,0,0,0,0)`,
    )
    .run(project, commit, input.path, input.ordinal ?? 1, input.name)
}

it('counts a resolved god function only when a single stable declaration survives', () => {
  const kind = 'god-function'
  const file = 'src/a.ts'
  const evidence = { file, functionName: 'run' }
  const thresholds = { cyclomaticComplexity: 15 }
  const object = file + '#run'
  const cases = [
    { project: 'unique', evidence, object, names: ['run'], expected: 'resolved' },
    { project: 'duplicate', evidence, object, names: ['run', 'run'], expected: 'incomparable' },
    { project: 'absent', evidence, object, names: ['other'], expected: 'incomparable' },
    {
      project: 'mismatch',
      evidence,
      object: file + '#other',
      names: ['run'],
      expected: 'incomparable',
    },
    {
      project: 'anonymous',
      evidence: { file, functionName: '<anonymous@7>' },
      object: file + '#<anonymous@7>',
      names: ['<anonymous@7>'],
      expected: 'incomparable',
    },
    {
      project: 'blank',
      evidence: { file, functionName: '' },
      object: file + '#',
      names: [''],
      expected: 'incomparable',
    },
    {
      project: 'missing-evidence',
      evidence: null,
      object,
      names: ['run'],
      expected: 'incomparable',
    },
    {
      project: 'no-file',
      evidence: { functionName: 'run' },
      object,
      names: ['run'],
      expected: 'incomparable',
    },
  ]
  for (const item of cases) {
    const reading = { kind, thresholds, object: item.object, evidence: item.evidence }
    insertRisk(db, item.project, 'a', { ...reading, status: 'new' })
    insertRisk(db, item.project, 'b', { ...reading, status: 'resolved' })
    for (const [ordinal, name] of item.names.entries()) {
      insertFunction(db, item.project, 'b', { path: file, name, ordinal })
    }
    const result = readRiskHistory(db.handle, item.project, [
      snapshot('a', null, scoped(kind)),
      snapshot('b', 'a', scoped(kind)),
    ])
    expect(
      result.events.map((event) => event.state),
      item.project,
    ).toEqual(['observed', item.expected])
    expect(result.latest.resolved, item.project).toBe(item.expected === 'resolved' ? 1 : 0)
  }
})

it('requires all original files in the same project at the resolution commit', () => {
  const files = ['src/a.ts', 'src/b.ts']
  const kind = 'change-coupling'
  const thresholds = { jaccard: 0.8 }
  const project = 'target'
  const frames = [snapshot('a', null, scoped(kind)), snapshot('b', 'a', scoped(kind))]
  insertRisk(db, project, 'a', { kind, status: 'new', files, thresholds })
  insertRisk(db, project, 'b', { kind, status: 'resolved', files, thresholds })
  insertFile(db, project, 'b', 'src/a.ts')
  insertFile(db, project, 'a', 'src/b.ts')
  insertFile(db, 'other', 'b', 'src/b.ts')
  expect(readRiskHistory(db.handle, project, frames).counts).toMatchObject({
    resolved: 0,
    incomparable: 1,
  })
  insertFile(db, project, 'b', 'src/b.ts')
  expect(readRiskHistory(db.handle, project, frames).counts).toMatchObject({
    resolved: 1,
    incomparable: 0,
  })
})

it('does not infer a new or recurring incident from absent or incompatible historical evidence', () => {
  const project = 'legacy'
  const kind = 'god-module'
  const assessments = scoped(kind)
  const first = snapshot('a', null, assessments)
  const reading = { kind, files: ['src/a.ts'], thresholds: { sloc: 800 } }
  insertRisk(db, project, 'a', { ...reading, status: 'new', evidence: { sloc: 850 } })
  insertRisk(db, project, 'b', { ...reading, status: 'persisting', evidence: { sloc: 900 } })
  insertRisk(db, project, 'c', { ...reading, status: 'persisting', thresholds: undefined })
  const changed = [
    { algorithmVersion: '' },
    { algorithmVersion: 'v2' },
    { riskAlgorithm: null },
    { riskAlgorithm: { version: 'changed' } },
    { riskThresholds: { sloc: 900 } },
    { evaluatorDigests: { policySha256: 'changed' } },
  ]
  for (const method of changed) {
    const second = snapshot('b', 'a', assessments, method)
    expect(readRiskHistory(db.handle, project, [first, second]).counts).toMatchObject({
      incomparable: 1,
      worsening: 0,
    })
  }
  const current = snapshot('b', 'a', assessments)
  const missing = snapshot('c', 'b', assessments)
  const result = readRiskHistory(db.handle, project, [first, current, missing])
  expect(result.events.map((event) => event.state)).toEqual([
    'observed',
    'worsening',
    'incomparable',
  ])
  const unknown = readRiskHistory(db.handle, project, [
    first,
    { commitSha: 'b', payload: null },
    snapshot('c', 'b', [null, { kind, evaluated: false }]),
  ])
  expect(unknown.events.map((event) => event.state)).toEqual(['observed', 'unobserved'])
  expect(unknown.latest).toEqual({ new: 0, resolved: 0, reappeared: 0 })
})

it('ignores non-string expiry metadata and keeps the history readable', () => {
  const frames = [
    snapshot('a', null, [], { expiredCommit: 7 }),
    snapshot('b', 'a', [], { productionChanged: 'invalid' }),
  ]
  expect(readRiskHistory(db.handle, 'legacy-metadata', frames)).toMatchObject({
    counts: { observed: 0, incomparable: 0 },
    events: [],
  })
})

it('uses a recorded expired commit to classify a rolling risk exit', () => {
  const project = 'expiry'
  const kind = 'high-churn-shared-module'
  const thresholds = { fanIn: 1 }
  insertRisk(db, project, 'a', { kind, status: 'new', commits: ['old'], thresholds })
  insertRisk(db, project, 'b', { kind, status: 'resolved', files: ['src/a.ts'], thresholds })
  insertFile(db, project, 'b', 'src/a.ts')
  const result = readRiskHistory(db.handle, project, [
    snapshot('a', null, scoped(kind)),
    snapshot('b', 'a', scoped(kind), { productionChanged: false, expiredCommit: 'old' }),
  ])
  expect(result.events.at(-1)).toMatchObject({ state: 'resolved', reason: 'window-roll' })
})
