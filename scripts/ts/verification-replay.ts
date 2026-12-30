import { createHash } from 'node:crypto'
import { copyFileSync, lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { verificationArgFilterIssues } from '../../packages/forgeloop/lib/domain/verification.js'
import { parseJsonRecord, recordOf, arrayFieldOf } from './support/runtime.ts'
import { summarizeUsage } from './verification-usage.ts'

function pathOf(root: string, ...parts: string[]) {
  let current = root
  for (const part of parts) {
    current = join(current, part)
    if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink() === true)
      throw Error('拒绝归档符号链接')
  }
  return current
}

function checkedCommands(row: Record<string, unknown>) {
  const raw = row['report_json']
  if (
    typeof raw !== 'string' ||
    createHash('sha256').update(raw).digest('hex') !== row['report_sha256']
  )
    throw Error('归档验证报告摘要不匹配')
  const report = parseJsonRecord(raw)
  for (const [name, column] of Object.entries({
    reqId: 'req_id',
    requirementVersion: 'requirement_version',
    planVersion: 'plan_version',
    candidateSha256: 'candidate_sha256',
    attemptNumber: 'attempt_number',
    verdict: 'verdict',
  })) {
    if (row[column] === null || report[name] !== row[column]) throw Error('归档验证报告身份不匹配')
  }
  return arrayFieldOf(report, 'commands')
}

function emptyCounts() {
  return { attempts: 0, commands: 0, unscoped: 0, unscopedDurationMs: 0, timeouts: 0, reused: 0 }
}

function observeCommand(raw: unknown, counts: ReturnType<typeof emptyCounts>) {
  const cmd = recordOf(raw)
  const argv = arrayFieldOf(cmd, 'argv')
  const duration = cmd['durationMs']
  if (
    !argv.length ||
    !argv.every((v): v is string => typeof v === 'string') ||
    typeof duration !== 'number' ||
    !Number.isSafeInteger(duration) ||
    duration < 0 ||
    typeof cmd['timedOut'] !== 'boolean'
  )
    throw Error('归档命令证据不完整')
  counts.commands++
  if (cmd['timedOut']) counts.timeouts++
  const reused = typeof cmd['reusedFrom'] === 'string'
  if (reused) counts.reused++
  const issues = verificationArgFilterIssues({
    scenarios: [
      {
        scenario: 'offline',
        acceptanceCriterion: 'scope',
        method: 'replay',
        required: true,
        checks: [{ label: 'archived', argv, expectedOutput: '', expectFailure: false }],
      },
    ],
  })
  if (issues.length) {
    counts.unscoped++
    if (!reused) counts.unscopedDurationMs += duration
    if (!Number.isSafeInteger(counts.unscopedDurationMs)) throw Error('耗时超出范围')
  }
}

function replayDatabase(file: string, counts: ReturnType<typeof emptyCounts>) {
  if (lstatSync(file, { throwIfNoEntry: false })?.isFile() !== true) throw Error('缺少归档记录库')
  for (const suffix of ['-wal', '-journal', '-shm']) {
    const sidecar = lstatSync(file + suffix, { throwIfNoEntry: false })
    if (sidecar && (!sidecar.isFile() || (suffix !== '-shm' && sidecar.size > 0)))
      throw Error('请先封存一致的记录库快照')
  }
  const scratch = mkdtempSync(join(tmpdir(), 'fl-replay-'))
  try {
    const copy = join(scratch, 'records.sqlite')
    copyFileSync(file, copy)
    readAttempts(copy, counts)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

function readAttempts(file: string, counts: ReturnType<typeof emptyCounts>) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    db.exec('PRAGMA trusted_schema=OFF; BEGIN')
    const rows = db.prepare(
      'SELECT req_id,requirement_version,plan_version,candidate_sha256,attempt_number,verdict,report_sha256,report_json FROM requirement_verification_attempts',
    )
    for (const row of rows.iterate()) {
      counts.attempts++
      for (const command of checkedCommands(row)) observeCommand(command, counts)
    }
  } finally {
    db.close()
  }
}

function submissionFailures(root: string) {
  const file = pathOf(root, 'real-self-stages.jsonl')
  if (lstatSync(file, { throwIfNoEntry: false })?.isFile() !== true) return null
  let failures = 0
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/u)) {
    if (!line.trim()) continue
    const stage = parseJsonRecord(line)
    if (stage['stage'] === 'submission' && stage['submission'] !== undefined) {
      const result = recordOf(stage['submission'])
      if (result['kind'] !== 'receipt') failures++
    }
  }
  return failures
}

export function replayVerification(input: string) {
  const root = resolve(input)
  if (!lstatSync(root).isDirectory()) throw Error('需要明确的单次运行目录')
  const container = parseJsonRecord(readFileSync(pathOf(root, 'container.json'), 'utf8'))
  if (container['target'] !== 'real-self-e2e' || !Number.isSafeInteger(container['exitCode']))
    throw Error('需要自交付容器记录与退出码')
  const evidence = pathOf(root, 'real-self-evidence')
  const primary = pathOf(evidence, 'records')
  const successor = pathOf(evidence, 'successor-records')
  const counts = emptyCounts()
  replayDatabase(pathOf(primary, 'projects', 'm1-self', 'records.sqlite'), counts)
  const next = pathOf(evidence, 'successor-records.sqlite')
  if (lstatSync(next, { throwIfNoEntry: false }) || lstatSync(successor, { throwIfNoEntry: false }))
    replayDatabase(next, counts)
  return {
    mode: 'offline',
    exitCode: container['exitCode'],
    submissionFailures: submissionFailures(root),
    ...counts,
    usage: summarizeUsage([primary, successor]),
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const inputs = process.argv.slice(2)
  if (!inputs.length) throw Error('需要指定至少一个已归档的真实自交付运行目录')
  for (const input of inputs) {
    try {
      console.log(JSON.stringify(replayVerification(input)))
    } catch {
      console.error('回放失败，请检查自交付记录、验证报告摘要、身份和命令证据')
      process.exitCode = 1
    }
  }
}
