<!-- library
{
  "id": "rules.analysis-problem-input-contract",
  "title": "问题输入必须同时提供现象与修复标准",
  "status": "draft",
  "topics": [
    "analysis.input",
    "problem.feedback",
    "repair.criteria",
    "analysis.validation"
  ],
  "summary": "问题类分析输入必须描述可观察现象并给出可核对的修复标准，否则不能作为可处理的问题输入。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#rules.analysis-problem-input-contract",
  "updatedAt": "2026-12-01"
}
-->

# 问题输入必须同时提供现象与修复标准

## 业务目标

避免模糊问题进入分析，确保修复结果可验证。

## 用户与角色

- 问题提出者
- 分析服务

## 触发与前提

提交问题类输入进行分析

## 预期行为

系统校验问题输入是否同时包含现象与修复标准；缺失时拒绝或要求补充。

## 业务规则

- 问题输入必须包含可观察的现象
- 问题输入必须包含可核对的修复标准

## 例外与边界

- 非问题类输入不适用该契约
- 现象与修复标准的最小完整度未说明

## 可观察验收

- 缺少现象或修复标准的问题输入无法通过校验
- 同时提供现象与修复标准的输入可进入分析

## 适用范围与版本

分析阶段的问题类输入，2026-11 版本

## 业务归属与知识类型

analysis.validation · rule

## 证据

- [EV-32ac25d5a03b] [acceptance] packages/forgeloop/tests/analysis-feedback-contract.test.ts · L84 · 2026-11-30 · sha256:8f5e23d854f98ffb316fdfd733b92312
  摘录：requires phenomenon and repair criteria on problem inputs

## 证据缺口与待澄清

- 现象与修复标准的最小完整度、由谁判定未说明
