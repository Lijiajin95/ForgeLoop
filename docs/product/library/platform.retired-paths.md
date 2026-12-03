<!-- library
{
  "id": "platform.retired-paths",
  "title": "插件不保留退役路径与旧活动源码",
  "status": "draft",
  "topics": [
    "retired.paths",
    "legacy.snapshot",
    "active.source"
  ],
  "summary": "插件交付时只保留当前实现，旧活动源码即使同时存在遗留快照也被拒绝，退役产品路径不得出现在当前插件中。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#platform.retired-paths",
  "updatedAt": "2026-12-01"
}
-->

# 插件不保留退役路径与旧活动源码

## 业务目标

避免新旧实现并存造成行为不确定或误用退役入口。

## 用户与角色

- 贡献者
- 维护者

## 触发与前提

当前源码中同时存在旧活动源码或退役产品路径时

## 预期行为

契约检查拒绝旧活动源码与遗留快照并存，并接受不含退役产品路径的当前插件。

## 业务规则

- 旧活动源码存在时拒绝遗留快照共存
- 当前插件不包含退役产品路径

## 例外与边界

- 需要保留历史材料时放在不参与交付的位置

## 可观察验收

- 旧活动源码与遗留快照同时存在时交付检查拒绝；当前插件通过且不包含退役产品路径

## 适用范围与版本

ForgeLoop 插件自身工程约束，2026-11 口径

## 业务归属与知识类型

platform · constraint

## 证据

- [EV-9bdb20288c1d] [acceptance] packages/forgeloop/tests/architecture-contract.test.ts · L176 · 2026-11-25 · sha256:76a7c36176338e5e6fd353b80376f3a0
  摘录：rejects old active source even when a legacy snapshot is also present
- [EV-fdf88674390e] [acceptance] packages/forgeloop/tests/architecture-contract.test.ts · L52 · 2026-11-25 · sha256:554ffe1f0211fc2a7ad4e50a4ab2009d
  摘录：accepts the current TypeScript plugin without retired product paths
