# ForgeLoop（TypeScript 原生 DSH 插件）统一工程入口。
#
# 具体门槛以 vitest/tsc 配置与 contracts/ 为准，本文件只做入口编排。
# 安装 just 后运行 `just --list` 查看全部目标。

pnpm := "pnpm"
node := "node"
mutation_flag := env_var_or_default("MUTATION", env_var_or_default("FORGELOOP_MUTATION", "0"))

# 列出全部目标
help:
    @"{{ just_executable() }}" --list

# 安装依赖并安装仓库钩子
setup: hooks
    {{ pnpm }} install

hooks:
    git config core.hooksPath .githooks
    chmod +x .githooks/pre-commit .githooks/post-commit
    @echo "core.hooksPath=.githooks"

[positional-arguments]
document-backup *args: build-server
    {{ node }} packages/forgeloop/lib/cli/document-backup.js "$@"

# 编译到 packages/forgeloop/lib
build:
    {{ pnpm }} --filter forgeloop-dsh run build

# 只编译客户端
build-client:
    {{ pnpm }} --filter forgeloop-dsh run build:client

# 只编译服务端
build-server:
    {{ pnpm }} --filter forgeloop-dsh run build:server

# 类型检查（源码与客户端）
typecheck:
    {{ pnpm }} --filter forgeloop-dsh run typecheck

# 类型检查测试代码
typecheck-tests:
    {{ pnpm }} --filter forgeloop-dsh run typecheck:tests

# 全部 TypeScript 行为测试（vitest，forks）
test:
    {{ pnpm }} --filter forgeloop-dsh run test

# 快速用例（不含候选构建/完整流水线/验证/契约夹具）
test-fast:
    {{ pnpm }} --filter forgeloop-dsh run test:fast

# 慢用例（全量 CI 使用）
test-slow:
    {{ pnpm }} --filter forgeloop-dsh run test:slow

# 提交前门禁：静态检查 + 全量行为测试 + 原始计数逐文件四项 100% 覆盖率门槛
commit-check:
    {{ node }} scripts/ts/check-repo.ts --coverage

# 轻量提交门禁：静态检查 + 快速用例（本地提交与 Agent 自动提交使用，跨平台等价入口）
commit-check-light:
    {{ node }} scripts/ts/check-repo.ts --fast

# 类型检查 + 架构契约 + 全量行为测试（默认不含变异）
check: check-static test
    @if [ "{{ mutation_flag }}" = "1" ]; then \
        echo "[check] MUTATION=1：追加全量变异测试（慢）"; \
        "{{ just_executable() }}" mutation; \
    fi

# 快速检查：静态检查 + 快速用例，永不运行变异
check-fast: check-static test-fast

# 本地轻量门禁：静态检查 + 快速用例；全量行为、覆盖率、稳定性、变异与场景验收在 GitHub Actions
check-light: check-fast

# 静态检查：构建、类型检查、lint、契约、预算、断言与可靠性注册表
check-static: document-policy hook-check build-server typecheck typecheck-tests lint build-client verify-image-static contracts budget assertions reliability-registry

document-policy:
    {{ node }} scripts/ts/document-policy.ts

hook-check:
    {{ node }} scripts/ts/hook-check.ts

# 校验 contracts/reliability.json
reliability-registry:
    {{ node }} scripts/ts/reliability-registry.ts

# Agent 上下文 token 预算（文件 25k）
budget:
    {{ node }} scripts/ts/token-budget.ts

# 类型断言预算（只减不增）
assertions:
    {{ node }} scripts/ts/assertion-budget.ts

# 架构契约校验
contracts:
    {{ node }} scripts/ts/contracts.ts

# contracts 的兼容别名
architecture-contract:
    {{ node }} scripts/ts/contracts.ts

# contracts 的兼容别名
architecture-contract-check:
    {{ node }} scripts/ts/contracts.ts

# 从干净 main 创建任务 worktree
worktree-start task branch="":
    {{ node }} scripts/ts/worktree-start.ts {{ quote(task) }} {{ if branch != "" { quote(branch) } else { "" } }}

worktree-merge branch:
    {{ node }} {{ quote(justfile_directory() / 'scripts/ts/worktree-merge.ts') }} {{ quote(branch) }}

