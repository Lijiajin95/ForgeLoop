/**
 * 需求正文里「允许修改的文件（仅限）：」清单是确定性的范围声明。
 *
 * 解析结果区分未声明、有效声明与无效声明：未声明不额外限制；声明存在但为空、格式损坏
 * 或互相冲突时不得退化为无限制，调用方必须按无效声明阻断。
 */
export const REQUIREMENT_FILE_SCOPE_HEADER = '允许修改的文件（仅限）：'
const SCOPE_HEADER_HINT = '允许修改的文件'
const SCOPE_HEADER_PATTERN = /^允许修改的文件\s*[（(]仅限[）)]\s*[:：]?$/

export type RequirementFileScope =
  | { readonly kind: 'undeclared' }
  | { readonly kind: 'declared'; readonly files: readonly string[] }
  | { readonly kind: 'invalid'; readonly reason: string }

export function normalizeRepoPath(path: string): string {
  return path.replaceAll('\\', '/').replace(/^\.\//, '').trim()
}

function scopePathProblem(path: string): string | null {
  if (path === '') return '范围声明包含空路径'
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) return `范围声明包含绝对路径：${path}`
  if (path.split('/').includes('..')) return `范围声明包含越界路径：${path}`
  if (/[*?[\]{}]/.test(path)) return `范围声明包含通配符：${path}`
  if (/\s/.test(path)) return `范围声明包含空白：${path}`
  return null
}

function parseScopeBlock(
  lines: readonly string[],
  start: number,
): { kind: 'ok'; files: string[] } | { kind: 'invalid'; reason: string } {
  const files: string[] = []
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = (lines[index] ?? '').trim()
    if (line === '') break
    const match = /^[-*]\s+(.+)$/.exec(line)
    if (!match) {
      return { kind: 'invalid', reason: `范围声明包含无法解析的行：${line.slice(0, 80)}` }
    }
    const path = normalizeRepoPath(match[1] ?? '')
    const problem = scopePathProblem(path)
    if (problem !== null) return { kind: 'invalid', reason: problem }
    files.push(path)
  }
  if (files.length === 0) {
    return { kind: 'invalid', reason: '范围声明存在但允许修改的文件清单为空' }
  }
  return { kind: 'ok', files: [...new Set(files)] }
}

function sameFiles(left: readonly string[], right: readonly string[]): boolean {
  const leftSet = new Set(left)
  const rightSet = new Set(right)
  return leftSet.size === rightSet.size && [...leftSet].every((file) => rightSet.has(file))
}

export function requirementFileScope(text: string): RequirementFileScope {
  const lines = text.split('\n')
  const starts: number[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const line = (lines[index] ?? '').trim()
    if (SCOPE_HEADER_PATTERN.test(line)) {
      starts.push(index)
    } else if (
      line.startsWith(SCOPE_HEADER_HINT) &&
      (line.endsWith(':') || line.endsWith('：') || line === SCOPE_HEADER_HINT)
    ) {
      return { kind: 'invalid', reason: `范围声明标题格式损坏：${line.slice(0, 80)}` }
    }
  }
  if (starts.length === 0) return { kind: 'undeclared' }
  const blocks: string[][] = []
  for (const start of starts) {
    const block = parseScopeBlock(lines, start)
    if (block.kind === 'invalid') return block
    blocks.push(block.files)
  }
  const first = blocks[0] ?? []
  if (blocks.some((files) => !sameFiles(files, first))) {
    return { kind: 'invalid', reason: '存在多个互相冲突的范围声明' }
  }
  return { kind: 'declared', files: first }
}

/** 兼容入口：未声明与无效声明都返回 null；需要区分两者时使用 requirementFileScope。 */
export function requirementAllowedFiles(text: string): readonly string[] | null {
  const scope = requirementFileScope(text)
  return scope.kind === 'declared' ? scope.files : null
}

/** 无效声明必须阻断；返回可直接拼进阻断说明的原因。 */
export function invalidScopeReason(scope: RequirementFileScope): string | null {
  return scope.kind === 'invalid' ? scope.reason : null
}

export function outsideRequirementFiles(
  allowed: readonly string[] | null,
  changed: readonly string[],
): string[] {
  if (allowed === null) return []
  const entries = allowed.map(normalizeRepoPath).filter((entry) => entry !== '')
  return changed
    .map(normalizeRepoPath)
    .filter(
      (file) =>
        !entries.some((entry) => (entry.endsWith('/') ? file.startsWith(entry) : file === entry)),
    )
}
