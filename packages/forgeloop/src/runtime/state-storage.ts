import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { RuleViolationError } from '../domain/errors.js'
import type { Repository } from '../records/repository.js'

export const STATE_BODY_DIR = 'state'

function sha256Of(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** 状态正文路径：`<recordsRoot>/state/<snapshotId>.md`。 */
export function stateBodyPath(recordsRoot: string, snapshotId: string): string {
  return join(recordsRoot, STATE_BODY_DIR, `${snapshotId}.md`)
}

export interface PublishStateInput {
  readonly recordsRoot: string
  readonly repo: Repository
  readonly snapshotId: string
  readonly at: string
  readonly kind: string
  readonly summary: string
  readonly body: string
}

export type PublishStateResult =
  | { readonly ok: true; readonly bodyPath: string; readonly bodySha256: string }
  | { readonly ok: false; readonly reason: string }

/**
 * 写入一份系统状态快照：先落正文文件，再登记表行。
 * 同一 snapshotId 只能登记一次；重复登记时既有正文保持原样。
 */
export function publishStateSnapshot(input: PublishStateInput): PublishStateResult {
  if (input.snapshotId.trim() === '') throw new RuleViolationError('状态快照 id 不能为空')
  if (input.summary.trim() === '') throw new RuleViolationError('状态快照摘要不能为空')
  const path = stateBodyPath(input.recordsRoot, input.snapshotId)
  if (existsSync(path)) {
    throw new RuleViolationError(`状态快照正文已存在，拒绝覆盖：${input.snapshotId}`)
  }
  const sha = sha256Of(input.body)
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, input.body, { encoding: 'utf8', flag: 'wx' })
    renameSync(temp, path)
  } catch (error) {
    rmSync(temp, { force: true })
    return { ok: false, reason: `写入状态正文失败：${errorMessage(error)}` }
  }
  try {
    input.repo.stateStore.append({
      snapshotId: input.snapshotId,
      at: input.at,
      kind: input.kind,
      summary: input.summary,
      bodyPath: relativeToRoot(input.recordsRoot, path),
      bodySha256: sha,
    })
  } catch (error) {
    rmSync(path, { force: true })
    return { ok: false, reason: `登记状态快照失败：${errorMessage(error)}` }
  }
  return { ok: true, bodyPath: path, bodySha256: sha }
}

/** 读回一份已登记的状态正文；缺行或摘要不符都拒绝返回。 */
export function readStateSnapshot(
  recordsRoot: string,
  repo: Repository,
  snapshotId: string,
): string {
  const row = repo.stateStore.list(500).find((item) => item.snapshotId === snapshotId)
  if (row === undefined) throw new RuleViolationError(`没有状态快照 ${snapshotId}`)
  const path = isAbsolute(row.bodyPath) ? row.bodyPath : join(recordsRoot, row.bodyPath)
  if (!existsSync(path)) {
    throw new RuleViolationError(`状态快照正文缺失：${snapshotId}`)
  }
  const text = readFileSync(path, 'utf8')
  if (sha256Of(text) !== row.bodySha256) {
    throw new RuleViolationError(`状态快照正文摘要不符：${snapshotId}`)
  }
  return text
}

/** 记录里只存相对 recordsRoot 的路径，搬移记录根后仍可解析。 */
function relativeToRoot(recordsRoot: string, absolutePath: string): string {
  return relative(recordsRoot, absolutePath).split(sep).join('/')
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
