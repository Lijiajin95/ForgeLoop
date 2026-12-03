<!-- library
{
  "id": "requirement.review-record",
  "title": "需求评审按独立会话记录且不参与准入",
  "status": "draft",
  "topics": [
    "requirement.review",
    "review.checklist",
    "review.record",
    "admission.boundary"
  ],
  "summary": "独立 Agent 会话按八项检查表评审最新分析，结果按需求与分析版本留存并只读展示；评审不新增人工节点、不改变准入。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#requirement.review-record",
  "updatedAt": "2026-12-01"
}
-->

# 需求评审按独立会话记录且不参与准入

## 业务目标

让评审结论可追溯、可回看，同时不阻断需求推进。

## 用户与角色

- 独立评审 Agent
- 需求所有者
- 查看详情的用户

## 触发与前提

对最新需求分析发起评审

## 预期行为

系统在独立会话中按八项检查表评审最新分析，将评审版本、分析版本、评审者、结论与检查项保存；详情只读展示最新评审和未通过检查项；评审不参与准入。

## 业务规则

- 评审在独立 Agent 会话中进行，且会话不挂其他工具。
- 八项检查各出现一次，状态为通过、未通过或不适用。
- 未通过与不适用必须写理由；通过不得附带未通过；未通过至少有一条。
- 评审结果按需求版本与分析版本记录。
- 分析过期时拒绝评审。
- 评审结果不改变需求准入，也不新增人工节点。

## 例外与边界

- 分析已过期时拒绝评审并说明原因。
- 检查项缺失、重复或状态非法时拒绝记录。
- 评审不通过不阻断需求推进。

## 可观察验收

- 详情页只读展示最新评审结论与未通过检查项。
- 分析过期时发起评审被拒绝，并提示分析已过期。
- 评审结论变化后需求准入状态不受影响。

## 适用范围与版本

需求评审记录，2026-11 版本

## 业务归属与知识类型

requirement · rule
跨域引用：analysis

## 证据

- [EV-5c50dde506bb] [git] 04a6e620560fa3a4c9b7f08d342a5e0630bf18d4 · CONTEXT.md, docs/development/architecture.md, docs/verification/status.md, packages/forgeloop/client.js, packages/forgeloop/src/domain/review.ts · 2026-11-25 · sha256:ce0aba1067248899d2a5b47557181f03
  摘录：按需求验证实践把评审做成可追溯记录：独立 Agent 会话按八项检查表评审最新分析，
  结果按需求与分析版本落库，详情只读展示；不新增人工节点，不改变准入。

## 证据缺口与待澄清

- 评审结果的可见范围与留存期限，材料未说明。
