import { describe, expect, it } from 'vitest'
import {
  declaredArchitectureObservations,
  declaredPolicyExceptions,
} from '../src/domain/architecture-declarations.js'
import { structuralDecoupling } from '../src/domain/architecture-decoupling.js'
import { observationDefinition } from '../src/domain/architecture-observation-catalog.js'
import {
  detectArchitectureRisks,
  type ArchitectureRiskInput,
} from '../src/domain/architecture-risks.js'
import {
  analyzeSemanticMapping,
  parseSemanticMappingBlocks,
} from '../src/domain/architecture-semantic-mapping.js'

const at = '2026-12-12T00:00:00.000Z'
const file = { kind: 'file', path: 'src/ship.ts' }
const rule = { kind: 'rule', id: 'tracking' }
const capability = { kind: 'capability', id: 'delivery' }
const requirement = { kind: 'requirement', id: 'shipping' }
const component = { kind: 'component', id: 'worker' }
const symbol = { kind: 'symbol', path: file.path, symbol: 'dispatch' }
function fence(value: unknown) {
  return ['```forgeloop-semantic-mapping', JSON.stringify(value), '```'].join('\r\n')
}

describe('需求库语义映射', () => {
  it('标准化名称、符号和可选列表，并保留所有引用类型', () => {
    const mappings = [
      { kind: 'mapping', from: requirement, to: file },
      { kind: 'mapping', from: capability, to: rule },
      { kind: 'mapping', from: rule, to: symbol },
      { kind: 'mapping', from: capability, to: component },
    ]
    const body = fence([
      { ...capability, goal: ' ship ' },
      {
        ...rule,
        id: ' tracking ',
        symbols: [{ path: ' src/ship.ts ', symbol: ' dispatch ' }],
        components: [' worker '],
        files: null,
      },
      { ...component, files: [' src/ship.ts '], rules: [' tracking '], capabilities: null },
      ...mappings,
    ])
    expect(parseSemanticMappingBlocks(body)).toEqual({
      blocks: [
        { ...capability, goal: 'ship' },
        {
          ...rule,
          capability: null,
          symbols: [{ path: file.path, symbol: 'dispatch' }],
          components: ['worker'],
          files: [],
        },
        { ...component, files: [file.path], rules: ['tracking'], capabilities: [] },
        ...mappings,
      ],
      errors: [],
    })
  })

  it('隔离错误声明并报告其围栏编号，继续解析有效的相邻项', () => {
    const invalid: unknown[] = [
      null,
      [],
      false,
      { kind: 'other' },
      { kind: 'capability', id: ' ' },
      { ...rule, files: 42 },
      { ...rule, components: [''] },
      { ...rule, symbols: {} },
      { ...rule, symbols: [null] },
      { ...rule, symbols: [{ symbol: 'f' }] },
      { ...rule, symbols: [{ path: 'x' }] },
      component,
      { ...component, id: null, files: [] },
      { ...component, files: ['f'], capabilities: [2] },
      { ...component, files: [], rules: {} },
      { kind: 'mapping', from: [], to: rule },
      ...[
        null,
        { kind: 'other' },
        { kind: 'rule' },
        { kind: 'file' },
        { kind: 'symbol', symbol: 'f' },
        { kind: 'symbol', path: 'x' },
      ].map((to) => ({ kind: 'mapping', from: rule, to })),
    ]
    const body = [
      fence(capability),
      fence([...invalid, rule]),
      fence({ ...component, files: ['app.ts'] }),
    ].join('\n')
    const result = parseSemanticMappingBlocks(body)
    expect(result.errors).toEqual(invalid.map(() => 'block 2: invalid semantic mapping block'))
    expect(result.blocks).toEqual([
      { ...capability, goal: null },
      { ...rule, files: [], symbols: [], components: [], capability: null },
      { ...component, files: ['app.ts'], rules: [], capabilities: [] },
    ])
  })

  it('合并同一组件的多份声明，过滤测试文件和已正式映射的 Git 候选', () => {
    const body = fence([
      capability,
      rule,
      { ...component, files: [file.path], rules: ['tracking'] },
      { ...component, files: ['src/queue.ts'], capabilities: ['delivery'], rules: ['tracking'] },
      { kind: 'component', id: 'web', files: ['src/web.ts'] },
      { kind: 'mapping', from: capability, to: rule },
      { kind: 'mapping', from: capability, to: component },
      { kind: 'mapping', from: requirement, to: file },
      { kind: 'mapping', from: rule, to: symbol },
    ])
    const analysis = analyzeSemanticMapping({
      productionFiles: [file.path, 'src/queue.ts', 'src/web.ts'],
      library: [
        {
          id: 'shipping',
          status: 'confirmed',
          versions: [{ version: 2, status: 'confirmed', body }],
        },
      ],
      citations: [file.path, 'tests/ship.ts', 'src/web.ts'].map((path) => ({
        id: 'shipping',
        version: 2,
        sha: 'a'.repeat(40),
        path,
        digest: 'b'.repeat(64),
      })),
    })
    expect(analysis.formal.components).toEqual([
      { componentId: 'web', capabilityCount: 0, ruleCount: 0, fileCount: 1 },
      { componentId: 'worker', capabilityCount: 1, ruleCount: 1, fileCount: 2 },
    ])
    expect(analysis.formal.rules).toEqual([
      { ruleId: 'tracking', locationCount: 3, fileCount: 2, componentCount: 1, tested: false },
    ])
    expect(analysis.mappings.gitHistoryCandidates).toMatchObject([
      { from: requirement, to: { kind: 'file', path: 'src/web.ts' } },
    ])
  })
})

