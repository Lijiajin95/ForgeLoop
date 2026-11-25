# ADR 0015：验证新链路后退役旧研发链路

- 状态：所有者已确认不保留双执行链路（2026-11-25）；下列为实施与验收约定，**尚未实施**。
- 依据：[统一方案](../../product/product.md)、[状态记录 §283、§292、§294](../../verification/status.md)、[领域术语](../../../CONTEXT.md)。
- 沿用 [ADR 0012](0012-single-verification-path.md) 的单一黑盒验证、[ADR 0013](0013-verification-baseline-from-analysis.md) 的需求基线及 [ADR 0014](0014-remove-dev-authorization-and-quota.md) 的有界重试；取代 ADR 0014 中保留旧流程**可执行兼容**的安排。

## 1. 决策与范围

ForgeLoop 尚未正式发布上线。只保留一条由**当前需求版本通过系统准入**驱动的研发链路。先把它验证到受控提交，再在同一任务内删除旧执行链路，不保留兼容开关、第二套验证器或自动回退。

保留旧需求、任务包、批准、评审和执行证据供只读回查；它们不授予执行权，不转成新准入或验收记录。不删库、不清历史、不改 DSH 外部 API、不改模型或凭据配置、不升级版本、不启用正式自动推进、不推送或部署。本批以 `committed` 为研发执行终点，不新增人工准出，也不改变发布、上线、验收或运维处置的独立授权。

## 2. 新链路规则

```text
受理 → 当前版本分析/澄清 → 系统准入 → specified → advance
  → 绑定研发会话 → 同版规划、实现与自验 → 固定候选
  → 独立黑盒测试 → 同一测试会话的业务终审 → 受控提交 → committed
  → 如另获授权：同一候选打包 → 试装/部署 → 运行身份核对
```

1. **一个执行判定。** 自动排队、看板推进/重试、协调器领取和显式验证共用版本及准入判定。没有当前版本有效的 `admit` 就不执行；旧批准、状态名、旧验证报告都不能代替。需求自动评审仍只留证，不变成准入门禁；真实澄清、承诺冲突、停止及取消继续按原规则处理。
2. **一次修订，进入同一个流程。** 修订使旧分析、准入、任务包及证据失去当前资格，历史原样保留。新版本重分析并准入后，旧任务包视为无当前可执行计划；`advance` 在绑定研发会话生成同版计划。无当前计划不能显式 `verify`，不能借旧任务或旧产物跳过规划、执行或验证。文本修订、文档修订和研发澄清都纳入版本边界。
3. **一个自动推进调度入口。** 普通推进、阻塞重试和异常重排不得各自写自动 `advance`。`autoAdvance=false` 不产生自动 `advance`，不影响符合条件的显式操作及原有分析行为；不改变默认值。对已准入且可安全重试的阻塞，30 秒起指数退避、最长 30 分钟、最多连续 20 次；有效显式重试才开启新的重试序列，累计失败证据不清零。单次推进的定向修复上限仍为 3 轮。依据结构化失败类型及实际执行事实分类，不能靠错误文案放行。需要人工判断、证据不明、有不确定副作用、主动停止、取消、过期、已有请求均不自动重排；恢复必须通过入口校验才能生效。
4. **一个独立验证实现。** 自动验证与显式 `verify` 共用现有受限黑盒执行及判定。测试方案仍先固定需求、验收基线及场景，不依赖研发自验、旧实现前评审、源码或候选 diff。逐条运行登记检查，校验正向、错误对照、候选完整性；由同一验证会话复核业务，绑定同一候选及实际命令证据。有实现缺陷才交同一研发会话定向修复并验证新候选；环境或测试材料问题不得引导改实现。保留现有 `self` 风险与证据规则，它是同一执行器内的分支，最多受控提交，不冒充独立验证或取得打包授权。
5. **过期候选不能写入 Git。** 受控提交核对需求、分析、准入、任务包和候选身份，以及当前停止/取消、真实项目基线和原提交检查。提交检查结束后、实际写入前重新核对；修订/停止/取消与写入边界必须有确定的顺序。若修订先生效，旧候选不得改工作树、暂存区或 HEAD，也不能把新版本标成 `committed`。不得仅在 Git 提交之后补一次检查；已发生的副作用按事实核对，不自动重放。
6. **研发与上线分开。** `committed`、可安装交付、部署 `verified` 各自有证据。同一候选的独立测试、业务终审和受控提交通过后，才能按现有规则构建。构建、安装、回退、上线核对与运维仍用原授权，不把研发准入当发布许可。

## 3. 两批实施

### A. 修正并验证唯一新链路

