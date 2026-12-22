import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import type { ArchitectureMetricEvidence } from '../../packages/forgeloop/src/domain/reliability.js'
import {
  ARCHITECTURE_HISTORY_LIMIT,
  architectureCommitOf,
  architectureCommitSha,
  withArchitectureMetrics,
} from '../../packages/forgeloop/src/records/architecture-metrics.ts'
import { arrayFieldOf, parseJsonRecord, recordFieldOf, recordOf } from './support/runtime.ts'

type Text = readonly [zh: string, en: string]
type Values = NonNullable<ArchitectureMetricEvidence['values']>
type RecordValue = Record<string, unknown>

const MAX_INPUT_BYTES = 4 * 1024 * 1024

function text(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error('证据缺少文本字段')
  return value
}

function number(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('证据缺少有效数值')
  return value
}

function list(rows: RecordValue, key: string): RecordValue[] {
  return arrayFieldOf(rows, key).map((row) => recordOf(row))
}

function item(label: Text, value: number | string) {
  return { label, value: String(value) }
}

function percent(value: number): string {
  return (value * 100).toFixed(2) + '%'
}

function ratio(value: unknown): string {
  return value === null ? '—' : percent(number(value))
}

function layerItems(layers: RecordValue, format: (layer: RecordValue) => string): Values {
  return Object.entries(layers).map(([name, value]) => item([name, name], format(recordOf(value))))
}

function auditLayerEvidence(
  audit: RecordValue,
  partial: (summary: Text, values: Values) => ArchitectureMetricEvidence,
): Record<string, ArchitectureMetricEvidence> {
  const modularity = recordFieldOf(audit, 'modularityCohesionPropagation')
  const head = recordFieldOf(modularity, 'head')
  const layers = recordFieldOf(head, 'layers')
  const classes = recordFieldOf(modularity, 'classMetricsHead')
  const lcom = recordFieldOf(classes, 'lcomWithDeclaredFields')
  const shared = recordFieldOf(classes, 'directPublicSharedFieldRatio')
  const wmc = recordFieldOf(classes, 'wmcUnitWeight')
  const dit = recordFieldOf(classes, 'inScopeDIT')
  const noc = recordFieldOf(classes, 'inScopeNOC')
  const fixed = recordFieldOf(modularity, 'fixedCohort')
  const pairs = list(modularity, 'layerPairChanges')
  return {
    'layer-pair-and-node-detail': partial(
      [
        '固定首尾共有文件口径下的传播和层对依赖。',
        'Propagation on shared files and layer-to-layer dependencies.',
      ],
      [
        item(
          ['有依赖边的层对', 'Layer pairs with edges'],
          pairs.filter((pair) => number(pair['after']) > 0).length,
        ),
        ...[...pairs]
          .sort((a, b) => number(b['after']) - number(a['after']))
          .slice(0, 5)
          .map((pair) => {
            const name = text(pair['from']) + ' → ' + text(pair['to'])
            return item([name, name], number(pair['before']) + ' → ' + number(pair['after']))
          }),
        item(
          ['固定文件集合的可达对', 'Reachable pairs on shared files'],
          number(fixed['baselinePairs']) + ' → ' + number(fixed['headPairs']),
        ),
        item(
          ['固定文件集合的传播成本', 'Propagation cost on shared files'],
          ratio(number(fixed['baselinePairs']) / number(fixed['files']) ** 2) +
            ' → ' +
            ratio(number(fixed['headPairs']) / number(fixed['files']) ** 2),
        ),
      ],
    ),
    'component-size': partial(
      [
        '按架构契约分层。各行依次列出文件数和含 TypeScript token 的行数。',
        'By contract layer. Each row lists files and lines containing TypeScript tokens.',
      ],
      layerItems(layers, (layer) => number(layer['files']) + ' / ' + number(layer['tokenLines'])),
    ),
    instability: partial(
      [
        '按不同相邻层计 Ca / Ce / I，基于文件依赖图。',
        'Ca / Ce / I use distinct neighboring layers in the file dependency graph.',
      ],
      layerItems(
        layers,
        (layer) =>
          number(layer['caPeerLayers']) +
          ' / ' +
          number(layer['cePeerLayers']) +
          ' / ' +
          ratio(layer['instabilityByPeerLayer']),
      ),
    ),
    'abstractness-distance': partial(
      [
        '分层 TypeScript 接口与抽象类口径。各行依次列出 A / D。',
        'A / D by layer using TypeScript interfaces and abstract classes.',
      ],
      layerItems(
        layers,
        (layer) =>
          ratio(layer['abstractnessClassInterfaceDeclarations']) +
          ' / ' +
          ratio(layer['distanceFromMainSequenceAdapted']),
      ),
    ),
    'cohesion-and-cut-edges': partial(
      [
        '按架构契约分层。各行依次列出内部密度、依赖内聚率、跨层出边。',
        'By contract layer. Each row lists internal density, internal dependency share and outgoing cross-layer edges.',
      ],
      layerItems(
        layers,
        (layer) =>
          ratio(layer['internalDensity']) +
          ' / ' +
          ratio(layer['internalDependencyShare']) +
          ' / ' +
          number(layer['outgoingCrossLayerEdges']),
      ),
    ),
    'clustered-cost-modularity': partial(
      [
        '已测有向分层模块度 Q，聚类成本仍缺固定成本模型。',
        'Directed modularity Q measured by layer. Cluster cost requires a cost model.',
      ],
      [
        item(
          ['有向模块度 Q', 'Directed modularity Q'],
          number(head['directedModularityQ']).toFixed(4),
        ),
      ],
    ),
    'class-cohesion': partial(
      [
        '仅含可读到已声明实例字段的方法样本。',
        'Sample covers methods with analyzable declared instance fields.',
      ],
      [
        item(
          ['LCOM 中位数 / P90 / 样本', 'LCOM median / P90 / sample'],
          number(lcom['median']) + ' / ' + number(lcom['p90']) + ' / ' + number(lcom['n']),
        ),
        item(
          [
            '公开方法直接共享字段比率中位数 / 样本',
            'Public method direct field-sharing median / sample',
          ],
          ratio(shared['median']) + ' / ' + number(shared['n']),
        ),
      ],
    ),
    'object-oriented-metrics': partial(
      [
        'WMC 每个已实现实例方法权重为 1，继承指标采用项目内可解析类。',
        'WMC uses unit weights for implemented instance methods. Inheritance metrics use resolvable in-project classes.',
      ],
      [
        item(
          ['WMC 中位数 / P90 / 样本', 'WMC median / P90 / sample'],
          number(wmc['median']) + ' / ' + number(wmc['p90']) + ' / ' + number(wmc['n']),
        ),
        item(
          ['DIT 最大值 / 样本', 'DIT max / sample'],
          number(dit['max']) + ' / ' + number(dit['n']),
        ),
        item(
          ['NOC 最大值 / 样本', 'NOC max / sample'],
          number(noc['max']) + ' / ' + number(noc['n']),
        ),
      ],
    ),
  }
}

