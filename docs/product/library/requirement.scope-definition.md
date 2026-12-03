<!-- library
{
  "id": "requirement.scope-definition",
  "title": "需求说明必须包含范围",
  "status": "draft",
  "topics": [
    "requirement.scope",
    "requirement.definition",
    "change.impact",
    "analysis.freshness"
  ],
  "summary": "需求说明需同时给出目标、范围与非目标；范围为空数组合法，范围变化即判定分析失效，并在影响比较中列出范围。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#requirement.scope-definition",
  "updatedAt": "2026-12-01"
}
-->

# 需求说明必须包含范围

## 业务目标

让需求边界可核对，避免只写目标与非目标而缺少本次要做的范围。

## 用户与角色

- 需求提交者
- 需求分析者
- 需求评审者

## 触发与前提

创建或修订需求说明；比较需求变更影响时

## 预期行为

系统把范围作为需求说明的组成部分解析、存储并展示；变更影响比较纳入范围，范围变化即使其他内容不变也判定分析结果无效。

## 业务规则

- 需求说明包含目标、范围与非目标三部分。
- 范围是字符串数组，描述本次要做的边界与对象；空数组合法。
- 变更影响比较必须包含范围；只有范围变化也判定分析结果无效并列出范围。

## 例外与边界

- 范围为空数组时不拒绝，也不视为缺少该字段。

## 可观察验收

- 需求详情与节点视图能看到范围条目。
- 仅修改范围后，影响比较结果显示分析结果无效，并列出范围。

## 适用范围与版本

需求说明的创建与修订，2026-11 版本

## 业务归属与知识类型

requirement · rule
跨域引用：analysis

## 证据

- [EV-d6a9f07c02db] [git] 112e9d23cf0513f235513e1aa54cbe63150c692f · CONTEXT.md, docs/development/architecture.md, docs/verification/status.md, packages/forgeloop/client.js, packages/forgeloop/src/domain/requirement.ts · 2026-11-25 · sha256:4c8939e82d74d998d1f11acbbfd00ee7
  摘录：交付标准要求需求说明包含目标、范围与非目标；此前只有目标与 non_goals。

## 证据缺口与待澄清

- 仅非目标内容变化是否同样判定分析失效，材料未说明。
