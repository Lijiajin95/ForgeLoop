export const LIBRARY_REBUILD_PROMPT_VERSION = 'library-rebuild-v2'

export interface LibraryRebuildPromptInput {
  readonly materials: ReadonlyArray<{
    readonly evidenceId: string
    readonly kind: string
    readonly ref: string
    readonly locator: string
    readonly time: string
    readonly digest?: string
    readonly text: string
  }>
  readonly libraryIndex: string
  readonly taxonomyText?: string
  readonly batch: number
  readonly batches: number
}

export function libraryRebuildPrompt(input: LibraryRebuildPromptInput): string {
  const materials = input.materials
    .map((material) => {
      const lines = [
        `### [${material.evidenceId}] [${material.kind}]`,
        `ref: ${material.ref}`,
        `locator: ${material.locator}`,
      ]
      if (material.time) lines.push(`time: ${material.time}`)
      if (material.digest !== undefined && material.digest !== '') {
        lines.push(`digest: ${material.digest}`)
      }
      lines.push('', material.text)
      return lines.join('\n')
    })
    .join('\n\n')
  return `你是 ForgeLoop 的产品 Agent。你要从下面的项目证据里提炼可直接进入需求库的业务规则，供后续需求分析引用。输出会被程序解析、校验并写成 draft 条目；不要向用户提问，也不要声称已经得到所有者确认。

可用证据（批次 ${input.batch}/${input.batches}；只允许引用这些材料；evidence 字段必须逐字复制下面的 ref、locator、time、digest）：
${materials || '（本批次没有可用证据）'}

现有需求库索引（用于避免重复；confirmed 条目不要改写）：
${input.libraryIndex || '（库为空）'}

现有业务分类目录（有目录时沿用节点 id，不要改名；没有就按产品说明归纳）：
${input.taxonomyText === undefined || input.taxonomyText === '' ? '（尚无分类目录，请从本轮材料归纳）' : input.taxonomyText}

请只输出一个 JSON 对象，不要输出 <｜｜DSML｜｜>、工具调用标记、代码围栏或分析过程：
{
  "taxonomy_nodes": [
    {
      "id": "稳定节点 id，例如 orders 或 orders.cancel",
      "name": "业务域或子主题的显示名称",
      "parent": "空串表示业务域；子主题填写所属业务域 id",
      "scope": "这个域覆盖的业务范围",
      "aliases": ["可选别名"]
    }
  ],
  "candidates": [
    {
      "id": "稳定身份，小写字母/数字/点/下划线/连字符，例如 rules.cancel-shipped-order",
      "domain": "归属节点 id，或 unclassified；有目录时优先用现有节点",
      "type": "goal、rule、constraint、decision、glossary、data 或 metric",
      "cross_refs": ["需要跨域引用时的其他节点 id"],
      "title": "一条业务规则或目标的短标题",
      "topics": ["与规则对应的主题，2-6 个"],
      "summary": "不超过 240 字，一句话说清规则",
      "scope": "适用范围与版本，例如“已发货订单，2026-11 版本”；不确定写“适用范围待确认”",
      "goal": "这条规则服务的业务目标",
      "actors": ["谁发起、谁受影响"],
      "trigger": "什么条件或操作触发",
      "behavior": "系统应当表现出的业务行为",
      "rules": ["必须成立的业务约束"],
      "exceptions": ["异常、边界与拒绝路径"],
      "acceptance": ["用户可观察或可核对的验收条件，至少一条"],
      "evidence": [
        { "evidence_id": "证据列表开头的 EV- 编号，必须逐字来自本批材料", "kind": "doc、acceptance、git 或 source", "ref": "材料 ref 行的值，逐字复制，不要合并其他字段", "locator": "材料 locator 行的值，逐字复制，不要改写", "time": "材料 time 行的值；没有 time 行就填空串", "digest": "材料 digest 行的值；没有 digest 行就填空串", "excerpt": "从材料正文逐字摘录的 8-400 字原文" }
      ],
      "confidence": "low、medium 或 high",
      "gaps": ["证据无法确定的事项；没有就留空数组"]
    }
  ]
}

规则：
- 每条候选只描述一条可独立复核的业务规则或目标；证据不足时输出 {"candidates": []}，不要编造。
- 每条候选至少引用一条上面列出的证据：evidence_id 必须对应本批材料；ref、locator 必须逐字复制材料对应行，不要合并或改写；digest 有则逐字复制；excerpt 必须逐字摘自材料正文。没有可核对证据时输出空候选，不要用推测补位。验收至少一条且是用户可观察的结果。
- 用产品需求说明的表达：业务目标、角色、触发、预期行为、规则、例外与边界、可观察验收；不要写要改哪个文件、用什么库、怎么实现。
- 不写测试数字、提交数、覆盖率、版本号或耗时；不把“已实现”写成“已确认”，也不要以所有者口吻作决定。
- 现有索引已覆盖的规则不要重复生成；同主题规则发生变化时用新的 id，不要覆盖 confirmed 条目。
- 每个候选只给一个主要归属 domain；无法确定归属时写 unclassified 并说明缺口，不要硬塞进不相关域。
- 有分类目录时只使用已有节点 id；没有目录时从产品说明、用户任务或可定位业务入口归纳，节点最多两级。
- 知识类型按内容选择：目标 goal、行为规则 rule、约束 constraint、决策 decision、术语与数据口径 glossary、数据要求 data、指标口径 metric。
- 只输出 JSON，不要输出工具调用标记、代码围栏或分析过程。`
}
