<!-- library
{
  "id": "platform.interface-registration",
  "title": "对外接口与工具必须成对登记",
  "status": "draft",
  "topics": [
    "endpoint.dispatch",
    "tool.contract",
    "session.event"
  ],
  "summary": "服务端允许列表的端点必须有分发分支，模型工具必须带契约前缀，会话事件必须由客户端注册，否则在交付前被拒绝。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#platform.interface-registration",
  "updatedAt": "2026-12-01"
}
-->

# 对外接口与工具必须成对登记

## 业务目标

防止接口半登记导致调用无响应或事件丢失。

## 用户与角色

- 贡献者
- 维护者
- 插件使用者

## 触发与前提

新增或调整端点、模型工具、会话事件时

## 预期行为

契约检查要求登记与实现成对存在，缺少任一侧即拒绝。

## 业务规则

- 端点登记必须有分发分支
- 模型工具必须带契约前缀
- 客户端必须注册会话事件

## 例外与边界

- 只登记一侧时按契约失败处理，不静默放行

## 可观察验收

- 只登记端点而没有分发时交付检查拒绝；只声明会话事件而客户端未注册时同样被拒绝

## 适用范围与版本

ForgeLoop 插件的接口契约，2026-11 口径

## 业务归属与知识类型

platform · constraint

## 证据

- [EV-086cdabb7b78] [acceptance] packages/forgeloop/tests/architecture-contract.test.ts · L142 · 2026-11-25 · sha256:b4b4b36e54c90228e1f658224069d82f
  摘录：rejects an endpoint added to the server allowlist without a dispatch branch
- [EV-96c20b4ab2d7] [acceptance] packages/forgeloop/tests/architecture-contract.test.ts · L156 · 2026-11-25 · sha256:2ae1593e1b3dfca836444156476a8790
  摘录：rejects a model tool without the contract prefix
- [EV-4aae77e3e0d2] [acceptance] packages/forgeloop/tests/architecture-contract.test.ts · L165 · 2026-11-25 · sha256:c7006179d187858116645ce321d7ce41
  摘录：rejects a session event that the client does not register
