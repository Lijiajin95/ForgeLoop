export type ObservationScope =
  'commit' | 'task' | 'deployment' | 'runtime' | 'scenario' | 'experiment'
export type ObservationSource =
  'contract' | 'git' | 'workflow' | 'ci' | 'runtime' | 'scenario' | 'experiment'
export type ObservationText = readonly [zh: string, en: string]
export type ObservationUnit = 'count' | 'ratio' | 'ms' | 'seconds' | 'decimal'
export type ReductionKind = 'sum' | 'mean' | 'median' | 'p95' | 'p99' | 'max' | 'ratio'

export interface ObservationReading {
  readonly label: ObservationText
  readonly kind: ReductionKind
  readonly field: string
  readonly denominator?: string
  readonly unbounded?: boolean
  readonly unit: ObservationUnit
}

export interface ObservationDefinition {
  readonly scope: ObservationScope
  readonly sources: readonly ObservationSource[]
  readonly population: ObservationText
  readonly readings: readonly ObservationReading[]
}

const sum = (field: string, zh: string, en: string): ObservationReading => ({
  label: [zh, en],
  kind: 'sum',
  field,
  unit: 'count',
})

const statistic = (
  kind: 'mean' | 'median' | 'p95' | 'p99' | 'max',
  field: string,
  label: ObservationText,
  unit: ObservationUnit = 'ms',
): ObservationReading => ({ label, kind, field, unit })

const rate = (
  field: string,
  denominator: string,
  label: ObservationText,
  unit: 'ratio' | 'decimal' = 'ratio',
): ObservationReading => ({ label, kind: 'ratio', field, denominator, unit })

const definition = (
  scope: ObservationScope,
  sources: readonly ObservationSource[],
  population: ObservationText,
  ...readings: ObservationReading[]
): ObservationDefinition => ({ scope, sources, population, readings })