worktree-status:
    {{ node }} {{ quote(justfile_directory() / 'scripts/ts/worktree-merge.ts') }} --status

worktree-sync:
    {{ node }} {{ quote(justfile_directory() / 'scripts/ts/worktree-merge.ts') }} --sync

worktree-resume:
    {{ node }} {{ quote(justfile_directory() / 'scripts/ts/worktree-merge.ts') }} --resume

worktree-withdraw branch sha:
    {{ node }} {{ quote(justfile_directory() / 'scripts/ts/worktree-merge.ts') }} --withdraw {{ quote(branch) }} {{ quote(sha) }}

# 提交前本地轻量门禁（强制关闭变异）
precommit:
    MUTATION=0 FORGELOOP_MUTATION=0 "{{ just_executable() }}" commit-check-light

# 生成 SBOM 并复制到候选产物目录
sbom:
    {{ node }} scripts/ts/sbom.ts
    mkdir -p packages/forgeloop/dist
    cp dist/sbom.cdx.json packages/forgeloop/dist/

# 构建本地候选安装包与摘要
package: build
    {{ pnpm }} --filter forgeloop-dsh run candidate

# Docker 内的 DSH 装载与 Web E2E（不依赖模型）
e2e:
    {{ node }} scripts/ts/docker-verify.ts e2e

alias container-e2e := e2e

# Docker 内的看板 Web E2E
e2e-board:
    {{ node }} scripts/ts/docker-verify.ts e2e-board

# 无密钥网络预检：真实镜像、真实隔离网络与真实模型代理（需声明模型域名）
model-preflight:
    {{ node }} scripts/ts/docker-verify.ts model-preflight

# Docker 内的真实模型工具冒烟（需测试凭据）
# 受控重建验证镜像 base，并同批更新 scripts/docker/verification/base-pin.json
verify-image-build:
    {{ node }} scripts/ts/verification-image.ts build-base

# 校验 base pin 与本机镜像摘要、lockfile、dsh/pnpm 版本一致（缺失或不符即失败）
verify-image-check:
    {{ node }} scripts/ts/verification-image.ts check

# 静态校验 base pin 与 lockfile、版本、候选 Dockerfile 一致（不依赖 Docker）
verify-image-static:
    {{ node }} scripts/ts/verification-image.ts check-static

# 只清理带归属标签且未被使用的候选验证镜像（不动 base 与其他资源）
verify-image-gc:
    {{ node }} scripts/ts/verification-image.ts gc

# 把固定 base 导出为可离线分发的 tar + 摘要
verify-image-save:
    {{ node }} scripts/ts/verification-image.ts save

# 从 tar 加载 base 并校验摘要（离线机器）
verify-image-load archive:
    {{ node }} scripts/ts/verification-image.ts load {{ archive }}

verify-plugin:
    {{ node }} scripts/ts/docker-verify.ts verify-plugin

# Docker 内的候选包真实模型端到端验证（需测试凭据）
verify-e2e:
    {{ node }} scripts/ts/docker-verify.ts verify-e2e

# M0 全链路脚本化闭环（真实 Git/构建/部署工具/运维命令，无模型）
m0-loop-e2e:
    {{ node }} scripts/ts/docker-verify.ts m0-loop-e2e

# M1 历史回填验证
m1-seed:
    {{ node }} scripts/ts/docker-verify.ts m1-seed

# 部署中断与恢复验证
real-deploy-interrupt:
    {{ node }} scripts/ts/docker-verify.ts real-deploy-interrupt

# 真实模型闭环 E2E（opt-in，会产生模型费用）
real-model-e2e:
    {{ node }} scripts/ts/docker-verify.ts real-model-e2e

# 真实运维闭环 E2E（opt-in）
real-ops-e2e:
    {{ node }} scripts/ts/docker-verify.ts real-ops-e2e

# 自身需求到运行的真实闭环 E2E（opt-in）
real-self-e2e:
    {{ node }} scripts/ts/docker-verify.ts real-self-e2e

[positional-arguments]
verification-replay +archives: build-server
    {{ node }} scripts/ts/verification-replay.ts "$@"

