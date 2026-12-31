# 贡献与提交规范

产品方向见需求库条目 `product.goals` 与 `product.requirements`。许可方式（代码与文档）由所有者后续决定；未决定前不对外分发。
研发纪律统一遵循 [AGENTS.md](AGENTS.md)，本文件只说明提交与交付操作。

## 提交

- 一个可独立审阅的小改动完成且相关检查通过后，即可创建 commit，不再逐次等待所有者授权。
  代码/行为改动至少运行 `just check-light`（静态检查 + 快速用例）；契约/文档改动运行 `just contracts`，
  文档另需人工核对相对路径与标题锚点（`just contracts` 不含链接检查，当前没有自动链接门禁）；
  插件或安装相关改动按影响补充 `just verify-plugin` / `just package`。检查未通过不提交。
- 自动提交（研发 Agent 应用候选后）使用 `autonomy.commitCheckCommand`，当前指向 `just commit-check-light`
  （跨平台等价 `pnpm run check:commit:light`）：静态检查 + 快速用例。全量行为测试与逐文件覆盖率
  （逐文件行、语句、函数、分支四项 100%，按原始 covered/total 核对）由 GitHub Actions 执行，本地不重复运行。
  该键**默认为空**，未配置时受控提交直接拒绝；只在 profile 的 `autonomy` 下生效，
  项目级 `.forgeloop.json` 不支持覆盖。
- 采用小型多次提交（small diff smart）：一次提交只解决一个目标，按实现、测试、契约/文档、安装记录
  等可独立验证的步骤拆分。禁止把无关重构、全仓格式化、生成物或他人在途改动混入同一提交。
- 提交消息遵循 Conventional Commits（`type(scope): summary`），正文记录验证命令与结果。
- 禁止提交失败测试、伪造通过、凭据/秘密、本机配置、缓存、构建产物或未经确认的生成文件；
  不得伪造作者、提交者或提交时间，也不得绕过检查。
- commit 不等于验收、发布或生产授权；`git push`、tag、发布与部署仍需所有者明确要求。

## 交付