function auditChangeEvidence(
  audit: RecordValue,
  pointCount: number,
  partial: (summary: Text, values: Values) => ArchitectureMetricEvidence,
): Record<string, ArchitectureMetricEvidence> {
  const changes = recordFieldOf(audit, 'changeDiffusionCochange')
  const top = list(changes, 'topFiles').slice(0, 5)
  const pairs = list(changes, 'repeatedPairs').slice(0, 5)
  const active = number(changes['sourceChangingCommits'])
  return {
    'change-concentration': partial(
      [
        '第一父提交窗口内的活动 TypeScript 文件。',
        'Active TypeScript files in the first-parent window.',
      ],
      [
        item(
          ['活动源码变更提交 / 全部提交', 'Source-changing commits / all commits'],
          active + ' / ' + pointCount,
        ),
        item(['变更文件数', 'Distinct changed files'], number(changes['filesTouchedAcrossWindow'])),
        ...top.map((row) => {
          const file = text(row['file'])
          return item([file, file], number(row['commits']))
        }),
      ],
    ),
    'historical-cochange': partial(
      [
        '文件对按提交统计，支持度和 Lift 以活动源码提交为分母。前后两个置信度对应 A→B、B→A。',
        'File pairs are counted by commit. Support and lift use source-changing commits. Confidence is shown as A→B / B→A.',
      ],
      [
        item(
          ['共变文件对 / 至少两次的文件对', 'Observed pairs / repeated pairs'],
          number(changes['pairCount']) + ' / ' + number(changes['pairsObservedAtLeastTwice']),
        ),
        ...pairs.map((pair) => {
          const name = text(pair['a']) + ' ↔ ' + text(pair['b'])
          return item(
            [name, name],
            [
              number(pair['count']) + '/' + active,
              'support ' + ratio(pair['supportSourceChangingCommits']),
              'confidence ' +
                ratio(pair['confidenceBWhenA']) +
                '/' +
                ratio(pair['confidenceAWhenB']),
              'Jaccard ' + number(pair['jaccard']).toFixed(2),
              'Lift ' + number(pair['liftSourceChangingCommits']).toFixed(2),
            ].join(' · '),
          )
        }),
      ],
    ),
  }
}