# 本机 Web 浏览器只读凭据（参数或 WEB_URL）
web-auth url=env_var_or_default("WEB_URL", env_var_or_default("DSH_WEB_URL", "")):
    @if [ -z {{ quote(url) }} ]; then echo "请设置 WEB_URL，例如 just web-auth http://192.168.3.13:3080" >&2; exit 1; fi
    {{ node }} scripts/ts/web-credential.ts --url {{ quote(url) }}

# 本机 Web 页面只读冒烟（需先有凭据）
web-smoke: web-auth
    {{ node }} scripts/ts/web-ui-smoke.ts {{ if env_var_or_default("REQUIRE_SOURCE_MATCH", "") == "1" { "--require-source-match" } else { "" } }}

# 隔离 DSH_HOME/profile 装候选包，验证受理与分析会话事件
isolated-session-e2e:
    {{ node }} scripts/ts/isolated-session-e2e.ts

# vitest 覆盖率 + 原始 covered/total 与 Git 应计源码核对（逐文件四项 100%，0/0 单列）
coverage:
    {{ pnpm }} --filter forgeloop-dsh run coverage
    {{ node }} scripts/ts/coverage-gate.ts

# 运行全部门禁并生成代码可靠性快照（含变异，慢）
reliability-report:
    {{ node }} scripts/ts/reliability-report.ts

# 同上但跳过变异测试，快照记录 not_run
reliability-report-fast:
    {{ node }} scripts/ts/reliability-report.ts --fast

# 登记的关键测试串行独立运行 3 次
stability:
    {{ node }} scripts/ts/stability.ts

# 增量/受控变异（默认 incremental）
mutation-incremental scope="" base="":
    {{ node }} scripts/ts/mutation-incremental.ts {{ if scope != "" { "--scope " + quote(scope) } else { "" } }} {{ if base != "" { "--base " + quote(base) } else { "" } }}

# 进阶门禁：清单+稳定性+属性+状态机+场景+回归+增量变异+报告
reliability-advanced scope="":
    {{ node }} scripts/ts/reliability-report-advanced.ts {{ if scope != "" { "--scope " + quote(scope) } else { "" } }}

# 全量 Stryker 变异测试（所有源码，慢；全量 CI 用分片）
mutation:
    {{ pnpm }} --filter forgeloop-dsh run mutation

# 只变异一个模块分片（domain-1/records/runtime-ops-1/session/...）
mutation-shard shard:
    {{ node }} scripts/ts/mutation-shard.ts {{ quote(shard) }}

# 合并分片报告，校验全部源码都已被变异
mutation-merge *shards:
    {{ node }} scripts/ts/mutation-merge.ts {{ shards }}

# 依赖漏洞扫描
audit:
    {{ pnpm }} audit --audit-level=high

# audit 的兼容别名
security: audit

# 关联 GitHub Actions 运行结果：下载工件、解析失败用例与覆盖率缺口并生成修复简报
ci-feedback run="" sha="" branch="":
    {{ node }} scripts/ts/ci-feedback.ts{{ if run != "" { " --run " + quote(run) } else { "" } }}{{ if sha != "" { " --sha " + quote(sha) } else { "" } }}{{ if branch != "" { " --branch " + quote(branch) } else { "" } }}

# 校验指定提交的目标运行与必需 check；默认绑定 main push 的 quality.yml，缺证据/待定/读不到按未通过处理
ci-gate sha="" branch="" required="quality,security" run="" event="" workflow="":
    {{ node }} scripts/ts/ci-gate.ts{{ if sha != "" { " --sha " + quote(sha) } else { "" } }}{{ if branch != "" { " --branch " + quote(branch) } else { "" } }}{{ if run != "" { " --run " + quote(run) } else { "" } }}{{ if event != "" { " --event " + quote(event) } else { "" } }}{{ if workflow != "" { " --workflow " + quote(workflow) } else { "" } }} --require {{ quote(required) }}

# 检查 Prettier 格式（just format-write 写入）
format:
    {{ pnpm }} run format:check
    "{{ just_executable() }}" --fmt --check

# 写入 Prettier 格式
format-write:
    {{ pnpm }} exec prettier --write "packages/forgeloop/{src,tests}/**/*.ts" "scripts/ts/**/*.ts"
    "{{ just_executable() }}" --fmt

# oxlint + tsgolint（类型感知）
lint:
    {{ pnpm }} run lint
