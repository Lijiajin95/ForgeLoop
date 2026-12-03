<!-- library
{
  "id": "platform.architecture-imports",
  "title": "插件源码遵循分层导入与自动发现",
  "status": "draft",
  "topics": [
    "architecture.contract",
    "layer.dependency",
    "source.discovery"
  ],
  "summary": "插件源码按领域与运行时分层，跨层导入和源码导入循环在交付前被拒绝，新增源文件自动纳入检查，合法领域导入与其他层使用文件系统被接受。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#platform.architecture-imports",
  "updatedAt": "2026-12-01"
}
-->

# 插件源码遵循分层导入与自动发现

## 业务目标

保持分层边界清晰，避免循环依赖和手工注册遗漏。

## 用户与角色

- 贡献者
- 维护者

## 触发与前提

变更源码结构或新增文件时

## 预期行为

契约检查自动发现源文件，按分层规则接受合法导入并拒绝跨层导入与循环。

## 业务规则

- 领域层可被其他层合法导入
- 其他层使用文件系统允许
- 跨层导入被拒绝
- 源码导入循环被拒绝
- 新增源文件无需手工注册

## 例外与边界

- 契约发现失败时按失败关闭处理

## 可观察验收

- 新增一个源码文件后交付检查自动包含它；引入跨层导入或循环时交付检查报告拒绝

## 适用范围与版本

ForgeLoop 插件自身工程约束，2026-11 口径

## 业务归属与知识类型

platform · constraint

## 证据

- [EV-dd4bdccabc5f] [acceptance] packages/forgeloop/tests/architecture-contract.test.ts · L115 · 2026-11-25 · sha256:02e48bb6052d5458792eb9a63524e01d
  摘录：rejects a cross-layer import
- [EV-5ba5c5fabd8c] [acceptance] packages/forgeloop/tests/architecture-contract.test.ts · L127 · 2026-11-25 · sha256:ea74f928a4fb4fb5e04fe2aca264dc2c
  摘录：rejects a source import cycle
- [EV-f304d24b16b8] [acceptance] packages/forgeloop/tests/architecture-contract.test.ts · L199 · 2026-11-25 · sha256:c3ca878994b82d64243d63ef184490e6
  摘录：accepts legal domain imports and other layers using fs
- [EV-6f8a38de8bea] [acceptance] packages/forgeloop/tests/architecture-contract.test.ts · L69 · 2026-11-25 · sha256:fe8ebbe149504814d56dee1a7ea44887
  摘录：auto-discovers a new source file without a manual modules registration
