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
  if (left.length === 0 && right.length === 0) return []
  const lcs = longestCommonSubsequence(left, right)
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  for (const common of lcs) {
    while (i < left.length && left[i] !== common) {
      out.push({ kind: 'del', text: left[i] as string })
      i += 1
    }
    while (j < right.length && right[j] !== common) {
      out.push({ kind: 'add', text: right[j] as string })
      j += 1
    }
    out.push({ kind: 'same', text: common })
    i += 1
    j += 1
  }
  while (i < left.length) {
    out.push({ kind: 'del', text: left[i] as string })
    i += 1
  }
  while (j < right.length) {
    out.push({ kind: 'add', text: right[j] as string })
    j += 1
  }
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

function splitLines(text: string): string[] {
  if (text === '') return []
  return text.split(/\r?\n/)
}

function longestCommonSubsequence(left: readonly string[], right: readonly string[]): string[] {
  const rows = left.length
  const cols = right.length
  const table: number[][] = Array.from({ length: rows + 1 }, () =>
    new Array<number>(cols + 1).fill(0),
  )
  for (let i = rows - 1; i >= 0; i -= 1) {
    const line = table[i] as number[]
    const next = table[i + 1] as number[]
    for (let j = cols - 1; j >= 0; j -= 1) {
      line[j] =
        left[i] === right[j]
          ? (next[j + 1] as number) + 1
          : Math.max(next[j] as number, line[j + 1] as number)
    }
  }
  const out: string[] = []
  let i = 0
  let j = 0
  while (i < rows && j < cols) {
    if (left[i] === right[j]) {
      out.push(left[i] as string)
      i += 1
      j += 1
    } else if ((table[i + 1] as number[])[j]! >= (table[i] as number[])[j + 1]!) {
      i += 1
    } else {
      j += 1
    }
  }
  return out
}
