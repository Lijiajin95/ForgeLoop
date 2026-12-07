/** 单一对话入口的分流形状：只判断消息本身，业务写入仍由调用方按会话状态决定。 */

export type DialogueShape = 'query' | 'discussion' | 'handover' | 'statement' | 'compound'

export interface DialogueIntent {
  readonly shape: DialogueShape
  /** 本轮是否可能建立正式需求；澄清答复写入由调用方另行判定。 */
  readonly write: boolean
  /** 面向用户的简短说明，不构成授权或验收。 */
  readonly reason: string
}

const CLAUSE_SPLIT = /[。！!？?；;，,、\n]/u
const QUESTION_MARK = /[？?]/u
const INTERROGATIVE =
  /(?:为什么|为何|怎么|怎样|如何|哪|谁|是否|有没有|有多少|多少|什么|是不是|能不能|可不可以|多久|几[个条项次天])/u
const QUERY_LEAD = /^\s*(?:查询|查一下|查查|看一下|看看|告诉我|显示|列出|帮我查|确认一下)\s*/u
const DISCUSSION_LEAD = /^\s*(?:先|我们)?\s*(?:讨论|评估|说说|聊聊|谈谈|比较一下|建议)\s*/u
const PLAN_REQUEST =
  /(?:先|只|暂)\s*(?:给|出|做|写)\s*(?:我们|我)?\s*(?:个|一个|份)?\s*(?:方案|草案|设想|建议|想法)|暂不实现|先不实现|先不要实现|只出方案|不要实现|先别实现/u
const HANDOVER_ACTION =
  /(?:改成|改为|新增|添加|增加|实现|修复|优化|重构|接入|支持|删除|去掉|移除|迁移|拆分|合并|导出|导入|替换|调整|扩展|修|改|做|整)/u
const HANDOVER_TARGET_ACTION =
  /(?:改成|改为|新增|添加|增加|实现|修复|优化|加|修|改|做|换|删|处理|整理|合并|拆分|迁移|替换|调整|扩展|接入|支持)/u
const HANDOVER_VERB_LEAD =
  /^\s*(?:请|麻烦|帮我|帮忙|需要你|请你)?\s*(?:新增|添加|增加|实现|修复|优化|重构|接入|删除|移除|迁移|拆分|合并|导出|导入|替换|调整|扩展|支持)/u
const HANDOVER_EXPLICIT =
  /(?:按刚才|按上面|按这个范围|按确认的|照这个|就这么做|开始做|现在做|直接做|交给你|交办|开工|按方案做)/u
const HANDOVER_TARGET = /^\s*(?:请|麻烦|帮我|帮忙|需要你|请你)?\s*(?:把|将|给|在|对|从|为)/u
const HANDOVER_IMPERATIVE = /^\s*(?:请|麻烦|帮我|帮忙|需要你|请你)\s*(?:把|将|给|在|对|从|为)?/u
/** 动词直接开头的短指令：剥离连接词后「加一个筛选」「导出一份报表」这类仍是交办。 */
const HANDOVER_BARE_LEAD =
  /^\s*(?:新增|添加|增加|实现|修复|优化|重构|接入|删除|移除|迁移|拆分|合并|导出|导入|替换|调整|扩展|支持|加|改|做|修|删)\s*[^。！？?]*$/u
const DEFECT_REPORT =
  /(?:总是失败|总是报错|无法|不能|卡住|卡了|打不开|白屏|闪退|崩溃|报错|异常|失效|不生效|不起作用|丢数据|不一致|超时|挂了|乱了|错乱|重复|丢失)/u
const FEATURE_WISH = /(?:希望|想要|需要|应该|能不能|可以)加|希望支持|想要|需要支持/u
const NEGATED_ACTION =
  /(?:不要|不用|别|无需|先不|暂不|先别|暂时不|不能|不该)\s*(?:改|动|实现|做|碰|新增|删除|调整|修)/u
