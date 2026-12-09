import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const PLAN_TRANSCRIPT_SUFFIX = '.jsonl'
const EVIDENCE_FILE_NAMES = new Set([
  'verification-plan.json',
  'verification.json',
  'business-review.json',
])

interface PendingDirectory {
  readonly path: string
  readonly prefix: string
  readonly inPlan: boolean
}

export function verificationEvidenceFiles(verificationsDir: string): string[] {
  if (!existsSync(verificationsDir)) return []
  const files: string[] = []
  const pending: PendingDirectory[] = [{ path: verificationsDir, prefix: '', inPlan: false }]
  while (pending.length > 0) {
    const current = pending.pop()
    if (current === undefined) break
    for (const entry of readdirSync(current.path, { withFileTypes: true })) {
      const relative = current.prefix === '' ? entry.name : `${current.prefix}/${entry.name}`
      if (entry.isDirectory()) {
        if (entry.name === 'workspace' || entry.name === '.git') continue
        pending.push({
          path: join(current.path, entry.name),
          prefix: relative,
          inPlan: entry.name === 'plan',
        })
        continue
      }
      if (!entry.isFile()) continue
      if (
        (current.inPlan && entry.name.endsWith(PLAN_TRANSCRIPT_SUFFIX)) ||
        EVIDENCE_FILE_NAMES.has(entry.name)
      ) {
        files.push(relative)
      }
    }
  }
  return files.sort()
}
