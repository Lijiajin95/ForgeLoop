import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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
