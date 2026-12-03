<!-- library
{
  "id": "analysis.revision-auto-reanalysis",
  "title": "修订后按自动推进开关决定是否重新分析",
  "status": "draft",
  "topics": [
    "analysis.reanalysis",
    "requirement.revision",
    "auto-advance",
    "coordinator.queue"
  ],
  "summary": "修订只作废旧分析与旧请求；自动推进开启时把需求加入推进队列等待重新分析，关闭时仍由人工触发。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#analysis.revision-auto-reanalysis",
  "updatedAt": "2026-12-01"
}
-->

# 修订后按自动推进开关决定是否重新分析

## 业务目标

减少修订后的人工等待，同时保留关闭自动推进时的原有控制。

## 用户与角色

- 需求提交者
- 协调器
- 需求所有者

## 触发与前提

需求修订成功，且自动推进开关处于开启或关闭状态

## 预期行为

修订成功后，自动推进开启时需求进入推进队列并记录等待协调器重新分析的消息；需求已在队列或推进中时不重复入队；自动推进关闭时保持原有行为；协调器不主动重排修订需求，自动重试只针对分析失败。

## 业务规则

- 修订入口只作废旧分析并撤销旧请求，不直接重新分析。
- 自动推进开启时，修订成功后把需求加入推进队列。
- 需求已在队列或推进中时不再重复入队。
- 自动推进关闭（默认）时行为不变，重新分析仍需人工触发。
- 协调器不主动重排修订需求；自动重试只针对分析失败。

## 例外与边界

- 已在队列或推进中的需求不重复入队。
- 自动推进关闭时不自动入队。

## 可观察验收

- 开启自动推进后修订，消息记录“已加入自动推进队列，等待协调器重新分析”。
- 关闭自动推进后修订，不会自动重新分析。

## 适用范围与版本

需求修订后的重新分析，2026-11 版本

## 业务归属与知识类型

analysis · rule
跨域引用：requirement

## 证据

- [EV-7dd15ae08232] [git] 128a2b7bd1d2df65811b620b068f7f6b24954e9e · docs/development/architecture.md, docs/verification/status.md, packages/forgeloop/src/runtime/service.ts, packages/forgeloop/tests/revision-reanalysis.test.ts · 2026-11-25 · sha256:98384d71c502475a1e10e7f43c6a522b
  摘录：autoAdvance 开启时，修订成功后把需求加入推进队列；已在队列或推进中则不重复入队
