<!-- library
{
  "id": "rules.analysis-validation-retry",
  "title": "分析校验失败时携带具体错误重试并保留两次尝试",
  "status": "draft",
  "topics": [
    "analysis.retry",
    "analysis.validation",
    "error.feedback",
    "audit.attempts"
  ],
  "summary": "分析结果格式错误或校验不通过时，系统携带首个具体校验错误重试，并保留首次与重试两次尝试。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#rules.analysis-validation-retry",
  "updatedAt": "2026-12-01"
}
-->

# 分析校验失败时携带具体错误重试并保留两次尝试

## 业务目标

让重试有明确修复依据，同时保留完整审计。

## 用户与角色

- 分析服务
- 需求提出者
- 审查者

## 触发与前提

分析结果格式错误或校验失败

## 预期行为

系统以第一个校验错误作为反馈发起重试，并同时记录首次尝试与重试尝试。

## 业务规则

- 重试必须携带首个具体校验错误
- 首次尝试与重试尝试都必须可追溯

## 例外与边界

- 重试再次失败后的处置未说明
- 校验错误包含敏感信息时应脱敏

## 可观察验收

- 首次校验失败后出现一次带具体错误的重试
- 审计记录中同时包含首次与重试两次尝试

## 适用范围与版本

分析结果校验失败后的重试，2026-11 版本

## 业务归属与知识类型

analysis.validation · rule

## 证据

- [EV-0cda40260b31] [acceptance] packages/forgeloop/tests/analysis-retry-retirement.test.ts · L92 · 2026-11-30 · sha256:c5f8700d60b132533147fbdeca095ab2
  摘录：carries the first validation error into the retry and records both attempts
- [EV-5f989a3c8606] [acceptance] packages/forgeloop/tests/analysis-single-flight.test.ts · L185 · 2026-11-30 · sha256:1c40ab1b66e92aff38edf68da54339b6
  摘录：retries a malformed result with the concrete validation error and keeps both attempts

## 证据缺口与待澄清

- 最大重试次数、重试间隔与再次失败后的处置未说明
