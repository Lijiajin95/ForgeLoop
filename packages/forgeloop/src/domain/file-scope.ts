/**
 * 需求正文里「允许修改的文件（仅限）：」清单是确定性的范围声明。
 *
 * 该清单进入候选采集、修复回合、提交、验证与最终验收的差异检查，不依赖验证 Agent
 * 自己生成的检查脚本。没有该段声明的需求返回 null，不做额外限制。
 */
export const REQUIREMENT_FILE_SCOPE_HEADER = '允许修改的文件（仅限）：'

export function normalizeRepoPath(path: string): string {
  return path.replaceAll('\\', '/').replace(/^\.\//, '').trim()
}

export function requirementAllowedFiles(text: string): readonly string[] | null {
  const lines = text.split('\n')
  const start = lines.findIndex((line) => line.trim() === REQUIREMENT_FILE_SCOPE_HEADER)
  if (start < 0) return null
  const allowed: string[] = []
  for (const raw of lines.slice(start + 1)) {
    const line = raw.trim()
    if (line === '') break
    const match = /^[-*]\s+(.+)$/.exec(line)
    if (match?.[1] === undefined) break
    allowed.push(normalizeRepoPath(match[1]))
  }
  return allowed.length > 0 ? allowed : null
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
