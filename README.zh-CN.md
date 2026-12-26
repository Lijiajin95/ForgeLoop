# ForgeLoop

[English](README.md) | 简体中文

**基于 DeepSeek Harness（DSH）的 AI 研发架构治理插件。**

ForgeLoop 当前聚焦一个问题：当 AI Agent 连续交付多轮需求时，如何及时发现和控制架构退化，同时允许架构随业务需要有据可查地演进？首个治理对象是 ForgeLoop 自身，实验在现有的 TypeScript 原生插件上开展。[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)

> **项目处于早期开发阶段。** 仓库已有确定性的架构契约检查与依赖度量。跨版本退化检测、治理反馈闭环和连续演进对照实验是本阶段交付目标。

## 本阶段目标

1. **建立可比较的架构基线。** 从现有分层、依赖方向与循环依赖约束起步，把依赖图和检查结果绑定到代码版本与规则版本，定位每轮新增、消除和持续存在的违规。
2. **让治理进入一次真实变更。** 在研发前把相关规则交给 DSH Agent。候选完成后用确定性检查阻断违规，把具体依赖与规则反馈给 Agent 修复，再对修复后的候选独立运行架构检查和功能测试。涉及规则或基线的变更由所有者决定，记录理由、影响和验证结果。
3. **用连续演进实验检验效果。** 四组运行同样的功能测试。A 组使用原生 DSH 作为基线，B 组加入静态架构门禁，C 组只加入 ForgeLoop 的前置约束，D 组运行前置约束、门禁、定向修复和复验的完整闭环。各组在独立副本中从同一提交开始，固定 DSH 与模型版本、需求序列和执行预算，重复运行，并用同一套独立检查评估每轮候选。

阶段验收需要一项真实的自身改进和一份可复现的实验报告。证据应覆盖符合规则的变更、被阻断并修复的违规，以及经所有者批准的架构演进。逐轮记录功能通过率、新增和残留违规、违规持续轮数、修复成功率、用时、Token 消耗和人工介入，检验治理是否在维持功能交付的同时减少架构退化。自主研发、交付和运维是长期愿景。

## 基于 DeepSeek Harness

DSH 是唯一常驻宿主，提供会话、模型接入、工具、UI 集成和进程生命周期服务。ForgeLoop 在其上承担软件交付流程与业务记录。

| 层次 | 职责 |
| --- | --- |
| DSH 宿主 | 会话、模型、工具、权限与插件 UI 集成 |
| ForgeLoop 领域层 | 需求、任务包、授权、失败累计与交付规则 |
| ForgeLoop 运行时 | 持久协调、Agent 执行、工作副本、审查与正式测试 |
| 记录与证据 | SQLite 保存业务记录；文件保存 diff、日志、报告与候选产物 |

活动实现位于 [`packages/forgeloop`](packages/forgeloop)，使用 TypeScript 和 Node 内置 SQLite，无需另起独立常驻后端。

目标设计定义五个身份：**产品 Agent、主控 Agent、研发 Agent、测试 Agent、运维 Agent**。实现统一把每个角色
派发为任务来源父会话下的 DSH 原生子 Agent（业务会话，或为没有发起会话的工作建立并持久化的根父会话）。
主控 Agent 只做研发子 Agent 路由：读新需求与已有研发子 Agent 清单，选出最合适的子会话 ID（没有可用会话就新建），
研发在该子 Agent 的固定工作区完成方案、实现与自验，子 Agent 不主动删除、结束时留下与父/子会话 ID 关联的总结；
子 Agent 正忙时需求排队等空闲后再加入。测试 Agent 用单独的验证子 Agent 完成独立测试与业务验收，同次推进续发
同一子身份。这些都是宿主进程内的 Agent 会话加运行时校验，不是操作系统级角色隔离。具体区别见
需求库条目 `architecture.layers` 与 `product.goals`。

运维 Agent 首版也已接入：登记资源检查、按周期主动采集主机 CPU／内存／负载、进程、HTTP 延迟、
日志尾部、告警文件与每个检查的最后结果，无工具诊断，仅在目录授权或所有者批准后执行并复核恢复，
新事件向 webhook 尽力告警一次，诊断判定需要永久修复时生成关联修复需求。动作在宿主账户下执行，
没有 OS 隔离，未启用 `ops.monitor` 时不采集，真实线上事件尚未跑通，见需求库条目 `ops.ops-agent`。