describe('架构观测口径', () => {
  const graph = [
    { path: 'a', layer: 'ui', dependsOn: ['b', 'c', 'external'] },
    { path: 'b', layer: 'domain', dependsOn: ['c'] },
    { path: 'c', layer: 'domain', dependsOn: [] },
  ]
  it('目录只接受登记的指标名，排除继承属性', () => {
    expect(observationDefinition('constructor')).toBeUndefined()
    expect(observationDefinition('boundary-leaks')).toMatchObject({
      scope: 'commit',
      sources: ['contract', 'git'],
    })
  })

  it('只收录有效权重，影响范围对多条到达路径去重', () => {
    const result = declaredArchitectureObservations(graph, {
      revision: 'rev',
      weights: { a: -1, b: Infinity, c: 1_000_000, external: 2 },
    })
    expect(result).toMatchObject([
      {
        metric: 'weighted-propagation',
        values: [{ id: 'c', values: { unweightedImpact: 2, weightedImpact: 2_000_000 } }],
      },
    ])
    expect(
      declaredArchitectureObservations(graph, {
        revision: 'rev',
        weights: { a: '1', b: 1_000_001 },
      }),
    ).toEqual([])
  })

  it('分区必须有唯一模块名、有效终端标记，且不重复占用文件', () => {
    const ui = { id: 'ui', terminal: true, files: ['a'] }
    const domain = { id: 'core', terminal: false, files: ['b', 'c'] }
    for (const invalid of [
      null,
      { ...domain, id: 'ui' },
      { ...domain, terminal: 'no' },
      { ...domain, files: ['b', 'b'] },
      { ...domain, files: [] },
      { ...domain, files: ['a', 'b', 'c'] },
      { ...domain, files: ['b', 'unknown'] },
    ]) {
      expect(
        declaredArchitectureObservations(graph, { revision: 'v1', designModules: [ui, invalid] }),
      ).toEqual([])
    }
    expect(
      declaredArchitectureObservations(graph, { revision: 'v1', designModules: [ui, domain] }),
    ).toMatchObject([{ metric: 'decoupling-level', values: [{ id: 'ui' }, { id: 'core' }] }])
  })

  it('组件不能重复占用文件或公开其他组件的入口，空职责不计入内聚度', () => {
    const ui = { id: 'ui', files: ['a'], publicFiles: [], capabilities: [] }
    const domain = { id: 'domain', files: ['b', 'c'], publicFiles: ['b'], capabilities: ['pay'] }
    for (const invalid of [
      null,
      { ...domain, id: 'ui' },
      { ...domain, files: ['a'] },
      { ...domain, publicFiles: ['a'] },
      { ...domain, capabilities: ['pay', 'pay'] },
    ]) {
      expect(
        declaredArchitectureObservations(graph, { revision: 'v1', components: [ui, invalid] }),
      ).toEqual([])
    }
    expect(
      declaredArchitectureObservations(graph, { revision: 'v1', components: [ui, domain] }),
    ).toMatchObject([
      {
        metric: 'boundary-leaks',
        values: [
          { id: 'a→b', values: { approved: 1, privateUses: 0 } },
          { id: 'a→c', values: { approved: 0, privateUses: 1 } },
        ],
      },
      {
        metric: 'semantic-cohesion',
        values: [{ id: 'component:domain' }, { id: 'capability:pay' }],
      },
    ])
  })

  it('剔除未经登记和日期倒置的例外，未到生效期的关单不冲销逾期', () => {
    const entry = {
      id: 'move',
      approvalRef: 'ref',
      approvedAt: '2026-12-01',
      expiresAt: '2026-12-05',
    }
    const exceptions = [
      null,
      { ...entry, approvalRef: ' ' },
      { ...entry, approvedAt: 'bad' },
      { ...entry, expiresAt: '2026-11-01' },
      { ...entry, closedAt: '2026-12-13' },
    ]
    expect(declaredPolicyExceptions({ exceptions }, at)).toMatchObject([
      {
        metric: 'policy-exceptions',
        values: [{ id: 'move / ref', values: { open: 1, closed: 0, overdue: 1 } }],
      },
    ])
    expect(declaredPolicyExceptions({ exceptions: [entry, entry] }, at)).toEqual([])
  })
})

