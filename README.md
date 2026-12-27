# ForgeLoop

ForgeLoop 是运行在 DeepSeek Harness（DSH）中的 TypeScript 插件。它将需求澄清、实现、独立验证和受控交付关联到同一条可追溯的需求记录，并持续观察代码架构的变化。

ForgeLoop is a native DeepSeek Harness plugin for requirements, implementation, verification, and controlled delivery. It tracks evidence and architectural changes across revisions.

## 开始使用 · Getting started

使用 [工作区清单](package.json) 指定的 Node.js 和 pnpm 版本，并安装 `just`。在仓库根目录执行以下命令。

Use the Node.js and pnpm versions in the workspace manifest. Install `just` and run these commands from the repository root.

```sh
just setup
just check-light
just package
```

- [安装插件和选择工作区 · Install the plugin](packages/forgeloop/README.md)
- [开发约定 · Development rules](AGENTS.md)
- [贡献、云端验证与分发约定 · Contributing and distribution](CONTRIBUTING.md)

在 DSH Web 的「天工」中，用「需求」搜索需求或任务，用「架构」检查架构演进与测试结果。「项目资料」菜单提供需求库、工程检查和项目维护入口。

In the DSH Web workbench, search for requirements and tasks under **Requirements**. Open **Architecture** to compare revisions and review tests. Use **Project resources** for the requirement library, engineering checks and project maintenance.

## 项目资料 · Project records

在对应的 DSH 工作区打开 ForgeLoop 需求库。产品范围见 `product.goals` 和 `product.requirements`，架构见 `architecture.layers`，领域语言见 `context.glossary`。历史资料保留原日期和来源，使用前核对状态和适用版本。

Open the library in the project's DSH workspace. Use `forgeloop_read_library_entry` with an entry ID, `forgeloop_library_history` for revisions, and `forgeloop_system_state` for operational evidence. Records are stored separately from Git. A fresh checkout needs access to the project records or a verified backup.

跨设备迁移见[文档备份与恢复](CONTRIBUTING.md#文档备份与恢复)。源代码和文档的分发须遵循贡献规范。
