<!-- library-taxonomy
{
  "version": 1,
  "nodes": [
    {
      "id": "analysis",
      "name": "需求分析",
      "scope": "需求澄清与规格",
      "parent": "product",
      "aliases": [
        "需求拆解",
        "需求说明",
        "澄清"
      ]
    },
    {
      "id": "candidate",
      "name": "候选验证",
      "scope": "候选的验证和证据复核",
      "parent": "delivery",
      "aliases": [
        "黑盒",
        "验证报告"
      ]
    },
    {
      "id": "delivery",
      "name": "交付",
      "scope": "研发结果的验证、安装与上线",
      "parent": "",
      "aliases": []
    },
    {
      "id": "deployment",
      "name": "安装与部署",
      "scope": "可安装产物、部署和上线记录",
      "parent": "delivery",
      "aliases": [
        "安装",
        "部署",
        "上线"
      ]
    },
    {
      "id": "intake",
      "name": "需求受理",
      "scope": "新输入、需求文档和分诊",
      "parent": "product",
      "aliases": [
        "分诊",
        "导入需求"
      ]
    },
    {
      "id": "library",
      "name": "需求库",
      "scope": "知识条目、分类与重建",
      "parent": "product",
      "aliases": [
        "重建"
      ]
    },
    {
      "id": "metrics",
      "name": "度量与可靠性",
      "scope": "指标、口径、历史比较与统计",
      "parent": "observability",
      "aliases": [
        "度量",
        "可靠性",
        "折线图",
        "历史数据"
      ]
    },
    {
      "id": "observability",
      "name": "可观测性",
      "scope": "产品度量、可靠性和运维",
      "parent": "",
      "aliases": []
    },
    {
      "id": "ops",
      "name": "运维与日志",
      "scope": "运维资源、事件和日志",
      "parent": "observability",
      "aliases": [
        "运维",
        "日志",
        "告警"
      ]
    },
    {
      "id": "product",
      "name": "产品",
      "scope": "业务受理、分析与需求资料",
      "parent": "",
      "aliases": []
    },
    {
      "id": "workbench",
      "name": "天工界面",
      "scope": "工作台中的状态和查看入口",
      "parent": "product",
      "aliases": [
        "天工",
        "看板"
      ]
    }
  ],
  "assignments": [
    {
      "entry_id": "autonomy.current-artifact-deployment",
      "domain": "metrics",
      "type": "metric",
      "cross_refs": []
    },
    {
      "entry_id": "autonomy.human-involvement-requests",
      "domain": "metrics",
      "type": "metric",
      "cross_refs": []
    },
    {
      "entry_id": "board.entry-expand",
      "domain": "workbench",
      "type": "rule",
      "cross_refs": []
    },
    {
      "entry_id": "intake.document-submission",
      "domain": "intake",
      "type": "rule",
      "cross_refs": []
    },
    {
      "entry_id": "library.rebuild-flow",
      "domain": "library",
      "type": "rule",
      "cross_refs": []
    },
    {
      "entry_id": "library.rebuild-safe-publish",
      "domain": "library",
      "type": "constraint",
      "cross_refs": []
    },
    {
      "entry_id": "library.rebuild-single-run",
      "domain": "library",
      "type": "constraint",
      "cross_refs": []
    },
    {
      "entry_id": "metrics.reliability",
      "domain": "metrics",
      "type": "metric",
      "cross_refs": []
    },
    {
      "entry_id": "ops.logging.rotation-retention",
      "domain": "ops",
      "type": "constraint",
      "cross_refs": []
    },
    {
      "entry_id": "ops.logging.secret-redaction",
      "domain": "ops",
      "type": "constraint",
      "cross_refs": []
    },
    {
      "entry_id": "ops.logging.structured-observability",
      "domain": "ops",
      "type": "rule",
      "cross_refs": []
    },
    {
      "entry_id": "rules.auto-deployment-prerequisites",
      "domain": "deployment",
      "type": "constraint",
      "cross_refs": []
    },
    {
      "entry_id": "rules.clarification-gate",
      "domain": "analysis",
      "type": "constraint",
      "cross_refs": []
    },
    {
      "entry_id": "rules.clarification-open-questions-block",
      "domain": "analysis",
      "type": "constraint",
      "cross_refs": []
    },
    {
      "entry_id": "rules.data-scope-requires-restore-point",
      "domain": "deployment",
      "type": "constraint",
      "cross_refs": []
    },
    {
      "entry_id": "rules.delivery-metrics",
      "domain": "metrics",
      "type": "metric",
      "cross_refs": []
    },
    {
      "entry_id": "rules.deployment-gate-before-apply",
      "domain": "deployment",
      "type": "constraint",
      "cross_refs": []
    },
    {
      "entry_id": "rules.historical-verification-report-compat",
      "domain": "candidate",
      "type": "constraint",
      "cross_refs": []
    },
    {
      "entry_id": "rules.human-intervention-interval",
      "domain": "metrics",
      "type": "metric",
      "cross_refs": []
    },
    {
      "entry_id": "rules.human-request-attribution",
      "domain": "metrics",
      "type": "metric",
      "cross_refs": []
    },
    {
      "entry_id": "rules.input-triage",
      "domain": "intake",
      "type": "rule",
      "cross_refs": []
    },
    {
      "entry_id": "rules.installable-delivery",
      "domain": "deployment",
      "type": "rule",
      "cross_refs": []
    },
    {
      "entry_id": "rules.library-one-click-rebuild",
      "domain": "library",
      "type": "rule",
      "cross_refs": []
    },
    {
      "entry_id": "rules.library-rebuild-draft",
      "domain": "library",
      "type": "constraint",
      "cross_refs": []
    },
    {
      "entry_id": "rules.library-rebuild-evidence-order",
      "domain": "library",
      "type": "rule",
      "cross_refs": []
    },
    {
      "entry_id": "rules.library-rebuild-evidence-sources",
      "domain": "library",
      "type": "rule",
      "cross_refs": []
    },
    {
      "entry_id": "rules.library-rebuild-safe-publish",
      "domain": "library",
      "type": "constraint",
      "cross_refs": []
    },
    {
      "entry_id": "rules.library-rebuild-single-run",
      "domain": "library",
      "type": "constraint",
      "cross_refs": []
    },
    {
      "entry_id": "rules.ops-registered-only",
      "domain": "ops",
      "type": "constraint",
      "cross_refs": []
    },
    {
      "entry_id": "rules.reliability-measurement-point",
      "domain": "metrics",
      "type": "metric",
      "cross_refs": []
    },
    {
      "entry_id": "rules.reliability-trend-append-only",
      "domain": "metrics",
      "type": "data",
      "cross_refs": []
    },
    {
      "entry_id": "verification.blackbox-evidence",
      "domain": "candidate",
      "type": "constraint",
      "cross_refs": []
    }
  ]
}
-->

