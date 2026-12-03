<!-- library
{
  "id": "rules.auto-queue-retry-backoff",
  "title": "可重试阻塞按退避窗口重新排队",
  "status": "draft",
  "topics": [
    "auto-queue.retry",
    "backoff.window",
    "retry.cap"
  ],
  "summary": "可重试阻塞在退避窗口结束后才重新进入自动队列，重试超过上限后不再排队。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#rules.auto-queue-retry-backoff",
  "updatedAt": "2026-12-01"
}
-->

# 可重试阻塞按退避窗口重新排队

## 业务目标

用退避避免密集重试，并在超过上限时停止无效重排。

## 用户与角色

- 系统调度器
- 任务执行者

## 触发与前提

任务遇到可重试阻塞。

## 预期行为

退避窗口内不排队；窗口到期后按规则重新排队；达到重试上限后不再排队。

## 业务规则

- 退避窗口内不得重排
- 窗口结束后才可重排
- 超过重试上限后不再排队

## 例外与边界

- 证据未给出窗口长度与上限数值

## 可观察验收

- 可重试阻塞在退避窗口内不出现在自动队列
- 窗口结束后任务重新出现在自动队列
- 重试超过上限后任务不再出现在自动队列

## 适用范围与版本

自动推进队列，2026-11 版本

## 业务归属与知识类型

autonomy.auto-queue · rule

## 证据

- [EV-fa2b59c0d58f] [acceptance] packages/forgeloop/tests/auto-queue-convergence.test.ts · L191 · 2026-11-30 · sha256:8f6e6f6869bbaf3bc9cded38a2256e09
  摘录：可重试阻塞在退避窗口之后排队，超过上限不再排队

## 证据缺口与待澄清

- 退避窗口长度、上限次数和计数口径未在证据中说明
