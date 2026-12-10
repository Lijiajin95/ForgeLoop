# 贡献与提交规范

产品方向见需求库条目 `product.goals` 与 `product.requirements`。许可方式（代码与文档）由所有者后续决定；未决定前不对外分发。
研发纪律统一遵循 [AGENTS.md](AGENTS.md)，本文件只说明提交与交付操作。

## 提交

- 一个可独立审阅的小改动完成且相关检查通过后，即可创建 commit，不再逐次等待所有者授权。
  代码/行为改动至少运行 `just check`；契约/文档改动运行 `just contracts`，
  文档另需人工核对相对路径与标题锚点（`just contracts` 不含链接检查，当前没有自动链接门禁）；
  插件或安装相关改动按影响补充 `just verify-plugin` / `just package`。检查未通过不提交。
- 自动提交（研发 Agent 应用候选后）使用 `autonomy.commitCheckCommand`，当前指向 `just commit-check`
  （跨平台等价 `pnpm run check:commit`）：静态检查 + 全量行为测试 + `vitest` 逐文件覆盖率门槛
  （lines 90 / functions 95 / branches 85）。覆盖率不达标即拒绝提交，不能只看测试通过或报告已生成。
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
  包清单等，判定见 `scripts/ts/commit-scope.ts`）：运行 `just commit-check`，即静态检查 +
  全量行为测试 + `vitest` 逐文件覆盖率门槛（lines 90 / functions 95 / branches 85）；覆盖率不达标
  即非零退出，提交被阻止。
- **纯文档/状态记录**：只运行 `just check-static`（类型、lint、架构契约、token/断言预算），
  不跑全量覆盖率，避免无意义的等待。
- 两类都要再运行 `just format`，失败即阻止提交。

注意边界：pre-commit 是**本地**约束，`git commit --no-verify` 能绕过；远端 CI 只能约束 push/merge，
不能阻止本地提交。`just commit-check` 生成的 `packages/forgeloop/coverage/coverage-summary.json`
属于生成物，已在 `.gitignore` 中忽略，不应进入提交。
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
日常运行 `just check-fast`、`just format`，或在构建客户端后执行指定测试文件。
需要全量变异时用 `MUTATION=1 just check`（慢，默认不运行）。

```sh
just build-client
pnpm --filter forgeloop-dsh exec vitest run tests/command-launch.test.ts
```

日常检查和提交门禁都可以离线于 DSH、Docker 和模型服务运行。代码提交仍须执行上文的全量覆盖率门禁。

## 云端验证

GitHub Actions 在托管 Runner 上执行仓库验证。工程门禁在 PR、`main` 更新和手动触发时执行。

| 验证 | 工作流 | 内容 |
| --- | --- | --- |
| 工程门禁 | [quality.yml](.github/workflows/quality.yml) | Ubuntu x64 静态检查、全量逐文件覆盖率与依赖审计。Windows x64 静态检查及 Windows x64、macOS ARM64、Ubuntu ARM64 原生兼容性。Ubuntu x64 离线 DSH Docker 验收 |
| 深度验证 | [local-full.yml](.github/workflows/local-full.yml) | 手动运行稳定性试验、扩大属性测试样本，以及隔离的 M0 和部署中断场景 |
| 候选包验证 | [release.yml](.github/workflows/release.yml) | 手动运行质量门禁、打包、SBOM 与同一 tarball 的离线 DSH 安装验收 |

Linux 容器使用仓库维护的验证镜像和隔离启动器。离线场景使用无网络的临时容器。
测试和容器证据通过 Actions 工件按尝试次数保存，运行日志记录安装、构建及超时等基础设施错误。
真实模型验证限默认分支，需人工选中 `real_host` 并配置 `ENABLE_REAL_HOST` 和专用测试密钥。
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

分支保护要求 `quality` 与 `security`。快速检查、全量覆盖率、原生兼容性、容器验收和依赖审计均成功后，`quality` 才通过。
影响核心可靠性的改动追加同一 SHA 的深度验证。候选包验收应使用拟交付的 SHA。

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
