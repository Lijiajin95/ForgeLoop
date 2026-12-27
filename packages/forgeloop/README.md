# forgeloop-dsh

ForgeLoop 的 TypeScript 原生 DSH 插件：把需求受理、产品澄清、系统准入、研发实现与自验、独立验证与
业务验收、受控提交、证据与持久推进放进 DSH 宿主进程。运行期不依赖 Python 或独立 HTTP 服务。
身份只有产品、主控、研发、验证、运维五个 Agent。角色执行统一是任务来源父会话下的 DSH 原生子 Agent：
主控只做研发子 Agent 路由（无工具）；研发工作区随子 Agent，子 Agent 不主动删除，结束时留下与会话 ID 关联的总结；
验证使用单独子 Agent 并在同次推进续发同一子身份。业务会话是父会话；没有发起会话的工作按稳定工作键建立并复用根父会话。
本文描述当前实现；最新产品、技术和验证规则统一见需求库条目 `product.goals` 与 `product.requirements`，不表示新方案已实现。

## 安装

```sh
dsh plugin --profile <name> add /path/to/packages/forgeloop
dsh --profile <name> --dump-config   # 应出现 "# == forgeloop-dsh" 层
```

随后在该 profile 的 `cordis.patch.yml` 里覆盖 `forgeloop` 行的 `recordsRoot`、`project`、
`projectPath`、`agent.provider/model`、可选的 `autonomy` 与 `ops` 目录。记录根布局：
`<recordsRoot>/projects/<project>/records.sqlite`。

**工作区绑定**：宿主提供 DSH 工作区服务时，插件按工作区建项目：每个工作区一个租户，
记录在 `<recordsRoot>/projects/ws-<workspaceId>/`，`projectPath` 取该工作区路径；
`project`/`projectPath` 只用于旧目录兼容（仅当某个工作区路径与旧 `projectPath` 完全相同时复用旧项目名）。
业务会话、模型工具与天工看板都按会话所属工作区读写，未绑定工作区的会话被拒绝；
天工页的每个看板请求必须携带会话身份。没有工作区服务的 headless profile 保持单项目模式。
部署目标与运维检查清单不再只限 profile 级：项目可在自己的 `.forgeloop.json` 声明 `deployments`
与 `ops`（自 `e1c44c29` 支持）。两个对象按字段一层合并，项目只覆盖自己声明的字段
（声明数组时整体替换），`owner`、`agent`、`recordsRoot`、`project`、`projectPath` 仍只来自 profile。
最小部署登记：`deployments.enabled` 设为 `true`；工具脚本放在工具根下
（默认 `<recordsRoot>/projects/<project>/deployments/tools`），并在项目 `.forgeloop.json` 的
`deployments` 段登记：

- `tools[]`：必填 `id`、`kind`、`path`、`capabilities`；`kind` 取 `python`、`shell` 或 `k8s`，
  `path` 为工具根内实际存在的绝对路径，`capabilities` 至少含 `preflight` 与 `apply`；
- `targets[]`：必填 `id`、`toolId`，`toolId` 必须引用已登记工具；`approval` 默认 `owner`；
- 显式指定 `toolRoot` 时，必须是 `<recordsRoot>/projects/<project>/deployments` 的子目录；
- `targets[].approval=auto` 时必须同时配置非空 http(s) URL 的 `deployments.alerts.webhook`，否则装载失败。

`autonomy` 默认启用系统准入并放开来源
（`allowAnySource=true`、`requireOwner=false`）：任何非空来源都可进入，来源与提交者完整记录；
需要收紧时显式设置 `allowAnySource=false` 并维护 `trustedSources`。`allowCodeCommit=true`；
`commitCheckCommand` 为空时拒绝提交并提示先配置和修复，不再把“未配置”视为通过。推荐跨平台配置
`["npm","run","check:commit:light"]`：静态检查 + 快速用例（等价 `just commit-check-light`，Linux/Windows 都可用）；
带**逐文件覆盖率门槛**的全量行为测试 `["npm","run","check:commit"]` 留给云端门禁，不在本地重复执行。
`["npm","run","check:repo"]` 仍等于 `just check`，不含覆盖率。发布/部署仍需独立授权，
研发 Agent 没有部署工具。
限额统一用 `-1` 表示不限（界面显示 MAX），正数恢复原行为；任务工时、需求工时、任务尝试、
失败轮次与验证次数默认不限，规划/评审/分析/诊断的格式重试仍有正数上限。

