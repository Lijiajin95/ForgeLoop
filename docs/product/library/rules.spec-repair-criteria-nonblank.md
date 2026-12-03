<!-- library
{
  "id": "rules.spec-repair-criteria-nonblank",
  "title": "修复标准不得为空",
  "status": "draft",
  "topics": [
    "analysis.repair",
    "spec.validation",
    "quality.gate"
  ],
  "summary": "分析规格中的修复标准为空白时不得通过校验，必须填写具体、可核对的修复标准。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#rules.spec-repair-criteria-nonblank",
  "updatedAt": "2026-12-01"
}
-->

# 修复标准不得为空

## 业务目标

确保每个待修复问题都有可验证的完成标准。

## 用户与角色

- 需求分析者
- 需求审查者

## 触发与前提

提交或校验带有修复标准字段的分析规格。

## 预期行为

系统拒绝空白修复标准，并要求补充具体修复标准。

## 业务规则

- 修复标准必须非空
- 修复标准应具体到可核对

## 例外与边界

- 仅含空白字符视为空白
- 证据未说明其他拒绝形式

## 可观察验收

- 修复标准留空或仅填空白字符时提交被拒绝
- 填写具体修复标准时通过

## 适用范围与版本

需求分析规格校验，2026-11 版本

## 业务归属与知识类型

requirement-analysis.spec-verification · rule

## 证据

- [EV-f807657ebcad] [acceptance] packages/forgeloop/tests/analysis-spec-verification.test.ts · L288 · 2026-11-30 · sha256:523513c22a8dfbcd21d15b6cde4e5a7d
  摘录：rejects blank repair criteria

## 证据缺口与待澄清

- “具体”的判定粒度未在证据中说明
