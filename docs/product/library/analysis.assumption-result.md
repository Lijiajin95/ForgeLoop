<!-- library
{
  "id": "analysis.assumption-result",
  "title": "假设结果记录前校验身份、状态与证据",
  "status": "draft",
  "topics": [
    "analysis.assumption",
    "analysis.result",
    "evidence.validation",
    "analysis.freshness"
  ],
  "summary": "记录分析假设结果时必须校验假设身份、结果状态与证据；未知假设或过期分析被拒绝，合法结果可完整读回。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#analysis.assumption-result",
  "updatedAt": "2026-12-01"
}
-->

# 假设结果记录前校验身份、状态与证据

## 业务目标

保证假设结果可追溯、可回读，不写入无法核对的假设或过期分析。

## 用户与角色

- 分析 Agent
- 需求分析者
- 查看详情的用户

## 触发与前提

记录一次分析假设结果时

## 预期行为

系统先确认假设属于当前分析、状态合法且证据齐全，再保存结果；不满足条件则拒绝；已保存结果可按原样读回。

## 业务规则

- 只有已登记的假设才能记录结果。
- 结果状态必须为允许值，并随记录保存证据。
- 分析已过期时不得记录结果。
- 记录结果前完成身份、状态与证据校验。
- 已记录的结果可完整读回。

## 例外与边界

- 未知假设被拒绝。
- 过期分析被拒绝。
- 状态非法或证据缺失被拒绝。

## 可观察验收

- 对未知假设记录结果被拒绝并说明原因。
- 对过期分析记录结果被拒绝。
- 合法记录后重新读取，内容与写入一致。

## 适用范围与版本

需求分析假设结果，2026-11 版本

## 业务归属与知识类型

analysis · rule

## 证据

- [EV-0a2a08441944] [acceptance] packages/forgeloop/tests/assumption-result.test.ts · L141 · 2026-11-25 · sha256:d5251502f87074e027be1c1fbfa15af6
  摘录：rejects unknown assumptions and stale analyses
- [EV-06bee4b7cb05] [acceptance] packages/forgeloop/tests/assumption-result.test.ts · L169 · 2026-11-25 · sha256:76463368d41f9c6aaa63a6192fc42aaa
  摘录：round-trips results through the repository
- [EV-acba2a383855] [acceptance] packages/forgeloop/tests/assumption-result.test.ts · L90 · 2026-11-25 · sha256:169a2ac05cc9d0baafa36f598b38a478
  摘录：validates id, status and evidence before recording
