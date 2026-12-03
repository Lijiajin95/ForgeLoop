<!-- library
{
  "id": "rules.spec-conflict-comparable-options",
  "title": "冲突至少需要两个可比较选项",
  "status": "draft",
  "topics": [
    "analysis.conflict",
    "spec.option",
    "review.check"
  ],
  "summary": "分析规格登记冲突时，必须提供至少两个可相互比较的选项，只有单一选项的冲突不能通过校验。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#rules.spec-conflict-comparable-options",
  "updatedAt": "2026-12-01"
}
-->

# 冲突至少需要两个可比较选项

## 业务目标

让冲突可对照、可决策，避免无法比较的伪冲突进入分析结果。

## 用户与角色

- 需求分析者
- 需求审查者

## 触发与前提

提交或校验包含冲突项的分析规格。

## 预期行为

系统检查每个冲突的选项数量与可比性；不足两个可比较选项时判定校验失败并说明原因。

## 业务规则

- 每个冲突至少包含两个可比较选项
- 选项之间应能相互对照后再进入决策

## 例外与边界

- 只有一个选项或无选项时拒绝
- 证据未说明选项字段缺失时的具体提示

## 可观察验收

- 冲突仅含一个选项时提交被拒绝，并提示至少需要两个可比较选项
- 冲突含两个可比较选项时可正常通过

## 适用范围与版本

需求分析规格校验，2026-11 版本

## 业务归属与知识类型

requirement-analysis.spec-verification · rule

## 证据

- [EV-f3f225f637fd] [acceptance] packages/forgeloop/tests/analysis-spec-verification.test.ts · L263 · 2026-11-30 · sha256:2e8cba7c69cb1b51b3540d1412bf89b2
  摘录：requires at least two comparable options for a conflict

## 证据缺口与待澄清

- 可比较的具体维度与选项字段结构未在证据中说明