function auditBoundaryEvidence(
  audit: RecordValue,
  partial: (summary: Text, values: Values) => ArchitectureMetricEvidence,
): Record<string, ArchitectureMetricEvidence> {
  const boundary = recordFieldOf(audit, 'interfacesDataDelivery')
  const surfaces = recordFieldOf(boundary, 'declaredContractSurfaces')
  const authorities = [
    ['exports', ['npm 公开导出', 'npm exports']] as const,
    ['modelTools', ['模型工具', 'Model tools']] as const,
    ['boardEndpoints', ['看板入口', 'Board endpoints']] as const,
  ]
  const data = recordFieldOf(boundary, 'data')
  const sql = recordFieldOf(data, 'staticSQLHead')
  const delivery = recordFieldOf(boundary, 'delivery')
  const lead = recordFieldOf(delivery, 'verifiedLocalWebLeadHours')
  return {
    'api-surface': partial(
      [
        '清点已声明的入口名称。各行依次列出窗口首尾数量、有增删的提交数。',
        'Declared entry point names. Each row shows opening and closing counts and commits with name changes.',
      ],
      authorities.map(([key, label]) => {
        const entries = recordFieldOf(surfaces, key)
        return item(
          label,
          number(entries['before']) +
            ' → ' +
            number(entries['after']) +
            ' · ' +
            arrayFieldOf(entries, 'changesBetweenConsecutivePoints').length,
        )
      }),
    ),
    'data-ownership-coupling': partial(
      [
        '静态源码 SQL 位点与写入文件。所有权和实际跨界事务另需证据。',
        'Static SQL sites and writer files. Ownership and cross-boundary transactions require separate evidence.',
      ],
      [
        item(
          ['已识别 / 未静态解析 SQL 调用', 'Resolved / unresolved SQL calls'],
          number(sql['literalCalls']) + ' / ' + number(sql['unresolvedCalls']),
        ),
        item(
          ['多个源码文件含写入位点的表', 'Tables with writes in multiple source files'],
          Object.keys(recordFieldOf(data, 'tablesWithLiteralWritesInMultipleFiles')).length,
        ),
      ],
    ),
    'dora-outcomes': partial(
      [
        '本机 Web 安装回执，样本在主线历史窗口外。以下时间为提交至本机启动。',
        'Local Web receipts outside the mainline window. Timing covers commit to local startup.',
      ],
      [
        item(['本机安装样本', 'Local installation samples'], number(lead['n'])),
        item(
          ['时间中位数（分钟）', 'Median lead time (minutes)'],
          (number(lead['median']) * 60).toFixed(2),
        ),
      ],
    ),
  }
}

export function auditEvidence(audit: RecordValue) {
  const baseline = recordFieldOf(audit, 'baseline')
  const commit = baseline['head']
  const observedAt = text(audit['generatedAt'])
  const pointCount = number(baseline['pointCount'])
  const bounds = [text(baseline['firstAt']), text(baseline['lastAt'])]
  if (
    !architectureCommitSha(commit) ||
    !Number.isSafeInteger(pointCount) ||
    pointCount < 1 ||
    !bounds.every((at) => Number.isFinite(Date.parse(at)))
  ) {
    throw new Error('架构审计缺少有效的提交或统计窗口')
  }
  const source = 'Git / TypeScript / dependency-cruiser / SQLite · ' + bounds.join(' → ')
  const partial = (summary: Text, values: Values): ArchitectureMetricEvidence => ({
    status: 'partial',
    source,
    summary,
    values,
  })
  return {
    commit,
    observedAt,
    evidence: {
      ...auditLayerEvidence(audit, partial),
      ...auditChangeEvidence(audit, pointCount, partial),
      ...auditBoundaryEvidence(audit, partial),
    },
  }
}

