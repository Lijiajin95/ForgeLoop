<!-- library
{
  "id": "rules.auto-queue-skip-non-actionable",
  "title": "不可推进状态不进入自动队列",
  "status": "draft",
  "topics": [
    "auto-queue.eligibility",
    "autonomy.pause",
    "task.state"
  ],
  "summary": "自动推进关闭、任务处于终态或已停止、执行在途、存在待处理副作用或会话被占用时，任务不排入自动队列。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#rules.auto-queue-skip-non-actionable",
  "updatedAt": "2026-12-01"
}
-->

# 不可推进状态不进入自动队列

## 业务目标

避免重复执行、资源争用和对已结束任务的无效重排。

## 用户与角色

- 系统调度器
- 任务执行者
- 会话使用者

## 触发与前提

调度器评估任务是否进入或保留在自动队列。

## 预期行为

任一不可推进条件成立时不排队；条件解除后由调度器重新评估。

## 业务规则

- 关闭自动推进期间不排队
- 终态不排队
- 已停止不排队
- 执行在途不重复排队
- 存在待处理副作用时不排队
- 会话被占用时不排队

## 例外与边界

- 条件解除后的重新评估时机，证据未说明

## 可观察验收

- 关闭自动推进、任务终态、任务停止、执行在途、存在待处理副作用或会话占用时，任务不出现于自动队列

## 适用范围与版本

自动推进队列，2026-11 版本

## 业务归属与知识类型

autonomy.auto-queue · rule
跨域引用：platform.session-events

## 证据

- [EV-8ee1c53e4ac3] [acceptance] packages/forgeloop/tests/auto-queue-convergence.test.ts · L168 · 2026-11-30 · sha256:53d4eb538dd66c53df4c6f97dd9b2c47
  摘录：关闭自动推进、终态、停止、在途、副作用与会话占用都不排队

## 证据缺口与待澄清

- “副作用”和“会话占用”的判定口径未在证据中说明
