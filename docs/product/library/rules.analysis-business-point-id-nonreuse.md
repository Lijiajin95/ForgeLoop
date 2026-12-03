<!-- library
{
  "id": "rules.analysis-business-point-id-nonreuse",
  "title": "历史分析用过的业务点 ID 不得复用",
  "status": "draft",
  "topics": [
    "analysis.business-point",
    "analysis.id-reuse",
    "analysis.retry",
    "audit.traceability"
  ],
  "summary": "重新分析或分析重试生成业务点时，不得复用历史分析已使用过的业务点 ID。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#rules.analysis-business-point-id-nonreuse",
  "updatedAt": "2026-12-01"
}
-->

# 历史分析用过的业务点 ID 不得复用

## 业务目标

保证新旧分析的业务点可区分、可追溯。

## 用户与角色

- 分析服务
- 需求提出者
- 审查者

## 触发与前提

重新分析或分析重试需要创建业务点

## 预期行为

系统为新建业务点分配未在历史分析中使用过的 ID，历史分析保留原 ID。

## 业务规则

- 历史分析使用过的业务点 ID 不得再次分配
- 重新分析产生的新业务点必须使用新 ID

## 例外与边界

- 历史分析记录被删除后是否仍禁止复用未说明
- 跨需求是否共享 ID 空间未说明

## 可观察验收

- 重新分析后新旧业务点 ID 不重复
- 历史分析仍可按原 ID 回查

## 适用范围与版本

需求重新分析或分析重试，2026-11 版本

## 业务归属与知识类型

analysis.lifecycle · rule

## 证据

- [EV-1f187f126ad4] [acceptance] packages/forgeloop/tests/analysis-retry-retirement.test.ts · L114 · 2026-11-30 · sha256:30b41386ff694b0e1a2962069b50aaa5
  摘录：never reuses a business point id that a historical analysis already used

## 证据缺口与待澄清

- ID 作用域是单需求还是跨需求未说明
- 历史分析被删除后是否仍禁止复用未说明
