# ForgeLoop（TypeScript 原生 DSH 插件）统一入口。
#
# 活动实现只有 TypeScript：领域、记录、运行时、插件接入、测试与自有工具链都在
# packages/forgeloop 与 scripts/ts。退役 Python 实现已清理，从 Git 历史回查。
# 具体门槛以 vitest/tsc 配置与 contracts/ 为准，本文件只做入口编排。

PNPM := pnpm
PKG := packages/forgeloop
NODE := node
CONTRACTS := $(NODE) scripts/ts/contracts.ts
DOCKER_VERIFY_TARGETS := e2e e2e-board verify-plugin verify-e2e m0-loop-e2e m1-seed \
	real-deploy-interrupt real-model-e2e real-ops-e2e real-self-e2e

# 变异测试是可选门禁：默认不跑，避免日常/快速检查被全量变异拖住。
# 开启方式（任选其一）：make check MUTATION=1，或在机器上 export FORGELOOP_MUTATION=1。
# check-fast 与 precommit 永不追加变异。
MUTATION ?= $(FORGELOOP_MUTATION)
MUTATION_ENABLED := $(filter 1,$(MUTATION))

.PHONY: setup hooks build typecheck test check commit-check check-static lint format contracts budget assertions sbom \
	architecture-contract architecture-contract-check \
	precommit web-auth web-smoke package worktree-start $(DOCKER_VERIFY_TARGETS) \
	coverage mutation mutation-shard mutation-merge mutation-incremental audit security help \
	reliability-report reliability-report-fast reliability-registry hook-check stability reliability-advanced \
	isolated-session-e2e container-e2e

help:
	@echo "make hooks                 安装 pre-commit（check-static + format）"
	@echo "make check                 类型检查 + 架构契约 + 全量行为测试（默认不含变异）"
	@echo "make commit-check          提交前门禁：静态检查 + 全量行为测试 + 逐文件覆盖率门槛"
	@echo "make check MUTATION=1      全量检查后追加全量 Stryker 变异（慢，可选）"
	@echo "make check-fast            快速检查：静态检查 + 快速用例，永不运行变异"
	@echo "make test                  全部 TypeScript 行为测试（vitest，forks）"
	@echo "make test-fast             快速用例（不含候选构建/完整流水线/验证/契约夹具）"
	@echo "make test-slow             慢用例（全量 CI 使用）"
	@echo "make build                 编译到 packages/forgeloop/lib"
	@echo "make package               构建本地候选安装包与摘要"
	@echo "make contracts             架构契约校验"
	@echo "make worktree-start TASK=... [BRANCH=...] 从干净 main 创建任务 worktree"
	@echo "make worktree-merge BRANCH=... 快进合并并清理 worktree/分支"
	@echo "make budget                Agent 上下文 token 预算（文件 25k）"
	@echo "make assertions            类型断言预算（只减不增）"
	@echo "make e2e                   Docker 内的 DSH 装载与 Web E2E（不依赖模型）"
	@echo "make container-e2e         串行跑容器验收 e2e 与 e2e-board，任一失败即非零退出"
	@echo "make real-model-e2e        真实模型闭环 E2E（opt-in，会产生模型费用）"
	@echo "make isolated-session-e2e  隔离 DSH_HOME/profile 装候选包，用真实需求验证受理与分析会话事件"
	@echo "                            需要 FORGELOOP_ISOLATED_E2E=1；成功路径还需导出默认 web profile 的模型密钥"
	@echo "make verify-plugin         Docker 内的真实模型工具冒烟（需测试凭据）"
	@echo "make verify-e2e            Docker 内的候选包真实模型端到端验证（需测试凭据）"
	@echo "Docker 验收目标           $(DOCKER_VERIFY_TARGETS)"
	@echo "make m0-loop-e2e           M0 全链路脚本化闭环（真实 Git/构建/部署工具/运维命令，无模型）"
	@echo "make lint                  oxlint + tsgolint（类型感知）"
	@echo "make format                检查 Prettier 格式（make format-write 写入）"
	@echo "make coverage              vitest 覆盖率（阈值在 vitest.config.ts，逐文件检查）"
	@echo "make mutation              全量 Stryker 变异测试（所有源码，慢；全量 CI 用分片）"
	@echo "make mutation-shard SHARD=... 只变异一个模块分片（domain-1/records/runtime-ops-1/session/...）"
	@echo "make mutation-merge        合并分片报告，校验全部源码都已被变异"
	@echo "make reliability-report    运行全部门禁并生成代码可靠性快照（含变异，慢）"
	@echo "make reliability-report-fast 同上但跳过变异测试，快照记录 not_run"
	@echo "make reliability-registry  校验 contracts/reliability.json（已接入 check-static）"
	@echo "make stability             登记的关键测试串行独立运行 3 次"
	@echo "make mutation-incremental [SCOPE=incremental|controlled] [BASE=<ref>] 增量/受控变异（break 80；预算 FORGELOOP_MUTATION_TIMEOUT_MINUTES，默认 60 分钟）"
	@echo "make reliability-advanced [SCOPE=...] 进阶门禁：清单+稳定性+属性+状态机+场景+回归+增量变异+报告"

setup: hooks
	$(PNPM) install

# 安装仓库内 pre-commit（检查类型/lint/契约/预算/格式），新克隆执行一次即可。
hooks:
	git config core.hooksPath .githooks
	chmod +x .githooks/pre-commit
	chmod +x .githooks/post-commit
	@echo "core.hooksPath=.githooks" 

build:
	$(PNPM) --filter forgeloop-dsh run build

build-client:
	$(PNPM) --filter forgeloop-dsh run build:client

build-server:
	$(PNPM) --filter forgeloop-dsh run build:server

typecheck:
	$(PNPM) --filter forgeloop-dsh run typecheck

