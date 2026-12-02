import type { KnowledgeType, LibraryTaxonomy } from './library-taxonomy.js'

type Subtopic = readonly [
  id: string,
  name: string,
  entries: ReadonlyArray<readonly [type: KnowledgeType, ...entryIds: string[]]>,
  aliases?: readonly string[],
]

const themes: ReadonlyArray<readonly [id: string, name: string, subtopics: readonly Subtopic[]]> = [
  [
    'requirements',
    '需求与澄清',
    [
      [
        'intake',
        '输入与受理',
        [['rule', 'intake.document-submission', 'rules.input-triage']],
        ['导入需求', '需求分诊'],
      ],
      [
        'specification',
        '分析与需求说明',
        [
          ['rule', 'analysis.assumption-result', 'rules.business-context-change-traceable'],
          [
            'constraint',
            'requirement.scope-definition',
            'rules.analysis-source-verification',
            'rules.analysis-doc-release-gate',
            'rules.analysis-problem-input-contract',
            'rules.problem-input-phenomenon-and-repair',
            'rules.problem-input-rejects-business-points',
            'rules.spec-repair-criteria-nonblank',
          ],
        ],
        ['需求拆解', '业务要点', '缺陷判据'],
      ],
      [
        'clarification',
        '澄清与业务决定',
        [
          ['decision', 'rules.customer-decision-exceptions', 'rules.decision-brief-waiting'],
          [
            'constraint',
            'rules.clarification-gate',
            'rules.clarification-open-questions-block',
            'rules.analysis-conflict-owner-gate',
            'rules.commitment-conflict',
            'rules.spec-conflict-comparable-options',
          ],
        ],
        ['澄清', '承诺冲突'],
      ],
      [
        'revision-review',
        '修订与评审',
        [
          [
            'rule',
            'rules.requirement-revision',
            'analysis.revision-auto-reanalysis',
            'requirement.review-record',
          ],
          ['constraint', 'rules.analysis-business-point-id-nonreuse', 'rules.spec-retired-ids'],
        ],
        ['需求版本', '需求评审'],
      ],
    ],
  ],
  [
    'engineering',
    '研发与推进',
    [
      [
        'admission',
        '系统准入',
        [
          [
            'constraint',
            'rules.admission-analysis-ready',
            'rules.admission-eligibility',
            'rules.admission-human-source',
            'rules.admission-rejection-reasons',
            'rules.source-admission',
          ],
        ],
        ['准入', '自动放行'],
      ],
      [
        'implementation',
        '规划与执行',
        [
          [
            'rule',
            'planning.project-agnostic',
            'rules.task-plan-no-owner-approval',
            'delivery.quota-and-review-nonblocking',
          ],
          ['constraint', 'rules.spec-coverage', 'rules.dev-session-binding'],
        ],
        ['任务包', '研发会话'],
      ],
      [
        'retry-recovery',
        '排队、重试与恢复',
        [
          [
            'rule',
            'rules.auto-intake-queue',
            'delivery.auto-retry',
            'rules.auto-queue-retry-backoff',
            'rules.auto-queue-skip-human-blocked',
            'rules.auto-queue-skip-non-actionable',
            'rules.auto-queue-transient-vs-fatal',
            'rules.analysis-single-flight',
            'rules.analysis-stale-result',
            'rules.analysis-validation-retry',
            'rules.session-rebind',
          ],
        ],
        ['自动推进', '协调器', '任务重试'],
      ],
    ],
  ],
  [
    'verification',
    '验证与质量',
    [
      [
        'checks',
        '自验与独立测试',
        [
          ['rule', 'rules.self-verification-mode'],
          ['constraint', 'verification.blackbox-evidence'],
        ],
        ['黑盒验证', '自验'],
      ],
      [
        'evidence',
        '证据与报告',
        [
          [
            'constraint',
            'rules.evidence-status-fail-closed',
            'rules.archive-requirement-evidence-binding',
            'rules.historical-verification-report-compat',
          ],
        ],
        ['验证报告', '候选证据'],
      ],
    ],
  ],
  [
    'delivery',
    '交付与上线',
    [
      ['commit', '受控提交', [['constraint', 'rules.controlled-commit']]],
      [
        'deployment',
        '安装与部署',
        [
          ['rule', 'rules.installable-delivery'],
          [
            'constraint',
            'rules.auto-deployment-prerequisites',
            'rules.deployment-gate-before-apply',
            'rules.data-scope-requires-restore-point',
          ],
        ],
        ['部署门禁', '安装包'],
      ],
    ],
  ],
  [
    'workbench',
    '天工与需求库',
    [
      [
        'conversation',
        '工作台与对话',
        [
          ['goal', 'product.summary'],
          [
            'rule',
            'board.entry-expand',
            'rules.continuous-dialogue-updates',
            'rules.session-event-fallback',
          ],
        ],
        ['侧栏', '会话交互'],
      ],
      [
        'library',
        '需求库分类与重建',
        [
          [
            'rule',
            'library.rebuild-flow',
            'library.taxonomy-index',
            'rules.library-one-click-rebuild',
            'rules.library-rebuild-evidence-order',
            'rules.library-rebuild-evidence-sources',
          ],
          [
            'constraint',
            'library.rebuild-safe-publish',
            'library.rebuild-single-run',
            'rules.library-rebuild-draft',
            'rules.library-rebuild-safe-publish',
            'rules.library-rebuild-single-run',
          ],
        ],
        ['需求库', '分类索引', '归档重建'],
      ],
    ],
  ],
  [
    'operations',
    '运行与治理',
    [
      [
        'access',
        '权限与项目边界',
        [
          [
            'constraint',
            'intake.document-path-safety',
            'rules.project-doc-path-boundary',
            'rules.browser-credential-readonly',
            'rules.tool-allowlist-fail-closed',
            'tools.fail-closed-allowlist',
          ],
        ],
        ['文档权限', '工具白名单'],
      ],
      [
        'platform',
        '宿主与项目配置',
        [
          ['rule', 'project.config-overrides', 'rules.business-context-doc-configurable-path'],
          [
            'constraint',
            'platform.architecture-imports',
            'platform.interface-registration',
            'platform.retired-paths',
            'rules.isolated-model-routing-local-patch',
            'rules.workspace-tenant-lifecycle',
          ],
        ],
        ['宿主接缝', '工作区租户'],
      ],
      [
        'observability',
        '运维与日志',
        [
          ['rule', 'ops.logging.legacy-maintenance', 'ops.logging.structured-observability'],
          [
            'constraint',
            'ops.logging.rotation-retention',
            'ops.logging.secret-redaction',
            'rules.ops-registered-only',
          ],
        ],
        ['日志', '运维资源'],
      ],
    ],
  ],
  [
    'metrics',
    '度量与可靠性',
    [
      [
        'reliability',
        '测量点与趋势',
        [
          ['metric', 'metrics.reliability', 'rules.reliability-measurement-point'],
          ['data', 'rules.reliability-trend-append-only'],
        ],
        ['可靠性趋势', '历史对比'],
      ],
      [
        'delivery-measures',
        '交付指标与人工介入',
        [
          [
            'metric',
            'rules.delivery-metrics',
            'autonomy.current-artifact-deployment',
            'autonomy.human-involvement-requests',
            'rules.human-intervention-interval',
            'rules.human-request-attribution',
          ],
        ],
        ['自主交付', '人工介入'],
      ],
    ],
  ],
]

export const FORGELOOP_LIBRARY_TAXONOMY: LibraryTaxonomy = {
  nodes: themes.flatMap(([id, name, subtopics]) => [
    { id, name, parent: '', scope: name, aliases: [] },
    ...subtopics.map(([subtopicId, subtopicName, , aliases]) => ({
      id: subtopicId,
      name: subtopicName,
      parent: id,
      scope: subtopicName,
      aliases: aliases ?? [],
    })),
  ]),
  assignments: themes.flatMap(([, , subtopics]) =>
    subtopics.flatMap(([domain, , entries]) =>
      entries.flatMap(([type, ...entryIds]) =>
        entryIds.map((entryId) => ({ entryId, domain, type, crossRefs: [] })),
      ),
    ),
  ),
}
