export interface CodeIndex {
  /** 源码中出现的标识符：驼峰、下划线、错误码、状态常量、表名。 */
  readonly symbols: ReadonlySet<string>
  /** 测试标题（小写），用于按关键词匹配行为。 */
  readonly testTitles: readonly string[]
}

export interface MigrationCandidate {
  readonly id: string
  readonly status: string
  readonly summary: string
  readonly body: string
  readonly evidenceLines: readonly string[]
}

export type Classification =
  /** 有可直接核对的代码锚点。 */
  | {
      readonly kind: 'code'
      readonly method: 'identifier' | 'test'
      readonly anchors: readonly string[]
    }
  /** 无法从代码取证，必须由人确认来源。 */
  | {
      readonly kind: 'unknown'
      readonly method: 'no-anchor'
      readonly tried: readonly string[]
    }
  /** 已声明提交或测试证据，无需再判。 */
  | {
      readonly kind: 'code'
      readonly method: 'evidence'
      readonly anchors: readonly string[]
    }

const IDENTIFIER = /[A-Za-z_][A-Za-z0-9_]{2,}/g

/**
 * 条目自身的元字段与通用词不能作为代码依据：它们出现在 JSON 头或普通叙述里，
 * 与“代码确实实现了这条规则”无关。命中这些词的候选一律不计入锚点。
 */
const NON_ANCHORS: readonly string[] = [
  'updatedAt',
  'updated_at',
  'createdAt',
  'created_at',
  'declaredAt',
  'syncedAt',
  'source',
  'status',
  'summary',
  'topics',
  'title',
  'body',
  'domain',
  'always',
  'ref',
  'provenanceKind',
  'provenanceDetail',
]

function isNonAnchor(token: string): boolean {
  const lowered = token.toLowerCase()
  return NON_ANCHORS.some((word) => word.toLowerCase() === lowered)
}

/** 从条目正文提取候选标识符；只取看起来像代码的形态（含下划线、驼峰或点号成员）。 */
export function extractIdentifiers(text: string): string[] {
  const out = new Set<string>()
  for (const raw of text.match(IDENTIFIER) ?? []) {
    if (!looksLikeCode(raw)) continue
    if (isNonAnchor(raw)) continue
    out.add(raw)
    const snake = toSnakeCase(raw)
    if (snake !== raw.toLowerCase() && !isNonAnchor(snake)) out.add(snake)
  }
  return [...out]
}

function looksLikeCode(token: string): boolean {
  if (token.length < 4) return false
  if (token.includes('_')) return true
  // 驼峰至少两段
  return /^[a-z]+[A-Z][A-Za-z]*$/.test(token) && token.length >= 5
}

function toSnakeCase(token: string): string {
  return token
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .toLowerCase()
}

/** 提取用于测试标题匹配的中文/英文关键短语。 */
export function extractKeyPhrases(text: string): string[] {
  const phrases: string[] = []
  for (const segment of text.split(/[，。；、：（）()「」『』,.:;]+/)) {
    const trimmed = segment.trim()
    if (trimmed.length >= 3) phrases.push(trimmed.toLowerCase())
  }
  return phrases
}

export function classifyCandidate(
  candidate: MigrationCandidate,
  index: CodeIndex,
): Classification {
  const declared = candidate.evidenceLines.some((line) =>
    /^-\s*\[(git|acceptance)\]/m.test(line.trim()),
  )
  if (declared) {
    return { kind: 'code', method: 'evidence', anchors: [] }
  }

  const candidates = extractIdentifiers(`${candidate.summary}\n${candidate.body}`)
  const hits = candidates.filter((token) => index.symbols.has(token))
  if (hits.length >= 2) {
    return { kind: 'code', method: 'identifier', anchors: hits.slice(0, 6) }
  }

  const phrases = extractKeyPhrases(candidate.summary)
  const titles = index.testTitles.filter((title) =>
    phrases.some((phrase) => title.includes(phrase)),
  )
  if (titles.length >= 1) {
    return { kind: 'code', method: 'test', anchors: titles.slice(0, 3) }
  }

  return { kind: 'unknown', method: 'no-anchor', tried: candidates.slice(0, 6) }
}

export interface ReviewRow {
  readonly id: string
  readonly status: string
  readonly classification: Classification
  readonly summary: string
}

/** 生成可读的审查报告：每条列出判定方式与依据，供人逐条确认。 */
export function renderReviewReport(rows: readonly ReviewRow[]): string {
  const lines = ['# 迁移审查清单', '']
  const needs = rows.filter((row) => row.classification.kind === 'unknown')
  const auto = rows.filter((row) => row.classification.kind === 'code')
  lines.push(`待人工审查 ${needs.length} 条；已判定有代码依据 ${auto.length} 条。`, '')
  if (needs.length > 0) {
    lines.push('## 待人工确认来源', '')
    for (const row of needs) {
      const cls = row.classification
      const tried = cls.kind === 'unknown' ? cls.tried : []
      lines.push(`- \`${row.id}\`（${row.status}）`)
      lines.push(`  - 摘要：${row.summary}`)
      lines.push(
        `  - 判定：unknown（代码中无锚点${tried.length > 0 ? `；尝试过 ${tried.join('、')}` : ''}）`,
      )
    }
    lines.push('')
  }
  if (auto.length > 0) {
    lines.push('## 已判定有代码依据', '')
    for (const row of auto) {
      const cls = row.classification
      const how =
        cls.kind === 'code'
          ? cls.method === 'evidence'
            ? '已声明提交或测试证据'
            : `${cls.method === 'identifier' ? '标识符' : '测试标题'}：${cls.anchors.join('、')}`
          : ''
      lines.push(`- \`${row.id}\`（${row.status}）｜${how}`)
    }
    lines.push('')
  }
  return lines.join('\n')
}
