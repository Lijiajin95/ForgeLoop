import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { candidatesDir, type ForgeLoopConfig } from '../config.js'
import { sha256OfText } from '../domain/delivery.js'
import { asRecord, parseJsonObject } from '../domain/json.js'
import { changedPathsFromDiff } from '../domain/self-verification.js'
import type { CandidateFile } from './integration.js'
import { redactText } from './log.js'
import { runCommand } from './workspace.js'

type Assessment =
  | { readonly status: 'passed'; readonly sourceSha256: string }
  | { readonly status: 'violations'; readonly details: readonly string[] }
  | { readonly status: 'unavailable'; readonly details: readonly string[] }

export function architectureContext(config: ForgeLoopConfig): string {
  const governance = config.architectureGovernance
  return governance
    ? '\n\n本轮生效架构契约（' + governance.policySha256 + '）：\n' + governance.policyText
    : ''
}

function unavailable(detail: string): Assessment {
  return { status: 'unavailable', details: [detail] }
}

function matchesChecker(
  report: Record<string, unknown>,
  config: NonNullable<ForgeLoopConfig['architectureGovernance']>,
): boolean {
  return (
    report['kind'] === 'architecture-report' &&
    report['schemaVersion'] === 1 &&
    report['policySha256'] === config.policySha256 &&
    report['checkerSha256'] === config.checkerSha256
  )
}

function isDigest(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}

function parseAssessment(
  output: { readonly code: number; readonly stdout: string; readonly stderr: string },
  config: NonNullable<ForgeLoopConfig['architectureGovernance']>,
): Assessment {
  let report: Record<string, unknown>
  try {
    report = parseJsonObject(output.stdout)
  } catch {
    return unavailable('架构检查器没有生成可读报告：' + redactText(output.stderr).slice(0, 500))
  }
  if (!matchesChecker(report, config)) {
    return unavailable('架构报告的规则或检查器版本与生效配置不符')
  }
  const violations: unknown = report['violations']
  if (!Array.isArray(violations)) return unavailable('架构报告缺少违规清单')
  const sourceSha256 = report['sourceSha256']
  if (!isDigest(sourceSha256)) {
    return unavailable('架构检查未能验证源码快照')
  }
  if (output.code === 0 && report['status'] === 'passed' && violations.length === 0) {
    return { status: 'passed', sourceSha256 }
  }
  if (output.code !== 1 || report['status'] !== 'violations' || violations.length === 0) {
    return unavailable('架构检查退出码和报告结论不一致')
  }
  const details: string[] = []
  for (const violation of violations) {
    const finding = asRecord(violation)
    const message = finding?.['message']
    if (typeof message !== 'string' || message.trim() === '') {
      return unavailable('架构报告含无法定位的违规')
    }
    details.push(message)
  }
  return { status: 'violations', details }
}

const protectedFiles = new Set([
  'contracts/architecture.json',
  'scripts/ts/contracts.ts',
  'scripts/ts/support/architecture.ts',
])

export async function assessCandidateArchitecture(input: {
  readonly config: ForgeLoopConfig
  readonly candidate: CandidateFile
  readonly workspace: string
  readonly phase: 'candidate' | 'integration'
}): Promise<Assessment> {
  const { config, candidate, workspace, phase } = input
  const governance = config.architectureGovernance
  if (!governance) return unavailable('架构治理未配置')
  const diff = readFileSync(candidate.diffPath, 'utf8')
  const paths = changedPathsFromDiff(diff)
  const changedPolicy = paths.find((path) => protectedFiles.has(path))
  const blocked =
    sha256OfText(diff) !== candidate.diffSha256
      ? '候选 diff 内容与登记摘要不符'
      : changedPolicy === undefined
        ? null
        : '候选修改架构规则或检查器，等待所有者决定：' + changedPolicy
  const output =
    blocked !== null
      ? { code: 2, stdout: '', stderr: '' }
      : await runCommand(
          process.execPath,
          [governance.checkerPath, '--report', '--target', workspace],
          dirname(governance.checkerPath),
          30_000,
        )
  const result = blocked === null ? parseAssessment(output, governance) : unavailable(blocked)
  const dir = join(candidatesDir(config, candidate.reqId, candidate.planVersion), 'architecture')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, candidate.candidateSha256 + '-' + phase + '-' + randomUUID() + '.json'),
    JSON.stringify(
      {
        candidateSha256: candidate.candidateSha256,
        baselineCommit: candidate.baselineCommit,
        diffSha256: candidate.diffSha256,
        phase,
        observedAt: new Date().toISOString(),
        result,
        exitCode: output.code,
        report: redactText(output.stdout),
        error: redactText(output.stderr),
      },
      null,
      2,
    ) + '\n',
    { encoding: 'utf8', flag: 'wx' },
  )
  return result
}
