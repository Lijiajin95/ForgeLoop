export type DiffKind = 'same' | 'add' | 'del'

export interface DiffLine {
  readonly kind: DiffKind
  readonly text: string
}

export interface DiffSummary {
  readonly added: number
  readonly removed: number
  readonly changed: boolean
}

/**
 * 逐行差异（最长公共子序列）。
 * 同一位置既有删除又有新增时，删除排在新增之前，便于按行阅读。
 */
export function diffLines(before: string, after: string): DiffLine[] {
  const left = splitLines(before)
  const right = splitLines(after)
  const out: DiffLine[] = []
  const lcs = longestCommonSubsequence(left, right)
  let i = 0
  let j = 0
  for (const common of lcs) {
    for (let text = left[i]; text !== undefined && text !== common; text = left[++i])
      out.push({ kind: 'del', text })
    for (let text = right[j]; text !== undefined && text !== common; text = right[++j])
      out.push({ kind: 'add', text })
    out.push({ kind: 'same', text: common })
    i++
    j++
  }
  for (const text of left.slice(i)) out.push({ kind: 'del', text })
  for (const text of right.slice(j)) out.push({ kind: 'add', text })
  return out
}

export function summarizeDiff(rows: readonly DiffLine[]): DiffSummary {
  const added = rows.filter((row) => row.kind === 'add').length
  const removed = rows.filter((row) => row.kind === 'del').length
  return { added, removed, changed: added > 0 || removed > 0 }
}

export function renderLineDiff(rows: readonly DiffLine[]): string {
  const prefix = (kind: DiffKind): string => (kind === 'add' ? '+ ' : kind === 'del' ? '- ' : '  ')
  return rows.map((row) => prefix(row.kind) + row.text).join('\n')
}

function cell(table: readonly (readonly number[])[], row: number, column: number): number {
  return table[row]?.[column] ?? 0
}

function splitLines(text: string): string[] {
  if (text === '') return []
  return text.split(/\r?\n/)
}

function longestCommonSubsequence(left: readonly string[], right: readonly string[]): string[] {
  const rows = left.length
  const cols = right.length
  const table: number[][] = []
  for (let i = rows - 1; i >= 0; i -= 1) {
    const line: number[] = []
    table[i] = line
    for (let j = cols - 1; j >= 0; j -= 1) {
      line[j] =
        left[i] === right[j]
          ? cell(table, i + 1, j + 1) + 1
          : Math.max(cell(table, i + 1, j), cell(table, i, j + 1))
    }
  }
  const out: string[] = []
  let i = 0
  let j = 0
  while (i < rows && j < cols) {
    const current = left[i]
    if (current !== undefined && current === right[j]) {
      out.push(current)
      i += 1
      j += 1
    } else if (cell(table, i + 1, j) >= cell(table, i, j + 1)) {
      i += 1
    } else {
      j += 1
    }
  }
  return out
}
