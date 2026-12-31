import {
  judgeCheck,
  negativeChecks,
  parseRequirementVerificationPlan,
  type VerificationCheckPlan,
} from '../domain/verification.js'
import { asRecord } from '../domain/json.js'
import { parseJsonObject } from '../domain/json.js'
import { existsSync, readFileSync } from 'node:fs'
import { sha256OfText } from '../domain/delivery.js'
import { businessReviewEvidenceWindow } from './service-helpers.js'

interface ReviewFact {
  label: string
  argv: readonly string[]
  exitCode: number | null
  logTail: string
  expectFailure?: boolean
}

function commandOutput(text: string): string {
  const marker = '\n--- output ---\n'
  const index = text.indexOf(marker)
  return index < 0 ? text : text.slice(index + marker.length)
}

function controlIssue(
  check: VerificationCheckPlan,
  command: Record<string, unknown>,
  { argv, exitCode, output }: { argv: string[]; exitCode: number | null; output: string },
): string | null {
  if (
    typeof command['logSha256'] !== 'string' ||
    JSON.stringify(argv) !== JSON.stringify(check.argv)
  )
    return `错误对照 ${check.label} 的命令或日志依据缺失`
  return judgeCheck(check, {
    exitCode,
    output,
    timedOut: command['timedOut'] === true,
    aborted: command['aborted'] === true,
  })
}

function verificationFact(
  raw: unknown,
  controls: Map<string, VerificationCheckPlan>,
): { ok: true; fact: ReviewFact } | { ok: false; detail: string } | null {
  const command = asRecord(raw)
  if (!command) return null
  const label = typeof command['label'] === 'string' ? command['label'] : ''
  const logPath = typeof command['logPath'] === 'string' ? command['logPath'] : ''
  if (!label || !logPath) return null
  if (!existsSync(logPath)) {
    return { ok: false, detail: `测试命令 ${label} 的日志缺失；不能做业务终审` }
  }
  const text = readFileSync(logPath, 'utf8')
  if (typeof command['logSha256'] === 'string' && sha256OfText(text) !== command['logSha256']) {
    return { ok: false, detail: `测试命令 ${label} 的日志摘要不一致；不能做业务终审` }
  }
  const argv = Array.isArray(command['argv']) ? command['argv'].map((part) => String(part)) : []
  const exitCode = typeof command['exitCode'] === 'number' ? command['exitCode'] : null
  const output = commandOutput(text)
  const check = controls.get(label)
  if (check) {
    const issue = controlIssue(check, command, { argv, exitCode, output })
    if (issue !== null) return { ok: false, detail: issue }
    controls.delete(label)
  } else if (command['expectFailure'] === true) {
    return { ok: false, detail: `错误对照 ${label} 缺少验证计划` }
  }
  return {
    ok: true,
    fact: {
      label,
      argv,
      exitCode,
      logTail: businessReviewEvidenceWindow(output),
      ...(check ? { expectFailure: true } : {}),
    },
  }
}

export function reviewFacts(
  reportPath: string,
): { ok: true; facts: ReviewFact[] } | { ok: false; detail: string } {
  const controls = new Map<string, VerificationCheckPlan>()
  let canonical: Record<string, unknown>
  try {
    canonical = parseJsonObject(readFileSync(reportPath, 'utf8'))
    if (canonical['verificationPlan'] !== undefined) {
      const plan = parseRequirementVerificationPlan(JSON.stringify(canonical['verificationPlan']))
      for (const check of negativeChecks(plan)) controls.set(check.label, check)
    }
  } catch {
    return { ok: false, detail: '独立测试报告无法解析；不能做业务终审' }
  }
  const commands = Array.isArray(canonical['commands']) ? canonical['commands'] : []
  const facts: ReviewFact[] = []
  for (const raw of commands) {
    const parsed = verificationFact(raw, controls)
    if (parsed === null) continue
    if (!parsed.ok) return parsed
    facts.push(parsed.fact)
  }
  if (controls.size) return { ok: false, detail: '错误对照缺少真实命令记录，不能做业务终审' }
  if (facts.length === 0) {
    return { ok: false, detail: '独立测试没有可核对的命令输出；不能做业务终审' }
  }
  return { ok: true, facts }
}

export function runStatusLabel(status: string): string {
  if (status === 'aborted') return '被停止'
  if (status === 'timeout') return '超时'
  return '未完成'
}

export function blockingOf(
  verdict: 'pass' | 'block',
  issues: readonly string[],
  blocking: readonly string[],
): readonly string[] {
  if (verdict !== 'block') return []
  return issues.length > 0 ? issues : blocking
}