先写失败用例，分别复现当前 [调度重复入口](../../../packages/forgeloop/src/runtime/coordinator.ts)、[旧任务包阻止新版本入队](../../../packages/forgeloop/src/runtime/service.ts)、[受控提交前缺少版本复核](../../../packages/forgeloop/src/runtime/advance-pipeline.ts)。保住新需求从分析、自动推进到提交的正例，再修根因。

| 验收项 | 必须看到 |
| --- | --- |
| A1：一个调度入口 | 真实走协调器领取路径：首次退避前无请求，到期恰好一个；重启、并发扫描及瞬态重排不绕过；连续第 20 次后不再自动重排。关闭 `autoAdvance`、需人决定、有在途、停止/取消均不产生自动推进。 |
| A2：修订后自动续跑 | v1 有任务包；修订为 v2，重新分析并准入后，恰好一个 v2 推进请求生成新计划；旧记录仍可查，但 v1 计划、产物和验证不被复用。显式推进同规则，旧材料不能显式送验。 |
| A3：拒绝过期提交 | 用实际临时 Git 和可同步的提交检查，让 v2 修订发生在 v1 检查期间；旧候选不能改变 HEAD、暂存区和工作树，v2 不变成 `committed`。补停止、取消反例和同版成功对照。 |
| A4：主线与验证收敛可用 | 新需求在已准入后无需任务包批准，独立测试和终审引用同一候选后受控提交；显式验证走同一黑盒实现。缺准入、候选被改、正反例不成立、业务终审失败均不提交。符合 `self` 时只提交，不通过构建门槛。 |

**删除触发条件：** A1–A4、`make check`、提交覆盖率门禁均通过，并在提供 `agentPresets.mount` 的授权隔离 DSH 中，用真实 DeepSeek V4.1 Flash 把一条需求走到**独立测试通过、业务终审通过、受控提交**。记录同一需求版本、候选和提交；只跑需求阶段、脚本替身或试装不能替代。

满足后，先报告 **「新链路已验证，现在删除旧链路」**，随即进入 B，无需为已确认的退役决定重复请示。若真实宿主、模型、授权或证据缺失，报告实际卡点和 A 的通过范围，保留隔离现场，**不要提前删除，也不要把缺项标为通过**。

### B. 删除旧的可执行链路

- 删除看板和后端的 `plan`、`approve`、`grant-rounds`、`extend-budget` 写动作。天工「进入研发」改发唯一的 `advance`；`retry`、`requeue` 若保留则只走同一判定。旧动作请求明确拒绝且不改业务数据，不做别名兼容。
- 删除旧授权回退、显式旧规划和实现前评审、旧 `executeAdvance`、逐任务独立代码审查及旧验证执行器；当调用清零后删除 `task-delivery.ts`、`budget.ts`、`grants.ts`。**不要删当前黑盒实现 `legacy-verification.ts`**：名字是历史遗留，不代表代码退役。
- 移除构建、验收和上线核对按旧批准走的分支；保留仍有效的发布、部署和业务决定动作。历史 `plan_proposed/approved/executing`、待领旧请求和报告仍可审计，不能继续驱动旧执行。在领取及派发处拒绝旧请求；需要继续做的非终态历史需求应从当前分析与系统准入重新开始。只由旧批准驱动的任务包或候选证据不得仅凭版本号相同而复用。
- B 完成后用行为测试证明：四个旧写动作不可用；只有旧批准的需求不能推进或提交；历史详情不丢；新需求及显式验证仍跑通。同步架构契约与文档，复跑 A 主线和隔离真实模型场景后才标记「旧链路已删除并验证」。

## 4. 允许的修改范围

下列为文件上限，不要求全部修改。花括号内列出具体文件；测试只调整本批入口、状态、证据或路径变更所直接影响的用例。需要新增其它源码、放宽边界、调整 SQLite schema 或扩大清单时，说明原因并先请所有者确认。

