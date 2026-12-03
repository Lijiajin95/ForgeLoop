<!-- library
{
  "id": "rules.problem-input-rejects-business-points",
  "title": "问题输入不得携带业务点",
  "status": "draft",
  "topics": [
    "analysis.problem-input",
    "field.boundary",
    "input.validation"
  ],
  "summary": "问题类分析输入不得包含业务点字段，携带业务点的问题输入应被拒绝。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#rules.problem-input-rejects-business-points",
  "updatedAt": "2026-12-01"
}
-->

# 问题输入不得携带业务点

## 业务目标

保持问题输入与业务需求输入的字段边界清晰。

## 用户与角色

- 问题提出者
- 需求分析者

## 触发与前提

提交问题类分析输入且包含业务点。

## 预期行为

系统识别问题输入中的业务点并拒绝该输入，提示改用相应输入类型或移除业务点。

## 业务规则

- 问题输入只承载现象与修复标准
- 业务点不属于问题输入字段

## 例外与边界

- 业务点是否可用于其他输入类型，证据未说明

## 可观察验收

- 问题输入携带业务点时提交被拒绝
- 移除业务点后同一输入可被接受

## 适用范围与版本

需求分析的问题类输入，2026-11 版本

## 业务归属与知识类型

requirement-analysis.problem-input · rule

## 证据

- [EV-4c2309e43d7c] [acceptance] packages/forgeloop/tests/analysis-spec-verification.test.ts · L312 · 2026-11-30 · sha256:d337ef11be81790a62a459ddf22e8693
  摘录：rejects business points on a problem input

## 证据缺口与待澄清

- 业务点的准确定义与拒绝提示文案未在证据中说明
