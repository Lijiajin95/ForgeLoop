<!-- library
{
  "id": "rules.analysis-conflict-owner-gate",
  "title": "分析冲突须列选项并由所有者决定后才可准入",
  "status": "draft",
  "topics": [
    "analysis.conflict",
    "owner.decision",
    "admission.gate",
    "conflict.options"
  ],
  "summary": "分析发现冲突时，系统逐项列出冲突及可选处理方案，并在所有者作出决定前阻止准入；引用未知或当前需求的冲突视为无效。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#rules.analysis-conflict-owner-gate",
  "updatedAt": "2026-12-01"
}
-->

# 分析冲突须列选项并由所有者决定后才可准入

## 业务目标

避免未决冲突进入后续研发与交付。

## 用户与角色

- 分析服务
- 需求所有者
- 需求提出者

## 触发与前提

分析发现多个来源或要求之间存在冲突

## 预期行为

系统将每个冲突单独列出并附可选方案，保持准入阻断，直到所有者作出决定；引用未知需求或当前需求自身的冲突被拒绝。

## 业务规则

- 每个冲突必须单独列出
- 每个冲突必须提供可选处理方案
- 所有者作出决定前不得准入

## 例外与边界

- 引用未知需求的冲突被拒绝
- 引用当前需求自身的冲突被拒绝
- 所有者决定后如何恢复准入未说明

## 可观察验收

- 存在未决冲突时准入保持阻断
- 分析结果中可逐项看到冲突及可选方案
- 所有者作出决定后冲突不再阻断准入
- 引用未知或当前需求的冲突不会被接受

## 适用范围与版本

分析中识别到冲突，2026-11 版本

## 业务归属与知识类型

analysis.conflict · rule

## 证据

- [EV-512c63e08966] [acceptance] packages/forgeloop/tests/analysis-spec-verification.test.ts · L198 · 2026-11-30 · sha256:c740af2e3ccb0ec790b96e347388c299
  摘录：lists each conflict with options and blocks admission until the owner decides
- [EV-81465f57c02b] [acceptance] packages/forgeloop/tests/analysis-spec-verification.test.ts · L239 · 2026-11-30 · sha256:333cc9289ae75edc9e9548197c18bc79
  摘录：rejects a conflict that cites an unknown or the current requirement

## 证据缺口与待澄清

- 冲突选项由谁生成、所有者决定后的恢复方式未说明
- 冲突引用同一需求其他版本是否允许未说明
