# 需求库

本目录是产品级背景条目：产品目标、术语、已确认决策与指标口径。每个条目是 Markdown +
顶部 `<!-- library {...} -->` JSON 头，运行时扫描并建立索引；分析时注入 L0 索引，
需要正文时由产品 Agent 用 `forgeloop_read_library_entry` 按 id 读取。

- 本 README 没有条目头，扫描时会跳过（只留 warning）。
- `status` 只能是 `confirmed`、`draft`、`superseded`；只有 `confirmed` 可以作为
  “已有结论、禁止重复提问”的依据。
- `ref` 指向项目内既有 Markdown 时是引用条目，正文留在被引用文档，不复制。
- `topics` 是对齐澄清缺口用的稳定主题；同一主题已有 `confirmed` 条目时，新回答不会再提问。
- 三条进入本目录的路径：
  1. **人工维护**：直接新增或修订条目文件，`source` 写可回查的决定来源。
  2. **需求库重建**：`forgeloop` 产品页重建写入 `draft` 条目，`source` 形如
     `library-rebuild:<runId>#<entryId>`；重建不会把 `draft` 提升为 `confirmed`。
  3. **澄清回答自动回写**：回答当前版本的库缺口后，运行时把该回答写成
     `docs/product/library/decisions/<decisionId>.md` 条目（该目录在首次写入时才创建），
     `status: confirmed`、`source: owner-answer:<reqId>#<questionId>`。
     这一步由 `runtime/library-writeback.ts` 的 `writeAnswerDecisions` 执行；主题已被 `confirmed`
     命中时跳过并记录原因，不覆盖人工条目。
- `decisions/` 条目同样是正式条目，会被索引、注入分析与澄清闸门读取；修改或删除它们等同于修改已确认结论。
- 澄清回答随需求与版本保存。适用于后续需求的已确认决定通过项目的受控发布进入需求库。