## 入口

### ForgeLoop 业务会话

插件装载后注册 `forgeloop` agent preset（显示名“ForgeLoop 业务会话”）。在 DSH Web 新建会话时
选择该 preset，然后直接在普通输入框输入业务目标或问题：

- 插件在 `agent/pre-step` 接管该会话的人类输入，**不进入普通模型聊天**；输入先受理为需求（版本 1）；
- 产品 Agent 先判定输入是**需求**还是**问题**：需求分析业务目标、场景、业务规则、异常与边界、
  非目标、验收标准与真正的待澄清项；问题不做需求拆解，只记录现象与可检查的修复判据，直接交研发
  定位与修复，不等待产品澄清；
  它只有项目 Markdown 读写与联网检索工具（`workspace-write` 权限，但不含任何编码工具，因此改不了代码），
  联网检索走 DeepSeek Search & Fetch；识别到的行业与业务背景由**程序**在分析结束时按分析结果的
  `business_context` 整份写入 `docs/product/business-context.md`，下次分析时读入，工具不能直接写该文件；
  有待澄清时追加澄清请求，回答形成新需求版本并重新分析，不新建第二条需求；
- **同一需求版本只分析一次**：首次分析在会话入口同步执行，成功后需求才入队；队列与协调器不会
  再展开第二次分析。每次尝试都记录模型、提示词版本（`analysis-v11`）、轨迹文件与工具调用；
  功能需求不输出 `problem` 块（空对象或全空字段按缺省处理）；问题输入必须给出现象与修复判据；
  原型 `pending` 表示已有原型未演练、必须给真实 `locator`，没有原型时普通界面需求用
  `kind=none + status=not_applicable`，输入明确要求原型而材料缺失时走澄清流程；
- 分析失败按类别处理：结构校验失败在轮内做一次定向补正（把稳定错误码与字段路径交给模型），
  补正仍失败就保留 `analysis_failed`、失败证据和手动“重新分析”入口并停止自动排队；
  可确认的暂态故障自动重试，同一需求版本自动调用上限 20 次（轮内补正也计入）并退避
  30 秒至 30 分钟。失败尝试与轨迹保留，不清零尝试计数；
- 分析无待澄清项时，主控按真实来源、所有者、有效授权、需求版本与分析版本做**系统准入**，记录
  `requirement_admissions`；不写 `by=owner`／`approved=true`。准入通过后需要进入 `specified`，
  协调器自动排入 `advance`，不需要人工点“批准任务包”或“推进任务”；
- 研发 Agent 在需求级工作区读取代码，一次完成技术方案、任务拆解、实现、自验证和现场修复；
  任务包是工作记录，不是批准门禁；一个或多个任务均可，依赖只表达真实前置关系；每个任务必须用
  `covers` 覆盖分析条目；计划文件清单是预期，不是硬白名单；
- 研发自验证由研发 Agent 完成白盒+黑盒检查，并按代码 diff 选择 `independent` 或 `self`；
  BUG 修复或高风险改动必须给出修复前失败、修复后通过证据；每次尝试的命令、退出码、日志与代码身份
  独立保存；自验证 `self` 证据充分时直接进入受控提交，不打开验证 Agent；
- 选择 `independent` 时，验证 Agent 在**新会话**里只依据需求原文与分析生成验证方案（不看任务包、
  候选 diff 或源码）；每个必过场景必须同时有正向检查和错误对照，正向成功、对照失败才算通过；
  运行时在独立候选工作区逐条重跑方案命令，核对候选完整性、场景覆盖与证据原文；
- 验证阻断时先分流：环境异常、测试/验证材料缺陷、证据不足单独记录，不计入正式失败轮次，也不要求
  研发改代码；只有实现缺陷回到**同一研发子 Agent 和工作区**定向修复，产生新候选并重新验证；不归档全部交付、
  不删除旧候选、不清零失败轮次、不重新生成任务包；
