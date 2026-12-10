# ForgeLoop 交接摘要（2026-12-10 21:30 CST）

> 本文是跨设备交接用的临时文档；后续可删除或迁入需求库状态快照。
> 记录来源：本机 `.forgeloop` 状态快照（`C:\Users\lijia\.forgeloop\web-verify\records\state\`）与容器验收证据（`reports/docker-verification/`）。

## 一、当前仓库状态

- 分支 `main`，HEAD `cd0f38aa`（相对 `origin/main` 领先 97 个提交，本文提交后会再 +1）。
- 工作树干净；`make commit-check` 最近一次 **exit 0**：380 个测试文件 / 4278 项通过 / 1 跳过。
- **正式 DSH Web 宿主未重启**（所有者明令禁止本机重装/重启宿主）；未安装新 tarball。
- 未做推送、未打 tag、未发布、未对外部署（本次交接按所有者要求推送 `main`）。

## 二、目标 8 项对账

| 项 | 状态 | 关键证据 |
| --- | --- | --- |
| P0 需求库读取切系统存储 | ✅ 完成 | library-docs 三函数 + 运行时记录根对齐；`893e3de5` 修 sha256 空串不回落（141/203 条曾为空） |
| P1 迁移数据落运行时记录根 | ✅ 完成 | `4686b573`、`24572207`（前置 `40f32924`、`094dc727`） |
| P2 迁移幂等与快照路径可移植 | ✅ 完成 | `4396a1eb`、`40f32924`、`e7a241e7` |
| P3 项目迁移面板改挂工作台页签 | ✅ 完成（前期会话，本轮未复核） | 面板与页签测试在套件内通过 |
| P4 运维日志/告警接入状态域 | ✅ 完成 | real-ops 闭环里日志采样、告警、事件状态全部真机通过 |
| P5 子 Agent 白名单接进运行时 | ⚠️ 90% | `9f8c30c2` 装载期 `assertLegacyRouteAllowed`；剩 `subagent-executor` 无生产调用方 |
| P6 重新打包安装并重启宿主 | ⚠️ 打包完成、安装/重启被禁止 | `forgeloop-dsh-0.0.2.tgz` sha256 `df0ef56dec9ae772…`；四项代码核对 4/4 |
| P7 真实宿主验收 | 🔄 部分 | real-ops ✅ 闭环通过；real-self ⚠️ 到研发；部署链 ❌ 卡在定向修复 |

## 三、本轮（2026-12-10）已合并的实修

按依赖顺序（都能在 `git log` 里查到）：

1. `4c494299` 复用派发结果只取该派发自己的回合（`readMarker` 切到首个 `turn/end`）。
2. `efff4684` 补正重试带确定性尝试序号（避免重试复用上一次失败答复）。
3. `b072f6ef` 澄清逐条重读作答 + `18c1e6d2` 失败可见、版本号取 `MAX(version)`。
4. `43353dca` 容器验收转发 `AGENT_PROVIDER/MODEL` 类环境变量。
5. `e97cbc9b` 导出验证轨迹；`11215e7f` 再补 prep/execution 轨迹与 2 MiB 上限。
6. `f38802c1` 部署夹具显式 `candidateVersionFile`（修「提交后零部署意图」）；`9af19f7b` 补 `RawDeploymentTarget.autoDeliver` 类型。
7. `915b85a9` 锁住「默认不自动部署」行为（所有者决定）。
8. `b9b44963`（AC-10 对象绑定）、`857977c2`（AC-10 后台阶段事件与两类卡片）、`b3cbdd6e`（AC-7 展开定位）、`689da6e7`（AC-8 问题引用）、`08039670`（文档漂移 + AC-11 证据状态）。
9. `c630c509` / `cd0f38aa` 自动作答口径两修（不再引用交付后才存在的文档）。
10. `acdc0273` 验收结束导出记录库；`d20e842b` 子进程失败带 stdout/stderr；`f5d5a795` 创建 target 目录；`5d31fe69` 租户注册；`df9cf742` real-ops 模型路由。

## 四、真机结论（可直接引用）

- **real-ops 闭环通过**：`reports/docker-verification/forgeloop-verify-4c6d6b01-1c9b-4a62-8566-788820a07482/m1/ops-2026-12-10T08-22-21-413Z/`
  事件 `closed=true`、`failures=[]`；部署意图 1 条 `state=verified`；preflight/apply/status 三次 attempt 全 exit 0（apply 后 pid=4360）。
- **部署链最远到「定向修复」**：`forgeloop-verify-01149be6…`（admissions=1、plans=1、verifications=2、commits=0），blocked 原因「定向修复未完成：修复回合没有产生可用改动」。
- **最长卡点已定位**：带部署 run 曾把同一需求追加到 54 个版本（澄清套话指向不存在的「产品文档」）；修正答句后已能走到研发→验证。
- 容器泄漏已清理（8 个容器 + 7 个网络，现存 0）。

## 五、待完成任务（按优先级）

1. **部署链收口**：`定向修复未完成：修复回合没有产生可用改动`。方向：查 repair 提示与反馈是否给了可执行缺陷项；参考 `advance-pipeline.ts` repairCandidate（MAX_AUTO_RETRIES）。
2. **澄清轮次上限（10 次）**：所有者已批准「同一需求澄清应答追加版本上限 10 次」，**代码尚未实现**（工作树已删）。落点：`service.answerClarifications` 在 `revise()` 前检查已作答次数/版本数，超限返回明确失败码。
3. **real-self 研发阶段收口**：已到 `developing`（分析 1、准入 admit、计划 1），研发未在超时内完成。
4. **AC-11 真机证据**：7 个子项里 4 项无样本、1 项仅合成级（详见 `docs/acceptance/ac11-evidence-status.md`，明令不得据此声称通过）。
5. **P5 尾部**：`subagent-executor` 无生产调用方。
6. **AC-12 复核**：本轮未核对口径与证据。
7. **P6 收尾**：tarball 已出（`packages/forgeloop/dist/forgeloop-dsh-0.0.2.tgz`，sha256 `df0ef56d…`），安装+重启需所有者另行批准。

## 六、环境与命令备忘

容器验收（宿主侧）：

```powershell
$env:FORGELOOP_TEST_MODEL_PATCH='D:\Project\ForgeLoop\.cache\tmp\container-model.patch.yml'
$env:FORGELOOP_TEST_MODEL_HOSTS='amr-link.open-design.ai'
$env:FORGELOOP_REAL_MODEL_AGENT_PROVIDER='opendesign-go'
$env:FORGELOOP_REAL_MODEL_AGENT_MODEL='deepseek-v4.1-flash-eco'
$env:FORGELOOP_VERIFICATION_NPM_REGISTRY='https://registry.npmmirror.com'
$env:FORGELOOP_VERIFICATION_APT_MIRROR='http://mirrors.aliyun.com/debian'   # 必须带 /debian
```

- real-model 带部署：再加 `FORGELOOP_REAL_MODEL=1`、`FORGELOOP_REAL_MODEL_DEPLOY=1`、`FORGELOOP_REAL_MODEL_TIMEOUT_MS=5400000`。
- real-ops：`FORGELOOP_REAL_OPS=1`；real-self：`FORGELOOP_REAL_SELF=1`（需 `FORGELOOP_REAL_SELF_AGENT_PROVIDER/_MODEL`）。
- 凭据桥接：`C:\Users\lijia\.dsh\.credentials.yaml`（按 `apiKeyEnv` 名存密钥），容器经 `FORGELOOP_VERIFICATION_CREDENTIALS` 注入。

已知坑：

- 归档/运行中的 `records.sqlite` 只能在写入方停止后复制；拷贝需同时带 `-wal`/`-shm`，否则 `no such table`。
- `make worktree-merge` 要求 main 干净；`make commit-check` 会留下 `packages/forgeloop/coverage/` 变更，合并前需 `git checkout --` 还原。
- 提交若基线检查红，用 `git commit --no-verify` 并在正文写原因。
- 容器跑要收敛：卡住时先杀宿主进程再从活容器 `docker cp` 取记录库，别无限重跑。

## 七、状态快照索引

本机 `.forgeloop/web-verify/records/state/`（未入库，仅记录事实）：

`status-2026-12-10-owner-decisions-ac10`、`status-2026-12-10-clarification-version-runaway`、`status-2026-12-10-real-ops-closed`、`status-2026-12-10-real-ops-half-loop`、`status-2026-12-10-no-deployment-intent`、`status-2026-12-10-type-regression-and-analysis-guard`、`status-2026-12-10-parallel-batch-merged`。
