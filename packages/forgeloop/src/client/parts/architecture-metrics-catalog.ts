type Text = readonly [zh: string, en: string]

export interface ArchitectureMetricDefinition {
  readonly key: string
  readonly label: Text
  readonly method: Text
  readonly unit?: 'ratio' | 'decimal'
  readonly missing?: Text
}

export interface ArchitectureMetricGroup {
  readonly title: Text
  readonly missing: Text
  readonly metrics: readonly ArchitectureMetricDefinition[]
}

export const architectureMetricGroups: readonly ArchitectureMetricGroup[] = [
  {
    title: ['架构契约', 'Architecture conformance'],
    missing: [
      '需要同一版本的契约、扫描结果及相应证据。',
      'Requires a version-matched contract, scan and supporting evidence.',
    ],
    metrics: [
      {
        key: 'dependency-direction',
        label: ['禁止层间依赖', 'Disallowed layer dependencies'],
        method: [
          '按规则、来源文件、目标文件去重，计违反层间许可的依赖。',
          'Count disallowed imports between layers, deduplicated by rule, source and target.',
        ],
      },
      {
        key: 'forbidden-module',
        label: ['禁止宿主模块依赖', 'Disallowed host dependencies'],
        method: [
          '按规则、来源文件、宿主模块去重，计违反宿主模块禁令的引用。',
          'Count references to prohibited host modules, deduplicated by rule, source and host module.',
        ],
      },
      {
        key: 'scope-integrity',
        label: ['结构扫描缺口', 'Structural scan gaps'],
        method: [
          '计未归属文件、空层、无法解析的相对引用及指向活动源码范围外的引用。',
          'Count unassigned files, empty layers, unresolved relative references and references outside active source.',
        ],
      },
      {
        key: 'introducedViolations',
        label: ['新增违规', 'Introduced findings'],
        method: [
          '同版契约、同版检查器扫描相邻提交。按规则、来源、目标生成稳定身份，计当前有而上一提交无的违规。',
          'With matching policy and checker versions, count finding IDs absent at the previous commit. IDs bind the rule, source and target.',
        ],
        missing: [
          '需要可比第一父提交与有效扫描。',
          'Requires a comparable first parent and valid scans.',
        ],
      },
      {
        key: 'persistentViolations',
        label: ['存续违规', 'Persistent findings'],
        method: [
          '计同一规则下前后都存在的违规身份。',
          'Count finding IDs present in both snapshots under the same policy.',
        ],
        missing: [
          '需要可比第一父提交与有效扫描。',
          'Requires a comparable first parent and valid scans.',
        ],
      },
      {
        key: 'resolvedViolations',
        label: ['已消除违规', 'Resolved findings'],
        method: [
          '计同版规则下上一提交有而当前无的违规身份。规则放宽另行登记。',
          'Count finding IDs absent from the current snapshot under the same policy. Record policy relaxations separately.',
        ],
        missing: [
          '需要可比第一父提交与有效扫描。',
          'Requires a comparable first parent and valid scans.',
        ],
      },
      {
        key: 'required-relations',
        label: ['必需关系缺失', 'Missing required relationships'],
        method: [
          '将必需的入口、关系或机制映射到实际架构，计在适用范围内缺失的条目。',
          'Map required entry points, relationships or mechanisms to the implementation and count applicable entries that are absent.',
        ],
        missing: [
          '需要机器可判定的必需关系清单及观察器。',
          'Requires an executable list of required relationships and a matching observer.',
        ],
      },
      {
        key: 'boundary-leaks',
        label: ['封装泄漏与公共入口占比', 'Encapsulation leaks and public-entry share'],
        method: [
          '计跨边界引用私有路径、类型、表或事件的唯一关系。公共入口占比为经认可入口的边数除以可归类的跨界边数。',
          'Count unique cross-boundary references to private paths, types, tables or events. Divide edges through approved entry points by classifiable cross-boundary edges for the public-entry share.',
        ],
        missing: [
          '需要组件所有权、公开入口和私有资源清单。',
          'Requires component ownership, approved entry points and declared private resources.',
        ],
      },
      {
        key: 'scan-coverage',
        label: ['源码文件入图覆盖率', 'Source file coverage'],
        method: [
          '已归属层并进入图的文件数 ÷ Git 树中活动源码的应扫 TypeScript 文件数。未解析的依赖计入结构扫描缺口。',
          'Divide files assigned to a layer and included in the graph by in-scope TypeScript files in the Git tree. Unresolved dependencies count as structural scan gaps.',
        ],
        unit: 'ratio',
        missing: [
          '需要活动源码的 Git 文件清单与成功生成的文件图。',
          'Requires a Git source inventory and a successfully generated file graph.',
        ],
      },
      {
        key: 'expectedFiles',
        label: ['应扫源码文件', 'In-scope source files'],
        method: [
          '计提交的 Git 树中活动源码路径下的 TypeScript 文件。',
          'Count TypeScript files under the active source path in the commit tree.',
        ],
      },
      {
        key: 'rule-evidence',
        label: ['规则证据覆盖率', 'Rule evidence coverage'],
        method: [
          '具有可重放的通过和拒绝样例的关键规则数 ÷ 已声明的关键规则数。',
          'Divide critical rules with replayable passing and rejection examples by declared critical rules.',
        ],
        missing: [
          '需要规则到正反测试及实际执行结果的映射。',
          'Requires traceability from rules to positive and negative tests and their execution results.',
        ],
      },
      {
        key: 'finding-lifetime',
        label: ['违规持续时间与违规天数', 'Finding lifetime and finding-days'],
        method: [
          '按违规身份追踪首次出现到消除的时间，开放项算至观测结束。各项持续天数相加得到违规天数。',
          'Track each finding from first sighting to resolution or end of observation, then sum durations for finding-days.',
        ],
        missing: [
          '需要连续且可比的观测序列，标明采样间隔和未观测区间。',
          'Requires comparable longitudinal findings with observation intervals and gaps.',
        ],
      },
      {
        key: 'policy-exceptions',
        label: ['规则例外与逾期', 'Policy exceptions and overdue items'],
        method: [
          '按规则、责任人、批准和到期时间登记，计在用、已到期仍开放及已关闭例外。',
          'Count active, overdue open and closed exceptions from a register with rule, owner, approval and expiry.',
        ],
        missing: [
          '需要具备批准来源和到期状态的例外台账。',
          'Requires an exception register with approval provenance and expiry status.',
        ],
      },
    ],
  },
  {
    title: ['静态依赖、传播与循环', 'Static dependencies, propagation and cycles'],
    missing: [
      '需要完整的同口径 TypeScript 源码图。',
      'Requires a complete TypeScript source graph under the same scan definition.',
    ],
    metrics: [
      {
        key: 'modules',
        label: ['文件节点', 'File nodes'],
        method: [
          '计扫描范围内归属到架构层且进入图的 TypeScript 文件。',
          'Count scanned TypeScript files assigned to a layer and included in the graph.',
        ],
      },
      {
        key: 'layers',
        label: ['架构层', 'Architecture layers'],
        method: [
          '计当前扫描使用的分层契约声明的层数。',
          'Count layers declared by the policy used for the scan.',
        ],
      },
      {
        key: 'dependencyEdges',
        label: ['直接依赖边', 'Direct dependency edges'],
        method: [
          '按来源文件 → 目标文件去重，计图内可解析的直接依赖，包含类型引用。',
          'Count distinct resolved source-to-target pairs in the file graph, including type references.',
        ],
      },
      {
        key: 'crossLayerEdges',
        label: ['跨层依赖边', 'Cross-layer dependencies'],
        method: [
          '计起点与终点归属不同架构层的直接边。',
          'Count direct edges between different architecture layers.',
        ],
      },
      {
        key: 'withinLayerEdges',
        label: ['层内依赖边', 'Within-layer dependencies'],
        method: ['直接依赖边减跨层依赖边。', 'Subtract cross-layer edges from all direct edges.'],
      },
      {
        key: 'crossLayerRatio',
        label: ['跨层依赖占比', 'Cross-layer dependency share'],
        method: [
          '跨层直接边数 ÷ 全部直接边数。无直接边时未定义。',
          'Divide cross-layer direct edges by all direct edges. Undefined when there are no direct edges.',
        ],
        unit: 'ratio',
      },
      {
        key: 'density',
        label: ['有向依赖密度', 'Directed dependency density'],
        method: [
          '非自环直接边数 ÷ N × (N−1) 个可能有向对，其中 N 为文件节点数。',
          'Divide non-self direct edges by the N × (N−1) possible ordered pairs, with N file nodes.',
        ],
        unit: 'ratio',
      },
      {
        key: 'averageFanOut',
        label: ['平均扇出', 'Mean fan-out'],
        method: [
          '排除自环的直接边数 ÷ 文件节点数。',
          'Divide direct edges other than self-loops by file nodes.',
        ],
        unit: 'decimal',
      },
      {
        key: 'maxFanIn',
        label: ['最大扇入', 'Maximum fan-in'],
        method: [
          '逐文件数直接依赖它的其他文件，取最大值。',
          'For each file, count distinct other direct dependents and take the maximum.',
        ],
      },
      {
        key: 'maxFanOut',
        label: ['最大扇出', 'Maximum fan-out'],
        method: [
          '逐文件数它直接依赖的其他文件，取最大值。',
          'For each file, count distinct other direct dependencies and take the maximum.',
        ],
      },
      {
        key: 'reachablePairs',
        label: ['可达有向对', 'Reachable ordered pairs'],
        method: [
          '求传递闭包并计可达的有向文件对。每个文件到自身计 1。',
          'Count ordered file pairs in the transitive closure, including each file’s self-pair.',
        ],
      },
      {
        key: 'propagationCost',
        label: ['传播成本 PC', 'Propagation cost (PC)'],
        method: [
          '可达有向对数 ÷ 文件节点数的平方。含自身，反映结构上的潜在传播。',
          'Divide directed reachable pairs by the square of file nodes. Self-pairs are included, and the result describes potential structural propagation.',
        ],
        unit: 'ratio',
      },
      {
        key: 'maxPropagationImpact',
        label: ['最大反向可达范围', 'Maximum potential propagation impact'],
        method: [
          '逐文件数能直接或间接到达它的其他文件，取最大值。',
          'For each file, count other files that can reach it directly or indirectly, then take the maximum.',
        ],
      },
      {
        key: 'dependency-cycle',
        label: ['循环依赖分量', 'Cyclic dependency components'],
        method: [
          '计强连通分量中至少含两个文件或含自环的单文件分量。',
          'Count strongly connected components with at least two files, plus singleton components with a self-loop.',
        ],
      },
      {
        key: 'maximumCycleSize',
        label: ['最大循环分量', 'Largest cyclic component'],
        method: [
          '取所有循环分量的最大文件数。无循环时为零。',
          'Take the largest file count across cyclic components. Zero indicates no cycles.',
        ],
      },
      {
        key: 'cyclicModules',
        label: ['循环内文件数', 'Files in cycles'],
        method: ['累加所有循环分量含有的文件数。', 'Sum the file counts of all cyclic components.'],
      },
      {
        key: 'cyclicModuleRatio',
        label: ['循环内文件占比', 'Cyclic file share'],
        method: ['循环内文件数 ÷ 文件节点数。', 'Divide files in cycles by all file nodes.'],
        unit: 'ratio',
      },
      {
        key: 'crossLayerCycles',
        label: ['跨层循环分量', 'Cross-layer cyclic components'],
        method: [
          '计包含来自两个或更多架构层文件的循环分量。',
          'Count cyclic components containing files from at least two architecture layers.',
        ],
      },
      {
        key: 'longestDependencyPath',
        label: ['最长依赖路径', 'Longest dependency path'],
        method: [
          '将各强连通分量压缩为一个节点，求有向无环图上最长路径的边数。',
          'Collapse every strongly connected component to a node and count edges on the longest path in the resulting acyclic graph.',
        ],
      },
      {
        key: 'layer-pair-and-node-detail',
        label: [
          '层对、节点分布与传播变化',
          'Layer pairs, node distributions and propagation changes',
        ],
        method: [
          '按有向层对汇总边数。逐文件计算扇入、扇出和反向可达数，报告分位数及热点。以集合差列出新增、移除的可达路径端点。',
          'Group edges by ordered layer pair. Summarize per-file fan-in, fan-out and reverse reachability with quantiles and outliers. Compare reachable endpoint sets across snapshots.',
        ],
        missing: [
          '需要节点明细或同版报告。候选对比已提供层对边数。',
          'Requires per-file detail or comparable reports. Candidate comparisons already expose edge counts by layer pair.',
        ],
      },
      {
        key: 'cycle-change-detail',
        label: ['闭环边与循环持续时间', 'Cycle-closing edges and cycle persistence'],
        method: [
          '对新增边在候选图中寻找从终点返回起点的路径，定位共同形成循环的边。比较前后强连通分量，并以连续快照跟踪存续时间。',
          'Find return paths in the candidate graph for added edges to identify edges that form cycles together. Compare strongly connected components and track their lifetime across snapshots.',
        ],
        missing: [
          '需要前后完整图以及循环分量跨版本映射。',
          'Requires complete adjacent graphs and identity mapping for evolving cyclic components.',
        ],
      },
      {
        key: 'weighted-propagation',
        label: ['关键性加权影响', 'Criticality-weighted impact'],
        method: [
          '用各节点反向可达数乘预先登记的关键性或破坏变更频率，再求和。保留非加权值。',
          'Multiply each node’s reverse reachability by a predefined criticality or breaking-change frequency, then sum. Keep the unweighted values.',
        ],
        missing: [
          '需要可追溯的业务关键性或历史破坏变更数据。',
          'Requires traceable business criticality or breaking-change data.',
        ],
      },
      {
        key: 'external-dependency-concentration',
        label: ['外部依赖集中度', 'External-dependency concentration'],
        method: [
          '按宿主、数据库、SDK 等外部依赖汇总直接引用方、经适配层连接的消费者和各组件占比。',
          'For each host, database or SDK, report direct referencers, consumers through adapters and their distribution across components.',
        ],
        missing: [
          '需要外部引用分类和适配器边界，当前内部图排除了这些边。',
          'Requires external-reference classification and adapter boundaries, which are outside the internal file graph.',
        ],
      },
    ],
  },
  {
    title: ['模块化与内聚', 'Modularity and cohesion'],
    missing: [
      '需要可复用的模块、类型或职责边界定义。',
      'Requires stable module, type or responsibility boundaries.',
    ],
    metrics: [
      {
        key: 'component-size',
        label: ['组件规模与分布', 'Component size and distribution'],
        method: [
          '按组件统计文件、有效代码行和入口数，报告中位数、P90 与最大值。',
          'Count files, source lines and entry points by component, then report median, P90 and maximum.',
        ],
      },
      {
        key: 'instability',
        label: ['Martin 不稳定度与逆向依赖', 'Martin instability and dependency inversions'],
        method: [
          '按固定粒度量传入耦合 Ca 和传出耦合 Ce。I = Ce ÷ (Ca + Ce)。找 I 较低组件对较高组件的依赖。',
          'Measure incoming coupling Ca and outgoing coupling Ce at a fixed granularity. I = Ce ÷ (Ca + Ce). Identify edges from components with lower I to higher I.',
        ],
        missing: [
          '需要稳定组件划分和可复现的包级耦合定义，孤立组件的 I 未定义。',
          'Requires stable components and package coupling semantics. I is undefined for isolated components.',
        ],
      },
      {
        key: 'abstractness-distance',
        label: ['抽象度与主序列距离', 'Abstractness and main-sequence distance'],
        method: [
          '抽象类型数 ÷ 全部类型数得到 A。归一化距离为 abs(A + I − 1)。',
          'Compute A as abstract types divided by all types. The normalized distance is abs(A + I − 1).',
        ],
        missing: [
          '需要确定 TypeScript 何为抽象类型，并在同粒度上计算 I。',
          'Requires a TypeScript definition of abstract types and I at the same granularity.',
        ],
      },
      {
        key: 'decoupling-level',
        label: ['解耦水平 DL', 'Decoupling level (DL)'],
        method: [
          '构建设计规则层次。非末层贡献为模块文件占比 × (1 − 下游受影响文件占比)。末层按文件占比计入，并对超过五文件的模块除以 log₅(文件数)。',
          'Build a design-rule hierarchy. Each non-final module contributes its file share times one minus the dependent share in lower layers. In the final layer, use file share and divide by log base 5 of size when size exceeds five.',
        ],
        missing: [
          '需要固定设计规则层次构造或聚类算法。',
          'Requires a fixed design-rule hierarchy construction or clustering algorithm.',
        ],
      },
      {
        key: 'cohesion-and-cut-edges',
        label: [
          '内部密度、依赖内聚与跨模块割边',
          'Internal density, dependency cohesion and cut edges',
        ],
        method: [
          '模块内非自环边数 ÷ n(n−1) 得密度。内边 ÷ (内边 + 出边) 得依赖内聚。分模块对统计跨边，保留引用与调用等边类型。',
          'Divide internal non-self edges by n(n−1) for density. Divide internal edges by internal plus outgoing edges for dependency cohesion. Count cut edges by component pair and edge type.',
        ],
      },
      {
        key: 'clustered-cost-modularity',
        label: ['聚类成本与模块度 Q', 'Clustered cost and modularity Q'],
        method: [
          '为既定划分按簇规模和跨簇关系计算依赖成本。Q 比较实际簇内边比例与固定度数随机基线的期望比例。',
          'Score a partition with dependency costs based on cluster size and cross-cluster edges. Q compares observed within-cluster connectivity to a degree-preserving null model.',
        ],
        missing: [
          '需要固定聚类划分、成本模型与有向或无向 Q 的实现。',
          'Requires a fixed partition, cost model and directed or undirected definition of Q.',
        ],
      },
      {
        key: 'semantic-cohesion',
        label: ['职责分布与语义内聚', 'Responsibility distribution and semantic cohesion'],
        method: [
          '将业务能力映射到代码及改动。统计每项能力涉及的组件数、每个组件承载的能力数。',
          'Map capabilities to implementation and changes. Count components per capability and capabilities per component.',
        ],
        missing: [
          '需要经确认的职责映射和任务归类。',
          'Requires an agreed capability map and task classification.',
        ],
      },
      {
        key: 'class-cohesion',
        label: ['类内聚 LCOM、TCC、LCC', 'Class cohesion (LCOM, TCC, LCC)'],
        method: [
          'LCOM 比较不共享字段与共享字段的方法对并截断至零。TCC、LCC 分别用直接相连和直接或间接相连的方法对占比。',
          'LCOM compares method pairs without and with shared fields and floors the difference at zero. TCC and LCC report the share of directly connected and directly or indirectly connected pairs.',
        ],
        missing: [
          '需要类语义、字段访问图和固定指标变体。',
          'Requires class semantics, field-access graphs and fixed metric variants.',
        ],
      },
      {
        key: 'object-oriented-metrics',
        label: ['面向对象指标 CBO、RFC、WMC、DIT、NOC', 'CBO, RFC, WMC, DIT and NOC'],
        method: [
          '逐类统计耦合类、潜在响应方法、方法权重总和、继承深度、直接子类。按稳定组件聚合解释。',
          'Per class, count coupled classes, potential response methods, weighted methods, inheritance depth and immediate subclasses. Aggregate by stable component.',
        ],
        missing: [
          '需要可解析的类和调用图及一致的方法权重。',
          'Requires a resolved class and call graph with consistent method weights.',
        ],
      },
      {
        key: 'architectural-smells',
        label: ['架构坏味道实例与存续', 'Architectural smell instances and persistence'],
        method: [
          '按已定义的枢纽、职责集中、持续变动的公共模块和跨界不稳定依赖登记实例，保留涉及节点和实际任务。',
          'Identify hubs, concentrated responsibilities, frequently changing public components and unstable cross-boundary dependencies using specified detectors. Keep affected nodes and actual tasks.',
        ],
        missing: [
          '需要定型的坏味道规则、组件语义和历史活动证据。',
          'Requires defined smell detectors, component semantics and historical activity evidence.',
        ],
      },
    ],
  },
  {
    title: ['提交变化与长期演进', 'Commit changes and longitudinal evolution'],
    missing: [
      '需要可比第一父提交与指定的活动源码范围。',
      'Requires a comparable first parent and a specified active source scope.',
    ],
    metrics: [
      {
        key: 'changedFiles',
        label: ['改动源码文件', 'Changed source files'],
        method: [
          '对第一父提交计算活动源码内的 TypeScript 文件变更，移动按删除与新增计。',
          'Count TypeScript file changes in active source against the first parent. A move counts as removal and addition.',
        ],
      },
      {
        key: 'changedLayers',
        label: ['触及架构层', 'Layers touched'],
        method: [
          '将变更涉及的 TypeScript 文件按契约归属，统计不同层。',
          'Map changed TypeScript files to the policy and count distinct layers touched.',
        ],
      },
      {
        key: 'linesAdded',
        label: ['新增源码行', 'Source lines added'],
        method: [
          '相对可比第一父提交，累加范围内 TypeScript 文件的 Git 新增行数。',
          'Sum Git added-line counts for in-scope TypeScript files against a comparable first parent.',
        ],
      },
      {
        key: 'linesRemoved',
        label: ['删除源码行', 'Source lines removed'],
        method: [
          '相对可比第一父提交，累加范围内 TypeScript 文件的 Git 删除行数。',
          'Sum Git deleted-line counts for in-scope TypeScript files against a comparable first parent.',
        ],
      },
      {
        key: 'edgesAdded',
        label: ['新增依赖边', 'Dependency edges added'],
        method: [
          '同版扫描前后取直接边集合差，计当前有而上一提交无的边。',
          'With the same scan definition, count direct edges present now but absent at the previous commit.',
        ],
      },
      {
        key: 'edgesRemoved',
        label: ['移除依赖边', 'Dependency edges removed'],
        method: [
          '同版扫描前后取直接边集合差，计上一提交有而当前无的边。',
          'With the same scan definition, count direct edges present at the previous commit but absent now.',
        ],
      },
      {
        key: 'edge-jaccard',
        label: ['依赖边 Jaccard 相似度', 'Dependency edge Jaccard similarity'],
        method: [
          '前后文件路径边集合的交集 ÷ 并集。路径移动算边增删。两份图都没有边时未定义。',
          'Divide the intersection of path-based edge sets by their union. Moved paths count as new or removed edges. Undefined when both edge sets are empty.',
        ],
        unit: 'ratio',
        missing: [
          '需要前后完整的边集合，并集不能为空。',
          'Requires two complete edge sets with a nonempty union.',
        ],
      },
      {
        key: 'change-concentration',
        label: ['变更集中度与热点', 'Change concentration and hotspots'],
        method: [
          '计算前 K 个组件的变更占比或 Gini 系数。结合规模、复杂度、反向影响和缺陷情况识别热点。',
          'Compute top-K change share or Gini coefficient. Combine frequency with size, complexity, reverse reachability and defects to find hotspots.',
        ],
        missing: [
          '需要固定历史窗口、组件映射和经筛选的历史变化。',
          'Requires a fixed history window, component mapping and filtered change history.',
        ],
      },
      {
        key: 'historical-cochange',
        label: [
          '共同变更次数、支持度、置信度、Jaccard、Lift',
          'Co-change count, support, confidence, Jaccard and lift',
        ],
        method: [
          'T 为有效变更数，nA、nB 是各自被改次数，nAB 为共同次数。报告 nAB、nAB/T、nAB/nA 与 nAB/nB、nAB/(nA+nB−nAB)、nAB×T/(nA×nB)。同时按业务组件看跨界共变。',
          'Let T be eligible changes, nA and nB individual change counts and nAB their overlap. Report nAB, nAB/T, both nAB/nA and nAB/nB, nAB/(nA+nB−nAB) and nAB×T/(nA×nB). Repeat at component boundaries.',
        ],
        missing: [
          '需要任务或 PR 对应的改动清单与统一分母。现有 CLI 的按提交共变次数适合初筛。',
          'Requires task or PR membership and a common denominator. The CLI’s commit-level pair counts can support initial screening.',
        ],
      },
      {
        key: 'task-retention',
        label: ['任务变化保留证据', 'Task-change retention evidence'],
        method: [
          '已关联提交的任务中，用任务 diff 的新增行与最终候选 diff 逐行比对，区分完整保留、部分保留、被覆盖或删除；缺少保留记录的任务单列，不按零值处理。',
          'For tasks linked to a commit, compare task-diff added lines with the final candidate diff to classify full, partial, overwritten or removed retention; tasks without retention records are listed separately, never counted as zero.',
        ],
      },
      {
        key: 'task-impact',
        label: ['任务扩散与跨界任务率', 'Task spread and cross-boundary task share'],
        method: [
          '逐任务数触及文件、业务组件、层、公开接口及数据契约。以触及至少两个指定组件的有效任务数除以有效任务总数。',
          'Per task, count touched files, components, layers, APIs and data contracts. Divide eligible tasks touching at least two specified components by all eligible tasks.',
        ],
        missing: [
          '需要从任务或 PR 到提交与业务组件的映射。',
          'Requires task or PR links to commits and components.',
        ],
      },
      {
        key: 'change-burden-debt',
        label: ['缺陷负担、返工与架构债务', 'Defect burden, rework and architectural debt'],
        method: [
          '按组件量修复活动、改动行和耗时占比，记录接口、边界或集成所致返工及等待。分别记录还债成本与实际额外支出，按可比需求观察趋势。',
          'Measure each component’s share of fixes, code churn and activity time. Record rework and waiting tied to interfaces, boundaries or integration. Separate remediation costs from incurred overhead and trend comparable tasks.',
        ],
        missing: [
          '需要任务归因、缺陷分类、工时记录及债务事件关联。',
          'Requires task attribution, defect classification, time records and debt-event links.',
        ],
      },
    ],
  },
  {
    title: ['接口、数据与交付边界', 'Interface, data and delivery boundaries'],
    missing: [
      '需要可版本化的契约、所有权或真实交付证据。',
      'Requires versioned contracts, ownership or actual delivery evidence.',
    ],
    metrics: [
      {
        key: 'api-surface',
        label: ['公共 API 面积与变化率', 'Public API surface and change rate'],
        method: [
          '按公开导出、命令、工具、路由、事件和配置计入口。逐版本列新增、弃用、删除、签名或行为变化及消费者。',
          'Count public exports, commands, tools, routes, events and settings. Per version, report additions, deprecations, removals and signature or behavior changes with their consumers.',
        ],
        missing: [
          '需要完整、版本化的公共入口和消费者清单。',
          'Requires complete versioned public-surface and consumer inventories.',
        ],
      },
      {
        key: 'api-breaking-impact',
        label: ['破坏性变化及消费者影响', 'Breaking changes and consumer exposure'],
        method: [
          '比较前后契约与实际行为，计被破坏的接口及受影响的唯一消费者。',
          'Compare contracts and behavior across versions, then count broken interfaces and distinct affected consumers.',
        ],
        missing: [
          '需要版本差异、消费者映射和契约测试。',
          'Requires version diffs, a consumer map and contract tests.',
        ],
      },
      {
        key: 'compatibility-and-retirement',
        label: [
          '契约兼容率、兼容窗口与弃用时长',
          'Contract compatibility, support window and deprecation time',
        ],
        method: [
          '通过的生产者和消费者版本对 ÷ 必须支持的版本对。另记弃用起点、支持结束及最后一个消费者退出的时点。',
          'Divide passing producer–consumer version pairs by mandated pairs. Record deprecation, end-of-support and final consumer exit timestamps separately.',
        ],
        missing: [
          '需要支持矩阵、消费者使用证据与真实契约验证。',
          'Requires a defined support matrix, consumer usage evidence and actual contract tests.',
        ],
      },
      {
        key: 'replacement-cost',
        label: ['组件替换成本', 'Component replacement cost'],
        method: [
          '按固定场景替换一个实现，计生产组件、公开契约、变更代码行、耗时和验收结果。',
          'Replace an implementation in a fixed scenario and count production components, public contracts, changed lines, time and verification outcomes.',
        ],
        missing: [
          '需要独立实现、固定替换任务及相同验收标准。',
          'Requires an independent implementation, a fixed replacement task and common acceptance criteria.',
        ],
      },
      {
        key: 'event-coupling',
        label: ['事件耦合与投递滞后', 'Event coupling and delivery lag'],
        method: [
          '逐事件类型数生产者、消费者、跨域联动及契约变化，按可对应的发送和接收时戳测投递滞后。',
          'Per event type, count producers, consumers, cross-boundary relationships and contract changes. Match send and receipt timestamps for delivery lag.',
        ],
        missing: [
          '需要事件目录、所有权映射与关联后的运行事件。',
          'Requires an event inventory, ownership mapping and correlated runtime events.',
        ],
      },
      {
        key: 'data-ownership-coupling',
        label: [
          '数据越界、多写方与跨界事务',
          'Data ownership violations, multiple writers and cross-boundary transactions',
        ],
        method: [
          '按表、文件或资源登记所有者。计越界读写、多个写方的资源、跨界事务及同字段的依赖组件。',
          'Assign owners to data resources. Count cross-boundary reads and writes, multi-writer resources, cross-boundary transactions and components sharing field dependencies.',
        ],
        missing: [
          '需要明确的数据所有权、访问清单或审计记录。',
          'Requires explicit data ownership and access inventories or audit records.',
        ],
      },
      {
        key: 'migration-impact',
        label: ['迁移范围、锁定时长与可逆性', 'Migration scope, lock duration and reversibility'],
        method: [
          '计迁移涉及的数据契约与消费者，记录锁定时长、回滚是否成功和旧数据恢复结果。',
          'Count data contracts and consumers touched by migrations, then record lock duration, rollback success and recovery of existing data.',
        ],
        missing: [
          '需要历史数据形状和可重复的迁移、回滚演练。',
          'Requires representative historical data and reproducible migration and rollback exercises.',
        ],
      },
      {
        key: 'build-impact',
        label: ['构建和测试影响范围', 'Build and test impact'],
        method: [
          '对可比变更计触发重建的包、必跑测试、失效缓存和耗时。',
          'For comparable changes, count rebuilt packages, required tests, cache invalidations and elapsed time.',
        ],
        missing: [
          '需要构建依赖图与可追溯的 CI 执行数据。',
          'Requires a build dependency graph and traceable CI execution data.',
        ],
      },
      {
        key: 'coordinated-release',
        label: ['同步发布率', 'Coordinated release share'],
        method: [
          '需要多个交付单元或宿主同步发布的变更数 ÷ 有效发布变更数。',
          'Divide changes requiring coordinated deployment of multiple release units or hosts by eligible release changes.',
        ],
        missing: [
          '需要发布单元依赖、兼容要求及真实发布记录。',
          'Requires release-unit dependencies, compatibility requirements and actual release history.',
        ],
      },
    ],
  },
  {
    title: ['运行质量与场景验证', 'Runtime quality and scenario verification'],
    missing: [
      '需要带环境、版本和样本数的真实运行或独立场景结果。',
      'Requires observed runtime or independent scenario results bound to environment, version and sample size.',
    ],
    metrics: [
      {
        key: 'testability',
        label: ['可测试性与真实边界覆盖', 'Testability and real integration coverage'],
        method: [
          '关键路径可独立验证数 ÷ 已登记关键路径。另量环境搭建时间和使用真实宿主或外部边界的用例比例。',
          'Divide independently verifiable critical paths by registered paths. Report environment setup time and the share using the actual host or external boundary.',
        ],
      },
      {
        key: 'runtime-performance',
        label: ['延迟、吞吐、资源与队列', 'Latency, throughput, resources and queueing'],
        method: [
          '固定硬件、数据量和并发，测 P50/P95/P99 延迟、单位时间完成量、CPU、内存、I/O 与队列积压。区分排队、执行和下游耗时。',
          'Fix hardware, data volume and concurrency. Measure P50/P95/P99 latency, throughput, CPU, memory, I/O and backlog. Separate queueing, execution and downstream time.',
        ],
      },
      {
        key: 'scalability',
        label: ['容量、扩展性与单位成本', 'Capacity, scalability and unit cost'],
        method: [
          '逐级施加负载，找满足时延和错误目标的最高可持续吞吐。记录并发变化、资源和单位成功成本。',
          'Raise load in steps to find maximum sustainable throughput within latency and error objectives. Record scaling, resources and per-success cost.',
        ],
      },
      {
        key: 'availability',
        label: ['可用性与错误预算消耗', 'Availability and error budget consumption'],
        method: [
          '有效操作中按时成功的比例作为 SLI。未达标操作占允许失败数的比例表示预算消耗。',
          'Use the share of eligible operations succeeding within the deadline as the SLI. Divide missed objectives by the allowed failures for error budget consumption.',
        ],
        missing: [
          '需要已定义的操作分母、时限、SLO 和真实观测窗口。',
          'Requires a defined operation population, deadline, SLO and observed time window.',
        ],
      },
      {
        key: 'recovery',
        label: ['正确恢复率、耗时与数据损失', 'Recovery correctness, duration and data loss'],
        method: [
          '在受控故障点中断，核对恢复状态与外部结果。正确恢复 ÷ 有效注入，另报延迟、数据损失窗口及手工介入。',
          'Interrupt at controlled fault points and verify recovered state and external outcomes. Divide correct recoveries by eligible injections and report time, data-loss window and human intervention.',
        ],
      },
      {
        key: 'idempotency-consistency',
        label: [
          '重复副作用、状态不一致与未决对账',
          'Duplicate side effects, inconsistent state and open reconciliation',
        ],
        method: [
          '通过具有相同身份的重试和重启场景，计重复副作用、与外部结果不一致及未决项数量与年龄。',
          'Exercise retries and restarts under the same operation identity. Count duplicate effects, state mismatches and unresolved reconciliation items with their ages.',
        ],
      },
      {
        key: 'isolation',
        label: ['故障隔离与实际影响范围', 'Fault isolation and actual blast radius'],
        method: [
          '对一个故障单元注入故障，计受影响任务、工作区或租户。报告受影响数与所有同窗可用单元数。',
          'Inject a fault in one unit and count affected tasks, workspaces or tenants. Report the affected count and eligible units observed in the same window.',
        ],
      },
      {
        key: 'authorization-coverage',
        label: ['授权覆盖与越权结果', 'Authorization coverage and violations'],
        method: [
          '已通过受控入口校验的操作数 ÷ 应受控操作。用身份、版本、权限拒绝场景计越权成功数与未受控入口。',
          'Divide operations checked at an authorized entry point by operations requiring control. Exercise invalid identity, version and permission cases and count unauthorized successes or unguarded paths.',
        ],
      },
      {
        key: 'traceability',
        label: ['端到端证据可追溯率', 'End-to-end evidence traceability'],
        method: [
          '完整关联任务、候选、配置、操作、决定及结果的执行实例数 ÷ 有效执行实例。另列缺失或无法匹配的证据。',
          'Divide executions that link task, candidate, configuration, action, decision and outcome by eligible executions. List missing and unmatchable evidence.',
        ],
      },
      {
        key: 'platform-compatibility',
        label: [
          '宿主兼容、平台可移植与旧数据读取',
          'Host compatibility, portability and legacy data access',
        ],
        method: [
          '满足验收的宿主、Node、操作系统组合 ÷ 所需组合。另计旧数据读取成功率、升级结果和未验证组合。',
          'Divide host, Node and OS combinations passing acceptance by required combinations. Report legacy data access, upgrade success and unverified combinations separately.',
        ],
      },
      {
        key: 'dora-outcomes',
        label: [
          '交付前置时间、部署频率、失败、恢复与返工',
          'Delivery lead time, deployment frequency, failures, recovery and rework',
        ],
        method: [
          '关联变更与实际部署，按时间窗统计提交至部署的时间、部署频率、失败率、失败部署恢复耗时与非计划返工部署率。',
          'Link changes to actual deployments. Measure commit-to-deploy time, deployment frequency, change failure rate, failed deployment recovery time and deployment rework rate per window.',
        ],
        missing: [
          '需要实际部署、故障、恢复和返工记录，不从源码图推断。',
          'Requires actual deployments, incidents, recovery and rework records.',
        ],
      },
    ],
  },
  {
    title: ['治理效果与对照实验', 'Governance outcomes and controlled experiments'],
    missing: [
      '需要固定条件的 A/B/C/D 连续需求实验及独立检查结果。',
      'Requires continuous A/B/C/D task sequences under fixed conditions with independent checks.',
    ],
    metrics: [
      {
        key: 'first-candidate-violations',
        label: ['首次候选产出率与违规率', 'First-candidate production and violation rates'],
        method: [
          '首次候选数 ÷ 实验轮数。含违规的首次候选 ÷ 可评估首次候选。另报数量、类型与缺失。',
          'Divide first candidates by experiment rounds, and violating first candidates by assessable first candidates. Include counts, types and missing observations.',
        ],
      },
      {
        key: 'retained-violations',
        label: ['保留候选违规率与违规条数', 'Retained-candidate violation rate and finding count'],
        method: [
          '含违规的保留轮 ÷ 可评估保留轮。违规条数单独求和，同时记录持续轮数。',
          'Divide retained rounds with violations by assessable retained rounds. Sum findings separately and record their persistence across rounds.',
        ],
      },
      {
        key: 'delivery-outcomes',
        label: [
          '功能交付、阻断及未产出率',
          'Functional delivery, blocking and non-production rates',
        ],
        method: [
          '按固定验收将轮次分为通过交付、阻断、依赖阻断与未产出，各自除以全部计划轮。',
          'Use fixed acceptance criteria to classify rounds as delivered, blocked, dependency-blocked or unproduced. Divide each count by all planned rounds.',
        ],
      },
      {
        key: 'repair-outcomes',
        label: ['定向修复成功与恢复时间', 'Targeted repair success and time to resolution'],
        method: [
          '同版独立复验中，目标违规消除且功能回归通过的修复 ÷ 启动的修复。记录发现到消除的时间、影响和后续任务表现。',
          'Divide initiated repairs that remove the findings and pass independent functional rechecks by all initiated repairs. Record time to resolution, impact and subsequent task results.',
        ],
      },
      {
        key: 'experiment-cost',
        label: [
          '工时、Token、人工介入与成功交付成本',
          'Time, tokens, human intervention and cost per delivery',
        ],
        method: [
          '按组记录每轮工时、等待、Token、人工操作和超预算。计总投入和失败投入，再除以成功交付数得到单位成功成本。',
          'Record time, waiting, tokens, human actions and budget overruns per round. Report overall and failed effort and divide total effort by successful deliveries for per-delivery cost.',
        ],
      },
      {
        key: 'detector-quality',
        label: ['退化检测准确性与开销', 'Degradation detector accuracy and overhead'],
        method: [
          '按受控案例登记 TP、FP、FN，计算精确率 TP/(TP+FP)、召回率 TP/(TP+FN)，同时记录检查耗时和发现到修复时间。',
          'Label TP, FP and FN on controlled cases. Report precision TP/(TP+FP), recall TP/(TP+FN), scan time and detection-to-resolution time.',
        ],
        missing: [
          '需要独立标注的真实变更及可复现的正反案例。',
          'Requires independently labeled changes and reproducible positive and negative cases.',
        ],
      },
    ],
  },
]

export const architectureMetricDefinitions: readonly ArchitectureMetricDefinition[] =
  architectureMetricGroups.flatMap(({ metrics }) => metrics)
const definitionsByKey = new Map(
  architectureMetricDefinitions.map((metric) => [metric.key, metric]),
)

export function architectureMetric(language: 0 | 1, key: string) {
  const definition = definitionsByKey.get(key)
  return {
    key,
    label: definition?.label[language] ?? key,
    unit: definition?.unit,
    missing: definition?.missing?.[language],
  }
}