# 需求库分类索引

本索引保存项目业务目录与「条目 ID → 归属、类型」映射；目录节点 id 稳定，显示名称可改。

## 交付（delivery）

研发结果的验证、安装与上线

- 候选验证（candidate）：候选的验证和证据复核
- 安装与部署（deployment）：可安装产物、部署和上线记录

## 可观测性（observability）

产品度量、可靠性和运维

- 度量与可靠性（metrics）：指标、口径、历史比较与统计
- 运维与日志（ops）：运维资源、事件和日志

## 产品（product）

业务受理、分析与需求资料

- 需求分析（analysis）：需求澄清与规格
- 需求受理（intake）：新输入、需求文档和分诊
- 需求库（library）：知识条目、分类与重建
- 天工界面（workbench）：工作台中的状态和查看入口

## 条目归属

- autonomy.current-artifact-deployment → metrics · 指标口径
- autonomy.human-involvement-requests → metrics · 指标口径
- board.entry-expand → workbench · 行为规则
- intake.document-submission → intake · 行为规则
- library.rebuild-flow → library · 行为规则
- library.rebuild-safe-publish → library · 约束
- library.rebuild-single-run → library · 约束
- metrics.reliability → metrics · 指标口径
- ops.logging.rotation-retention → ops · 约束
- ops.logging.secret-redaction → ops · 约束
- ops.logging.structured-observability → ops · 行为规则
- rules.auto-deployment-prerequisites → deployment · 约束
- rules.clarification-gate → analysis · 约束
- rules.clarification-open-questions-block → analysis · 约束
- rules.data-scope-requires-restore-point → deployment · 约束
- rules.delivery-metrics → metrics · 指标口径
- rules.deployment-gate-before-apply → deployment · 约束
- rules.historical-verification-report-compat → candidate · 约束
- rules.human-intervention-interval → metrics · 指标口径
- rules.human-request-attribution → metrics · 指标口径
- rules.input-triage → intake · 行为规则
- rules.installable-delivery → deployment · 行为规则
- rules.library-one-click-rebuild → library · 行为规则
- rules.library-rebuild-draft → library · 约束
- rules.library-rebuild-evidence-order → library · 行为规则
- rules.library-rebuild-evidence-sources → library · 行为规则
- rules.library-rebuild-safe-publish → library · 约束
- rules.library-rebuild-single-run → library · 约束
- rules.ops-registered-only → ops · 约束
- rules.reliability-measurement-point → metrics · 指标口径
- rules.reliability-trend-append-only → metrics · 数据要求
- verification.blackbox-evidence → candidate · 约束