describe('结构解耦的分层与比较', () => {
  const layerOrder = ['ui', 'domain']
  const nodes = [
    { path: 'view', layer: 'ui', dependsOn: ['adapter'] },
    { path: 'adapter', dependsOn: ['view'] },
    { path: 'model', layer: 'domain', dependsOn: ['adapter'] },
  ]
  it('无分层文件沿用环内已知层级，缺失当前图时禁止比较', () => {
    const previous = structuralDecoupling({ nodes, layerOrder })
    expect(previous.assignments).toContainEqual(
      expect.objectContaining({ path: 'adapter', assignedLayer: 'ui', cyclic: true }),
    )
    expect(previous.counts).toMatchObject({ upwardEdges: 1, cyclicFiles: 2 })
    expect(structuralDecoupling({ nodes: [], layerOrder, previous }).change).toMatchObject({
      comparable: false,
      scoreAfter: null,
      scoreDelta: null,
    })
    const older = { ...previous, algorithm: { ...previous.algorithm, version: '0.1' } }
    expect(structuralDecoupling({ nodes, layerOrder, previous: older }).change?.reason).toContain(
      '算法',
    )
  })

  it('对等额贡献增量按模块名称排序', () => {
    const previous = structuralDecoupling({ nodes, layerOrder })
    const current = structuralDecoupling({
      nodes: nodes.map(({ path }) => ({ path, dependsOn: [] })),
      layerOrder,
      previous,
    })
    expect(current.change?.topIncrease.map((item) => item.module)).toEqual([
      'unlayered:adapter',
      'unlayered:model',
      'unlayered:view',
    ])
  })

  it('拒绝非法榜单长度与空图层名', () => {
    for (const topContributors of [-1, 0.5, Infinity]) {
      expect(() =>
        structuralDecoupling({ nodes, layerOrder, parameters: { topContributors } }),
      ).toThrow('topContributors')
    }
    expect(() => structuralDecoupling({ nodes, layerOrder: ['ui', ' '] })).toThrow('空图层名')
  })
})