## 当前实现基础

仓库包含需求与任务包版本管理、按会话复用的研发工作区、主控会话路由、候选 diff、独立测试与业务验收、正式测试执行、持久请求和证据记录，并通过 DSH 工具与网页看板呈现项目信息；实现前评审、独立 diff 审查与批准/验收仅作历史兼容保留。

网页工作台的「需求」入口可搜索需求和任务，或浏览项目待处理事项。「架构」入口可查看架构历史与评估。「项目资料」菜单提供需求库、工程检查、项目维护与运维。工程检查打开架构页中的同一个测试标签页。

部分工作流操作仍是内部能力，具体可用功能取决于所用版本。工具调用、测试或安装成功，都不能单独证明完整交付。用 `forgeloop_system_state` 读取当前状态快照：实现情况、实际验证与已知缺口。

`just contracts` 校验分层、依赖方向和循环依赖等约束。`node scripts/ts/contracts.ts --metrics` 在校验通过后输出模块依赖图与依赖度量，可作为建立架构基线的输入。[架构契约](contracts/architecture.json) · [检查脚本](scripts/ts/contracts.ts)

### 架构度量方法与数据

在「架构」页的「架构演进」中选择提交，展开「架构度量方法与数据」。目录包含架构合规、静态结构、模块化、变更历史、接口和数据、运行质量、治理实验。可从仓库重算的项目显示实测值，待采集的项目列出所需证据。

在 ForgeLoop 仓库执行 `node scripts/ts/architecture-commits.ts --limit 30` 可刷新 `reports/reliability/architecture-history.json`。如果配置了自定义可靠性快照，使用 `--out` 将历史写到该快照同目录。采集按第一父提交回放，所有快照使用本次采集的 HEAD 契约与检查器，只读取已提交的活动 TypeScript 源码。历史记录包含传播成本、循环规模、依赖深度、扇入扇出、代码变更和新增／消除违规。缺少父提交或扫描不完整的读数保留为未评估。 [采集入口](scripts/ts/architecture-commits.ts)

## 开发

安装 [`just`](https://github.com/casey/just)（`brew install just`；CI 固定 1.59.0），并使用[工作区清单](package.json)声明的 Node 26 和 pnpm 版本。日常在 Mac 上研发，由 GitHub Actions 执行完整检查、原生兼容性测试和隔离 Docker 验收。

```sh
git clone https://github.com/Lijiajin95/ForgeLoop.git
cd ForgeLoop
just setup
just check-fast
just format
```

定向测试、本地提交门禁和云端验证命令见[贡献规范](CONTRIBUTING.md#日常研发)。

安装、模型配置与 profile 选择见需求库条目 `ops.deployment` 和[插件说明](packages/forgeloop/README.md)。`just verify-plugin` 执行真实宿主与模型冒烟，需要独立测试 DSH home 和可用的模型认证；执行前请阅读部署指南。

## 文档

项目的详细文档目前主要使用中文。

| 文档 | 内容 |
| --- | --- |
| 产品与首版方案 | 需求库条目 `product.goals` |
| 状态与证据 | `forgeloop_system_state` |
| 架构说明 | 需求库条目 `architecture.layers`、`architecture.storage`、`architecture.trust` |
| [领域语言](CONTEXT.md) | 业务对象、身份与生命周期术语 |
| [插件说明](packages/forgeloop/README.md) | 插件入口与配置 |
| 部署指南 | 需求库条目 `ops.deployment` |
| 文档索引 | [docs/README.md](docs/README.md) |

## 贡献与许可

修改前请阅读 [AGENTS.md](AGENTS.md) 和 [CONTRIBUTING.md](CONTRIBUTING.md)。保持改动范围明确，保留在途工作，为关键行为提供测试和真实执行证据。

代码与文档的许可方式尚未确定，当前分发约定见 [CONTRIBUTING.md](CONTRIBUTING.md)。
