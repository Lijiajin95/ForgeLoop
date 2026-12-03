<!-- library
{
  "id": "rules.analysis-source-verification",
  "title": "分析引用的来源必须可核验",
  "status": "draft",
  "topics": [
    "analysis.source",
    "requirement.quote",
    "project.convention",
    "external.material",
    "verification"
  ],
  "summary": "分析引用的用户需求原文须逐字出现在需求版本中，项目约定须有对应 Markdown 文档，外部材料须为 http(s) URL；无法核验则拒绝。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#rules.analysis-source-verification",
  "updatedAt": "2026-12-01"
}
-->

# 分析引用的来源必须可核验

## 业务目标

防止分析引用不存在的需求、约定或不可定位的外部材料。

## 用户与角色

- 分析服务
- 需求提出者
- 审查者

## 触发与前提

分析结果包含用户需求原文、项目约定或外部材料引用

## 预期行为

系统逐项核验来源：需求引文与需求版本逐字比对，项目约定查找对应 Markdown 文档，外部材料校验为 http(s) URL；任一项不满足即拒绝该引用。

## 业务规则

- 用户需求引文必须逐字出现在需求版本中
- 项目约定必须对应实际存在的 Markdown 文档
- 外部材料必须是 http(s) URL

## 例外与边界

- 需求来源在需求版本中找不到时拒绝
- 项目约定缺少对应 Markdown 文档时拒绝
- 外部材料不是 http(s) URL 时拒绝

## 可观察验收

- 引用不存在的用户需求原文会被拒绝
- 引用不存在的项目约定 Markdown 文档会被拒绝
- 非 http(s) 的外部材料引用不会被接受

## 适用范围与版本

分析结果中的来源引用，2026-11 版本

## 业务归属与知识类型

analysis.source-verification · rule

## 证据

- [EV-667e02f76404] [acceptance] packages/forgeloop/tests/analysis-spec-verification.test.ts · L114 · 2026-11-30 · sha256:071afb61a72d3f75d82b6af135e92833
  摘录：accepts a user requirement quote that appears verbatim in the requirement text
- [EV-ca19256a9efe] [acceptance] packages/forgeloop/tests/analysis-spec-verification.test.ts · L124 · 2026-11-30 · sha256:e58fe4bf4409e43565d7c04c519c61de
  摘录：rejects a user requirement source that cannot be found in the requirement versions
- [EV-fb368f483562] [acceptance] packages/forgeloop/tests/analysis-spec-verification.test.ts · L141 · 2026-11-30 · sha256:4190dc291c891b4e689c25b0828221a5
  摘录：accepts a project convention only when the Markdown document exists
- [EV-76e48fe15638] [acceptance] packages/forgeloop/tests/analysis-spec-verification.test.ts · L181 · 2026-11-30 · sha256:eb00e4fd6e03705db7ace9325e715f61
  摘录：requires external material to be an http(s) URL

## 证据缺口与待澄清

- 项目约定的 Markdown 文档路径范围未说明
- 外部 URL 是否必须在线可访问未说明