describe('候选风险证据', () => {
  const node = { path: 'ship', dependsOn: [] }
  const commit = { sha: 'c', at, files: ['ship'] }
  const exception = { concern: 'retry', files: ['a', 'b', 'c'], sites: 4 }
  const duplicate = { rule: 'allow', locations: [{ file: 'a' }, { file: 'b' }] }
  const machine = { machine: 'order', observations: [] }
  const coordinator = { coordinator: 'ship', observations: [] }
  const spread = { responsibility: 'booking', components: ['a', 'b', 'c'] }
  const fn = { name: 'dispatch', sloc: 15, cyclomaticComplexity: 16 }
  const invalid: [Partial<ArchitectureRiskInput>, string][] = [
    [{ observedAt: ' ' }, '缺少或无效的观察时间'],
    [{ observedAt: 'invalid' }, '无效的观察时间'],
    [{ thresholds: { minGraphNodes: -1 } }, '无效的风险阈值'],
    [{ thresholds: { minHistoryCommits: NaN } }, '无效的风险阈值'],
    [{ files: [{ path: '' }] }, '文件事实缺少路径'],
    [{ files: [{ path: 'a', churn: -1 }] }, '变更行数'],
    [{ files: [{ path: 'b', sloc: Infinity }] }, 'SLOC'],
    [{ files: [{ path: 'x', functions: [{ ...fn, name: ' ' }] }] }, '缺少函数名'],
    [{ files: [{ path: 'x' }, { path: 'x' }] }, '重复的文件事实'],
    [{ graph: { nodes: [{ ...node, path: ' ' }] } }, '图节点缺少路径'],
    [{ graph: { nodes: [node, node] } }, '重复的图节点'],
    [{ history: { commits: [{ ...commit, sha: ' ' }] } }, '提交缺少 SHA'],
    [{ history: { commits: [commit, commit] } }, '重复的提交'],
    [{ errorHandling: [{ ...exception, concern: '' }] }, '缺少关注点名称'],
    [{ errorHandling: [exception, exception] }, '重复的错误处理关注点'],
    [{ duplicatedRules: [{ ...duplicate, rule: ' ' }] }, '缺少规则名称'],
    [{ duplicatedRules: [duplicate, duplicate] }, '重复的业务规则证据'],
    [{ stateMachines: [{ ...machine, machine: '' }] }, '状态机证据缺少名称'],
    [{ stateMachines: [machine, machine] }, '重复的状态机证据'],
    [{ coordinators: [{ ...coordinator, coordinator: '' }] }, '协调器证据缺少路径'],
    [{ coordinators: [coordinator, coordinator] }, '重复的协调器证据'],
    [{ responsibilitySpreads: [{ ...spread, responsibility: '' }] }, '缺少职责名称'],
    [{ responsibilitySpreads: [spread, spread] }, '重复的职责扩散证据'],
  ]
  it.each(invalid)('拒绝冲突或无效的输入 %#', (input, message) => {
    expect(() => detectArchitectureRisks({ observedAt: at, ...input })).toThrow(message)
  })

  it('历史不完整、依赖未解析和协调器证据不足分别保留原因', () => {
    const result = detectArchitectureRisks({
      observedAt: at,
      graph: { nodes: [node, { path: 'ui', dependsOn: ['missing'] }] },
      history: { complete: false, commits: [commit] },
      coordinators: [coordinator],
      stateMachines: [],
    })
    expect(result.assessments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'shotgun-surgery',
          active: null,
          reason: '提交历史被标记为不完整',
        }),
        expect.objectContaining({
          kind: 'hub-like-dependency',
          active: null,
          reason: '依赖图包含未解析的依赖目标: ui -> missing',
        }),
        expect.objectContaining({
          kind: 'coordinator-absorbing-responsibilities',
          active: null,
          reason: '没有协调器具备足够的观测点',
        }),
        expect.objectContaining({ kind: 'growing-state-machine', active: 0 }),
      ]),
    )
    expect(result.exclusions).toMatchObject([
      {
        kind: 'coordinator-absorbing-responsibilities',
        object: 'ship',
        reason: '观测点不足: 0 < 2',
      },
    ])
  })

  it('保留多处同名函数的证据，区分缺少函数清单和缺少变更次数', () => {
    const result = detectArchitectureRisks({
      observedAt: at,
      layers: { ship: 'ui', lib: ' ' },
      graph: {
        nodes: [
          { ...node, dependsOn: ['ship', 'lib'], layer: 'domain' },
          { path: 'lib', layer: ' ', dependsOn: [] },
        ],
      },
      files: [
        {
          path: 'ship',
          sloc: 850,
          functionCount: 30,
          layer: 'runtime',
          functions: [{ ...fn, line: 42 }, fn, fn],
        },
        { path: 'lib', churn: 310, layer: null },
      ],
    })
    expect(result.findings).toMatchObject([
      { kind: 'god-module', evidence: { layer: 'runtime' } },
      { detectionObject: 'ship#dispatch#1', evidence: { line: null } },
      { detectionObject: 'ship#dispatch#2', evidence: { line: null } },
      { detectionObject: 'ship#dispatch#3', evidence: { line: 42 } },
    ])
    expect(result.exclusions).toEqual(
      expect.arrayContaining([
        { kind: 'god-function', object: 'lib', reason: 'missing-function-facts' },
        { kind: 'high-churn-shared-module', object: 'lib', reason: 'missing-change-count' },
        { kind: 'high-churn-shared-module', object: 'ship', reason: 'missing-churn' },
      ]),
    )
  })

  it('同一时间的增长证据缺少已核实顺序时保持未知，不按提交名或数量猜测先后', () => {
    const result = detectArchitectureRisks({
      observedAt: at,
      stateMachines: [
        {
          ...machine,
          observations: [
            { at, branchCount: 6, commit: 'v2' },
            { at, branchCount: 4 },
            { at, branchCount: 3 },
          ],
        },
      ],
      coordinators: [
        {
          ...coordinator,
          observations: [
            { at, responsibilities: ['a', 'b', 'c', 'd', 'e'], commit: 'v2' },
            { at, responsibilities: ['a', 'b'] },
            { at, responsibilities: ['a'] },
          ],
        },
      ],
    })
    expect(result.findings).toEqual([])
    expect(result.assessments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'growing-state-machine', evaluated: false }),
        expect.objectContaining({
          kind: 'coordinator-absorbing-responsibilities',
          evaluated: false,
        }),
      ]),
    )
    expect(result.exclusions).toMatchObject([
      { kind: 'growing-state-machine', object: 'order', reason: '观测顺序无法核实' },
      {
        kind: 'coordinator-absorbing-responsibilities',
        object: 'ship',
        reason: '观测顺序无法核实',
      },
    ])
  })

  it('同一时间的增长证据按已核实顺序排序，省略不存在的提交和定位', () => {
    const result = detectArchitectureRisks({
      observedAt: at,
      stateMachines: [
        {
          ...machine,
          observations: [
            { at, branchCount: 6, commit: 'v2', order: 2 },
            { at, branchCount: 4, order: 1 },
            { at, branchCount: 3, order: 0 },
          ],
        },
      ],
      coordinators: [
        {
          ...coordinator,
          observations: [
            { at, responsibilities: ['a', 'b', 'c', 'd', 'e'], commit: 'v2', order: 2 },
            { at, responsibilities: ['a', 'b'], order: 1 },
            { at, responsibilities: ['a'], order: 0 },
          ],
        },
      ],
    })
    expect(result.findings).toMatchObject([
      {
        kind: 'growing-state-machine',
        evidence: { firstBranchCount: 3, lastBranchCount: 6 },
        commits: ['v2'],
        files: [],
        functions: [],
      },
      {
        kind: 'coordinator-absorbing-responsibilities',
        evidence: { growth: 4, addedResponsibilities: ['b', 'c', 'd', 'e'] },
        commits: ['v2'],
      },
    ])
    expect(detectArchitectureRisks({ observedAt: at, coordinators: [] }).summary.active).toBe(0)
  })

  it('证据按文件、函数和行号排列，未知行号保持为空', () => {
    const position = { file: 'a', name: 'handler' }
    const locations = [
      { file: 'b' },
      { file: 'a', function: 'handler', line: 3 },
      { file: 'a', function: 'handler' },
      { file: 'a' },
      { file: 'a' },
    ]
    const result = detectArchitectureRisks({
      observedAt: at,
      errorHandling: [
        {
          ...exception,
          functions: [{ ...position, line: 8 }, position, position, { ...position, name: 'abort' }],
        },
      ],
      duplicatedRules: [{ ...duplicate, locations }],
      responsibilitySpreads: [spread],
    })
    expect(result.findings).toMatchObject([
      {
        kind: 'scattered-error-handling',
        functions: [
          { name: 'abort' },
          { ...position, line: null },
          { ...position, line: null },
          { ...position, line: 8 },
        ],
      },
      {
        kind: 'duplicated-business-rule',
        functions: [
          { ...position, line: null },
          { ...position, line: 3 },
        ],
      },
      { kind: 'cross-component-responsibility-spread', commits: [], files: [] },
    ])
  })

  it('合并重复历史时仍活跃的发现优先，较旧的观测不能回退最后发现时间', () => {
    const active = detectArchitectureRisks({ observedAt: at, errorHandling: [exception] }).findings
    const resolved = detectArchitectureRisks({
      observedAt: at,
      errorHandling: [],
      previousFindings: active,
    }).resolved
    const replay = detectArchitectureRisks({
      observedAt: '2026-12-10',
      errorHandling: [exception],
      previousFindings: [...resolved, ...active, ...resolved],
    })
    expect(replay.findings).toMatchObject([
      { status: 'persisting', sustainedCommitCount: 2, lastSeen: at },
    ])
    expect(replay.resolved).toEqual([])
  })
})
