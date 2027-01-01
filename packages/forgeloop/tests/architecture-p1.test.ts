import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { ArchitectureP1Store } from '../src/records/architecture-p1.js'
import { architectureP1View } from '../src/runtime/architecture-p1-view.js'
import { measureFileComplexity } from '../../../scripts/ts/support/architecture-complexity.ts'
import {
  evaluateEvolutionWindow,
  evaluateWeightedPropagationCost,
} from '../src/domain/architecture-evolution.js'
import { detectArchitectureRisks } from '../src/domain/architecture-risks.js'
import { analyzeSemanticMapping } from '../src/domain/architecture-semantic-mapping.js'
import { layerOrderOf } from '../../../scripts/ts/architecture-p1.ts'

const COMMIT_A = 'a'.repeat(40)
const COMMIT_B = 'b'.repeat(40)
const NOW = '2026-12-22T10:00:00.000Z'

let root = ''
let db: Database
let repo: Repository
let store: ArchitectureP1Store

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-architecture-p1-'))
  db = Database.open(join(root, 'records.sqlite'))
  repo = new Repository(db)
  store = repo.architectureP1
})

afterEach(() => {
  db.close()
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function sampleFile(path: string, source: string) {
  return measureFileComplexity(path, source)
}

function evolutionInput() {
  return {
    commits: [
      {
        sha: COMMIT_A,
        committedAt: '2026-12-21T09:00:00.000Z',
        files: [
          {
            path: 'packages/forgeloop/src/a.ts',
            status: 'added' as const,
            added: 10,
            removed: 0,
            fileClass: 'production' as const,
          },
        ],
      },
      {
        sha: COMMIT_B,
        committedAt: '2026-12-21T10:00:00.000Z',
        files: [
          {
            path: 'packages/forgeloop/src/a.ts',
            status: 'modified' as const,
            added: 5,
            removed: 2,
            fileClass: 'production' as const,
          },
        ],
      },
    ],
    cutoff: COMMIT_B,
    window: { kind: 'commits' as const, count: 2 },
  }
}

describe('architecture P1 store', () => {
  it('selects only requested propagation windows within one project and commit', () => {
    const insert = db.handle.prepare(
      'INSERT INTO architecture_weighted_propagation VALUES (?, ?, ?, ?, ?, ?)',
    )
    const write = (project: string, commit: string, key: string, total: number) =>
      insert.run(project, commit, key, 'v1', 'measured', JSON.stringify({ total }))
    write('p', COMMIT_A, 'short', 0)
    write('p', COMMIT_A, 'long', 17)
    write('p', COMMIT_B, 'short', 23)
    write('q', COMMIT_A, 'short', 42)
    insert.run('p', COMMIT_A, 'broken', 'v1', 'partial', '{"deflateV1":false}')
    const values = store.propagationWindows('p', COMMIT_A, ['short', 'missing', 'long', 'short'])
    expect(values.size).toBe(2)
    expect(store.weightedPropagation('p', COMMIT_A, 'missing')).toBeNull()
    expect(store.weightedPropagation('p', COMMIT_B, 'short')).toEqual({ total: 23 })
    expect(values.get('short')).toEqual({ total: 0 })
    expect(values.get('long')).toEqual({ total: 17 })
    expect(store.propagationWindows('p', COMMIT_A, []).size).toBe(0)
    expect(() => store.propagationWindows('p', COMMIT_A, ['broken'])).toThrow('架构窗口记录损坏')
  })

  it('selects run metadata by both project and commit', () => {
    for (const [project, refCommit, count] of [
      ['p', COMMIT_A, 3],
      ['p', COMMIT_B, 6],
      ['q', COMMIT_A, 7],
    ] as const)
      store.recordRun({ project, refCommit, generatedAt: NOW, payload: { count } })
    expect(store.runs('p', COMMIT_A)).toEqual([
      { refCommit: COMMIT_A, generatedAt: NOW, payload: { count: 3 } },
    ])
    expect(store.runs('q', COMMIT_B)).toEqual([])
  })

  it('round-trips complexity, functions, evolution, propagation, risks, semantic mapping and runs', () => {
    const file = sampleFile(
      'packages/forgeloop/src/a.ts',
      'export function f(a: number): number { if (a > 1) { return a } return 0 }\n',
    )
    store.replaceFileComplexity('p', COMMIT_B, [file])
    store.replaceFileComplexity('p', COMMIT_B, [file])
    expect(store.files('p', COMMIT_B)).toHaveLength(1)
    expect(store.files('p', COMMIT_A)).toEqual([])
    expect(store.files('other', COMMIT_B)).toEqual([])

    store.replaceFunctionComplexity(
      'p',
      COMMIT_B,
      file.functions.map((value, ordinal) => ({ path: file.path, ordinal, value })),
    )
    expect(store.functions('p', COMMIT_B)).toHaveLength(1)
    expect(store.functions('p', COMMIT_B, file.path)[0]).toMatchObject({
      name: 'f',
      cyclomatic: 2,
      parameterCount: 1,
    })

    const report = evaluateEvolutionWindow(evolutionInput())
    store.replaceEvolution('p', COMMIT_B, 'last-2-commits', report)
    store.replaceEvolution('p', COMMIT_B, 'last-2-commits', report)
    expect(store.evolutionWindows('p', COMMIT_B)).toHaveLength(1)
    expect(store.evolutionHotspots('p', COMMIT_B, 'last-2-commits').length).toBeGreaterThan(0)
    expect(store.evolutionWindows('p', COMMIT_A)).toEqual([])

    const propagation = evaluateWeightedPropagationCost({
      ...evolutionInput(),
      graphSnapshots: [
        {
          commit: COMMIT_B,
          nodes: [{ path: 'packages/forgeloop/src/a.ts', layer: 'domain', dependsOn: [] }],
        },
      ],
    })
    store.replaceWeightedPropagation('p', COMMIT_B, 'last-2-commits', propagation)
    expect(store.weightedPropagation('p', COMMIT_B, 'last-2-commits')).toMatchObject({
      status: propagation.status,
    })

    const risks = detectArchitectureRisks({
      observedAt: NOW,
      commit: COMMIT_B,
      files: [
        {
          path: 'packages/forgeloop/src/a.ts',
          sloc: file.sloc,
          functionCount: file.functionCount,
          cyclomaticTotal: file.cyclomatic.sum,
          fanIn: 0,
          fanOut: 0,
          changeCount: 2,
          churn: 17,
          functions: file.functions,
        },
      ],
      graph: {
        nodes: [{ path: 'packages/forgeloop/src/a.ts', layer: 'domain', dependsOn: [] }],
        complete: true,
      },
      history: {
        commits: [
          { sha: COMMIT_A, at: '2026-12-21T09:00:00.000Z', files: ['packages/forgeloop/src/a.ts'] },
          { sha: COMMIT_B, at: '2026-12-21T10:00:00.000Z', files: ['packages/forgeloop/src/a.ts'] },
        ],
      },
    })
    store.replaceRisks('p', COMMIT_B, risks)
    store.replaceRisks('p', COMMIT_B, risks)
    expect(store.risks('p', COMMIT_B)).toHaveLength(risks.findings.length)

    const semantic = analyzeSemanticMapping({
      productionFiles: ['packages/forgeloop/src/a.ts'],
      commits: [{ sha: COMMIT_B, files: ['packages/forgeloop/src/a.ts'] }],
    })
    store.replaceSemanticMapping('p', COMMIT_B, semantic.algorithmVersion, semantic)
    expect(store.semanticMapping('p', COMMIT_B)).toMatchObject({
      algorithmVersion: semantic.algorithmVersion,
    })

    store.replaceSnapshot({
      project: 'p',
      commit: COMMIT_B,
      algorithmVersion: 'architecture-p1-v1',
      generatedAt: NOW,
      payload: { commit: COMMIT_B, committedAt: NOW, fileCount: 1, sloc: file.sloc },
    })
    store.recordRun({
      project: 'p',
      refCommit: COMMIT_B,
      generatedAt: NOW,
      payload: { ref: COMMIT_B },
    })
    expect(store.snapshots('p')).toHaveLength(1)
    expect(store.runs('p')).toHaveLength(1)
  })

  it('rolls back a failed file replacement transaction', () => {
    const file = sampleFile('packages/forgeloop/src/a.ts', 'export const a = 1\n')
    store.replaceFileComplexity('p', COMMIT_B, [file])
    db.handle.exec(
      "CREATE TRIGGER fail_files BEFORE INSERT ON architecture_file_complexity BEGIN SELECT RAISE(ABORT, 'boom'); END",
    )
    expect(() => store.replaceFileComplexity('p', COMMIT_B, [file])).toThrow('boom')
    expect(store.files('p', COMMIT_B)).toHaveLength(1)
  })
})

describe('architecture P1 view', () => {
  it('follows parent identity even with reversed timestamps and never substitutes a future snapshot', () => {
    for (const [commit, parent, committedAt] of [
      [COMMIT_A, null, NOW],
      [COMMIT_B, COMMIT_A, '2026-12-01T00:00:00Z'],
    ] as const) {
      store.replaceSnapshot({
        project: 'p',
        commit,
        algorithmVersion: 'v1',
        generatedAt: NOW,
        payload: { commit, parent, committedAt },
      })
    }
    const previous = architectureP1View(repo, 'p', COMMIT_A)
    expect(previous?.head).toBe(COMMIT_A)
    expect(previous?.series.map((item) => item.commit)).toEqual([COMMIT_A])
    expect(architectureP1View(repo, 'p', COMMIT_B)?.series.map((item) => item.commit)).toEqual([
      COMMIT_A,
      COMMIT_B,
    ])
    expect(architectureP1View(repo, 'p', 'c'.repeat(40))).toBeNull()
    expect(architectureP1View(repo, 'other', COMMIT_A)).toBeNull()
  })

  it('builds a head-centred view with series, trimmed file/function/risk rankings and windows', () => {
    const file = sampleFile(
      'packages/forgeloop/src/a.ts',
      'export function f(a: number): number { if (a > 1) { return a } return 0 }\n',
    )
    for (const [commit, at, cc] of [
      [COMMIT_A, '2026-12-21T09:00:00.000Z', 1],
      [COMMIT_B, '2026-12-21T10:00:00.000Z', 2],
    ] as const)
      store.replaceSnapshot({
        project: 'p',
        commit,
        algorithmVersion: 'architecture-p1-v1',
        generatedAt: NOW,
        payload: {
          commit,
          committedAt: at,
          fileCount: 1,
          functionCount: 1,
          sloc: file.sloc,
          cyclomaticSum: cc,
          cognitiveSum: 1,
          highComplexityCount: 0,
          highCognitiveCount: 0,
          hugeFunctionCount: 0,
          maxNestingDepth: 1,
          decouplingScore: 0.5,
          riskActive: 1,
          riskNew: 0,
          complexity: { fileCount: 1 },
          decoupling: { score: 0.5 },
          riskSummary: { active: 1 },
        },
      })
    store.replaceFileComplexity('p', COMMIT_B, [file])
    store.replaceFunctionComplexity(
      'p',
      COMMIT_B,
      file.functions.map((value, ordinal) => ({ path: file.path, ordinal, value })),
    )
    store.replaceEvolution(
      'p',
      COMMIT_B,
      'last-2-commits',
      evaluateEvolutionWindow(evolutionInput()),
    )
    store.replaceWeightedPropagation(
      'p',
      COMMIT_B,
      'last-90-commits',
      evaluateWeightedPropagationCost({
        ...evolutionInput(),
        graphSnapshots: [
          {
            commit: COMMIT_B,
            nodes: [
              { path: 'packages/forgeloop/src/a.ts', layer: 'domain', dependsOn: [] },
              { path: 'packages/forgeloop/src/b.ts', layer: 'domain', dependsOn: [] },
            ],
          },
        ],
      }),
    )
    store.replaceRisks(
      'p',
      COMMIT_B,
      detectArchitectureRisks({
        observedAt: NOW,
        commit: COMMIT_B,
        files: [
          {
            path: 'packages/forgeloop/src/a.ts',
            sloc: file.sloc,
            functionCount: 1,
            cyclomaticTotal: 2,
            fanIn: 0,
            fanOut: 0,
            changeCount: 2,
            churn: 17,
          },
        ],
        graph: {
          nodes: [{ path: 'packages/forgeloop/src/a.ts', layer: 'domain', dependsOn: [] }],
          complete: true,
        },
        history: {
          commits: [
            {
              sha: COMMIT_A,
              at: '2026-12-21T09:00:00.000Z',
              files: ['packages/forgeloop/src/a.ts'],
            },
            {
              sha: COMMIT_B,
              at: '2026-12-21T10:00:00.000Z',
              files: ['packages/forgeloop/src/a.ts'],
            },
          ],
        },
      }),
    )
    store.replaceSemanticMapping(
      'p',
      COMMIT_B,
      'semantic-mapping-v1',
      analyzeSemanticMapping({ productionFiles: ['packages/forgeloop/src/a.ts'] }),
    )
    store.recordRun({
      project: 'p',
      refCommit: COMMIT_B,
      generatedAt: NOW,
      payload: { layerOrder: ['entry', 'domain'], algorithms: { complexity: 'x' }, timingsMs: {} },
    })

    const view = architectureP1View(repo, 'p')
    expect(view).not.toBeNull()
    expect(view?.head).toBe(COMMIT_B)
    expect(view?.series.map((point) => point.commit)).toEqual([COMMIT_A, COMMIT_B])
    expect(view?.series[1]).toMatchObject({ cyclomaticSum: 2, decouplingScore: 0.5 })
    expect(view?.files).toHaveLength(1)
    expect(view?.files[0]).toMatchObject({ path: 'packages/forgeloop/src/a.ts', cyclomaticSum: 2 })
    expect(view?.functions[0]).toMatchObject({ name: 'f', cyclomatic: 2 })
    expect(view?.windows.map((window) => window.key)).toContain('last-2-commits')
    expect(view?.propagation?.status).toBe('measured')
    expect(view?.semantic?.counts).toBeTruthy()
    expect(view?.layerOrder).toEqual(['entry', 'domain'])
    expect(view?.complexity).toEqual({ fileCount: 1 })
    expect(architectureP1View(repo, 'other')).toBeNull()
  })
})

describe('architecture P1 layer order', () => {
  it('derives a deterministic layer order where every may_import target comes later', () => {
    const contract = {
      layers: [
        { name: 'config', path: 'a', may_import: ['domain'] },
        { name: 'domain', path: 'b', may_import: [] },
        { name: 'agents', path: 'c', may_import: ['domain'] },
        { name: 'records', path: 'd', may_import: ['domain'] },
        { name: 'runtime', path: 'e', may_import: ['domain', 'agents', 'records', 'config'] },
        { name: 'entry', path: 'f', may_import: ['domain', 'records', 'runtime', 'config'] },
      ],
    }
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-layer-order-'))
    try {
      const contracts = join(dir, 'contracts')
      mkdirSync(contracts, { recursive: true })
      writeFileSync(join(contracts, 'architecture.json'), JSON.stringify(contract))
      const order = layerOrderOf(dir)
      expect(order[0]).toBe('entry')
      expect(order.at(-1)).toBe('domain')
      for (const layer of contract.layers)
        for (const dependency of layer.may_import)
          expect(order.indexOf(layer.name)).toBeLessThan(order.indexOf(dependency))
      expect(layerOrderOf(dir)).toEqual(order)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('architecture P1 view sparse inputs', () => {
  it('defaults a sparse snapshot payload and a sparse file payload', () => {
    store.replaceSnapshot({
      project: 'p',
      commit: COMMIT_B,
      algorithmVersion: 'architecture-p1-v1',
      generatedAt: NOW,
      payload: {},
    })
    const file = sampleFile('packages/forgeloop/src/a.ts', 'export const a = 1\n')
    store.replaceFileComplexity('p', COMMIT_B, [file])
    db.handle
      .prepare(
        'UPDATE architecture_file_complexity SET payload_json = ? WHERE project = ? AND commit_sha = ?',
      )
      .run(JSON.stringify({ path: 'packages/forgeloop/src/sparse.ts' }), 'p', COMMIT_B)
    const view = architectureP1View(repo, 'p')
    expect(view?.series[0]).toMatchObject({
      committedAt: '',
      moduleCount: null,
      fileCount: 0,
      decouplingScore: null,
      riskActive: null,
    })
    expect(view?.files[0]).toMatchObject({
      path: 'packages/forgeloop/src/sparse.ts',
      layer: null,
      sloc: 0,
      cyclomaticMedian: null,
      fanIn: null,
    })
  })

  it('defaults a sparse window payload and trims oversized lists', () => {
    store.replaceSnapshot({
      project: 'p',
      commit: COMMIT_B,
      algorithmVersion: 'architecture-p1-v1',
      generatedAt: NOW,
      payload: {},
    })
    store.replaceEvolution(
      'p',
      COMMIT_B,
      'sparse-window',
      evaluateEvolutionWindow(evolutionInput()),
    )
    db.handle
      .prepare(
        'UPDATE architecture_evolution_windows SET payload_json = ? WHERE project = ? AND commit_sha = ? AND window_key = ?',
      )
      .run(
        JSON.stringify({
          missingReasons: [null, {}, { code: '' }, { code: 'layer-map-missing' }],
          files: Array.from({ length: 22 }, (_, index) => ({ path: 'f' + String(index) + '.ts' })),
          coChanges: Array.from({ length: 12 }, (_, index) => ({ left: 'a' + String(index) })),
        }),
        'p',
        COMMIT_B,
        'sparse-window',
      )
    const view = architectureP1View(repo, 'p')
    const sparseWindow = view?.windows.find((window) => window.status === 'missing')
    expect(sparseWindow?.topFiles).toHaveLength(20)
    expect(sparseWindow?.coChanges).toHaveLength(10)
    expect(sparseWindow?.missingReasons).toEqual(['layer-map-missing'])
  })

  it('keeps the observed rule evidence when projecting a stored semantic mapping', () => {
    store.replaceSnapshot({
      project: 'p',
      commit: COMMIT_B,
      algorithmVersion: 'architecture-p1-v1',
      generatedAt: NOW,
      payload: {},
    })
    const relation = {
      ruleId: 'rules.refund',
      testPath: 'tests/refund.test.ts',
      caseName: 'rejects a duplicate refund',
      observedAt: NOW,
      status: 'failed',
      via: 'direct',
    }
    store.replaceSemanticMapping('p', COMMIT_B, 'semantic-mapping-v1', {
      mappings: { testCoverage: [relation] },
    })
    expect(architectureP1View(repo, 'p')?.semantic?.testCoverage).toEqual([relation])
  })

  it('defaults sparse propagation and semantic payloads', () => {
    store.replaceSnapshot({
      project: 'p',
      commit: COMMIT_B,
      algorithmVersion: 'architecture-p1-v1',
      generatedAt: NOW,
      payload: {},
    })
    store.replaceWeightedPropagation(
      'p',
      COMMIT_B,
      'last-90-commits',
      evaluateWeightedPropagationCost({
        ...evolutionInput(),
        graphSnapshots: [
          {
            commit: COMMIT_B,
            nodes: [{ path: 'packages/forgeloop/src/a.ts', layer: 'domain', dependsOn: [] }],
          },
        ],
      }),
    )
    db.handle
      .prepare(
        'UPDATE architecture_weighted_propagation SET payload_json = ? WHERE project = ? AND commit_sha = ? AND window_key = ?',
      )
      .run(
        JSON.stringify({
          missingReasons: [{}, null, { code: '' }, { code: 'graph-incomplete' }],
          topExposure: Array.from({ length: 22 }, (_, index) => ({ path: 'e' + String(index) })),
          topHighFrequencyHighImpact: [],
        }),
        'p',
        COMMIT_B,
        'last-90-commits',
      )
    store.replaceSemanticMapping(
      'p',
      COMMIT_B,
      'semantic-mapping-v1',
      analyzeSemanticMapping({ productionFiles: [] }),
    )
    db.handle
      .prepare(
        'UPDATE architecture_semantic_mappings SET payload_json = ? WHERE project = ? AND commit_sha = ?',
      )
      .run(
        JSON.stringify({
          diagnostics: Array.from({ length: 25 }, (_, index) => 'd' + String(index)),
        }),
        'p',
        COMMIT_B,
      )
    const view = architectureP1View(repo, 'p')
    expect(view?.propagation).toMatchObject({ status: 'missing', totalExposure: null })
    expect(view?.propagation?.topExposure).toHaveLength(20)
    expect(view?.propagation?.missingReasons).toEqual(['graph-incomplete'])
    expect(view?.semantic?.testCoverage).toEqual([])
    expect(view?.semantic?.gaps.unmappedProductionFiles).toBe(0)
    expect(view?.semantic?.diagnostics).toHaveLength(20)
  })

  it('stores incompressible windows verbatim and rejects malformed compressed payloads', () => {
    store.replaceSnapshot({
      project: 'p',
      commit: COMMIT_B,
      algorithmVersion: 'architecture-p1-v1',
      generatedAt: NOW,
      payload: {},
    })
    const large = Array.from(randomBytes(6000), (byte) =>
      String.fromCharCode(0x4e00 + ((byte * 13) % 20000)),
    ).join('')
    store.replaceEvolution('p', COMMIT_B, 'incompressible', {
      ...evaluateEvolutionWindow(evolutionInput()),
      algorithmVersion: large,
    })
    const row = db.handle
      .prepare(
        'SELECT payload_json FROM architecture_evolution_windows WHERE project=? AND commit_sha=? AND window_key=?',
      )
      .get('p', COMMIT_B, 'incompressible')
    expect(String(row?.['payload_json'])).not.toContain('deflateV1')
    expect(
      store.evolutionWindows('p', COMMIT_B).find((window) => window.windowKey === 'incompressible')
        ?.payload,
    ).toMatchObject({ algorithmVersion: large })
    db.handle
      .prepare(
        'UPDATE architecture_evolution_windows SET payload_json=? WHERE project=? AND commit_sha=? AND window_key=?',
      )
      .run(JSON.stringify({ deflateV1: 123 }), 'p', COMMIT_B, 'incompressible')
    expect(() => store.evolutionWindows('p', COMMIT_B)).toThrow('架构窗口记录损坏')
  })

  it('sorts handcrafted risk rows and defaults missing fields', () => {
    store.replaceSnapshot({
      project: 'p',
      commit: COMMIT_B,
      algorithmVersion: 'architecture-p1-v1',
      generatedAt: NOW,
      payload: {},
    })
    const insertRisk = db.handle.prepare(
      `INSERT INTO architecture_risk_instances
        (project, commit_sha, finding_id, kind, detection_object, status, classification,
         confidence_min, confidence_max, sustained_commit_count, first_seen, last_seen,
         observed_at, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    insertRisk.run('p', COMMIT_B, 'sparse', '', '', '', '', null, null, 0, null, null, NOW, '{}')
    for (const [id, kind, object] of [
      ['full-1', 'god-function', 'b.ts#f'],
      ['full-2', 'god-function', 'a.ts#f'],
      ['full-3', 'god-module', 'c.ts'],
    ] as const)
      insertRisk.run(
        'p',
        COMMIT_B,
        id,
        kind,
        object,
        'new',
        'candidate-risk',
        0.5,
        0.75,
        2,
        NOW,
        NOW,
        NOW,
        JSON.stringify({
          id,
          kind,
          detectionObject: object,
          status: 'new',
          classification: 'candidate-risk',
          confidence: { min: 0.5, max: 0.75 },
          condition: 'x',
          evidence: { a: 1 },
          falsePositiveReasons: ['p', 'q'],
          files: ['b.ts', 3],
          functions: [],
          commits: ['abc'],
          firstSeen: NOW,
          lastSeen: NOW,
          sustainedCommitCount: 2,
        }),
      )
    const view = architectureP1View(repo, 'p')
    expect(view?.riskTotal).toBe(4)
    expect(view?.risks[0]).toMatchObject({ id: 'full-2', detectionObject: 'a.ts#f' })
    expect(view?.risks[1]?.detectionObject).toBe('b.ts#f')
    expect(view?.risks[2]?.kind).toBe('god-module')
    expect(view?.risks[3]).toMatchObject({ id: '', confidence: { min: 0, max: 0 } })
  })

  it('returns null when the project has no snapshot', () => {
    expect(architectureP1View(repo, 'empty-project')).toBeNull()
  })
})

describe('architecture P1 store edge cases', () => {
  it('reads one snapshot, rolls back failed function/evolution replacements, stores findings and null hotspot flags', () => {
    store.replaceSnapshot({
      project: 'p',
      commit: COMMIT_B,
      algorithmVersion: 'architecture-p1-v1',
      generatedAt: NOW,
      payload: { commit: COMMIT_B, committedAt: NOW },
    })
    expect(store.snapshot('p', COMMIT_B)?.commitSha).toBe(COMMIT_B)
    expect(store.snapshot('p', COMMIT_A)).toBeNull()

    const file = sampleFile(
      'packages/forgeloop/src/a.ts',
      'export function f(a: number): number { if (a > 1) { return a } return 0 }\n',
    )
    store.replaceFileComplexity('p', COMMIT_B, [file])
    const entries = file.functions.map((value, ordinal) => ({ path: file.path, ordinal, value }))
    store.replaceFunctionComplexity('p', COMMIT_B, entries)
    db.handle.exec(
      "CREATE TRIGGER fail_functions BEFORE INSERT ON architecture_function_complexity BEGIN SELECT RAISE(ABORT, 'boom'); END",
    )
    expect(() => store.replaceFunctionComplexity('p', COMMIT_B, entries)).toThrow('boom')
    expect(store.functions('p', COMMIT_B)).toHaveLength(1)
    db.handle.exec('DROP TRIGGER fail_functions')

    store.replaceEvolution(
      'p',
      COMMIT_B,
      'last-2-commits',
      evaluateEvolutionWindow(evolutionInput()),
    )
    db.handle.exec(
      "CREATE TRIGGER fail_hotspots BEFORE INSERT ON architecture_evolution_hotspots BEGIN SELECT RAISE(ABORT, 'boom'); END",
    )
    expect(() =>
      store.replaceEvolution(
        'p',
        COMMIT_B,
        'last-2-commits',
        evaluateEvolutionWindow(evolutionInput()),
      ),
    ).toThrow('boom')
    expect(store.evolutionWindows('p', COMMIT_B)).toHaveLength(1)
    db.handle.exec('DROP TRIGGER fail_hotspots')

    const detection = detectArchitectureRisks({
      observedAt: NOW,
      commit: COMMIT_B,
      files: [
        {
          path: 'packages/forgeloop/src/big.ts',
          sloc: 120,
          functionCount: 1,
          cyclomaticTotal: 20,
          fanIn: 0,
          fanOut: 0,
          changeCount: 1,
          churn: 10,
          functions: [
            {
              name: 'big',
              line: 1,
              sloc: 100,
              cyclomaticComplexity: 20,
              cognitiveComplexity: 30,
              maxNestingDepth: 5,
              parameterCount: 1,
            },
          ],
        },
      ],
      graph: {
        nodes: [{ path: 'packages/forgeloop/src/big.ts', layer: 'domain', dependsOn: [] }],
        complete: true,
      },
      history: {
        commits: [
          {
            sha: COMMIT_A,
            at: '2026-12-21T09:00:00.000Z',
            files: ['packages/forgeloop/src/big.ts'],
          },
        ],
      },
    })
    expect(detection.findings.length).toBeGreaterThan(0)
    store.replaceRisks('p', COMMIT_B, detection)
    expect(store.risks('p', COMMIT_B).length).toBe(detection.findings.length)

    store.replaceRisks('p', COMMIT_A, {
      ...detection,
      findings: [],
      resolved: detection.findings.map((f) => ({ ...f, status: 'resolved' })),
    })
    expect(store.risks('p', COMMIT_A)).toContainEqual(
      expect.objectContaining({ status: 'resolved' }),
    )
    const baseReport = evaluateEvolutionWindow(evolutionInput())
    const flagged = {
      ...baseReport,
      files: baseReport.files.map((entry, index) =>
        index === 0 ? { ...entry, highComplexity: true, highPropagation: true } : entry,
      ),
    }
    store.replaceEvolution('p', COMMIT_B, 'flag-hotspots', flagged)
    expect(store.evolutionHotspots('p', COMMIT_B, 'flag-hotspots').length).toBeGreaterThan(0)

    db.handle.exec(
      "CREATE TRIGGER fail_risks BEFORE INSERT ON architecture_risk_instances BEGIN SELECT RAISE(ABORT, 'boom'); END",
    )
    expect(() => store.replaceRisks('p', COMMIT_B, detection)).toThrow('boom')
    expect(store.risks('p', COMMIT_B).length).toBe(detection.findings.length)
    db.handle.exec('DROP TRIGGER fail_risks')
  })
})

it('publishes only the exact staged reference and rolls back when the point write fails', () => {
  const staged = join(root, 'stage.sqlite')
  const stage = Database.open(staged)
  const source = new Repository(stage).architectureP1
  for (const project of ['p', 'other']) {
    source.replaceSnapshot({
      project,
      commit: COMMIT_A,
      algorithmVersion: 'v1',
      generatedAt: NOW,
      payload: { commit: COMMIT_A },
    })
    source.recordRun({ project, refCommit: COMMIT_A, generatedAt: NOW, payload: { ref: COMMIT_A } })
  }
  stage.close()
  expect(() => store.publishStaged(staged, 'p', COMMIT_B, () => {})).toThrow('提交')
  expect(() =>
    store.publishStaged(staged, 'p', { commit: COMMIT_B, selected: [COMMIT_A] }, () => {}),
  ).toThrow('暂存清单缺少目标提交')
  expect(() =>
    store.publishStaged(staged, 'p', COMMIT_A, () => {
      throw new Error('point failed')
    }),
  ).toThrow('point failed')
  expect(store.snapshots('p')).toHaveLength(0)
  store.publishStaged(staged, 'p', COMMIT_A, () => {})
  expect(store.snapshots('p').map((row) => row.commitSha)).toEqual([COMMIT_A])
  expect(store.snapshots('other')).toHaveLength(0)
})

describe('architecture history across partial measurements', () => {
  it('ranks functions by cyclomatic then cognitive complexity, path and source line', () => {
    store.replaceSnapshot({
      project: 'p',
      commit: COMMIT_A,
      algorithmVersion: 'v1',
      generatedAt: NOW,
      payload: { algorithmVersion: 'v1' },
    })
    const sample = sampleFile('src/a.ts', 'export function count(){return 1}').functions[0]
    if (!sample) throw new Error('Missing measured function')
    const entries = [
      { path: 'src/b.ts', name: 'other', line: 2, cyclomaticComplexity: 4, cognitiveComplexity: 5 },
      { path: 'src/a.ts', name: 'late', line: 44, cyclomaticComplexity: 4, cognitiveComplexity: 5 },
      { path: 'src/a.ts', name: 'early', line: 3, cyclomaticComplexity: 4, cognitiveComplexity: 5 },
      {
        path: 'src/a.ts',
        name: 'cognitive',
        line: 25,
        cyclomaticComplexity: 4,
        cognitiveComplexity: 8,
      },
      {
        path: 'src/c.ts',
        name: 'cyclomatic',
        line: 1,
        cyclomaticComplexity: 6,
        cognitiveComplexity: 2,
      },
    ]
    store.replaceFunctionComplexity(
      'p',
      COMMIT_A,
      entries.map(({ path, ...row }, ordinal) => ({
        path,
        ordinal,
        value: { ...sample, ...row, endLine: row.line },
      })),
    )
    const view = architectureP1View(repo, 'p', COMMIT_A)
    expect(view?.functions.map((item) => item.name)).toEqual([
      'cyclomatic',
      'cognitive',
      'early',
      'late',
      'other',
    ])
  })

  it('retains the identity of a legacy snapshot and degrades its non-object fields independently', () => {
    store.replaceSnapshot({
      project: 'p',
      commit: COMMIT_B,
      algorithmVersion: 'legacy',
      generatedAt: NOW,
      payload: null,
    })
    store.replaceFileComplexity('p', COMMIT_B, [sampleFile('src/a.ts', 'export const one=1')])
    store.replaceEvolution('p', COMMIT_B, 'old', evaluateEvolutionWindow(evolutionInput()))
    db.handle
      .prepare('UPDATE architecture_file_complexity SET payload_json=? WHERE project=?')
      .run(Buffer.from('{"path":"untrusted.ts"}'), 'p')
    db.handle.exec(
      "UPDATE architecture_evolution_windows SET payload_json='null' WHERE project='p'",
    )
    db.handle
      .prepare(
        `INSERT INTO architecture_risk_instances
      (project, commit_sha, finding_id, kind, detection_object, status, classification,
       confidence_min, confidence_max, sustained_commit_count, first_seen, last_seen, observed_at, payload_json)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        'p',
        COMMIT_B,
        'legacy',
        'god-module',
        'src/a.ts',
        'new',
        'candidate',
        0,
        0,
        1,
        NOW,
        NOW,
        NOW,
        'null',
      )
    expect(store.files('p', COMMIT_B)).toEqual([undefined])
    const view = architectureP1View(repo, 'p', COMMIT_B)
    expect(view).toMatchObject({ head: COMMIT_B, algorithmVersion: null, generatedAt: NOW })
    expect(view?.series[0]).toMatchObject({ commit: COMMIT_B, fileCount: 0, moduleCount: null })
    expect(view?.files[0]).toMatchObject({ path: '', layer: null, sloc: 0 })
    expect(view?.windows[0]).toMatchObject({ status: 'missing', missingReasons: [] })
    expect(view?.risks[0]).toMatchObject({ id: '', kind: '', evidence: null })
  })

  it('preserves an unobserved risk as historical evidence without ranking it as active', () => {
    const previous = detectArchitectureRisks({
      observedAt: NOW,
      commit: COMMIT_A,
      files: [
        {
          path: 'src/big.ts',
          sloc: 2500,
          functionCount: 170,
          cyclomaticTotal: 520,
          fanIn: 0,
          fanOut: 0,
          changeCount: 1,
          churn: 10,
          functions: [],
        },
      ],
    })
    const next = detectArchitectureRisks({
      observedAt: NOW,
      commit: COMMIT_B,
      errorHandling: [],
      previousFindings: previous.findings,
    })
    store.replaceSnapshot({
      project: 'p',
      commit: COMMIT_B,
      algorithmVersion: 'v1',
      generatedAt: NOW,
      payload: {},
    })
    store.replaceRisks('p', COMMIT_B, next)
    expect(store.risks('p', COMMIT_B)).toContainEqual(
      expect.objectContaining({ id: 'god-module::src/big.ts', status: 'unobserved' }),
    )
    expect(architectureP1View(repo, 'p', COMMIT_B)).toMatchObject({ risks: [], riskTotal: 0 })
  })
})

it('keeps the measured source layer and distinguishes an unassigned file in the same ranking', () => {
  store.replaceSnapshot({
    project: 'p',
    commit: COMMIT_A,
    algorithmVersion: 'v1',
    generatedAt: NOW,
    payload: {},
  })
  const file = sampleFile('src/a.ts', 'export const value=1')
  store.replaceFileComplexity('p', COMMIT_A, [
    { ...file, layer: 'domain' },
    { ...file, path: 'src/b.ts', layer: null },
  ])
  expect(
    architectureP1View(repo, 'p', COMMIT_A)?.files.map((row) => [row.path, row.layer]),
  ).toEqual([
    ['src/a.ts', 'domain'],
    ['src/b.ts', null],
  ])
})
