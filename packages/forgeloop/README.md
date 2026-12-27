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

在天工的「需求」页输入任务 ID 或目标，打开所属需求，从研发阶段或「前后序」查看任务详情、执行过程和变更记录。在「架构」页选择提交，可查看架构演进与交付证据。「项目资料」中的「工程检查」打开同一个测试标签页。对比覆盖率时，请选择统计口径一致的快照。

项目数据库位于 `<recordsRoot>/projects/<project>/records.sqlite`。分类、项目文档和附件位于同一项目的 `documents/`。版本正文和状态快照还使用记录根下的 `library/entries/` 和 `state/`。迁移时使用文档备份工具，单独复制 SQLite 会遗漏文件。

## 操作边界

受控提交需要在 profile 的 `autonomy.commitCheckCommand` 中配置项目检查命令。未配置时提交会被拒绝。发布和部署需要单独授权。ForgeLoop 自身的部署与运维资料可按 ID 查询 `ops.deployment` 和 `ops.ops-agent`，使用前核对条目状态及当前配置。
