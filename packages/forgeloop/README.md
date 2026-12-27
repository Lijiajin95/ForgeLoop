# forgeloop-dsh

ForgeLoop connects project requirements, development sessions, verification evidence and controlled delivery inside DeepSeek Harness.

## 安装

使用与包清单中 `engines` 兼容的 Node.js 和 DSH。在源码仓库用 `just package` 生成候选包，或使用已有的受信任安装包。将下列变量设为目标 profile 名和本地 tarball 绝对路径。

```sh
dsh plugin --profile "$PROFILE" add "$TARBALL"
dsh --profile "$PROFILE" --dump-config
```

确认配置中出现 `forgeloop-dsh`。在该 profile 的 `cordis.patch.yml` 对应插件项配置 `recordsRoot`、`project`、`projectPath`、`owner` 和 `agent.provider`、`agent.model`。为记录根选择源码仓库外的持久目录。凭据由宿主管理。

## 打开工作区

在 DSH Web 中打开项目工作区，创建「ForgeLoop 业务会话」并输入需求或问题。使用天工查看需求库、待处理事项和验证证据。有工作区服务时，工具和看板按会话对应的工作区读取记录。没有工作区服务的 headless profile 使用配置的单个项目。

项目数据库位于 `<recordsRoot>/projects/<project>/records.sqlite`。分类、项目文档和附件位于同一项目的 `documents/`。版本正文和状态快照还使用记录根下的 `library/entries/` 和 `state/`。迁移时使用文档备份工具，单独复制 SQLite 会遗漏文件。

天工提供「需求」和「架构」两个一级入口。「项目资料」可打开需求库、工程检查和项目维护与运维。

宽屏从左侧需求列表选择，窄屏使用同一筛选条件下的下拉选择。「待澄清」按需求状态筛选，不代表当前用户有决定权限。需要处理的事项按事项身份分别列出。可从需求摘要直接打开验证记录，再从产物打开所属任务的测试与审查，查看原始测试日志与证据身份；安装与部署另行核对。用任务编号或目标搜索所属需求，在研发阶段、详情的「前后序」或待办进入任务，查看依赖、执行记录与验证证据。

## 操作边界

受控提交需要在 profile 的 `autonomy.commitCheckCommand` 中配置项目检查命令。未配置时提交会被拒绝。发布和部署需要单独授权。ForgeLoop 自身的部署与运维资料可按 ID 查询 `ops.deployment` 和 `ops.ops-agent`，使用前核对条目状态及当前配置。
