<!-- library
{
  "id": "rules.auto-queue-skip-human-blocked",
  "title": "人工决定与不可重试阻塞不排队",
  "status": "draft",
  "topics": [
    "auto-queue.blocked",
    "human.decision",
    "retry.policy"
  ],
  "summary": "需要人工决定的阻塞和处于不可重试阶段的阻塞不进入自动队列，保持等待状态。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#rules.auto-queue-skip-human-blocked",
  "updatedAt": "2026-12-01"
}
-->

# 人工决定与不可重试阻塞不排队

## 业务目标

防止自动推进越过必须由人决定或不可能重试的阻塞。

## 用户与角色

- 系统调度器
- 人工决策者
- 任务执行者

## 触发与前提

任务进入阻塞且阻塞原因属于人工决定或不可重试阶段。

## 预期行为

调度器将该任务排除在自动队列之外，直到人工决定或状态变化。

## 业务规则

- 人工决定的阻塞不排队
- 不可重试阶段的阻塞不排队

## 例外与边界

- 人工决定完成后是否自动恢复排队，证据未说明

## 可观察验收

- 人工决定阻塞的任务保持等待，不自动重排
- 不可重试阶段的任务不再自动重排

## 适用范围与版本

自动推进队列，2026-11 版本

## 业务归属与知识类型

autonomy.auto-queue · rule

## 证据

- [EV-4619851701cd] [acceptance] packages/forgeloop/tests/auto-queue-convergence.test.ts · L182 · 2026-11-30 · sha256:ba91dd6967e939d5364931e66955f6a1
  摘录：人工决定的阻塞与不可重试阶段的阻塞不排队

## 证据缺口与待澄清

- 人工决定完成后的恢复时机未在证据中说明
