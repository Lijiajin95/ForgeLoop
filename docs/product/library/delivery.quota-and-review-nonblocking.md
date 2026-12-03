<!-- library
{
  "id": "delivery.quota-and-review-nonblocking",
  "title": "研发侧额度与实现前评审只记录不阻断",
  "status": "draft",
  "topics": [
    "delivery.quota",
    "delivery.authorization",
    "review.nonblocking",
    "record.only"
  ],
  "summary": "失败轮次、工时、任务尝试与验证次数只记录展示，不再阻断；实现前评审只记录，不阻断也不触发重新规划。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#delivery.quota-and-review-nonblocking",
  "updatedAt": "2026-12-01"
}
-->

# 研发侧额度与实现前评审只记录不阻断

## 业务目标

移除研发侧由额度与评审造成的人工阻塞，保留记录用于展示与追溯。

## 用户与角色

- 研发 Agent
- 需求所有者
- 看板查看者

## 触发与前提

额度或次数达到原阈值；进行实现前评审时

## 预期行为

系统继续记录额度相关数据和评审信息并展示，但不据此阻断推进；实现前评审只记录，不阻断也不触发重新规划；看板移除批准、追加轮次与延长预算动作，旧入口保留为兼容记录。

## 业务规则

- 失败轮次、工时、任务尝试与验证次数只记录展示，不阻断推进。
- 实现前评审只记录，不阻断推进，也不触发重新规划。
- 看板不再提供批准、追加轮次与延长预算动作。
- 旧入口保留为兼容记录，不恢复阻断能力。

## 例外与边界

- 人工决策类阻塞仍由所有者决定，不因本规则自动放行。

## 可观察验收

- 额度或次数达到原阈值时需求仍可继续推进，看板只展示记录。
- 实现前评审结论不改变需求的推进状态。
- 看板不再出现批准、追加轮次与延长预算动作。

## 适用范围与版本

研发交付的额度与实现前评审，2026-11 版本

## 业务归属与知识类型

delivery · decision

## 证据

- [EV-d81008e5caa7] [git] 230b8da9a437d4b5c5554b0db3a1583f43c7ba42 · contracts/reliability.json, docs/README.md, docs/development/adr/0014-remove-dev-authorization-and-quota.md, docs/development/architecture.md, docs/product/product.md · 2026-11-25 · sha256:b5bb6968b34eb56331f9b75a8de3fbef
  摘录：额度不再阻断：失败轮次、工时、任务尝试与验证次数只记录展示；看板移除
  approve/grant-rounds/extend-budget 动作，旧端点保留为兼容记录。
- 研发侧去授权：准入需求无需任务包批准即可推进；实现前评审改为只记录，
  不再阻断或触发重新规划。

## 证据缺口与待澄清

- 旧入口保留的期限与可见范围，材料未说明。
