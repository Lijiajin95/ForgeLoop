<!-- library
{
  "id": "delivery.auto-retry",
  "title": "可自动恢复的阻塞需求按上限与退避自动重试",
  "status": "draft",
  "topics": [
    "delivery.retry",
    "auto-retry",
    "blocked.requirement",
    "human.decision.boundary"
  ],
  "summary": "协调器对可自动恢复的阻塞需求按每需求 20 次上限与 30 秒至 30 分钟指数退避重排推进；人工事项仍留给所有者。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#delivery.auto-retry",
  "updatedAt": "2026-12-01"
}
-->

# 可自动恢复的阻塞需求按上限与退避自动重试

## 业务目标

减少可恢复阻塞带来的人工等待，同时保留人工决策边界。

## 用户与角色

- 协调器
- 研发 Agent
- 需求所有者

## 触发与前提

需求进入可自动恢复的阻塞状态

## 预期行为

协调器按上限与指数退避自动重排推进；达到上限后收口为阻塞；需求争议、澄清、承诺冲突、部署授权与取消仍留给所有者。

## 业务规则

- 自动重试只针对可自动恢复的阻塞需求。
- 每需求自动重试最多 20 次，间隔从 30 秒按指数退避到最多 30 分钟。
- 单次推进最多自动修复 3 轮，单个修复动作最多 20 个回合。
- 达到上限后收口为阻塞，交由自动重试。
- 需求争议、澄清、承诺冲突、部署授权与取消不自动重试。
- 业务终审畸形或模型失败不再继续空转代码修复。

## 例外与边界

- 人工决策类阻塞不自动重排，仍交所有者。
- 达到重试或修复上限后停止自动推进并收口为阻塞。

## 可观察验收

- 可自动恢复的阻塞需求在退避后自动重新推进，且累计不超过 20 次。
- 争议、澄清、承诺冲突、部署授权或取消中的需求不会被自动重试。

## 适用范围与版本

研发推进中的阻塞需求，2026-11 版本

## 业务归属与知识类型

delivery · rule
跨域引用：requirement

## 证据

- [EV-d81008e5caa7] [git] 230b8da9a437d4b5c5554b0db3a1583f43c7ba42 · contracts/reliability.json, docs/README.md, docs/development/adr/0014-remove-dev-authorization-and-quota.md, docs/development/architecture.md, docs/product/product.md · 2026-11-25 · sha256:b5bb6968b34eb56331f9b75a8de3fbef
  摘录：自动重试：协调器对可自动恢复的 blocked 需求按每需求 20 次上限与
  30 秒至 30 分钟指数退避重排 advance；需求争议、澄清、承诺冲突、部署授权
  与取消仍留给所有者。