const QUOTED = /[“"「『][^”"」』]{2,}[”"」』]/u
const AMBIGUOUS_ACTION =
  /^(?:这|那|它|这件事|那个).*(?:弄|搞|整|处理|安排)(?:一下|下|吧)?\s*[。.!！]?\s*$/u

type ClauseKind = 'query' | 'discussion' | 'handover' | 'statement'

function clausesOf(text: string): string[] {
  return text
    .split(CLAUSE_SPLIT)
    .map((part) => part.trim())
    .filter(Boolean)
}

function isQuery(clause: string): boolean {
  return QUESTION_MARK.test(clause) || INTERROGATIVE.test(clause) || QUERY_LEAD.test(clause)
}

function isDiscussion(clause: string): boolean {
  return PLAN_REQUEST.test(clause) || DISCUSSION_LEAD.test(clause)
}

function isHandover(clause: string): boolean {
  if (NEGATED_ACTION.test(clause)) return false
  if (HANDOVER_EXPLICIT.test(clause)) return true
  if (isQuery(clause)) return false
  if (DEFECT_REPORT.test(clause)) return true
  if (HANDOVER_TARGET.test(clause) && HANDOVER_TARGET_ACTION.test(clause)) return true
  if (HANDOVER_VERB_LEAD.test(clause)) return true
  if (HANDOVER_IMPERATIVE.test(clause) && HANDOVER_ACTION.test(clause)) return true
  if (HANDOVER_BARE_LEAD.test(clause)) return true
  return FEATURE_WISH.test(clause)
}

/** 复合消息的连接词落在子句开头，判定前先剥掉，否则交办动词不在句首就漏判。 */
const CLAUSE_LEAD_FILLER =
  /^\s*(?:(?:然后|接着|随后|另外|以及|并且)+|再|并|还|同时)\s*/u

function stripLeadFiller(clause: string): string {
  let current = clause
  for (let guard = 0; guard < 4; guard += 1) {
    const next = current.replace(CLAUSE_LEAD_FILLER, '')
    if (next === current) break
    current = next
  }
  return current
}

function clauseKind(clause: string): ClauseKind {
  const stripped = stripLeadFiller(clause)
  if (isQuery(clause) || isQuery(stripped)) return 'query'
  if (isHandover(clause) || isHandover(stripped)) return 'handover'
  if (isDiscussion(clause) || isDiscussion(stripped)) return 'discussion'
  return 'statement'
}

export function classifyDialogue(text: string): DialogueIntent {
  const trimmed = text.trim()
  if (!trimmed) {
    return { shape: 'statement', write: false, reason: '输入没有可处理的内容' }
  }
  const unquoted = QUOTED.test(trimmed) ? trimmed.replace(QUOTED, '') : trimmed
  const kinds = new Set(clausesOf(unquoted).map(clauseKind))
  if (kinds.has('handover')) {
    return kinds.size > 1
      ? { shape: 'compound', write: true, reason: '本轮包含交办内容；其余部分只作对话处理' }
      : { shape: 'handover', write: true, reason: '检测到明确交办' }
  }
  if (kinds.has('discussion')) {
    return { shape: 'discussion', write: false, reason: '本轮按讨论处理，不产生需求受理' }
  }
  if (kinds.has('query') && kinds.has('statement')) {
    return { shape: 'compound', write: false, reason: '本轮同时包含陈述与查询' }
  }
  if (kinds.has('query')) {
    return { shape: 'query', write: false, reason: '本轮按查询处理，不产生需求受理' }
  }
  if (AMBIGUOUS_ACTION.test(trimmed)) {
    return {
      shape: 'statement',
      write: false,
      reason: '交办对象或范围不足以唯一确定，请确认需要改动的一点',
    }
  }
  return { shape: 'statement', write: false, reason: '本轮按普通对话处理' }
}

/** 一轮复合消息里可独立处理的部分：陈述可绑定开放问题，查询走只读查证，交办才受理。 */
export interface DialoguePart {
  readonly kind: ClauseKind
  readonly text: string
}

export function dialogueParts(text: string): DialoguePart[] {
  const trimmed = text.trim()
  const unquoted = QUOTED.test(trimmed) ? trimmed.replace(QUOTED, '') : trimmed
  return clausesOf(unquoted).map((clause) => ({ kind: clauseKind(clause), text: clause }))
}
