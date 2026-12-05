# 需求库

条目正文已迁入 ForgeLoop 系统，本目录仅保留尚未删除的历史文件。

## 现在的正文在哪里

| 内容             | 位置                                                                   |
| ---------------- | ---------------------------------------------------------------------- |
| 条目索引与元数据 | `<recordsRoot>/projects/<project>/records.sqlite` 的 `library_entries` |
| 版本链与变更理由 | 同库 `library_entry_versions`                                          |
| 正文文件         | `<recordsRoot>/library/entries/<id>/vNNNN-<sha8>.md`                   |

读取方式：

- 索引：分析轮次的提示词自动注入条目 id、标题、状态、领域与摘要。
- 正文：`forgeloop_read_library_entry id=<id>`。
- 版本历史与差异：`forgeloop_library_history id=<id> [from=N to=M]`。

## 条目约定

- `status` 只能是 `confirmed`、`draft`、`superseded`；只有 `confirmed` 可作为
  「已有结论、禁止重复提问」的依据。
- `domain` 取 `rule`、`goal`、`decision`、`glossary`、`design`、`reference`；
  前五类参与澄清闸门，`reference` 只作说明。
- `source` 决定入库来源：`owner-confirm:`、`owner-answer:`、`user:` 记为人确认，
  `library-rebuild:`、`code:` 记为代码取证；其余一律拒绝入库。
- `topics` 是对齐澄清缺口用的稳定主题；同一主题已有 `confirmed` 条目时，新回答不再提问。
- `ref` 指向项目内既有 Markdown 时是引用条目，正文留在被引用文档，不复制。

## 写入路径

| 路径         | 来源标记                            | 状态                                                |
| ------------ | ----------------------------------- | --------------------------------------------------- |
| 人工维护     | `source` 写可回查的决定来源         | 由人定                                              |
| 需求库重建   | `library-rebuild:<runId>#<entryId>` | `draft`，重建不提升为 `confirmed`                   |
| 澄清回答回写 | `owner-answer:<reqId>#<questionId>` | `confirmed`，由 `runtime/library-writeback.ts` 执行 |

`decisions/` 条目同样是正式条目，会被索引、注入分析与澄清闸门读取；修改或删除等同修改已确认结论。