export const architectureObservationCatalog: Readonly<Record<string, ObservationDefinition>> = {
  'required-relations': definition(
    'commit',
    ['contract', 'ci'],
    ['已声明的必需关系', 'Declared required relations'],
    rate('missing', 'expected', ['必需关系缺失比例', 'Missing required relations']),
  ),
  'boundary-leaks': definition(
    'commit',
    ['contract', 'git'],
    ['具有边界归属的跨界引用', 'Cross-boundary references with ownership'],
    rate('privateUses', 'classified', ['私有引用比例', 'Private-reference share']),
    rate('approved', 'classified', ['公共入口比例', 'Public-entry share']),
    rate('disallowed', 'layerCrossings', ['禁止跨层引用比例', 'Disallowed layer references']),
  ),
  'rule-evidence': definition(
    'commit',
    ['ci', 'contract'],
    ['已声明的关键规则', 'Declared critical rules'],
    rate('covered', 'rules', ['正反用例覆盖比例', 'Positive and negative test coverage']),
  ),
  'policy-exceptions': definition(
    'runtime',
    ['contract', 'workflow'],
    ['实际登记的规则例外', 'Recorded policy exceptions'],
    sum('open', '未关闭例外', 'Open exceptions'),
    rate('overdue', 'open', ['未关闭例外逾期比例', 'Overdue among open exceptions']),
    sum('closed', '关闭例外', 'Closed exceptions'),
  ),
  'weighted-propagation': definition(
    'commit',
    ['contract', 'git'],
    ['登记权重的节点', 'Nodes with recorded weights'],
    statistic('mean', 'weightedImpact', ['平均加权影响', 'Mean weighted impact'], 'decimal'),
    sum('unweightedImpact', '未加权影响', 'Unweighted impact'),
  ),
  'decoupling-level': definition(
    'commit',
    ['contract', 'git'],
    ['固定设计规则分区的模块', 'Modules in a fixed design-rule partition'],
    {
      label: ['解耦水平 DL', 'Decoupling level DL'],
      kind: 'sum',
      field: 'contribution',
      unit: 'ratio',
    },
  ),
  'semantic-cohesion': definition(
    'commit',
    ['contract', 'workflow'],
    ['确认映射的业务能力或组件', 'Mapped capabilities or components'],
    statistic(
      'mean',
      'componentsPerCapability',
      ['每项能力涉及的组件数', 'Components per capability'],
      'count',
    ),
    statistic(
      'mean',
      'capabilitiesPerComponent',
      ['每组件承担的能力数', 'Capabilities per component'],
      'count',
    ),
  ),
  'architectural-smells': definition(
    'commit',
    ['contract', 'git'],
    ['具有版本化判定规则的实例', 'Instances under versioned detection rules'],
    sum('open', '观察到的坏味道实例', 'Observed smell instances'),
    statistic('median', 'lifetimeSeconds', ['持续时间中位数', 'Median persistence'], 'seconds'),
  ),
  'task-impact': definition(
    'task',
    ['workflow'],
    ['关联了提交与组件的任务', 'Tasks linked to commits and components'],
    rate('cross', 'eligible', ['跨组件任务率', 'Cross-component task rate']),
    statistic('mean', 'components', ['每任务触及组件数', 'Components per task'], 'count'),
    statistic('mean', 'touchedFiles', ['每任务触及文件数', 'Files per linked task'], 'count'),
  ),
  'change-burden-debt': definition(
    'task',
    ['workflow'],
    ['已归因且有成本记录的任务', 'Attributed tasks with recorded costs'],
    rate('reworkMs', 'totalMs', ['返工耗时比例', 'Rework time share']),
    statistic('median', 'debtMs', ['还债额外耗时中位数', 'Median debt cost']),
    statistic('median', 'taskEffortMs', ['已计费任务耗时中位数', 'Median charged task time']),
  ),
  'api-breaking-impact': definition(
    'commit',
    ['ci', 'scenario', 'git'],
    ['验证过的接口与消费者对', 'Validated interfaces and consumers'],
    sum('breaking', '破坏性变化', 'Breaking changes'),
    sum('affected', '受影响消费者', 'Affected consumers'),
    sum('removedNames', '公开名称删除', 'Removed public names'),
  ),
  'compatibility-and-retirement': definition(
    'scenario',
    ['ci', 'scenario', 'workflow'],
    ['登记且应支持的版本对', 'Registered supported version pairs'],
    rate('compatible', 'expected', ['契约兼容率', 'Contract compatibility rate']),
    statistic('median', 'supportSeconds', ['支持窗口中位数', 'Median support window'], 'seconds'),
    statistic(
      'median',
      'retiredSeconds',
      ['实际弃用时长中位数', 'Median time to retirement'],
      'seconds',
    ),
  ),
  'replacement-cost': definition(
    'scenario',
    ['scenario', 'ci'],
    ['按同一验收执行的替换场景', 'Replacement trials under the same acceptance criteria'],
    statistic('median', 'components', ['变更组件中位数', 'Median changed components'], 'count'),
    statistic('median', 'contracts', ['变更契约中位数', 'Median changed contracts'], 'count'),
    statistic('median', 'lines', ['变更行中位数', 'Median changed lines'], 'count'),
    statistic('median', 'elapsedMs', ['替换时间中位数', 'Median replacement time']),
    rate('passed', 'attempted', ['替换验收通过率', 'Replacement acceptance rate']),
  ),
  'event-coupling': definition(
    'runtime',
    ['runtime', 'scenario'],
    ['按事件类型关联的收发实例', 'Correlated event pairs by type'],
    statistic('p95', 'delayMs', ['投递延迟 P95', 'Delivery latency P95']),
    statistic('max', 'producers', ['最大生产者数', 'Maximum producers'], 'count'),
    statistic('max', 'consumers', ['最大消费者数', 'Maximum consumers'], 'count'),
    sum('cross', '跨域联动', 'Cross-domain deliveries'),
  ),
  'data-ownership-coupling': definition(
    'commit',
    ['contract', 'git', 'scenario'],
    ['有归属和访问规则的数据资源', 'Data resources with ownership and access rules'],
    sum('unauthorized', '越界访问', 'Boundary violations'),
    sum('multipleWriters', '多写方资源', 'Resources with multiple writers'),
    sum('crossTransactions', '跨界事务', 'Cross-boundary transactions'),
    sum('staticSqlSites', '已识别静态 SQL 位点', 'Resolved static SQL sites'),
    sum(
      'staticMultiFileWrites',
      '多个源码文件含写入的表数',
      'Tables written from multiple source files',
    ),
  ),
  'migration-impact': definition(
    'scenario',
    ['scenario', 'ci'],
    ['以真实历史数据校验的迁移', 'Migration trials with historical data'],
    statistic('max', 'contracts', ['最大受影响契约数', 'Maximum affected contracts'], 'count'),
    statistic('max', 'consumers', ['最大受影响消费者数', 'Maximum affected consumers'], 'count'),
    statistic('p95', 'lockedMs', ['锁定时间 P95', 'Lock time P95']),
    rate('rollbackPassed', 'rollbackTried', ['回滚成功率', 'Rollback success rate']),
    sum('lostRecords', '未恢复记录', 'Unrestored records'),
    statistic('median', 'migrationMs', ['升级打开耗时中位数', 'Median migration open time']),
  ),
  'build-impact': definition(
    'task',
    ['ci', 'workflow'],
    ['可比较的变更构建与测试样本', 'Comparable changed builds and tests'],
    statistic('median', 'packages', ['重建包中位数', 'Median rebuilt packages'], 'count'),
    statistic('median', 'tests', ['执行测试中位数', 'Median executed tests'], 'count'),
    sum('cacheMisses', '已记录缓存未命中', 'Recorded cache misses'),
    statistic('median', 'elapsedMs', ['耗时中位数', 'Median run time']),
  ),
  'coordinated-release': definition(
    'deployment',
    ['workflow', 'ci'],
    ['同一交付单元集合的有效发布', 'Eligible releases with the same delivery-unit set'],
    rate('coordinated', 'releases', ['同步发布率', 'Coordinated release rate']),
    statistic(
      'max',
      'verifiedTargets',
      ['同产物最多已核验目标', 'Maximum verified targets per artifact'],
      'count',
    ),
  ),
  testability: definition(
    'scenario',
    ['ci', 'scenario', 'contract'],
    ['登记的关键路径与真实边界用例', 'Registered critical paths and real-boundary cases'],
    rate('verifiedPaths', 'registeredPaths', [
      '关键路径独立验证覆盖率',
      'Independent critical-path coverage',
    ]),
    rate('realCases', 'executedCases', ['真实边界用例比例', 'Real-boundary case share']),
    statistic('median', 'setupMs', ['环境搭建时间中位数', 'Median environment setup']),
  ),
  'runtime-performance': definition(
    'runtime',
    ['runtime', 'scenario'],
    ['同一环境与操作的实际请求', 'Observed requests for one operation and environment'],
    statistic('median', 'latencyMs', ['延迟 P50', 'Latency P50']),
    statistic('p95', 'latencyMs', ['延迟 P95', 'Latency P95']),
    statistic('p99', 'latencyMs', ['延迟 P99', 'Latency P99']),
    rate('completed', 'elapsedSeconds', ['吞吐（次/秒）', 'Throughput (requests/s)'], 'decimal'),
    statistic('p95', 'queueMs', ['排队 P95', 'Queue latency P95']),
    statistic('max', 'rssBytes', ['内存峰值（字节）', 'Peak memory (bytes)'], 'count'),
  ),
  scalability: definition(
    'scenario',
    ['scenario', 'ci'],
    ['固定环境逐级施压的负载档', 'Load levels in a fixed environment'],
    statistic(
      'max',
      'sustainableRps',
      ['最高达标吞吐（次/秒）', 'Maximum sustainable throughput'],
      'decimal',
    ),
    rate('cost', 'succeeded', ['单位成功成本', 'Cost per success'], 'decimal'),
    statistic(
      'max',
      'observedRps',
      ['短时实测吞吐峰值（次/秒）', 'Peak observed short-run throughput'],
      'decimal',
    ),
    statistic('max', 'testedConcurrency', ['实际最高并发', 'Highest tested concurrency'], 'count'),
  ),
  availability: definition(
    'runtime',
    ['runtime', 'scenario'],
    ['受同一 SLO 约束的有效操作', 'Eligible operations under one SLO'],
    rate('succeeded', 'eligible', ['按时成功率', 'Timely success rate']),
    {
      ...rate('failed', 'allowedFailures', ['错误预算消耗比例', 'Error budget consumption']),
      unbounded: true,
    },
  ),
  isolation: definition(
    'scenario',
    ['scenario', 'ci'],
    ['同窗可用的故障隔离单元', 'Eligible isolation units observed together'],
    rate('affected', 'eligible', ['故障影响比例', 'Failure blast radius']),
  ),
  'authorization-coverage': definition(
    'scenario',
    ['ci', 'scenario', 'contract'],
    ['登记且应受控的操作和拒绝用例', 'Registered guarded operations and rejection cases'],
    rate('checked', 'required', ['授权检查覆盖率', 'Authorization coverage']),
    sum('unexpectedSuccess', '意外放行', 'Unexpected permission grants'),
  ),
  traceability: definition(
    'task',
    ['workflow', 'runtime'],
    ['可审计的执行实例', 'Auditable execution instances'],
    rate('complete', 'eligible', ['证据完整关联率', 'Complete traceability rate']),
    sum('unmatched', '无法关联的记录', 'Unmatched records'),
  ),
  'task-retention': definition(
    'task',
    ['workflow'],
    ['已建立候选与提交关联的任务', 'Tasks linked to a candidate and commit'],
    rate('fullyRetained', 'assessed', ['任务变化完整保留率', 'Full task-change retention rate']),
    rate('partiallyRetained', 'assessed', [
      '任务变化部分保留率',
      'Partial task-change retention rate',
    ]),
    rate('removed', 'assessed', [
      '任务变化被覆盖或删除比例',
      'Overwritten or removed task-change rate',
    ]),
    sum('unassessed', '缺少保留证据的任务', 'Tasks without retention evidence'),
    sum('assessed', '有保留证据的任务', 'Tasks with retention evidence'),
    sum('filesTotal', '任务文件总数', 'Task files'),
    statistic('mean', 'filesRetained', ['每任务保留文件数', 'Retained files per task'], 'count'),
  ),
  'dora-outcomes': definition(
    'deployment',
    ['workflow', 'ci'],
    ['同一环境中的真实发布尝试', 'Actual deployment attempts in the same environment'],
    statistic('median', 'leadMs', ['交付前置时间中位数', 'Median change lead time']),
    sum('deployed', '实际部署数', 'Deployments'),
    rate('failed', 'attempts', ['部署失败率', 'Failed deployment rate']),
    statistic('median', 'recoverMs', ['部署恢复时间中位数', 'Median failed deployment recovery']),
    rate('rework', 'attempts', ['返工部署率', 'Deployment rework rate']),
  ),
  'first-candidate-violations': definition(
    'experiment',
    ['experiment'],
    ['同组固定条件的实验轮次与首次候选', 'First candidates and rounds under one treatment'],
    rate('produced', 'round', ['首次候选产出率', 'First candidate production rate']),
    rate('violated', 'assessed', ['首次候选违规率', 'First candidate violation rate']),
  ),
  'retained-violations': definition(
    'experiment',
    ['experiment'],
    ['同组可独立检查的保留候选', 'Independently assessed retained candidates in one treatment'],
    rate('violated', 'assessed', ['保留候选违规率', 'Retained candidate violation rate']),
    sum('violations', '违规条数', 'Findings'),
  ),
  'delivery-outcomes': definition(
    'experiment',
    ['experiment'],
    ['同组已计划的实验轮次', 'Planned rounds in one treatment'],
    rate('delivered', 'round', ['交付率', 'Delivery rate']),
    rate('blocked', 'round', ['阻断率', 'Blocked rate']),
    rate('dependencyBlocked', 'round', ['依赖阻断率', 'Dependency-blocked rate']),
    rate('notProduced', 'round', ['未产出率', 'No-output rate']),
  ),
  'repair-outcomes': definition(
    'experiment',
    ['experiment'],
    ['同组启动并独立复验的修复', 'Started repairs independently verified in one treatment'],
    rate('fixed', 'started', ['定向修复成功率', 'Targeted repair success rate']),
    statistic('median', 'elapsedMs', ['修复耗时中位数', 'Median repair time']),
  ),
  'experiment-cost': definition(
    'experiment',
    ['experiment'],
    ['同组实际执行的轮次与成功交付', 'Executed rounds and successful deliveries in one treatment'],
    rate(
      'elapsedMs',
      'delivered',
      ['每次成功交付耗时（毫秒）', 'Time per successful delivery (ms)'],
      'decimal',
    ),
    rate(
      'tokens',
      'delivered',
      ['每次成功交付 Token', 'Tokens per successful delivery'],
      'decimal',
    ),
    rate(
      'interventions',
      'delivered',
      ['每次成功交付人工介入', 'Interventions per successful delivery'],
      'decimal',
    ),
  ),
  'detector-quality': definition(
    'experiment',
    ['experiment', 'ci'],
    ['独立标注的检测用例', 'Independently labelled detection cases'],
    rate('truePositive', 'predictedPositive', ['检测精确率', 'Detector precision']),
    rate('truePositive', 'actualPositive', ['检测召回率', 'Detector recall']),
    statistic('p95', 'elapsedMs', ['检测耗时 P95', 'Detection time P95']),
  ),
}

export function observationDefinition(key: string): ObservationDefinition | undefined {
  return Object.hasOwn(architectureObservationCatalog, key)
    ? architectureObservationCatalog[key]
    : undefined
}
