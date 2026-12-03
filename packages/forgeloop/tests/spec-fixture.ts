/**
 * 测试夹具适配：把既有用例里“只有目标/场景/验收字符串”的分析载荷补成
 * 结构化业务要点，使测试继续验证原业务流程，而不是每个测试重复手写规格。
 *
 * 这里只服务测试；生产解析不会从旧字符串反推业务要点，也不允许无依据补造。
 */

type Json = Record<string, unknown>

function parse(raw: string): Json | null {
  try {
    const value: unknown = JSON.parse(raw)
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
    return value as Json
  } catch {
    return null
  }
}

function isJson(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function textOf(value: unknown, fallback: string): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value)
  }
  return fallback
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    : []
}

/** 给无结构化规格的需求分析补一个可验证的要点与验收。 */
export function withStructuredSpec(raw: string): string {
  const data = parse(raw)
  if (!data) return raw
  if (data['business_points'] !== undefined) return raw
  if (data['input_kind'] === 'problem') return raw
  const criteria = strings(data['acceptance_criteria'])
  if (criteria.length === 0) return raw
  const scenarios = strings(data['scenarios'])
  const rules = strings(data['business_rules'])
  const exceptions = strings(data['exceptions'])
  return JSON.stringify({
    ...data,
    business_points: [
      {
        id: 'BP-1',
        basis: 'user_requirement',
        source: '需求原文（测试夹具）',
        actor: '业务用户',
        trigger: '使用该能力时',
        behavior: textOf(data['goal'], '需求目标'),
        rules,
        exceptions:
          exceptions.length > 0
            ? { status: 'assessed', items: exceptions, reason: '' }
            : { status: 'not_applicable', items: [], reason: '测试夹具未声明额外异常路径' },
      },
    ],
    acceptance_criteria: criteria.map((text, index) => ({
      id: `AC-${index + 1}`,
      point_ids: ['BP-1'],
      given: scenarios[0] ?? '前置条件满足',
      when: '执行需求描述的操作',
      then: text,
    })),
    assumptions: [],
  })
}

/** 给任务包补 covers，使结构化分析下的覆盖校验可通过。 */
export function withStructuredPlan(raw: string): string {
  const data = parse(raw)
  if (!data) return raw
  const tasks = data['tasks']
  if (!Array.isArray(tasks)) return raw
  return JSON.stringify({
    ...data,
    tasks: tasks.map((item: unknown) =>
      isJson(item) && item['covers'] === undefined ? { ...item, covers: ['BP-1'] } : item,
    ),
  })
}

/** 给测试方案/报告的 scenarios 或 verification_plan 补编号引用。 */
export function withStructuredVerificationPlan(raw: string): string {
  const data = parse(raw)
  if (!data) return raw
  const withIds = (items: unknown): unknown => {
    if (!Array.isArray(items)) return items
    return items.map((item: unknown) =>
      isJson(item)
        ? {
            ...item,
            point_ids: item['point_ids'] ?? ['BP-1'],
            acceptance_ids: item['acceptance_ids'] ?? ['AC-1'],
          }
        : item,
    )
  }
  return JSON.stringify({
    ...data,
    ...(data['scenarios'] === undefined ? {} : { scenarios: withIds(data['scenarios']) }),
    ...(data['verification_plan'] === undefined
      ? {}
      : { verification_plan: withIds(data['verification_plan']) }),
  })
}

/** 给业务终审报告补业务要点结果；证据沿用首条场景/验收的实际命令记录。 */
export function withStructuredBusinessReview(raw: string): string {
  const data = parse(raw)
  if (!data || data['points'] !== undefined) return raw
  const first: unknown = Array.isArray(data['scenarios'])
    ? data['scenarios'][0]
    : Array.isArray(data['acceptance'])
      ? data['acceptance'][0]
      : undefined
  if (!isJson(first)) return raw
  const item = first
  const acceptance: unknown = Array.isArray(data['acceptance'])
    ? data['acceptance'].map((entry: unknown) =>
        isJson(entry) && entry['id'] === undefined ? { ...entry, id: 'AC-1' } : entry,
      )
    : data['acceptance']
  return JSON.stringify({
    ...data,
    ...(acceptance === undefined ? {} : { acceptance }),
    points: [
      {
        id: 'BP-1',
        status: item['status'] ?? (data['verdict'] === 'pass' ? 'pass' : 'fail'),
        evidence: item['evidence'] ?? '',
        commands: Array.isArray(item['commands']) ? item['commands'] : [],
      },
    ],
  })
}
export function structuredSpecOf(value: Json): string {
  return withStructuredSpec(JSON.stringify(value))
}

export function structuredPlanOf(value: Json): string {
  return withStructuredPlan(JSON.stringify(value))
}

export function structuredVerificationOf(value: Json): string {
  return withStructuredVerificationPlan(JSON.stringify(value))
}

export function structuredReviewOf(value: Json): string {
  return withStructuredBusinessReview(JSON.stringify(value))
}

/** 从分析提示词里取回当前需求版本原文，供测试夹具按真实用户原文引用依据。 */
function requirementTextFromPrompt(prompt: string): string {
  const marker = /### 版本 (\d+)（[^）]*）\n/g
  let last = -1
  let match: RegExpExecArray | null
  while ((match = marker.exec(prompt)) !== null) last = match.index
  if (last < 0) return ''
  const after = prompt.slice(last)
  const start = after.indexOf('\n') + 1
  const end = after.indexOf('\n\n', start)
  const text = end >= 0 ? after.slice(start, end) : after.slice(start)
  return text.trim()
}

/**
 * 把测试夹具产出的分析改成“依据引用真实用户原文”：生产校验要求 user_requirement
 * 的 source 能在需求版本中逐字核对，夹具按提示词里的当前版本原文填 source。
 */
export function withPromptRequirementSource(prompt: string, raw: string): string {
  const data = parse(raw)
  if (!data) return raw
  const text = requirementTextFromPrompt(prompt)
  const points = arrayOf(data['business_points'])
  if (!text || points.length === 0) return raw
  return JSON.stringify({
    ...data,
    business_points: points.map((point) => (isJson(point) ? { ...point, source: text } : point)),
  })
}