- 验证通过（或研发自验证 `self` 证据充分）后，主控在真实项目干净且基线一致时应用候选、运行
  `commitCheckCommand`、只提交本需求改动并记录提交 SHA；配置为空时拒绝提交；不 push、不打 tag、
  不递增版本、不混合其他在途改动；
- 业务会话发起的后台产品分析与自动独立评审在 DSH 原生本地子 Agent 中执行：绑定原业务会话、`delivery: 'caller'`，子会话从创建起不进入普通侧栏；分析尝试与评审记录保存子会话 ID。
- 聊天区显示 intake／analysis／clarification／plan／error 等节点；受理成功显示需求编号，error 节点按阶段显示“需求受理失败”或“产品分析失败”并带同一编号与真实原因，「本会话需求」卡片也显示失败原因；需求状态使用
  `specified/developing/verifying/committed`，旧记录的 `plan_proposed/approved` 仍可回看；
- 天工页只保留停止、取消、恢复、追加授权、构建候选包、发布/部署与运维处置入口；旧批准、实现前评审
  与验收按钮已从操作区移除，历史记录存在时只读展示，不再是普通需求的常规路径；
- 构建安装包仍只从已通过独立验证的工作区生成并记录验证绑定；安装由外部受控机制完成，正式部署仍需
  所有者明确授权，发布授权缺失不阻塞已完成研发、验证与本地提交；
- 每轮结束后的会话末尾按 **需要澄清 | 不需要澄清** 展示本会话已拆解需求；待澄清回答仍在业务会话输入。

如果宿主没有 `agentPresets` 服务（例如 headless profile），preset 不会注册，输入接管也不会生效。
preset 只接管 `agentPreset=forgeloop` 且非子 Agent 的会话；普通会话保持不变。

### 执行限制默认 MAX

所有执行限额统一约定 `-1 = 不限（页面显示 MAX）`，默认全部为 `-1`：不设回合超时、不启用无进展
看门狗、不卡任务工时、不限制任务尝试次数、失败轮次与单请求验证重试次数。失败轮次、工时消耗、
任务运行与验证历史仍照常记录和展示；停止请求仍然有效。

| 配置项                                        | 默认 | 作用                                          |
| --------------------------------------------- | ---- | --------------------------------------------- |
| `agent.timeoutSeconds`                        | `-1` | 单个 Agent 回合的基础超时；`-1` 不设定时器    |
| `agent.maxTurnSeconds`                        | `-1` | 长任务回合硬上限；`-1` 不封顶                 |
| `agent.idleTimeoutSeconds`                    | `-1` | 无进展看门狗；`-1` 不启用                     |
| `formalTestTimeoutSeconds`                    | `-1` | 正式测试命令超时；`-1` 不限                   |
| `maxTaskAttempts`                             | `-1` | 同一任务的研发尝试次数；`-1` 不限             |
| `failureRoundsPerGrant`                       | `-1` | 每份授权的失败轮次额度；`-1` 不限，仍逐轮记录 |
| `maxVerificationAttempts`                     | `-1` | 单次推进内的验证重试次数；`-1` 不限           |
| 任务包 `limit_seconds` / `max_failure_rounds` | `-1` | 单任务工时与失败轮次；`-1` 不限               |

恢复限制只需把对应项设为正数，语义与之前一致。不限额时持续失败的推进不会自行停止，需要所有者
发出停止请求或显式收紧配置；所有统计与历史记录不会因限额关闭而减少。

### 模型工具

