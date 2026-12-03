<!-- library
{
  "id": "rules.auto-queue-transient-vs-fatal",
  "title": "瞬态失败按原动作重排，致命失败不排",
  "status": "draft",
  "topics": [
    "auto-queue.failure",
    "transient.error",
    "fatal.error"
  ],
  "summary": "瞬态失败按原动作重新排入自动队列，致命失败不再排队。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#rules.auto-queue-transient-vs-fatal",
  "updatedAt": "2026-12-01"
}
-->

# 瞬态失败按原动作重排，致命失败不排

## 业务目标

让可恢复失败自动续跑，同时阻断不可恢复失败的重复排队。

## 用户与角色

- 系统调度器
- 任务执行者

## 触发与前提

任务执行失败并被归类为瞬态或致命。

## 预期行为

瞬态失败以原动作重排；致命失败保持不排队并等待后续处理。

## 业务规则

- 瞬态失败按原动作重排
- 致命失败不进入自动队列

## 例外与边界

- 失败分类的判定依据与人工介入方式未在证据中说明

## 可观察验收

- 瞬态失败的任务以原动作回到自动队列
- 致命失败的任务不再出现在自动队列

## 适用范围与版本

自动推进队列，2026-11 版本

## 业务归属与知识类型

autonomy.auto-queue · rule

## 证据

- [EV-0f11cc30a54b] [acceptance] packages/forgeloop/tests/auto-queue-convergence.test.ts · L205 · 2026-11-30 · sha256:27da26b95f9e9798a93b982e61772994
  摘录：瞬态失败按原动作重排，致命失败不排

## 证据缺口与待澄清

- 瞬态与致命失败的分类标准未在证据中说明