| 批次 | 文件与用途 |
| --- | --- |
| A：推进与版本 | `packages/forgeloop/src/runtime/{coordinator,service,advance-pipeline,integration,analysis-lifecycle,design-document-intake}.ts`、`packages/forgeloop/src/domain/{authorization,auto-retry,failure-classification,retry-policy,status}.ts`、`packages/forgeloop/src/records/repository.ts`：调度、现行版本及提交边界。 |
| A/B：验证 | `packages/forgeloop/src/runtime/{verification-pipeline,legacy-verification,execution-dev,service-helpers,review-facts,prompts}.ts`、`packages/forgeloop/src/domain/verification.ts`：保留黑盒执行和现行判定，删除失去调用的旧路径。 |
| B：入口与交付 | `packages/forgeloop/client.js`、`packages/forgeloop/src/runtime/{board-route,board,execution-plan,task-delivery,budget,grants,candidate-pipeline,deployment-gate,delivery-readiness,requirement-views}.ts`、`packages/forgeloop/src/domain/task-plan.ts`：退役执行入口及回退，保留现行界面、发布和历史只读。 |
| A/B：主线测试 | 在 `packages/forgeloop/tests/` 下：`{single-pipeline,auto-retry,coordinator-actions,coordinator-transient-retry,revision-reanalysis,integration,issue-retry-loop,continuous-flow,requirement-gate,verification-blackbox-path,delivery-handoff,delivery-readiness}.test.ts`（仅 `single-pipeline.test.ts` 允许新建）。 |
| B：迁移已有测试 | 同目录的 `{authorization,autonomy,board-channel,board-route-contracts,board-route,business-review,candidate-build,client-terminal-semantics,client-view,coverage-advance-pipeline,coverage-advance-self-verification,coverage-execution-plan,coverage-pipeline-delivery,coverage-pipeline-verification,coverage-service-helpers,domain,fault-injection,impact-command,impact-facts,mutation-gap-advance,mutation-gap-exec-integration,mutation-gap-service-deep,mutation-gap-service-ops,mutation-gap-task-plan,mutation-gap-verify-deep,mutation-gap-views-deep,p0-scenarios,prompts,property-invariants-advanced,reliability-contract-details,requirement-detail-evidence,retry-policy,runtime-status-view,service-lifecycle,service,state-machines,status-board,task-plan-rules,unlimited-execution,verification,verification-report-compat}.test.ts` 及 `__snapshots__/{board-route,status-board,mutation-gap-views-deep}.test.ts.snap`：迁移夹具，保留业务正反例；只移除证明已删除行为的断言。 |
| A/B：集成和记录 | `scripts/ts/{m0-loop-e2e,real-model-e2e,real-self-e2e,real-ops-e2e,verify-e2e}.ts`（仅需迁移旧调用或记录真实通过条件时）、`contracts/architecture.json`、`packages/forgeloop/tests/architecture-contract.test.ts`、`docs/development/architecture.md`、`docs/verification/status.md`、`docs/product/product.md`、`CONTEXT.md`、`packages/forgeloop/README.md`、本 ADR：契约、现行文档与实际证据。 |

## 5. 交付检查

- 先跑针对实际公共行为的失败/通过用例，再跑 `make check`、`make commit-check`、`make contracts` 和变更文档链接检查；按影响跑 `make package` / `make verify-plugin`。不降门槛、不改成跳过、不把配置/环境错误当业务红灯。
- 隔离真实模型验证须跑研发交付范围，核实没有退回 `self`，不得用 `FORGELOOP_REAL_MODEL_SCOPE=requirement` 或安装冒烟冒充完成。仅在明确授权的隔离现场运行；不要读取或输出凭据，不更改正式 profile。开发者改代码与 ForgeLoop 候选自行交付分别记账。
- 留下一条可回查的需求原文和版本、准入、同一候选 diff/摘要、真实命令日志、终审和提交 SHA；同时保留失败、停止、重试、人工介入和未验证项。按工作树与提交规范分批交付，说明最后删除的入口和实现、保留哪些只读记录、未完成项及「发现但不碰」。

## 6. 可复制给 DSH 的 Prompt

```text
你是 DSH 的编码 Agent，使用 DeepSeek V4.1 Flash。在当前 ForgeLoop 仓库实施
docs/development/adr/0015-single-development-pipeline.md。先读 AGENTS.md、
CONTRIBUTING.md、该 ADR 及其链接的统一方案、架构、状态和领域术语，再读实际源码。
先核查工作树，用 make worktree-start TASK=single-development-pipeline 创建独立现场；
发现用户或其他 Agent 的改动，不覆盖、不清理。

已确定：项目尚未正式发布，不保留旧执行链路或兼容开关；仅保留旧审计记录。
严格按 A→B。先写红测，再修复阻塞重试绕行、修订后旧任务包挡住推进、旧候选仍可提交
三项问题。让正常推进和重试共享调度判定，显式验证和自动验证共用现行黑盒实现。
执行 ADR 的 A1–A4 与真实 DSH 闭环检查。A 的删除条件满足后报告
「新链路已验证，现在删除旧链路」，随后完成 B；若条件不满足，报告缺项、保留现场，
不要删除旧链路或声称全链路完成。B 完成后复测新链路以及旧入口拒绝/历史可读。

只改文件清单内必要内容。不得删除业务数据、伪造批准、读出凭据、修改正式 profile、
推送、发布或部署。使用隔离场景，按 AGENTS.md 提交并保留红灯/绿灯与真实执行证据。
交付说明：实际变更、删除及保留清单、验证命令与结果、真实运行证据、未完成项和发现但不碰。
```
