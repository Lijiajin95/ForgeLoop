import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const PLAN_TRANSCRIPT_SUFFIX = '.jsonl'
const TRANSCRIPT_PREFIXES = ['verification-prep', 'verification-execution']
export const MAX_VERIFICATION_EVIDENCE_FILE_BYTES = 2 * 1024 * 1024
const EVIDENCE_FILE_NAMES = new Set([
  'verification-plan.json',
  'verification.json',
  'business-review.json',
])

export interface VerificationEvidenceSelection {
  readonly files: string[]
  readonly skippedLarge: string[]
}

interface PendingDirectory {
  readonly path: string
  readonly prefix: string
  readonly inPlan: boolean
}

function isSelectedTranscript(inPlan: boolean, name: string): boolean {
  if (EVIDENCE_FILE_NAMES.has(name)) return true
  if (!name.endsWith(PLAN_TRANSCRIPT_SUFFIX)) return false
  return inPlan || TRANSCRIPT_PREFIXES.some((prefix) => name.startsWith(prefix))
}

export function verificationEvidenceFiles(verificationsDir: string): VerificationEvidenceSelection {
  if (!existsSync(verificationsDir)) return { files: [], skippedLarge: [] }
  const files: string[] = []
  const skippedLarge: string[] = []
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
      if (!isSelectedTranscript(current.inPlan, entry.name)) continue
      if (statSync(join(current.path, entry.name)).size > MAX_VERIFICATION_EVIDENCE_FILE_BYTES) {
        skippedLarge.push(relative)
        continue
      }
      files.push(relative)
    }
  }
  return { files: files.sort(), skippedLarge: skippedLarge.sort() }
}