模型工具（完整清单以 `src/tools.ts` 为准，共 20 个）：`forgeloop_status`、`forgeloop_show_requirement`、
`forgeloop_show_plan`、`forgeloop_evidence`、`forgeloop_requests`、`forgeloop_impact`、
`forgeloop_ops`、`forgeloop_ops_artifact`、`forgeloop_ops_logs`、`forgeloop_rollouts`、
`forgeloop_run_verification_check`、`forgeloop_write_verification_material`、
`forgeloop_read_project_doc`、`forgeloop_write_project_doc`、`forgeloop_web_search`、
`forgeloop_web_fetch`、`forgeloop_submit_requirement`、`forgeloop_review_requirement`、
`forgeloop_record_assumption_result`、`forgeloop_read_library_entry`。
`forgeloop_write_verification_control` 在验证会话的 `allowTools` 白名单里，但 `src/tools.ts`
没有注册同名工具工厂，因此当前不构成可调用工具（发现但不碰，未改动实现）。
`forgeloop_run_verification_check` 只对验证会话开放：它按当前候选验证方案里的 label 执行命令，
运行时记录退出码、超时、中止、日志与候选完整性，不接受任意命令，也不是通用命令执行器。
`forgeloop_ops_artifact`/`forgeloop_ops_logs` 只对运维会话开放：只读 `ops.artifacts` 登记的制品运行状态
（安装版本、pid、存活、身份摘要、日志大小与错误行数）与日志尾部，不接受任意路径。
两个文档工具只接受项目内 `.md` 路径（拒绝绝对路径、越界、`.git`/`node_modules` 与代码文件）；
`docs/product/business-context.md` 例外：它只由运行时按分析结果写入，工具写入会被拒绝。
两个联网工具调用 DeepSeek Search & Fetch（`POST /v1/tools/search`、`POST /v1/tools/fetch`），
需要宿主进程环境变量 `DEEPSEEK_API_KEY`；`FORGELOOP_WEB_BASE_URL` 可覆盖接口地址（测试用）。
密钥只读：不写入 DSH 配置或环境，不落库、不进输出；工具描述与每次调用结果都会说明这一点，
缺密钥时直接说明来源且不发出请求。
产品 Agent 的工具白名单由 `domain/analysis.ts` 固定，白名单外的宿主工具一律 deny。
工具不能批准、验收、推进或停止；普通需求由系统准入自动推进，发布/部署与真正的业务例外仍需客户明确授权。
研发 Agent 只有 `workspace-write` 与普通代码工具，没有构建、发布或部署工具；研发自验通过不等于可部署。

### 自主率

天工总览按权威记录显示研发与运维的自主率：人工介入率与自主成功率。介入包括追加授权、延长工时、
停止/取消、人工请求与多版本修订；研发自主成功要求验证通过且完成受控提交，运维自主成功要求
自动恢复/关闭且未记录人工介入。需求或事件为零时显示“无样本”，不把空样本算成 0% 或 100%。
原始分子、分母在 `/api/forgeloop/board` 的 `autonomy` 字段中返回，可从需求、请求、授权、工时延长
与运维事件回查。真实模型闭环可用 `just real-model-e2e` 验证（opt-in，会产生模型费用）：
脚本先构建插件，再在隔离 DSH_HOME 中安装 web 与 headless 两个派生 profile；隔离环境不会带上
默认 profile 的凭据，运行前需在启动环境导出所用模型的密钥（默认 DeepSeek 为 `DEEPSEEK_API_KEY`）。

### 运维 Agent

在 `~/.forgeloop/config.json`（`FORGELOOP_CONFIG` 可覆盖）登记资源、只读检查、处置动作与主动监控来源后，
协调器按 `ops.intervalSeconds` 运行检查、按 `ops.monitor.intervalSeconds` 评审运行快照：

```json
{
  "ops": {
    "enabled": true,
    "intervalSeconds": 300,
    "resources": [{ "id": "web", "kind": "app", "label": "天工页面" }],
    "checks": [
      {
        "id": "web-health",
        "resourceId": "web",
        "command": ["node", "-e", "process.exit(0)"],
        "severity": "major"
      }
    ],
    "actions": [
      {
        "id": "restart-web",
        "resourceId": "web",
        "command": ["node", "scripts/restart-web.mjs", "{mode}"],
        "params": [{ "name": "mode", "values": ["graceful", "force"] }],
        "auto": true
      }
    ],
    "monitor": {
      "enabled": true,
      "intervalSeconds": 300,
      "providers": ["builtin"],
      "processes": [{ "id": "web", "resourceId": "web", "match": "restart-web.mjs" }],
      "latency": [{ "id": "web-url", "resourceId": "web", "url": "http://127.0.0.1:3080/health" }],
      "logs": [
        { "id": "web-log", "resourceId": "web", "path": "logs/web.log", "errorPattern": "ERROR" }
      ],
      "alertFiles": [{ "id": "local", "path": "runtime/alerts.json" }],
      "heartbeat": { "url": "", "method": "GET", "timeoutSeconds": 5 }
    },
    "alerts": { "webhook": "https://example.com/forgeloop/alerts" }
  }
}
```

