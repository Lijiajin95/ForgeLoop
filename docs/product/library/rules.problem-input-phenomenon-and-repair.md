<!-- library
{
  "id": "rules.problem-input-phenomenon-and-repair",
  "title": "问题输入保留现象与修复标准",
  "status": "draft",
  "topics": [
    "analysis.problem-input",
    "spec.required-field",
    "input.shape"
  ],
  "summary": "问题类分析输入只要求保留现象与具体修复标准，不要求填写产品规格字段。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#rules.problem-input-phenomenon-and-repair",
  "updatedAt": "2026-12-01"
}
-->

# 问题输入保留现象与修复标准

## 业务目标

让问题反馈以最小必要信息进入分析，不被功能需求字段阻塞。

## 用户与角色

- 问题提出者
- 需求分析者

## 触发与前提

提交问题类分析输入。

## 预期行为

系统保留现象与具体修复标准；若缺少产品规格字段，不视为拒绝理由。

## 业务规则

- 问题输入必须包含现象
- 问题输入必须包含具体修复标准
- 不要求问题输入填写产品规格字段

## 例外与边界

- 缺少现象或修复标准时按对应规则拒绝

## 可观察验收

- 只填写现象和具体修复标准的问题输入可被接受
- 带齐现象与修复标准但缺少产品规格字段时不被拒绝

## 适用范围与版本

需求分析的问题类输入，2026-11 版本

## 业务归属与知识类型

requirement-analysis.problem-input · rule

## 证据

- [EV-515fc7ba4b29] [acceptance] packages/forgeloop/tests/analysis-spec-verification.test.ts · L298 · 2026-11-30 · sha256:abc97a2bba7876461b5536ed3b6ccbe1
  摘录：keeps the phenomenon and concrete repair criteria without product spec fields

## 证据缺口与待澄清

- 产品规格字段清单未在证据中列出
