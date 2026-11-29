# DSH Web 独立验证环境方案

**Docker 验收入口已接线。** 在独立 DSH Web 实例完成 ForgeLoop 候选包的试装、真实模型闭环和性能复测。正式宿主停机、正式配置和业务库均不存在时，验证仍能从候选包与测试材料启动并完成。正式实例的上线核对沿用发布流程。首批覆盖 ForgeLoop 候选包验收，正式需求自动跨宿主送验另行设计。 [产品方案 §10.5](../product/product.md#105-测试环境与模型接入) · [安装后检查](deployment.md#6-安装后检查)

## 1. 环境与输入

每轮在独立测试根下创建新的运行目录，启动专用 DSH Web 进程。复验分配新目录，可以复用同一候选包和版本化测试材料。报告归档在测试根下单独的 `evidence/<run-id>/`，与本轮待清理的目录分开。

| 对象           | 每轮使用的资源                                                                                                                                           |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 安装包         | 候选包验收显式传入 tarball 路径与 SHA-256。核对摘要后复制到本轮目录，试装和结果绑定同一摘要。                                                            |
| DSH            | 独立的 `DSH_HOME` 和 `DSH_AGENTS_HOME`，从发行版内置的 `web` 模板初始化测试 profile。监听 `127.0.0.1` 的空闲端口，用该进程签发的凭据建立独立浏览器会话。 |
| ForgeLoop      | 本轮生成配置和绝对 `recordsRoot`。注册本轮 Git 仓库为 DSH 工作区，业务会话绑定该工作区。需求、SQLite、任务副本、候选和日志均落在本轮目录内。             |
| Git 与业务数据 | 初始化独立 Git 仓库，使用版本化的合成需求和测试数据。涉及迁移、回退或恢复时，使用固定版本的测试快照与上一已验证包。                                      |
| 模型与外部资源 | 无模型冒烟无需模型凭据。真实模型场景使用本轮指定的测试凭据和路由。运维和部署默认关闭。涉及安装和运行核对时，只登记本轮测试目标。                         |

启动环境只传递 DSH、Node、Git、包管理器和本轮场景所需的变量，DSH 及验证命令从测试目录启动。现有验证子进程会继承宿主环境变量，因此启动器须排除正式数据库、应用 API 与其他资源的连接配置和凭据。有文件或网络副作用的场景，须验证宿主现有沙箱或受控执行器能限制可访问资源。未能建立所需约束时，记为环境未就绪。同一 OS 用户下的目录分离只作为配置与数据隔离的依据。 [子进程执行](../../packages/forgeloop/src/runtime/formal-test.ts) · [产品方案 §8.3](../product/product.md#83-运维职责与简化要求)

## 2. 首条测试需求前的检查

1. **启动前限定路径。** 在启动、安装和清理入口检查解析后的实际路径。配置、DSH home、工作区、记录根和可写输出须位于本轮允许目录。发现越界、路径链接指向外部或配置缺失即拒绝。候选包只作为输入读取。
2. **装载前核对组合配置。** 使用 `--dump-config` 在启动服务前检查配置。由本轮生成的 `FORGELOOP_CONFIG` 提供记录根和基准项目路径，组合后的宿主配置存在 `recordsRoot` 或 `projectPath` 覆盖即拒绝，防止装载时打开其他库。注册工作区前检查项目级配置，确保运维和部署符合本轮约束。 [配置优先级](../../packages/forgeloop/src/config.ts)
3. **启动后核对实际落点。** 核对启动日志的 `records=`、会话绑定的工作区、实际 SQLite 路径、浏览器所连的进程和插件身份。宿主、工作区、安装包或记录库任一不匹配就结束本轮，留下阻断证据。全部通过才提交测试需求。测试需求和报告带同一个运行标识。 [工作区绑定](../../packages/forgeloop/src/runtime/workspace-tenants.ts)

## 3. 验证入口与判定

沿用 `make e2e` 做无模型的装载和 Web 工作区冒烟。用 `make verify-e2e` 安装指定候选包并跑真实模型主路径，Windows 执行同名 `make.cmd` 目标。入口按场景启动隔离容器。容器内的测试脚本创建临时宿主和工作区，验证结果在清理前导出。 [现有验收入口](../../Makefile) · [真实模型脚本](../../scripts/ts/verify-e2e.ts)

| 验收场景       | 可核查结果                                                                                                                                                                                                                                                                             |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 无生产依赖启动 | 在没有正式宿主、正式数据和正式凭据的现场启动成功。本轮工作区可打开天工看板，日志与 SQLite 实际路径一致。                                                                                                                                                                               |
| 拒绝错配       | 用合成目录和服务模拟记录根越界、链接重定向、profile 覆盖与错宿主。提交前明确阻断，外部目录与服务无写入。                                                                                                                                                                               |
| 同包真实主路径 | 真实 DSH、测试模型和实际工具走完合成需求到受控提交。要求独立验证的场景，须单独核对同一候选的验证和业务终审记录。当前脚本检查提交与任务交付，尚未检查这两份记录。 [现有提交断言](../../scripts/ts/verify-e2e.ts) · [自验分支](../../packages/forgeloop/src/runtime/advance-pipeline.ts) |
| 两轮记录分开   | 两轮并行运行或复验时，进程、端口、会话、工作区、记录库和产物分开。分别查证两边的看板和 SQLite，每条测试需求只存在于受理它的运行目录。                                                                                                                                                  |
| 性能复测       | 在同一台测试机用相同 DSH 版本、合成输入和采样口径比较旧包和候选包。记录回合内页面延迟、CPU 和事件循环，保留两边的包摘要与原始结果。                                                                                                                                                    |

每轮先封存候选摘要、DSH 版本、运行身份、脱敏配置、测试基线、需求编号、用例结果和日志引用，再按本轮进程与目录的身份清理。缺少测试凭据时可完成无模型冒烟，真实模型项标为未验证。合成需求和故障演练单独计量。 [测试计量口径](../product/product.md#102-真实执行与可控替身)

## 4. 验收入口与维护范围

`scripts/docker/verification/` 定义镜像与构建上下文。`scripts/ts/docker-verify.ts` 和 `verification-container.ts` 管理 Docker 资源、输入和场景范围。模型出站由 `verification-model-egress.ts` 控制。Make、Windows 和 CI 使用同一入口，原始验收脚本在容器内运行。

M0 仍覆盖合成需求的研发、部署与运维链路。曾读取固定生产库的可选制品检查已从自动化入口移除，历史证据见[验证记录](../verification/status.md)。

## 5. Docker 验证

每轮用一个一次性 Linux 容器同时运行 DSH Web、测试客户端和场景脚本。macOS 通过 Colima 的专用本地 profile 提供 Docker 引擎，Windows 通过 Docker Desktop 的 WSL2 后端提供本地命名管道（npipe）引擎；两者都必须连到本机引擎，不接受远端 Docker 主机。macOS 与 Colima profile 不是强制验证要求，任一本机 Docker 引擎均可运行同一组容器场景，平台差异只写入状态记录。镜像沿用 Linux CI 的 DSH、Node、pnpm 与 Git 组合，固定版本并在构建阶段准备依赖。构建上下文只取已审阅的源码和锁文件。运行时按摘要接收单个只读候选包，在容器内创建测试 Git 仓库、DSH home 和记录库。宿主向容器提供的文件限于本轮测试输入，容器引擎套接字与宿主的生产目录、凭据和环境变量均排除在输入之外。验收结束后从本轮容器拷贝报告，再清理容器。 [Linux CI 入口](../../.github/workflows/quality.yml) · [Docker 只读挂载](https://docs.docker.com/engine/storage/bind-mounts/) · [Docker 拷贝文件](https://docs.docker.com/reference/cli/docker/container/cp/)

1. **先验证断网冒烟。** 运行时使用 `--network none`。Web 和测试客户端通过容器内的 `127.0.0.1` 通信，宿主侧无需发布端口。先验证依赖离线可用，再验证候选试装、工作区绑定、看板和 SQLite 落点。容器使用非 root 用户，保留默认 seccomp 策略，禁用特权模式。 [Docker none 网络](https://docs.docker.com/engine/network/drivers/none/)
2. **再运行真实模型。** 使用相同候选包、镜像和测试材料开启新的容器。仅注入专用测试凭据，使用 IPv4 isolated 的内部网络，模型流量经本轮创建的 HTTPS CONNECT 代理转发到显式允许的模型服务器。无法创建或核对隔离网络时终止运行。

验收时检查容器的挂载、网络模式、运行身份与包摘要。用合成宿主目录和模拟服务验证容器无法接触外部资源，从测试 SQLite 和封存报告回查完整证据。Linux 容器的成功只能证明对应的 Linux 场景。Windows 宿主性能仍按其目标平台单独取证。

## 6. 验证相关环境变量

这些变量只存在于运行进程的环境里，**不在仓库配置中声明**，也不会跨命令、跨容器持久化。每个 shell、DSH 宿主进程和容器都从自己的启动环境读取；某个命令里 `export` 不会带到下一条命令。测试会在进程内删除它们以验证缺凭据时失败关闭。

| 变量 | 读取位置 | 用途 | 作用域 |
| --- | --- | --- | --- |
| `DEEPSEEK_API_KEY` | `runtime/web-tools.ts`、`scripts/ts/verify-e2e.ts` | 联网工具访问 DeepSeek；真实模型 E2E 的模型凭据 | 运行插件的宿主进程或执行脚本的 shell |
| `FORGELOOP_TEST_DEEPSEEK_API_KEY` | `scripts/ts/verification-container.ts` | 真实模型容器验收专用凭据，注入容器后以 `DEEPSEEK_API_KEY` 使用；CI 从仓库 secret 映射 | CI 作业或本机执行验证命令的 shell |
| `FORGELOOP_DSH_CLI` | `scripts/ts/m1-seed.ts`、`real-self-e2e.ts`、`real-model-e2e.ts` | 指向 `dsh` 的 `lib/bin.js`，用于在隔离 profile 安装并启动真实宿主 | 执行真实宿主脚本的 shell；验证镜像内由 Dockerfile `ENV` 固定 |
| `DSH_HOME` | `scripts/ts/e2e*.ts`、`real-*.ts`、`verify-*.ts`、验证容器 | 每轮隔离的 DSH 配置与 profile 目录 | 脚本或容器内部，按轮创建 |
| `FORGELOOP_VERIFY_COLIMA_PROFILE` | `scripts/ts/docker-verify.ts` | 仅在 macOS 选择 Colima profile，默认 `forgeloop-verify` | 可选；不设置时使用本机 Docker context |
| `FORGELOOP_VERIFICATION_NPM_REGISTRY` / `FORGELOOP_VERIFICATION_APT_MIRROR` | `scripts/ts/docker-verify.ts` | 构建验证镜像时使用的 npm/apt 镜像 | 可选构建参数 |

因此，同一台机器上不同终端、IDE、CI 作业、DSH 宿主和容器看到的环境可以不同；“未设置”只表示当前进程没有该变量，不代表仓库缺少配置。容器内的 `FORGELOOP_DSH_CLI` 由 `scripts/docker/verification/Dockerfile` 的 `ENV` 提供，无需宿主设置。