最小可用配置见 [`config.example.json`](config.example.json)：一个资源、一个 HTTP 检查、只含主机指标与
检查状态的监控，没有监控来源、动作、webhook 与心跳，装载它不会执行任何处置。

- 主动监控每轮采集主机负载/CPU/内存、`ps` 进程聚合、HTTP 延迟、日志尾部、外部告警、检查最后状态与活动事件，
  交给运维 Agent 评审；报告畸形只记错误，不建事件、不当作健康。
- 快照记录产生它的**提供方**（`providers`，当前只有自研的 `builtin`）。描述符与登记表在
  `src/domain/ops-provider.ts`，采集契约 `OpsMonitorProvider.collect` 在 `src/runtime/monitor.ts`；
  未登记的提供方在装载时失败，外部工具（Glances、Prometheus 等）接入前不能写进配置。
- `heartbeat.url` 非空时每轮扫描后向外部死信服务上报一次（GET/POST，一次尽力、不重试），
  结果进入监控摘要；主机整体停摆由外部报警，不靠自研采集器自证。
- 检查失败按签名归并为运维事件；监控问题按 `monitor/<资源>/<key>` 归并。模型只做只读诊断/评审
  （另可读 `ops.artifacts` 登记的制品状态与日志尾部），提出目录内动作；参数只能取枚举值，
  未登记资源或动作不会被执行。
- `auto: true` 的动作可在目录授权内自动执行。其他动作停在天工「项目资料」下的「项目维护与运维」，等待所有者批准。
- 处置后运行恢复检查，只按退出码判定恢复；动作超时或中止记失败、事件按未解决收口；
  宿主中断的动作记 `interrupted`，事件同样按未解决收口，并由运维 Agent 分析根因上报，不自动重放。
- 新事件按配置向 webhook 发送一次尽力告警，结果作为观测留档；归并到已有事件不重复告警。
- 未恢复或诊断要求永久修复时创建关联修复需求并排队分析；恢复与修复分别收口。
- 只读工具 `forgeloop_ops` 可查事件、诊断、处置、监控摘要与统计。完整边界与限制见
  需求库条目 `ops.ops-agent`。

Web 工作台位于 DSH Web 会话区「天工」，有「需求」「架构」两个一级入口。「需求」的「全部」按需求计数，
「需要处理」按项目待办事项计数，由服务端排序和分页。切回「全部」后可继续查看已选需求。
「架构」提供架构历史、评估、交付证据及测试标签页。「项目资料」菜单可进入需求库、工程检查与项目维护。
工程检查打开同一测试标签页，展示测试证据、快照与工程指标比较。比较覆盖率需要两份快照的口径一致。架构概览还提供门禁、预算和交付证据。快照由 `just reliability-report`
或 `just reliability-report-fast` 生成。需求库支持索引、摘要、正文和引用查看。项目维护与运维提供迁移控制、
主动监控状态、最近扫描、CPU/内存/负载、来源计数与告警配置。
工作台按需求展示产品、研发与验证阶段。原独立「按任务」页面已退出，从所属需求的研发阶段、需求详情的「前后序」或待办进入任务。
需求详情的证据区可展开「开发前架构」，核对当前候选对应的基线提交、执行快照、依赖规模和传播成本。
只使用该项目、需求版本、方案版本与执行快照精确匹配的记录。缺测或摘要不符时显示原因。
这些读数描述开发前的源码，不代表候选已通过架构检查、独立测试或部署核对。
在顶部输入任务 ID 或目标可检索所属需求，每个结果保留该需求下当前方案的任务。详情提供概览、前后序、Agent 执行过程、测试与审查
及变更记录，支持面包屑和窄屏逐级进入。任务卡和任务详情可直接打开执行过程。顶部搜索还覆盖需求身份、状态、原文与版本、
分析结论、任务文件和验收标准、运行原因、失败轮次、请求与问题文字，最多显示 100 条需求，搜索不读取 Agent 日志文件。

