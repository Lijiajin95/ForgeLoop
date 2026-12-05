# 文档索引

本仓库的文档正文已迁入 ForgeLoop 系统（需求库与状态快照），不再以 Markdown 维护。
仓库只保留代码、契约、检查配置与约束规则。

## 去哪里读

| 想知道                       | 入口                                                       |
| ---------------------------- | ---------------------------------------------------------- |
| 产品目标、首版范围、客户决策 | `forgeloop_read_library_entry id=product.goals`            |
| 宿主、协调、存储与配置协议   | `forgeloop_read_library_entry id=product.runtime-flow`     |
| 客户入口、发布与运维         | `forgeloop_read_library_entry id=product.customer-entry`   |
| 首版需求、验证方案、里程碑   | `forgeloop_read_library_entry id=product.requirements`     |
| 自主程度、审计口径、实施边界 | `forgeloop_read_library_entry id=product.audit`            |
| 架构总览与唯一宿主           | `forgeloop_read_library_entry id=architecture.overview`    |
| 分层与依赖方向               | `forgeloop_read_library_entry id=architecture.layers`      |
| 入口与业务会话               | `forgeloop_read_library_entry id=architecture.session`     |
| 运行时内部操作               | `forgeloop_read_library_entry id=architecture.runtime-ops` |
| 持久化与恢复                 | `forgeloop_read_library_entry id=architecture.storage`     |
| 信任边界与 DSH 接缝          | `forgeloop_read_library_entry id=architecture.trust`       |
| 领域术语                     | `forgeloop_read_library_entry id=context.glossary`         |
| 方向性决策记录               | `forgeloop_read_library_entry id=adr.0008` … `adr.0016`    |
| 规则全集                     | `forgeloop_read_library_entry id=rules.<name>`             |
| 当前状态与缺口               | `forgeloop_system_state`                                   |
| 条目版本与变更历史           | `forgeloop_library_history id=<id>`                        |

完整条目清单可用需求库索引查看：分析轮次的提示词已注入条目 id、标题、状态、领域与摘要。

## 仓库内仍保留的文档

| 文件                           | 用途                                               |
| ------------------------------ | -------------------------------------------------- |
| `AGENTS.md`                    | 研发纪律与硬性规则；约束代码生成质量，必须留在仓库 |
| `CONTRIBUTING.md`              | 贡献规范（提交、评审、检查门槛）                   |
| `README.md`、`README.zh-CN.md` | 项目介绍与安装入口                                 |
| `packages/forgeloop/README.md` | npm 包说明页（`files` 字段要求）                   |
| `docs/README.md`               | 本文件：寻址指针                                   |

## 迁移状态

正文迁入系统的进度与阻塞项以系统记录为准，不在本文件固化：

- 需求库条目与状态快照存于 `<recordsRoot>/projects/<project>/records.sqlite`，
  正文文件在 `<recordsRoot>/library/entries/<id>/` 与 `<recordsRoot>/state/`。
- 尚未迁入的条目仍以 Markdown 留在 `docs/product/library/`，删除需先确认其内容已由系统承载。
