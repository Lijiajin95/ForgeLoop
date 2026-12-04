# 文档索引

文档按三类维护：**产品**（目标、需求、方案）、**研发**（架构、部署、接口、运维）、**验证**（状态、证据、报告）。
最新产品目标与需求统一维护在 [product.md](product/product.md)；方案、当前实现和历史证据分别标明，
已确认方案不表示代码已实现，也不替代具体实施范围。

## 产品

| 想知道                           | 入口                                                                 |
| -------------------------------- | -------------------------------------------------------------------- |
| 产品目标、首版范围与客户决定     | [§2–§4](product/product.md#2-产品目标与首版范围已确认)               |
| 宿主、Agent、存储、停止规则      | [§5–§7](product/product.md#5-宿主协调与多-agent-流程)                |
| 需求阶段产物、进展与自动移交     | [需求阶段交付标准](product/requirement-stage-delivery.md)            |
| 归档与自动移交的详细实施需求     | [需求阶段归档与自动移交](product/requirement-stage-handoff.md)       |
| 需求发现、验证和追踪的增强设计   | [需求阶段方法与交付物增强设计](product/requirement-stage-methods.md) |
| 客户工作台、发布与运维           | [§8](product/product.md#8-客户入口发布与运维)                        |
| 业务对话、需求与 UI/UX           | [业务对话需求与交互设计](product/business-conversation-ui.md)        |
| 首版需求                         | [§9](product/product.md#9-首版需求与可观察结果细化稿)                |
| 已收口的验证与评测方案           | [§10](product/product.md#10-首版验证与评测方案已收口)                |
| 里程碑、场景、自主程度统计与证据 | [§11–§13](product/product.md#11-里程碑与验收路径细化稿)              |
| 待实施事项与 DSH 接缝依据        | [§14–§15](product/product.md#14-实施边界与待决项)                    |
| 从功能设计文档到可安装交付       | [design-document-delivery.md](product/design-document-delivery.md)   |
| 存量项目一键重建需求库           | [library-rebuild.md](product/library-rebuild.md)                     |
| 天工「代码可靠性」看板方案       | [reliability-dashboard.md](product/reliability-dashboard.md)         |

## 研发

| 文档                                                                   | 保留职责                                                                                 |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| [architecture.md](development/architecture.md)                         | 当前模块、持久化与外部接缝，对应源码和架构契约                                           |
| [deployment.md](development/deployment.md)                             | 当前本机安装、升级、验证与恢复操作                                                       |
| [verification-environment.md](development/verification-environment.md) | Docker 验收环境、入库保护与隔离范围                                                      |
| [deployment-interface.md](development/deployment-interface.md)         | 部署接口方案：外部工具契约、目标与授权、状态机与回退（部分实现）                         |
| [ops-agent.md](development/ops-agent.md)                               | 运维 Agent：登记目录、检查与定时主动监控、事件、诊断、授权处置、恢复复核、外部告警与限制 |
| [reliability.md](development/reliability.md)                           | 进阶可靠性门禁：清单、属性测试与 seed 复现、状态机覆盖、稳定性、增量变异与报告口径       |
| [branch-protection.md](development/branch-protection.md)               | 分支保护、必需检查与 E2E 门禁的已落实/未落实状态                                         |

## 验证

| 文档                                          | 保留职责                                             |
| --------------------------------------------- | ---------------------------------------------------- |
| [status.md](verification/status.md)           | 当前能力、已知缺口、实际检查与安装记录；事实唯一入口 |
| [m1-evidence.md](verification/m1-evidence.md) | M1 里程碑的真实证据与核对记录，不作为现行操作手册    |
| [evidence/](verification/evidence/)           | 需求阶段等专项验证的原始脚本、场景与结果             |

## 根级入口

| 文档                                           | 保留职责                                                     |
| ---------------------------------------------- | ------------------------------------------------------------ |
| [CONTEXT.md](../CONTEXT.md)                    | 当前代码的领域术语；与新方案差异有明确说明                   |
| [插件 README](../packages/forgeloop/README.md) | 当前插件入口与最小使用说明                                   |
| [AGENTS.md](../AGENTS.md)                      | 开发规则统一入口：简单性、文件范围、测试先行、授权与交付纪律 |
| [CONTRIBUTING.md](../CONTRIBUTING.md)          | 贡献、许可、提交与交付操作                                   |

检查入口与门槛以 [Makefile](../Makefile)、[覆盖率配置](../packages/forgeloop/vitest.config.ts)和
[架构契约](../contracts/architecture.json)为准，不重复维护数值。
契约检查使用 `make contracts`（`make architecture-contract` 为同一检查的兼容别名）；新增普通源码文件自动扫描，不需要手工登记。
契约检查只覆盖分层、依赖方向、外部表面、退役路径与等待原语，不检查文档链接；
文档链接与锚点目前靠人工审阅或单独运行检查脚本，尚未接入 CI。

## 保留的决定与交付记录（ADR 编号以文件名为准）

- [ADR 0008](development/adr/0008-typescript-native-dsh-plugin.md)：2026-10-22 转为 TypeScript／DSH 的历史决定，后续选择以统一方案为准。
- [ADR 0009](development/adr/0009-remove-retired-implementation.md)：删除退役代码快照、失效安装入口与未接入运行链路的重复实现。
- [ADR 0010](development/adr/0010-remove-command-surface-legacy-compat-and-commit-policy.md)：删除 `/fl` 命令表面、旧库兼容与本机提交时间策略。
- [ADR 0011](development/adr/0011-ops-maintenance-first.md)：运维 Agent 转入维护优先，不再扩展外部工具或主动复跑。
- [ADR 0012](development/adr/0012-single-verification-path.md)：独立验证收敛到单一黑盒执行模型，执行模型迁移待存量用例迁移后合入。
- [ADR 0013（日志）](development/adr/0013-logging-stack.md)：日志核心改用 `pino`，轮转用 `pino-roll`，并按天压缩与保留。**注意：目录中存在两个 `0013` 文件，编号重复。**
- [ADR 0013（验证基线）](development/adr/0013-verification-baseline-from-analysis.md)：验证基线改由需求分析生成，验证阶段不读取实现前评审与任务自验材料。
- [ADR 0014](development/adr/0014-remove-dev-authorization-and-quota.md)：研发侧去授权与去额度，非人工阻塞按 20 次上限与指数退避自动重试。
- [ADR 0015](development/adr/0015-verification-evidence-and-reuse.md)：验证按逐项证据与场景检查判定，复验需技术测试与业务验收共同绑定同一候选与报告。
- [ADR 0016](development/adr/0016-native-subagent-delegation.md)：角色执行改用任务来源父会话下的 DSH 原生子 Agent；无来源工作按稳定工作键建立并复用根父会话。
- [2026-10-22 交付记录](development/delivery/2026-10-22-typescript-dsh.md)：真实迁移、自迭代、失败与补救证据，不作为现行操作手册。

## 清理与回查

- [2026-10-25 清理](verification/status.md#7-文档清理2026-10-25)：旧需求、路线图、待办和退役提案退出活动文档，原文可从 Git 历史回查。
- [2026-10-28 整合](verification/status.md#11-方案文档整合与清理2026-10-28)：最新方案合并，删除重复接续稿、独立验证稿和过时现状稿，独有事实与资料已迁入对应入口。

[2026-10-28 职责优化与勘误](verification/status.md#12-文档职责优化与历史证据核对2026-10-28)：研发纪律合并入 AGENTS，状态、术语与安装说明按各自职责维护。

[2026-10-28 代码清理](verification/status.md#13-冗余功能与代码清理2026-10-28)：退役 `legacy/` 快照与旧安装脚本已删除，按 Git 历史回查。

[2026-10-28 命令面与提交策略清理](verification/status.md#14-命令表面旧库兼容与提交策略清理2026-10-28)：`/fl` 命令、旧库补列与提交时间策略已删除，替代入口尚未实现。

[2026-10-28 业务会话输入接管](verification/status.md#15-业务会话输入接管与需求拆解2026-10-28)：业务会话已接管普通输入并调用产品 Agent 澄清；客户决定入口仍未完成。

[2026-10-29 DSH Web 首次试验](verification/status.md#16-dsh-web-首次安装与业务会话试验2026-10-29)：真实 Web 会话中完成输入接管与需求拆解；规划、实施、重启恢复与决定入口未验证。

[2026-10-29 测试环境隔离](verification/status.md#17-独立测试环境与正式环境隔离2026-10-29)：正式与测试使用独立 DSH_HOME、profile、记录根、sessions、凭据和工作副本。

[2026-10-29 需求澄清闭环](verification/status.md#18-需求澄清闭环与会话末尾需求摘要2026-10-29)：待澄清需求可在会话中回答并重新分析，会话末尾按“需要澄清 | 不需要澄清”展示。

[2026-10-29 研发 Agent 规划](verification/status.md#19-研发-agent-技术方案与任务包2026-10-29)：需求无待澄清项后自动生成技术方案与任务包，进入待批准。

[2026-10-29 测试环境模型](verification/status.md#20-测试环境模型配置2026-10-29)：测试 profile 使用 penguin-go/deepseek-flash（Anthropic Messages，Max）。

[2026-10-29 任务包批准与推进](verification/status.md#21-任务包批准与任务推进2026-10-29)：任务包可在会话中批准，推进首个任务已交付；纯验证任务无 diff 的边界暴露。

[2026-10-29 验证任务与验收停止](verification/status.md#22-验证任务交付验收与停止入口2026-10-29)：验证任务可不产生 diff 只运行正式测试；验收与停止已有认证入口，真实验证待补。

[2026-10-29 真实 Web 验证验收停止](verification/status.md#23-真实-web-验证任务验收与停止2026-10-29)：验证任务真实交付、候选摘要输入后验收、推进中停止；候选包为测试种子。

[2026-10-29 正式环境装载](verification/status.md#24-正式环境装载2026-10-29)：正式 web profile 已安装最终包并热重载，正式记录根为空。

[2026-10-29 会话日志兼容修复](verification/status.md#27-新会话日志兼容性修复2026-10-29)：旧自定义事件标记 ignorable，新事件改为 ignorable 插件记录，修复新建会话失败。

[2026-10-29 天工交互与取消需求](verification/status.md#25-天工页交互与取消需求2026-10-29)：天工支持批准、推进、取消，不支持验收；取消保留记录。

[2026-10-29 任务心跳与任务详情](verification/status.md#26-任务心跳最后活动与任务详情2026-10-29)：任务卡显示执行中与最后活动，详情展示 Agent 活动、测试日志与当前阻塞。

[2026-10-29 失败原因、解决方案与重试](verification/status.md#27-任务失败原因解决方案与重试2026-10-29)：失败任务卡展示原因与确定性建议，支持保留失败轮次的重试；unknown 请求需二次确认。

[2026-10-29 天工 UI 工作台首批](verification/status.md#28-天工-ui-工作台首批2026-10-29)：总览/需求/任务/问题、搜索、需求/任务详情、调试证据与响应式；隔离浏览器检查完成，正式已装载并热重载。

[2026-10-29 最小重新规划](verification/status.md#29-最小重新规划2026-10-29)：已批准任务包可为失败的非验证任务补充文件并生成待批准 v2；unknown 需确认，不自动批准。

[2026-10-29 架构契约与治理优化](verification/status.md#30-架构契约与治理机制优化2026-10-29)：契约 v3 只保留分层/依赖/循环/退役/外部表面；模块、工具、端点自动发现，取消登记回写。

[2026-10-29 queue-core 阻断复测](verification/status.md#31-queue-core-阻断复测2026-10-29)：契约 v3 后当前仓库快照 + queue-core 候选通过 `npm run check`；正式仍待 owner 确认重试。

[2026-10-29 层级工作台与 Agent 执行过程](verification/status.md#32-层级工作台与-agent-执行过程2026-10-29)：三栏需求树/任务/详情，真实 dev.jsonl 公开事件与工具调用，390px 与读取失败核对；编辑/删除/回答仍无服务端入口。

[2026-10-30 全链路删除 unknown](verification/status.md#44-全链路删除-unknown-状态与任务会话结果不可确认的根因2026-10-30)：任务、运维、看板与客户端不再保留 unknown 状态；中断动作改为事实状态与 Agent 根因上报，并记录任务会话为什么无法确认结果。

[2026-10-30 部署到当前 DSH 正式环境](verification/status.md#45-部署到当前-dsh-正式环境2026-10-30)：web profile 安装 0.0.2 候选包，插件、协调器、工具与客户端视图已装载；尚未跑真实需求端到端。

[2026-11-02 运维定时主动监控](verification/status.md#110-运维-agent定时主动监控外部告警与检查最后状态新目标-round-28)：运维按周期采集主机、进程、延迟、日志与告警快照，由无工具 Agent 评审后建事件，处置仍受登记目录、枚举参数与登记检查复核约束。

[2026-11-02 运维接口与心跳](verification/status.md#112-运维接口监控提供方契约外部心跳与最小配置新目标-round-29)：快照记录监控提供方，当前只登记自研 `builtin`，外部工具未登记前写配置会装载失败；每轮扫描后按配置上报一次外部心跳，并附一份可直接装载的最小配置。

`docs/library/` 是已忽略的本地历史阅读资料目录，不在当前检出中；现行需求库在
[docs/product/library/](product/library/README.md)（JSON 注释头条目），分类索引为
[library-index.md](product/library-index.md)。两者都不是产品方案，后者才是运行时读取的规则来源。
原始业务证据、数据库和候选包独立保存；代码清理不处理这些数据，也不改变 DSH 配置。