- 需求详情：原文与版本历史、分析、最新任务包（技术方案、任务、文件、依赖）、交付进度、
  交付物摘要、验收记录、批准、实现前评审结论与验证计划、独立验证结论/场景/摘要、失败轮次与待处理请求；
- 任务详情：目标/依赖/允许文件/验收标准/实际状态、失败原因与确定性建议、失败轮次、正式测试日志
  （末尾 4000 字符、字节数、路径与截断标记）、独立审查结论、交付产物摘要与证据路径/会话；
- Agent 执行过程：从真实 `dev.jsonl` 读取公开消息、工具输入/输出、阶段事件，显示需求/任务包/任务/
  尝试/会话身份和开发、审查、正式测试、交付阶段；支持分页、暂停自动刷新、新活动提示和历史失败轮次
  （无独立记录时明确缺失）；不展示隐藏推理；
- 状态区分：等待输入（检测到 `ask_user_question`）、停止请求；没有“结果未知”状态，
  中断动作以 `interrupted` 尝试与根因报告呈现；
  心跳/最后活动不是推进证明，停止请求不等于已经停稳，超过 60 秒未更新会标记可能停滞；
- 动作：需求级批准、重新生成任务包、推进、独立验证、重新规划、请求停止、取消由服务端 `actions` 判定；
  失败任务可重试，页面只展示，服务端继续校验批准、额度、任务顺序与在途请求；
  没有通过实现前评审时不提供批准，没有与当前候选一致的通过验证时不提供验收；验收不在本页。

数据经宿主认证路由 `/api/forgeloop/board` 取得，页面不另存业务状态，也不直接写记录。
没有浏览器连接服务的 profile（headless）不会注册该路由。

输入框工具行没有工作流选择器，普通消息按 DSH 对话处理。

## 验证

```sh
pnpm --filter forgeloop-dsh run check
```

### 隔离会话验证

在隔离 `DSH_HOME`、临时项目和独立 web host 中安装候选包，用一条真实需求验证
“受理 → 产品分析 → 会话事件 → 看板状态”，跑完删除临时现场；不读写正式 `DSH_HOME`、
正式记录或本机 profile。

模型路由属于本机配置，不写进仓库。默认沿用派生模板的模型；需要换模型时用本地 patch
（与 profile patch 同格式）叠加，密钥按 patch 里的 `apiKeyEnv` 从启动环境读取：

```sh
just package
cat > ~/.config/forgeloop/isolated-model.patch.yml <<'YAML'
- id: llm-pi-ai
  config:
    providers:
      <provider-id>:
        models:
          - id: <model-id>
            name: <显示名>
            contextWindow: 1000000
            maxTokens: 384000
            input: [text, image]
        apiKeyEnv: <PROVIDER_API_KEY>
- id: agent-default-model
  config:
    provider: <provider-id>
    model: <model-id>
YAML
export FORGELOOP_ISOLATED_PATCH=~/.config/forgeloop/isolated-model.patch.yml
export <PROVIDER_API_KEY>=...        # patch 声明的 apiKeyEnv
FORGELOOP_ISOLATED_E2E=1 just isolated-session-e2e

# 强制分析失败路径（验证 error 事件，不需要模型密钥）：
FORGELOOP_ISOLATED_E2E=1 FORGELOOP_ISOLATED_FAILURE=1 just isolated-session-e2e
```

`FORGELOOP_ISOLATED_PACKAGE` 指定 tarball，`FORGELOOP_ISOLATED_KEEP=1` 保留临时现场。

## 本地候选包

```sh
pnpm --filter forgeloop-dsh run candidate
```
