# 文档索引

本仓库的文档正文已迁入 ForgeLoop 系统（需求库与状态快照），不再以 Markdown 维护。
仓库只保留代码、契约、检查配置与约束规则。

## 去哪里读

| 想知道             | 入口                                                     |
| ------------------ | -------------------------------------------------------- |
| 产品目标与首版范围 | `forgeloop_read_library_entry id=product.summary`        |
| 分类索引与条目归属 | `forgeloop_read_library_entry id=library.taxonomy-index` |
| 规则全集（84 条）  | `forgeloop_read_library_entry id=rules.<name>`           |
| 当前状态与缺口     | `forgeloop_system_state`                                 |
| 条目版本与变更历史 | `forgeloop_library_history id=<id>`                      |
| 全部条目清单       | 见下方《迁移前条目清单》                                 |

分析轮次的提示词已注入条目 id、标题、状态、领域与摘要，因此不需要再手工维护索引正文。

## 仓库内仍保留的文档

| 文件                           | 用途                                               |
| ------------------------------ | -------------------------------------------------- |
| `AGENTS.md`                    | 研发纪律与硬性规则；约束代码生成质量，必须留在仓库 |
| `CONTRIBUTING.md`              | 贡献规范（提交、评审、检查门槛）                   |
| `README.md`、`README.zh-CN.md` | 项目介绍与安装入口                                 |
| `packages/forgeloop/README.md` | npm 包说明页（`files` 字段要求）                   |
| `docs/README.md`               | 本文件：寻址指针                                   |

## 仓库内仍保留的验收脚本

容器验收目标由 `make <target>` 调起，清单见 `make help`。正式凭据库只被读取：容器只读挂载，
隔离会话复制副本。`FORGELOOP_VERIFICATION_CREDENTIALS` 指定凭据文件路径，未设置时按
`DSH_HOME` 或 `~/.dsh/.credentials.yaml` 推导。

| 文件                                                                                                          | 用途                                                                                                    |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| [`scripts/ts/verification-credentials.ts`](../scripts/ts/verification-credentials.ts)                         | `credentialsFor` 只返回调用方点名的键，容器验收据此从正式凭据库取模型 patch 的 `apiKeyEnv` 值           |
| [`scripts/ts/docker-verify.ts`](../scripts/ts/docker-verify.ts)                                               | 只读挂载正式 `.credentials.yaml` 到容器 `/home/node/.dsh/`，并设置 `FORGELOOP_VERIFICATION_CREDENTIALS` |
| [`scripts/ts/isolated-session-e2e.ts`](../scripts/ts/isolated-session-e2e.ts)                                 | 隔离会话把正式凭据播种进临时 `DSH_HOME`，成功路径不再要求导出环境密钥                                   |
| [`packages/forgeloop/src/runtime/credentials-seed.ts`](../packages/forgeloop/src/runtime/credentials-seed.ts) | 播种与来源解析；隔离 home 已有副本时不覆盖                                                              |

## 迁移状态

正文迁入系统的进度与阻塞项以系统记录为准，不在本文件固化：

- 需求库条目与状态快照存于 `<recordsRoot>/projects/<project>/records.sqlite`，
  正文文件在 `<recordsRoot>/library/entries/<id>/` 与 `<recordsRoot>/state/`。
- 记录根位于 `.cache/` 下，是按机器隔离的本地数据，不随仓库分发；
  新设备需要先执行迁移才能读到正文。

## 迁移前条目清单

下列条目在 `b1fc3d34` 从仓库删除，正文已由系统承载。清单保留 id 与标题，
用于核对「系统里应当有这些条目」；设备上查不到即说明该设备的记录根尚未迁移。