typecheck-tests:
	$(PNPM) --filter forgeloop-dsh run typecheck:tests

test:
	$(PNPM) --filter forgeloop-dsh run test

test-fast:
	$(PNPM) --filter forgeloop-dsh run test:fast

test-slow:
	$(PNPM) --filter forgeloop-dsh run test:slow

# 提交前门禁：静态检查 + 全量行为测试 + 逐文件覆盖率门槛（等价于 check 的测试部分换成 coverage）。
# 覆盖率不达标即非零退出；不允许用“报告已生成”代替门槛通过。
commit-check:
	$(NODE) scripts/ts/check-repo.ts --coverage

check: check-static test
ifeq ($(MUTATION_ENABLED),1)
	@echo "[check] MUTATION=1：追加全量变异测试（慢）"
	$(MAKE) mutation
endif

check-fast: check-static test-fast

check-static: build-server typecheck typecheck-tests lint build-client contracts budget assertions reliability-registry hook-check

hook-check:
	$(NODE) scripts/ts/hook-check.ts

reliability-registry:
	$(NODE) scripts/ts/reliability-registry.ts

budget:
	$(NODE) scripts/ts/token-budget.ts

assertions:
	$(NODE) scripts/ts/assertion-budget.ts

contracts: architecture-contract-check

architecture-contract:
	$(CONTRACTS)

architecture-contract-check:
	$(CONTRACTS)

# 任务开始：从干净 main 创建独立 worktree，并复用主工作树 node_modules。
worktree-start:
	@test -n "$(TASK)" || (echo "用法：make worktree-start TASK=<task> [BRANCH=<branch>]" >&2; exit 1)
	$(NODE) scripts/ts/worktree-start.ts $(TASK) $(if $(BRANCH),$(BRANCH),)

# 合并 worktree 分支并自动移除 worktree、删除已合并分支。
# 要求 main 干净、分支可由 main 快进。
worktree-merge:
	@test -n "$(BRANCH)" || (echo "用法：make worktree-merge BRANCH=<branch>" >&2; exit 1)
	$(NODE) scripts/ts/worktree-merge.ts $(BRANCH)

precommit:
	$(MAKE) check MUTATION=0

sbom:
	$(NODE) scripts/ts/sbom.ts && mkdir -p packages/forgeloop/dist && cp dist/sbom.cdx.json packages/forgeloop/dist/

package: build
	$(PNPM) --filter forgeloop-dsh run candidate

$(DOCKER_VERIFY_TARGETS):
	$(NODE) scripts/ts/docker-verify.ts $@

container-e2e:
	$(NODE) scripts/ts/docker-verify.ts e2e
	$(NODE) scripts/ts/docker-verify.ts e2e-board

# 本机 Web 浏览器凭据：从 DSH 持久化 browser-session 密钥派生签名 Cookie。
# 只写 .cache/web-auth（0600），用于部署后的页面只读核对。
WEB_URL ?= $(DSH_WEB_URL)

web-auth:
	@test -n "$(WEB_URL)" || (echo "请设置 WEB_URL，例如 make web-auth WEB_URL=http://192.168.3.13:3080" && exit 1)
	$(NODE) scripts/ts/web-credential.ts --url "$(WEB_URL)"

web-smoke: web-auth
	$(NODE) scripts/ts/web-ui-smoke.ts $(if $(filter 1,$(REQUIRE_SOURCE_MATCH)),--require-source-match,)

# 隔离 DSH 会话验证：临时 home/profile 装候选包，用真实需求走受理→产品分析并断言会话事件；
# 失败路径用 FORGELOOP_ISOLATED_FAILURE=1 强制分析失败。不读写正式 DSH_HOME 与记录。
isolated-session-e2e:
	$(NODE) scripts/ts/isolated-session-e2e.ts

coverage:
	$(PNPM) --filter forgeloop-dsh run coverage

# 质量快照只由显式命令生成；页面请求不执行检查。
reliability-report:
	$(NODE) scripts/ts/reliability-report.ts

reliability-report-fast:
	$(NODE) scripts/ts/reliability-report.ts --fast

# 进阶可靠性门禁：任意一项 ERROR/FAIL 都返回非零；N/A 必须带理由并如实展示。
stability:
	$(NODE) scripts/ts/stability.ts

mutation-incremental:
	$(NODE) scripts/ts/mutation-incremental.ts $(if $(SCOPE),--scope $(SCOPE),) $(if $(BASE),--base $(BASE),)

reliability-advanced:
	$(NODE) scripts/ts/reliability-report-advanced.ts $(if $(SCOPE),--scope $(SCOPE),)

# 变异测试覆盖 src 下所有源码；CI 用 mutation-shard 分模块并行，再 mutation-merge 汇总。
# 任一源码未进入报告、报告损坏或分数低于 break 门槛都失败。
mutation:
	$(PNPM) --filter forgeloop-dsh run mutation

mutation-shard:
	@test -n "$(SHARD)" || (echo "用法：make mutation-shard SHARD=<domain|records|runtime-execution|runtime-verification|runtime-ops|session|config-agents|entry|all>" >&2; exit 1)
	$(NODE) scripts/ts/mutation-shard.ts $(SHARD)

mutation-merge:
	$(NODE) scripts/ts/mutation-merge.ts $(SHARDS)

# 依赖漏洞扫描：本地在受限缓存下可能无法访问审计服务；失败即失败，不标注为通过。
audit:
	$(PNPM) audit --audit-level=high

security: audit

format:
	$(PNPM) run format:check

format-write:
	$(PNPM) exec prettier --write "packages/forgeloop/{src,tests}/**/*.ts" "scripts/ts/**/*.ts" "docs/**/*.md"

lint:
	$(PNPM) run lint
