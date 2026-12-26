export type MigrationTarget = 'library' | 'state' | 'archive' | 'skip'

export interface MigrationSourceFile {
  readonly path: string
  readonly bytes: number
  readonly kind: string
}

export interface MigrationPlanEntry {
  readonly path: string
  /** 正文入需求库。 */
  readonly toLibrary: boolean
  /** 正文入状态快照（日志、验证记录等运行事实）。 */
  readonly toState: boolean
  readonly toArchive?: boolean
  readonly reason: string
}

/**
 * 仓库内的约束与入口文件：它们约束代码生成质量，必须留在仓库，
 * 迁移进系统只会制造第二份会漂移的副本。
 */
const REPO_CONSTRAINT_FILES: ReadonlySet<string> = new Set([
  'AGENTS.md',
  'CONTRIBUTING.md',
  'README.md',
  'packages/forgeloop/README.md',
])

/**
 * 判定单个项目文件的迁移去向。
 * 需求库只接受“人表达的规则与决策”，运行事实进状态域，源码不迁移。
 */
export function planFor(path: string): MigrationPlanEntry {
  const normalized = path.replaceAll('\\', '/')
  if (REPO_CONSTRAINT_FILES.has(normalized)) {
    return {
      path: normalized,
      toLibrary: false,
      toState: false,
      reason: '仓库约束与入口，留在仓库',
    }
  }
  if (normalized.startsWith('.agents/')) {
    return { path: normalized, toLibrary: false, toState: false, reason: 'Agent 技能包，留在仓库' }
  }
  if (
    normalized === 'docs/product/library-index.md' ||
    /^docs\/.*\.(?:html?|png|jpe?g|webp|gif|json|ya?ml)$/iu.test(normalized)
  ) {
    return {
      path: normalized,
      toLibrary: false,
      toState: false,
      toArchive: true,
      reason: normalized === 'docs/product/library-index.md' ? '分类索引' : '设计与证据附件',
    }
  }
  if (
    normalized === 'docs/product/library/README.md' ||
    normalized === 'docs/README.md' ||
    normalized === 'README.zh-CN.md'
  ) {
    return {
      path: normalized,
      toLibrary: false,
      toState: false,
      toArchive: true,
      reason: '旧版说明',
    }
  }
  if (normalized.startsWith('docs/product/library/')) {
    return { path: normalized, toLibrary: true, toState: false, reason: '需求库条目源文件' }
  }
  if (
    normalized === 'HANDOFF.md' ||
    /^docs\/(?:acceptance\/|verification\/|ops\/|root-cause-)/u.test(normalized)
  ) {
    return { path: normalized, toLibrary: false, toState: true, reason: '运行与验证事实' }
  }
  if (normalized.startsWith('packages/') || normalized.startsWith('scripts/')) {
    return { path: normalized, toLibrary: false, toState: false, reason: '源码不迁移，留在仓库' }
  }
  if (normalized.endsWith('.md')) {
    return { path: normalized, toLibrary: true, toState: false, reason: '项目文档' }
  }
  return { path: normalized, toLibrary: false, toState: false, reason: '非文档，不迁移' }
}

export interface MigrationCounts {
  readonly toLibrary: number
  readonly toState: number
  readonly toArchive: number
  readonly skipped: number
  readonly total: number
}

export function summarizePlan(entries: readonly MigrationPlanEntry[]): MigrationCounts {
  return {
    toLibrary: entries.filter((entry) => entry.toLibrary).length,
    toState: entries.filter((entry) => entry.toState).length,
    toArchive: entries.filter((entry) => entry.toArchive === true).length,
    skipped: entries.filter(
      (entry) => !entry.toLibrary && !entry.toState && entry.toArchive !== true,
    ).length,
    total: entries.length,
  }
}

/**
 * 超上限的正文按标题切分，让单条不超限。
 * 无标题可切时返回整段，由调用方决定是否拒绝。
 */
export function splitByHeadings(
  body: string,
  maxBytes: number,
  headingPattern = /^## /m,
): string[] {
  const bytes = Buffer.byteLength(body, 'utf8')
  if (bytes <= maxBytes) return [body]
  const lines = body.split(/\r?\n/)
  const chunks: string[] = []
  let current: string[] = []
  for (const line of lines) {
    const startsSection = headingPattern.test(line)
    if (startsSection && current.length > 0) {
      const candidate = current.join('\n')
      if (Buffer.byteLength(candidate, 'utf8') >= maxBytes / 2) {
        chunks.push(candidate)
        current = []
      }
    }
    current.push(line)
  }
  if (current.length > 0) chunks.push(current.join('\n'))
  return chunks
}
