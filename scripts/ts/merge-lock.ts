import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'

export class MergeBusy extends Error {}

export function acquireMergeLock(dir: string) {
  const db = new DatabaseSync(join(dir, 'forgeloop-writer.sqlite'))
  try {
    db.exec('BEGIN IMMEDIATE')
  } catch (error) {
    db.close()
    if (error instanceof Error && 'errcode' in error && error.errcode === 5)
      throw new MergeBusy('另一个合并正在进行')
    throw error
  }
  let held = true
  return {
    release() {
      if (held) {
        db.close()
        held = false
      }
    },
  }
}
