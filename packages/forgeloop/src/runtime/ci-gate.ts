import type { CiConfig } from '../config.js'
import type { CiCheck } from '../domain/ci-status.js'
import { evaluateCiChecks } from '../domain/ci-status.js'
import { errorMessage } from '../domain/errors.js'
import { asRecord, parseJsonObject } from '../domain/json.js'
import { runCommand } from './workspace.js'

export interface CiGateResult {
  readonly ok: boolean
  readonly state: 'pass' | 'fail' | 'pending' | 'unavailable'
  readonly detail: string
}

export interface CiGate {
  wait(input: { sha: string; signal?: AbortSignal }): Promise<CiGateResult>
}

export interface CiGateDeps {
  readonly ci: CiConfig
  readonly readChecks: (repo: string, sha: string) => Promise<readonly CiCheck[]>
  readonly now: () => number
  readonly sleep: (ms: number) => Promise<void>
}

export async function readGithubChecks(
  repo: string,
  sha: string,
  cwd: string,
  run: typeof runCommand = runCommand,
): Promise<readonly CiCheck[]> {
  const result = await run(
    'gh',
    ['api', `repos/${repo}/commits/${sha}/check-runs?per_page=100`],
    cwd,
    { timeoutMs: 60_000 },
  )
  if (result.code !== 0) {
    throw new Error(`无法读取 CI 状态：${result.stderr.trim() || `gh 退出码 ${result.code}`}`)
  }
  const parsed = parseJsonObject(result.stdout)
  const runs = Array.isArray(parsed['check_runs']) ? parsed['check_runs'] : []
  const checks: CiCheck[] = []
  for (const run of runs) {
    const record = asRecord(run)
    if (!record || typeof record['name'] !== 'string') continue
    checks.push({
      name: record['name'],
      status: typeof record['status'] === 'string' ? record['status'] : 'queued',
      conclusion: typeof record['conclusion'] === 'string' ? record['conclusion'] : null,
    })
  }
  return checks
}

export function createCiGate(deps: CiGateDeps): CiGate {
  return {
    async wait(input) {
      const deadline = deps.now() + deps.ci.timeoutSeconds * 1000
      for (;;) {
        if (input.signal?.aborted === true) {
          return { ok: false, state: 'unavailable', detail: '读取 CI 状态被中止' }
        }
        let checks: readonly CiCheck[]
        try {
          checks = await deps.readChecks(deps.ci.repo, input.sha)
        } catch (error) {
          return { ok: false, state: 'unavailable', detail: errorMessage(error) }
        }
        const verdict = evaluateCiChecks({ required: deps.ci.requiredChecks, checks })
        if (verdict.state === 'pass') return { ok: true, state: 'pass', detail: verdict.detail }
        if (verdict.state === 'fail') {
          return { ok: false, state: 'fail', detail: verdict.detail }
        }
        if (deps.now() >= deadline) {
          return {
            ok: false,
            state: 'pending',
            detail: `等待 CI 超时（${deps.ci.timeoutSeconds} 秒）：${verdict.detail}`,
          }
        }
        await deps.sleep(deps.ci.pollSeconds * 1000)
      }
    },
  }
}
