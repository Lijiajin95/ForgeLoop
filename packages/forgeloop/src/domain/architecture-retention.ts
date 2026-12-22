export const RETENTION_ALGORITHM_VERSION = 'retention-diff-v1'

const RENAME_FROM = ['rename', 'from', ''].join(' ')

export interface DiffFileChange {
  readonly path: string
  readonly oldPath: string | null
  readonly kind: 'added' | 'deleted' | 'modified' | 'renamed' | 'binary'
  readonly added: readonly string[]
  readonly removed: readonly string[]
}

export interface RetentionFileResult {
  readonly path: string
  readonly state: 'full' | 'partial' | 'overwritten' | 'removed'
  readonly addedTotal: number
  readonly addedRetained: number
  readonly candidateTouches: boolean
}

export interface RetentionResult {
  readonly level: 'diff' | 'file' | 'unknown'
  readonly state: 'full' | 'partial' | 'overwritten' | 'removed' | 'unknown'
  readonly filesTotal: number
  readonly filesRetained: number
  readonly addedTotal: number
  readonly addedRetained: number
  readonly files: readonly RetentionFileResult[]
}

type Draft = {
  path: string
  oldPath: string | null
  added: string[]
  removed: string[]
  addedFile: boolean
  deletedFile: boolean
  renamed: boolean
  binary: boolean
}

function newDraft(line: string): Draft {
  const rest = line.slice('diff --git '.length)
  const marker = rest.indexOf(' b/')
  const oldPath = marker < 0 ? null : rest.slice(0, marker).replace(/^a\//, '')
  const next = marker < 0 ? '' : rest.slice(marker + 3)
  return {
    path: next,
    oldPath,
    added: [],
    removed: [],
    addedFile: false,
    deletedFile: false,
    renamed: false,
    binary: false,
  }
}

function pathOf(line: string): string | null {
  const value = line
    .slice(4)
    .trim()
    .replace(/^"(.*)"$/, '$1')
  if (value === '/dev/null') return null
  return value.replace(/^[ab]\//, '')
}

function applyHeader(draft: Draft, line: string): void {
  if (line.startsWith(RENAME_FROM)) draft.oldPath = line.slice(RENAME_FROM.length).trim()
  else if (line.startsWith('rename to ')) {
    draft.path = line.slice('rename to '.length).trim()
    draft.renamed = true
  } else if (line.startsWith('new file mode ')) draft.addedFile = true
  else if (line.startsWith('deleted file mode ')) draft.deletedFile = true
  else if (line.startsWith('Binary files ') || line === 'GIT binary patch') draft.binary = true
  else if (line.startsWith('--- ')) {
    const previous = pathOf(line)
    if (previous !== null) draft.oldPath = previous
  } else if (line.startsWith('+++ ')) {
    const next = pathOf(line)
    if (next !== null) draft.path = next
  }
}

function draftKind(draft: Draft): DiffFileChange['kind'] {
  if (draft.binary) return 'binary'
  if (draft.deletedFile) return 'deleted'
  if (draft.addedFile) return 'added'
  if (draft.renamed || (draft.oldPath !== null && draft.oldPath !== draft.path)) return 'renamed'
  return 'modified'
}

function finishDraft(draft: Draft): DiffFileChange {
  return {
    path: draft.path === '' ? (draft.oldPath ?? '') : draft.path,
    oldPath: draft.oldPath,
    kind: draftKind(draft),
    added: draft.added,
    removed: draft.removed,
  }
}

export function parseUnifiedDiff(diff: string): readonly DiffFileChange[] {
  const files: DiffFileChange[] = []
  let draft: Draft | null = null
  let inHunk = false
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      if (draft !== null) files.push(finishDraft(draft))
      draft = newDraft(line)
      inHunk = false
      continue
    }
    if (draft === null) continue
    if (line.startsWith('@@')) {
      inHunk = true
      continue
    }
    if (!inHunk) {
      applyHeader(draft, line)
      continue
    }
    if (line.startsWith('+')) draft.added.push(line.slice(1))
    else if (line.startsWith('-')) draft.removed.push(line.slice(1))
  }
  if (draft !== null) files.push(finishDraft(draft))
  return files
}

function unknownRetention(): RetentionResult {
  return {
    level: 'unknown',
    state: 'unknown',
    filesTotal: 0,
    filesRetained: 0,
    addedTotal: 0,
    addedRetained: 0,
    files: [],
  }
}

function findCandidate(
  candidate: readonly DiffFileChange[],
  path: string,
): DiffFileChange | undefined {
  return (
    candidate.find((file) => file.path === path) ?? candidate.find((file) => file.oldPath === path)
  )
}

function retainedLines(task: readonly string[], candidate: readonly string[]): number {
  const remaining = [...candidate]
  let retained = 0
  for (const line of task) {
    const index = remaining.indexOf(line)
    if (index < 0) continue
    remaining.splice(index, 1)
    retained += 1
  }
  return retained
}

function fileRetention(
  file: DiffFileChange,
  candidate: DiffFileChange | undefined,
): RetentionFileResult {
  const candidateTouches = candidate !== undefined
  const addedTotal = file.added.length
  const addedRetained = candidateTouches ? retainedLines(file.added, candidate.added) : 0
  let state: RetentionFileResult['state']
  if (addedTotal === 0) state = candidateTouches ? 'full' : 'removed'
  else if (addedRetained === addedTotal) state = 'full'
  else if (addedRetained === 0) state = candidateTouches ? 'overwritten' : 'removed'
  else state = 'partial'
  return { path: file.path, state, addedTotal, addedRetained, candidateTouches }
}

function retentionState(files: readonly RetentionFileResult[]): RetentionResult['state'] {
  if (files.every((file) => file.state === 'full')) return 'full'
  if (files.every((file) => file.state === 'removed')) return 'removed'
  if (files.every((file) => file.state !== 'partial' && file.state !== 'full')) return 'overwritten'
  return 'partial'
}

export function compareTaskRetention(taskDiff: string, candidateDiff: string): RetentionResult {
  const task = parseUnifiedDiff(taskDiff)
  if (task.length === 0) return unknownRetention()
  const candidate = parseUnifiedDiff(candidateDiff)
  const files = task.map((file) => fileRetention(file, findCandidate(candidate, file.path)))
  const addedTotal = files.reduce((sum, file) => sum + file.addedTotal, 0)
  const addedRetained = files.reduce((sum, file) => sum + file.addedRetained, 0)
  return {
    level: addedTotal > 0 ? 'diff' : 'file',
    state: retentionState(files),
    filesTotal: files.length,
    filesRetained: files.filter((file) => file.candidateTouches).length,
    addedTotal,
    addedRetained,
    files,
  }
}