| 条目 id                                        | 标题                                         |
| ---------------------------------------------- | -------------------------------------------- |
| `analysis.assumption-result`                   | 假设结果记录前校验身份、状态与证据           |
| `analysis.revision-auto-reanalysis`            | 修订后按自动推进开关决定是否重新分析         |
| `autonomy.current-artifact-deployment`         | 仅当前产物的已验证部署计入自主交付           |
| `autonomy.human-involvement-requests`          | 人类介入按所有者与网页决策请求计数           |
| `board.entry-expand`                           | 产品页条目按需展开正文                       |
| `delivery.auto-retry`                          | 可自动恢复的阻塞需求按上限与退避自动重试     |
| `delivery.quota-and-review-nonblocking`        | 研发侧额度与实现前评审只记录不阻断           |
| `intake.document-path-safety`                  | 需求文档路径必须限定在项目内且为 Markdown    |
| `intake.document-submission`                   | 设计文档提交即发起研发                       |
| `library.rebuild-flow`                         | 存量项目可以一键重建需求库                   |
| `library.rebuild-safe-publish`                 | 重建发布保护现有库与人工改动                 |
| `library.rebuild-single-run`                   | 同一项目同时只允许一轮重建                   |
| `library.taxonomy-index`                       | 需求库条目按项目分类索引归属                 |
| `metrics.reliability`                          | 可靠性看板口径                               |
| `ops.logging.legacy-maintenance`               | 日志维护兼容旧命名并压缩陈旧主日志           |
| `ops.logging.rotation-retention`               | 日志轮转保留历史                             |
| `ops.logging.secret-redaction`                 | 日志写入前脱敏敏感值                         |
| `ops.logging.structured-observability`         | 运行日志结构化与可追溯                       |
| `planning.project-agnostic`                    | 规划与方案不绑定特定技术栈布局               |
| `platform.architecture-imports`                | 插件源码遵循分层导入与自动发现               |
| `platform.interface-registration`              | 对外接口与工具必须成对登记                   |
| `platform.retired-paths`                       | 插件不保留退役路径与旧活动源码               |
| `product.summary`                              | 产品目标与首版范围                           |
| `project.config-overrides`                     | 项目可覆盖提交检查、部署与运维配置           |
| `requirement.review-record`                    | 需求评审按独立会话记录且不参与准入           |
| `requirement.scope-definition`                 | 需求说明必须包含范围                         |
| `rules.admission-analysis-ready`               | 分析与澄清未就绪的需求不得准入               |
| `rules.admission-eligibility`                  | 自治、项目与需求状态构成准入前置条件         |
| `rules.admission-human-source`                 | 仅可识别的人类来源可进入需求准入             |
| `rules.admission-rejection-reasons`            | 准入拒绝原因须逐项可核对                     |
| `rules.analysis-business-point-id-nonreuse`    | 历史分析用过的业务点 ID 不得复用             |
| `rules.analysis-conflict-owner-gate`           | 分析冲突须列选项并由所有者决定后才可准入     |
| `rules.analysis-doc-release-gate`              | 需求分析正式文档的发布门禁                   |
| `rules.analysis-problem-input-contract`        | 问题输入必须同时提供现象与修复标准           |
| `rules.analysis-single-flight`                 | 同一需求版本只执行一次分析                   |
| `rules.analysis-source-verification`           | 分析引用的来源必须可核验                     |
| `rules.analysis-stale-result`                  | 迟到分析结果只留审计                         |
| `rules.analysis-validation-retry`              | 分析校验失败时携带具体错误重试并保留两次尝试 |
| `rules.archive-requirement-evidence-binding`   | 归档自检按需求核对验证与部署绑定             |
| `rules.auto-deployment-prerequisites`          | 自动部署的最低前置条件                       |
| `rules.auto-intake-queue`                      | 空闲自动启动，繁忙按提交顺序排队             |
| `rules.auto-queue-retry-backoff`               | 可重试阻塞按退避窗口重新排队                 |
| `rules.auto-queue-skip-human-blocked`          | 人工决定与不可重试阻塞不排队                 |
| `rules.auto-queue-skip-non-actionable`         | 不可推进状态不进入自动队列                   |
| `rules.auto-queue-transient-vs-fatal`          | 瞬态失败按原动作重排，致命失败不排           |
| `rules.browser-credential-readonly`            | 本机自动化凭据只用于只读页面核对             |
| `rules.business-context-change-traceable`      | 业务背景变更须有可追溯原因                   |
| `rules.business-context-doc-configurable-path` | 业务背景文档位置按项目配置确定               |
| `rules.clarification-gate`                     | 待澄清项阻断入队且问题编号稳定               |
| `rules.clarification-open-questions-block`     | 未回答的澄清问题保持开放并阻断准入           |
| `rules.commitment-conflict`                    | 承诺冲突暂停准入并交客户取舍                 |
| `rules.continuous-dialogue-updates`            | ForgeLoop 更新以连续对话呈现                 |
| `rules.controlled-commit`                      | 受控提交只整合本需求候选                     |
| `rules.customer-decision-exceptions`           | 必须请求客户决定的六类例外                   |
| `rules.data-scope-requires-restore-point`      | 涉及数据的部署必须有可用恢复点               |
| `rules.decision-brief-waiting`                 | 客户决定材料与等待行为                       |
| `rules.delivery-metrics`                       | 交付度量三项指标口径                         |
| `rules.deployment-gate-before-apply`           | 部署前门禁必须全部满足                       |
| `rules.dev-session-binding`                    | 一个需求绑定一个研发会话与固定工作区         |
| `rules.evidence-status-fail-closed`            | 不可复核或未验证的事项不得记为通过           |
| `rules.historical-verification-report-compat`  | 历史验证报告保持可读                         |
| `rules.human-intervention-interval`            | 人工处理区间按人去重且缺时长标注未知         |
| `rules.human-request-attribution`              | 人工请求的认定条件                           |
| `rules.input-triage`                           | 输入先分诊为需求或问题                       |
| `rules.installable-delivery`                   | 可安装交付要求六项材料齐备                   |
| `rules.isolated-model-routing-local-patch`     | 隔离验证模型路由由本地 patch 叠加            |
| `rules.library-one-click-rebuild`              | 需求库一键重建并直接生效                     |
| `rules.library-rebuild-draft`                  | 需求库重建只写入草稿                         |
| `rules.library-rebuild-evidence-order`         | 重建取证按可核对时间从近到远                 |
| `rules.library-rebuild-evidence-sources`       | 重建证据的多源采集与有界材料                 |
| `rules.library-rebuild-safe-publish`           | 重建候选校验与已有条目保护                   |
| `rules.library-rebuild-single-run`             | 需求库重建是一次点击的单轮自动运行           |
| `rules.ops-registered-only`                    | 运维只操作登记的资源、检查与动作             |
| `rules.problem-input-phenomenon-and-repair`    | 问题输入保留现象与修复标准                   |
| `rules.problem-input-rejects-business-points`  | 问题输入不得携带业务点                       |
| `rules.project-doc-path-boundary`              | 项目文档读写不得越出项目范围                 |
| `rules.reliability-measurement-point`          | 可靠性页指标绑定同一测量点                   |
| `rules.reliability-trend-append-only`          | 可靠性趋势只用追加型记录                     |
| `rules.requirement-revision`                   | 需求修订先停现场再重规划                     |
| `rules.self-verification-mode`                 | 研发按 diff 风险选择自验或独立测试           |
| `rules.session-event-fallback`                 | 宿主拒绝会话追加时保留回退                   |
| `rules.session-rebind`                         | 会话不可用时改派并保留旧记录                 |
| `rules.source-admission`                       | 来源放开与系统准入不是批准                   |
| `rules.spec-conflict-comparable-options`       | 冲突至少需要两个可比较选项                   |
| `rules.spec-coverage`                          | 业务要点必须有验收且被任务覆盖               |
| `rules.spec-repair-criteria-nonblank`          | 修复标准不得为空                             |
| `rules.spec-retired-ids`                       | 历史要点与验收编号退役                       |
| `rules.task-plan-no-owner-approval`            | 普通需求不以所有者批准任务包为门禁           |
| `rules.tool-allowlist-fail-closed`             | 工具白名单不可执行时拒绝运行                 |
| `rules.workspace-tenant-lifecycle`             | 工作区租户核对、释放与运维监控范围           |
| `tools.fail-closed-allowlist`                  | 工具白名单失败关闭                           |
| `verification.blackbox-evidence`               | 独立验证采用黑盒证据                         |