const scenarioGates = {
  'ci-deploy-recovery': 'recovery',
  'ci-deploy-idempotency': 'idempotency-consistency',
  'ci-offline-host': 'platform-compatibility',
} as const

function ciIdentity(snapshot: RecordValue, project: string) {
  const git = recordFieldOf(snapshot, 'git')
  const ci = recordFieldOf(snapshot, 'ci')
  const commit = git['head']
  const runId = ci['runId']
  const conclusion = ci['conclusion']
  if (
    snapshot['source'] !== 'ci' ||
    text(snapshot['project']).toLowerCase() !== project.toLowerCase() ||
    git['dirty'] !== false ||
    (conclusion !== 'success' && conclusion !== 'failure') ||
    !architectureCommitSha(commit) ||
    ci['head'] !== commit ||
    typeof runId !== 'string' ||
    !/^\d+$/.test(runId)
  )
    throw new Error('CI 快照项目、提交或运行身份不匹配')
  return { commit, runId }
}

export function ciEvidence(snapshot: RecordValue, project: string) {
  const { commit, runId } = ciIdentity(snapshot, project)
  const source = 'GitHub Actions #' + runId
  const evidence: Record<string, ArchitectureMetricEvidence> = {}
  for (const gate of list(snapshot, 'gates')) {
    const id = gate['id']
    const status = gate['status']
    if (typeof id !== 'string' || (status !== 'pass' && status !== 'fail')) continue
    const key = Object.entries(scenarioGates).find(([gateId]) => gateId === id)?.[1]
    if (!key) continue
    const summary = text(gate['command'])
    evidence[key] = { status, source, summary: [summary, summary] }
  }
  if (Object.keys(evidence).length === 0) throw new Error('CI 快照没有完成的架构场景')
  return { commit, observedAt: text(snapshot['generatedAt']), evidence }
}

function flag(name: string): string | undefined {
  const index = process.argv.indexOf(name)
  if (index < 0) return undefined
  const value = process.argv[index + 1]
  if (value === undefined || value === '' || value.startsWith('--'))
    throw new Error('需要指定 ' + name + ' 的值')
  return value
}

export function importArchitectureMetrics(
  db: string,
  project: string,
  kind: 'history' | 'audit' | 'ci',
  file: string,
): number {
  if (file !== '-' && statSync(file).size > MAX_INPUT_BYTES)
    throw new Error('架构度量导入文件超过大小上限')
  const raw = readFileSync(file === '-' ? 0 : file, 'utf8')
  if (Buffer.byteLength(raw) > MAX_INPUT_BYTES) throw new Error('架构度量导入文件超过大小上限')
  const input = parseJsonRecord(raw, '架构度量导入')
  if (input['schemaVersion'] !== 1) throw new Error('不支持的架构度量来源版本')
  if (kind === 'history') {
    const points = arrayFieldOf(input, 'points')
    const last = architectureCommitOf(points.at(-1))
    if (!last || points.length > ARCHITECTURE_HISTORY_LIMIT) throw new Error('无法导入架构历史')
    withArchitectureMetrics(db, (store) =>
      store.replaceHistory(project, points, { kind, commit: last.commit, raw }),
    )
    return points.length
  }
  if (kind === 'audit' && text(input['repository']).toLowerCase() !== project.toLowerCase()) {
    throw new Error('架构审计仓库与目标项目不匹配')
  }
  const { commit, observedAt, evidence } =
    kind === 'audit' ? auditEvidence(input) : ciEvidence(input, project)
  withArchitectureMetrics(db, (store) =>
    store.recordEvidence(project, { kind, commit, raw }, observedAt, evidence),
  )
  return Object.keys(evidence).length
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  try {
    const db = flag('--db')
    const project = flag('--project')
    const inputs = (['history', 'audit', 'ci'] as const).flatMap((kind) => {
      const path = flag('--' + kind)
      return path !== undefined ? [{ kind, path }] : []
    })
    if (db === undefined || project === undefined || inputs.length !== 1) {
      throw new Error(
        '用法：architecture-metrics-import.ts --db <records.sqlite> --project <项目> (--history | --audit | --ci) <证据文件>',
      )
    }
    for (const { kind, path } of inputs) {
      console.log(
        '已写入 ' +
          importArchitectureMetrics(resolve(db), project, kind, path) +
          ' 项架构度量或证据',
      )
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 2
  }
}
