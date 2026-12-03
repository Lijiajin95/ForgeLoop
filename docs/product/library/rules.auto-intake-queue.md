<!-- library
{
  "id": "rules.auto-intake-queue",
  "title": "空闲自动启动，繁忙按提交顺序排队",
  "status": "draft",
  "topics": [
    "intake.auto",
    "queue.order",
    "cancel",
    "coordinator"
  ],
  "summary": "协调器在没有进行中研发时自动启动排队需求且无需人工批准；繁忙时新需求按提交顺序排队，当前研发结束后再启动下一条，已取消条目跳过且不阻塞队列。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#rules.auto-intake-queue",
  "updatedAt": "2026-12-01"
}
-->

# 空闲自动启动，繁忙按提交顺序排队

## 业务目标

让需求在无人值守时按提交顺序持续进入研发，不因单条取消或繁忙而停摆

## 用户与角色

- 需求提交者
- 协调器
- 研发执行者

## 触发与前提

协调器轮询到空闲且有排队需求，或当前研发结束后的下一轮协调

## 预期行为

空闲时直接启动最早排队的未取消需求；繁忙时只入队不启动；当前研发进行中不启动第二条；当前研发结束后由下一轮协调启动下一条。

## 业务规则

- 空闲时启动排队需求不需要人工批准
- 繁忙时按提交顺序排队并依次启动
- 同一时刻只启动一条研发
- 取消的排队需求被跳过

## 例外与边界

- 取消的排队需求不会阻塞其后的需求
- 当前研发未结束时不得启动新需求

## 可观察验收

- 没有进行中研发时，提交的排队需求自动开始，无需人工批准
- 繁忙时先后提交两条需求，按提交顺序依次开始
- 取消一条排队需求后，后续需求仍能开始

## 适用范围与版本

自动受理队列，2026-11 版本

## 业务归属与知识类型

intake.auto · rule

## 证据

- [EV-f59aa328dad3] [acceptance] packages/forgeloop/tests/auto-intake.test.ts · L255 · 2026-11-26 · sha256:595dd6e0dc9de46a91ae0f2ec8e7d4bc
  摘录：starts an idle queued requirement without any human approval
- [EV-c2063036f424] [acceptance] packages/forgeloop/tests/auto-intake.test.ts · L289 · 2026-11-26 · sha256:c5808f5f05da12702a296c380d62bf24
  摘录：queues new requirements while development is busy and starts them in submission order
- [EV-5ccfd03ab133] [acceptance] packages/forgeloop/tests/auto-intake.test.ts · L345 · 2026-11-26 · sha256:394cbb5f0c4172eaa4352f24a3448b9b
  摘录：skips a cancelled queued requirement instead of blocking the queue
- [EV-60d764eae22a] [acceptance] packages/forgeloop/tests/auto-intake.test.ts · L357 · 2026-11-26 · sha256:e5a4e532211e0c88ae8d1135461a0fc2
  摘录：does not start a new requirement while the first is still in progress
- [EV-2077c81c26aa] [acceptance] packages/forgeloop/tests/auto-intake.test.ts · L365 · 2026-11-26 · sha256:ef55f3651abb19e2cda967297c18b7be
  摘录：starts the next queued requirement on a coordinator tick after the busy one finishes

## 证据缺口与待澄清

- 排队上限、优先级与启动失败后的重试策略未在证据中体现
