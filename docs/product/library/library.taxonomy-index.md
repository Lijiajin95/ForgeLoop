<!-- library
{
  "id": "library.taxonomy-index",
  "title": "需求库条目按项目分类索引归属",
  "status": "draft",
  "topics": [
    "library.taxonomy",
    "library.index",
    "knowledge.type",
    "cross.domain.reference"
  ],
  "summary": "需求库按项目、业务域、子主题与条目的层级建立稳定分类索引，条目映射业务域、知识类型与跨域引用，发布后更新索引。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#library.taxonomy-index",
  "updatedAt": "2026-12-01"
}
-->

# 需求库条目按项目分类索引归属

## 业务目标

让需求库条目可稳定归属、可跨域引用并避免重复归类。

## 用户与角色

- 需求库维护者
- 重建 Agent
- 查看需求库的用户

## 触发与前提

重建需求库或为条目确定分类归属时

## 预期行为

系统优先沿用已有索引节点，无索引时首次从材料归纳；校验两级目录、别名冲突、未知归属与跨域引用；待归类按条目身份报告；发布后更新索引；显示名称变化不影响条目身份与节点回查。

## 业务规则

- 分类最多两级：业务域与子主题。
- 节点具有稳定身份、显示名称、适用范围与别名。
- 条目映射到业务域或子主题、知识类型与跨域引用。
- 别名冲突、未知归属与非法跨域引用必须校验并报告。
- 待归类条目按条目身份报告，不强行归类。
- 发布后更新索引；改显示名称不影响条目身份与节点回查。

## 例外与边界

- 无分类索引时首次从材料归纳节点，而不是拒绝重建。
- 无法归类的条目进入待归类清单并按条目身份报告。

## 可观察验收

- 重建后可按业务域与子主题查到条目，并看到待归类清单。
- 修改节点显示名称后，条目身份与节点回查结果不变。

## 适用范围与版本

需求库分类与分域重建，2026-11 版本

## 业务归属与知识类型

library · rule

## 证据

- [EV-8b6ea46cc86f] [git] 2ee0532f6c5e059c30987a3b705b498f0111d1a3 · CONTEXT.md, docs/development/architecture.md, docs/verification/status.md, packages/forgeloop/src/domain/library-rebuild.ts, packages/forgeloop/src/domain/library-taxonomy.ts · 2026-11-25 · sha256:6ad16da64c85376c274d934ebacd19ac
  摘录：两级目录校验、别名冲突、未知归属与跨域引用校验；待归类按条目 ID 报告

## 证据缺口与待澄清

- 待归类条目的复核责任人与复核时限，材料未说明。