提交或交付说明按 [AGENTS.md](AGENTS.md#提交与交付)列出计划范围、实际改动、验证结果、
未完成项和“发现但不碰”；具体工程检查与证据要求以 justfile、vitest 配置和契约为准。

## 类型断言（`as`）

- 普通业务代码默认禁止 `as`（ESLint `consistent-type-assertions: never`）；优先用类型收窄、
  `satisfies`、显式标注或 `unknown` + 校验。
- `as const` 允许；`as any`、`as unknown as T`、尖括号断言、无理由的 `@ts-ignore` 一律禁止。
- 仅下列接口边界文件允许 `as`，且 `no-explicit-any` / `no-unsafe-*` 仍然生效：
  `domain/json.ts`、`records/{db,repository,ops-store,issues}.ts`、`config.ts`、
  `index.ts`、`tools.ts`、`cli/pack.ts`、`runtime/{agent-runner,formal-test,board-route}.ts`、
  `session/{events,index,preset}.ts`。
- 新增边界例外须说明依据并由审查确认，不得把业务代码挪进边界目录规避规则；
  `scripts/ts/assertion-budget.ts` 会拒绝业务文件出现 `as`。
- 验证：`just assertions` 与 `packages/forgeloop/tests/assertion-policy.test.ts`。

## 提交前检查（pre-commit）

仓库内置 `.githooks/pre-commit`：提交前先运行 worktree 硬约束（主工作树暂存代码文件即拒绝），
再按暂存范围选择检查：

- **含代码路径**（`packages/`、`scripts/`、`contracts/`、`.github/`、`.githooks/`、`justfile`、
  包清单等，判定见 `scripts/ts/commit-scope.ts`）：运行 `just commit-check-light`，即静态检查 +
  快速用例（`vitest.fast.config.ts` 排除依赖真实 Git/构建/多进程的慢文件）；失败即非零退出，
  提交被阻止。
- **纯文档/状态记录**：只运行 `just check-static`（类型、lint、架构契约、token/断言预算），
  不跑行为测试，避免无意义的等待。
- 两类都要再运行 `just format`，失败即阻止提交。

注意边界：pre-commit 是**本地**约束，`git commit --no-verify` 能绕过；远端 CI 只能约束 push/merge，
不能阻止本地提交。本地门禁通过不代表重型验证通过：全量行为测试、覆盖率、稳定性、变异与中断演练
只在 GitHub Actions 执行，结论以工件与日志为准。`just commit-check` 生成的
`packages/forgeloop/coverage/coverage-summary.json` 属于生成物，已在 `.gitignore` 中忽略，不应进入提交。
任务开始用 `just worktree-start <task>` 创建独立现场；纯文档改动可在主工作树提交。新克隆执行一次安装：

```bash
just hooks      # 等价于 git config core.hooksPath .githooks
# 或 just setup（安装依赖并装 hook）
```

- hook 只影响本机克隆，`core.hooksPath` 不随仓库分发；
- 紧急绕过需显式 `git commit --no-verify`，不应成为常态。

## 日常研发

Mac 上使用仓库声明的 Node 26 与 pnpm 版本，并安装 `just`（`brew install just`；CI 固定 1.59.0；
Windows 见下文）。在独立 worktree 中执行 `pnpm install --frozen-lockfile`。
日常运行 `just check-light`、`just format`，或在构建客户端后执行指定测试文件。
全量行为测试、覆盖率、稳定性与变异交由 GitHub Actions 执行。

```sh
just build-client
pnpm --filter forgeloop-dsh exec vitest run tests/command-launch.test.ts
```

日常检查和提交门禁都可以离线于 DSH、Docker 和模型服务运行；重型门禁需要 push 到远端才能执行。

## 归并队列

`main` 启用严格状态检查和 PR 要求，对管理员同样生效。`quality` 和 `security` 均须来自
GitHub Actions。仓库未额外要求人工评审人数。禁止删除、强推主线或通过管理员选项跳过检查。
使用可读取分支保护、创建和合并 PR 的 GitHub CLI 身份以及具备任务分支读写权限的 Git 连接。

1. 从主工作树运行 `just worktree-start <task> <branch>`。创建现场时检查本地已知的
   origin/main。发现偏差时先核对 `just worktree-sync`，它仅在远端主线的同一提交通过
   push 门禁且可以快进时才更新本地。分叉时保留本地提交，另开任务整合。
2. 在独立现场安装锁定依赖，按项目约定检查并提交。只有获得推送和归并授权后，才推送
   指定任务分支并回主工作树执行 `just worktree-merge <branch>`。只交接已完成的任务，
   交接后停止在该分支继续开发。进行中的工作可以用 `git worktree lock <path>` 保护。
3. 入口在 Git 公共目录登记任务分支、原始 SHA、工作树及 Git 目录身份，按登记顺序串行处理。
   分支必须已推送且与本地一致。队列创建 PR，等待在途工作结束，基线落后时通过
   GitHub 的 update-branch 接口将新 main 合入远端任务分支，固定预期旧 SHA，并核对新提交的
   双亲顺序和合并树。遇冲突会阻塞，不改写原工作目录，不强推。
4. 队列核对 PR 的仓库、分支、提交、基线、合并资格和最新检查，再绑定候选 SHA 让 GitHub
   合并。PR 检查先验证基线 `main` 的 push 门禁。合并后，队列等待实际远端 main 的
   `quality.yml` push 通过，再快进本地。只有两侧主线一致、任务提交可达、没有其他 PR
   或未完成的运行且任务现场干净时，才按原 SHA 租约清理远端分支和对应的本地现场。
   额外忽略文件、外部链接、索引隐藏项、变更中的分支和锁定现场均保留。

`just worktree-status` 查看未完成登记。进程持有的 SQLite 写锁在退出时释放，任务记录仍在
Git 公共目录。单次等待上限 8 小时。下一次归并或 `just worktree-resume` 会继续未阻塞任务，
先核对远端事实。明确失败时查看原因，修复后再用原分支名执行归并入口。
提交身份已改变时，先用 `just worktree-withdraw <branch> <登记时的完整SHA>` 撤回旧登记。
撤回只停止队列处理，保留分支、文件和已有 PR，已进入清理阶段的任务不能撤回。
同一克隆中的队列由公共目录协调，跨克隆由 GitHub 严格基线、预期 SHA 和保护规则约束。
队列没有常驻后台进程，所有执行进程都退出后，需要再次启动入口。

## 文档备份与恢复

项目资料由 ForgeLoop 保存。使用 `just document-policy` 核对 Git 索引中的六个保留文件。历史版本、运行状态和附件随文档包迁移，代码仓库本身无法还原这些记录。

先确认实际项目 ID 和记录根，暂停对应项目的文档写入。将 `ARCHIVE` 设为记录根外的新文件，`NEW_ROOT` 设为尚不存在的目录，父目录须已存在。备份包含项目原文与证据，请保存在受控位置。

```sh
just build-server
node packages/forgeloop/lib/cli/document-backup.js backup --project "$PROJECT" --records-root "$RECORDS_ROOT" --archive "$ARCHIVE"
node packages/forgeloop/lib/cli/document-backup.js verify --project "$PROJECT" --archive "$ARCHIVE"
node packages/forgeloop/lib/cli/document-backup.js restore --project "$PROJECT" --records-root "$NEW_ROOT" --archive "$ARCHIVE"
```

核对三次返回的摘要和数量，并从新记录根读回关键正文。恢复不会切换运行中的宿主，也不包含需求执行会话、模型配置或凭据。完整工作现场需另行备份。

## 付费验收预算

`just verify-plugin`、`verify-e2e`、`real-model-e2e`、`real-ops-e2e` 和 `real-self-e2e` 需要单独的付费授权与测试凭据。
离线场景和不带密钥的 `just model-preflight` 不消耗名额。预算配置本身不授予付费权限。

在已有授权的启动环境中同时设置以下变量。缺少或不合法时拒绝启动。

| 变量 | 取值 |
| --- | --- |
| `FORGELOOP_VERIFY_BATCH` | 授权批次 ID，1–64 位小写字母、数字、下划线或连字符，以字母或数字开头 |
| `FORGELOOP_VERIFY_MAX_STARTS` | 该批次所有付费场景共享的启动次数上限，正整数 |
| `FORGELOOP_VERIFY_TIMEOUT_SECONDS` | 单次容器运行秒数上限，1–2147483 |

同一 Git 仓库的工作树共享主工作树下的 `reports/verification-budget/starts.sqlite`。首次启动锁定批次额度与时限。
镜像构建失败不计次。启动容器之前原子扣一次，计时含容器内预检。启动失败、预检失败、中断和超时均保留该次记录。
预算用尽后不得通过更换 ID 或删除台账绕过。不同克隆和不同云端派发之间不共享台账。
单次场景可包含多个模型请求和内部重试。此限制控制容器运行次数和时长，供应商金额及 Token 上限需在供应商侧管理。
每次运行的 `reports/docker-verification/<run>/container.json` 保留批次、序号、限额、耗时和退出状态。异常退出时可能仅留下台账记录。

## 离线回放与 Token 用量

在仓库根目录执行以下命令，参数是含有 `container.json` 和 `real-self-evidence/` 的完整自交付归档目录。可按顺序传入多个目录，每个目录输出一行 JSON。

```sh
just verification-replay "$RUN_DIR"
```

回放在本地构建当前服务端，按当前命令范围规则评估历史验证尝试。只读核对 SQLite 快照、报告摘要和候选身份，不执行归档命令、不请求模型、不更改历史结论。原始退出码、受理前失败、超时和缺少的材料应分别核对。被拦截命令的历史累计时间包含超时，不能直接当作节约时间。缺少原始归档时不推算逐条结果。

付费场景正常收尾时在容器报告中写入 `verification-usage.json`。统计仅限观察到的 DSH 消息，按消息 ID 去重，重复快照按最早覆盖该条消息的轨迹划分阶段。单条回复不一定对应一次供应商请求。总 Token 已包含缓存读数，不再叠加。
`observed` 表示取得了可核对的用量，不能证明供应商记录完整。`partial` 表示部分记录异常，统计排除了冲突或不可用的记录。`unknown` 和 `null` 表示没有足够证据，不按零计算。超时强制停止可能来不及生成用量文件。
汇总不写原文或密钥，原始归档依然可能包含敏感内容。不要为了查看汇总而开启原始会话上传。

## 云端验证

GitHub Actions 在托管 Runner 上执行仓库验证。工程门禁在 PR、`main` 更新和手动触发时执行。

| 验证 | 工作流 | 内容 |
| --- | --- | --- |
| 工程门禁 | [quality.yml](.github/workflows/quality.yml) | PR 与 main：Ubuntu x64 静态检查、全量行为测试与逐文件覆盖率、依赖审计、Windows/macOS/ARM 原生兼容性、离线 DSH Docker 验收。main 与手动额外执行稳定性试验、扩大属性样本、受控范围变异与真实部署中断演练 |
| 深度验证 | [local-full.yml](.github/workflows/local-full.yml) | 手动运行稳定性试验、扩大属性测试样本、隔离的 M0 与部署中断场景；勾选 `mutation` 追加全量变异 |
| 候选包验证 | [release.yml](.github/workflows/release.yml) | 手动运行质量门禁、打包、SBOM 与同一 tarball 的离线 DSH 安装验收 |
| 每日重型验证 | [heavy-daily.yml](.github/workflows/heavy-daily.yml) | 每天一次：全量行为与覆盖率、稳定性 5 轮 × 1000 样本、属性、状态机、P0 场景、受控变异、部署中断演练；失败时自动生成修复简报与问题单 |

Linux 容器使用仓库维护的验证镜像和隔离启动器。离线场景使用无网络的临时容器。
验证镜像的 base 固定与候选层约束由 `just verify-image-static` 在静态门禁校验；
重建 base 用 `just verify-image-build`，镜像源只在该入口传入。
测试和容器证据通过 Actions 工件按尝试次数保存，运行日志记录安装、构建及超时等基础设施错误。
云端真实模型验收限默认分支和首次运行，须开启 `ENABLE_REAL_HOST`、配置专用测试密钥并手动填写 `paid_timeout_seconds`。
`real_host` 启动工具冒烟和主路径两个场景，`real_self` 启动一次隔离自交付，可附选 `dual_upgrade`。两种入口互斥。
每次手动派发的 run ID 对应一个批次，重新执行旧作业不能追加预算。整个作业仍受工作流总时限约束。
付费作业无论成功或失败，普通工件只上传列出的摘要和阶段记录。公开仓库拒绝原始自交付归档，私有仓库须显式选择 `evidence`，诊断工件单独保留一天。本地失败现场仍由验收脚本保留。
Stryker 变异仍按需执行。定时任务曾因 runner 插件装载失败被撤下。

从 Mac 使用已登录的 GitHub CLI，工作流可接收 GitHub 已有的分支。使用运行详情中的 SHA 核对被测提交，
PR 的测试可能针对 GitHub 生成的合并提交。工作流派发需要仓库写权限。

```sh
pnpm run ci:check --ref <远端分支>
pnpm run ci:deep --ref <远端分支>
pnpm run ci:release --ref <远端分支>
pnpm run ci:list --branch <远端分支>
pnpm run ci:status <run-id>
pnpm run ci:watch <run-id>
pnpm run ci:report <run-id> --dir <下载目录>
pnpm run ci:logs <run-id>
pnpm run ci:rerun <run-id>
pnpm run ci:cancel <run-id>
```

常规归并走 PR 自动验证和 main push 复验，无需再手动派发同一版本。
`ci:check`、`ci:deep` 和 `ci:release` 的无附加输入入口以仓库、工作流、事件、分支和
完整 SHA 核对运行，复用已有结果。在公共 Git 目录保存派发凭据，网络中断时先核对已有
运行，禁止盲目重放。`ci:check --ref main` 只查询 push。特殊输入及付费场景仍需显式授权并在对应工作流选择。
工程检查和每日验证均启用排队，不抢占正在运行的作业。受控变异内部预算为 210 分钟，
工程作业和每日作业分别给出 240、270 分钟。队列只对质量工作流的 macOS 作业取消或
变异作业超时尝试原运行的失败项重试，最多 4 次尝试。代码失败和证据缺失需要核查。

分支保护要求 `quality` 与 `security`。快速检查、全量覆盖率、原生兼容性、容器验收和依赖审计均成功后，`quality` 才通过。
影响核心可靠性的改动追加同一 SHA 的深度验证。候选包验收应使用拟交付的 SHA。

### 报告关联与修复

```sh
pnpm run ci:feedback -- --run <run-id>     # 也可用 --sha <sha> / --branch <branch>
just ci-gate <sha>                         # main push / quality.yml / 最新 attempt
just ci-gate <sha> <branch>                # 候选分支（默认 workflow_dispatch；push 分支显式传 push）
just ci-gate <sha> <branch> quality,security <run-id> [event] [workflow]
```

`ci-feedback` 用 `gh` 解析 `quality.yml` 的运行，失败时下载 `full`、`reliability`、`mutation` 与 Docker
工件，解析失败用例、覆盖率缺口、稳定性与变异结果，生成 `reports/ci-feedback/<runId>.json` 与同名
Markdown 修复简报（每条含复现命令、目标文件与优先级）。退出码 0=全绿、1=有失败、2=读不到证据；
后两者都不算通过。按简报在独立 worktree 修复并提交，push 后重跑 `quality.yml` 复验；
`ci-gate` 先按仓库、完整 SHA、分支、事件、目标运行与 workflow 绑定实际 GitHub Actions 运行，再核对其
最新 attempt 的 `quality` 与 `security` 作业。默认入口面向 `main` push；候选分支用分支或运行编号明确绑定，
避免同一 SHA 下其他分支、事件、工作流或旧 attempt 的成功结果掩盖当前失败。待定、跳过、超时、缺项与缺证据
一律不通过；同一次运行的重试会保留首次失败记录。
修复不会自动 push：推送、合并与发布仍需所有者明确要求。

### 每日重型验证与自动修复

[heavy-daily.yml](.github/workflows/heavy-daily.yml) 每天 UTC 18:23（Asia/Shanghai 02:23）运行一次，也可手动触发。
刻意错开整点：GitHub 在整点前后调度拥塞时会延迟甚至跳过 `schedule` 事件，
漏跑时用 `gh workflow run heavy-daily.yml` 手动补一次。逐项执行重型门禁，某一项失败不阻断其余项，最后统一判定；所有证据作为工件保留 14 天。

运行结束后 `triage` 作业自动完成三件事：

1. `ci-feedback --from-dir` 解析本次工件，生成 `reports/ci-feedback/<runId>.json` 与 Markdown 简报；
2. 把简报写进运行摘要，可直接在 Actions 页面看到失败用例、覆盖率缺口与复现命令；
3. 失败时创建或更新带 `ci-heavy` 标签的问题单，正文含机器可读证据与
   `<!-- forgeloop:repair-request -->` 标记，供修复 Agent 或人工领取。

自动修复默认关闭。要启用它，在仓库设置中配置：

- 变量 `ENABLE_AUTO_FIX=true`；
- 密钥 `FORGELOOP_TEST_DEEPSEEK_API_KEY`（与 `release.yml` 的真实模型验证共用）。

启用后失败会额外运行 `repair` 作业：安装 `@deepseek-ai/dsh@0.3.0-rc.2`，把失败简报交给
headless Agent 修复，本地 `just check-light` 通过后推送到 `ci/auto-fix-<runId>` 分支并创建 PR。
**它只开 PR，从不自动合并**；PR 只经过本地轻量门禁，合并前仍要按云端口径复验。
未启用时失败只产生问题单与简报，不会有一行代码被自动修改。

## Windows

- Windows 与 macOS/Linux 使用同一份 `justfile`。用 `winget install --id Casey.Just` 或
  `scoop install just` 安装 `just` 并确保在 PATH；配方默认经 `sh` 执行，需要 Git for Windows 的 Git Bash。
- 目标参数按位置传入：`just check`、`just mutation-shard domain-1`、
  `just worktree-start my-task chore/my-task`；`just --list` 列出全部目标，
  未知目标非零退出。
- 脚本经 `scripts/ts/platform.ts` 启动 `npm.cmd` / `dsh.cmd`（Windows 不能直接执行 .cmd），
  并按进程树结束子进程；测试改用 `process.execPath`、`tmpdir()` 与 `node -e`，不依赖 `/tmp` 或
  POSIX 信号。
- `justfile` 是 CI 与各平台的唯一工程入口，不再维护 Windows 专用入口。
