import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { VERIFICATION_TARGETS } from '../../../scripts/ts/verification-container.ts'

const root = join(import.meta.dirname, '..', '..', '..')

function read(path: string): string {
  return readFileSync(join(root, path), 'utf8')
}

function jobSection(workflow: string, name: string): string {
  const marker = `\n  ${name}:\n`
  const start = workflow.indexOf(marker)
  if (start === -1) throw new Error(`工作流缺少作业 ${name}`)
  const rest = workflow.slice(start + marker.length)
  const next = rest.search(/\n  [a-z][a-z0-9-]*:\n/)
  return next === -1 ? rest : rest.slice(0, next)
}

function stepScript(workflow: string, name: string): string {
  const stepStart = workflow.indexOf(`- name: ${name}\n`)
  if (stepStart === -1) throw new Error(`工作流缺少步骤 ${name}`)
  const marker = 'run: |\n'
  const runStart = workflow.indexOf(marker, stepStart)
  if (runStart === -1) throw new Error(`步骤 ${name} 缺少 run 脚本`)
  const next = workflow.indexOf('\n      - ', runStart)
  return workflow
    .slice(runStart + marker.length, next === -1 ? undefined : next)
    .split('\n')
    .map((line) => line.replace(/^ {10}/, ''))
    .join('\n')
    .trim()
}

describe('light local gate, heavy cloud gate', () => {
  it('connects the hook check to both static entry points', () => {
    const just = read('justfile')
    expect(just).toMatch(/^check-static:.*\bhook-check\b/m)
    expect(just).toMatch(/^hook-check:\n +\{\{ node \}\} scripts\/ts\/hook-check\.ts$/m)
    expect(just).toContain('chmod +x .githooks/pre-commit .githooks/post-commit')
    expect(read('scripts/ts/check-repo.ts')).toContain("node('scripts/ts/hook-check.ts')")
  })

  it('restores the container shortcut without scheduling the board twice', () => {
    expect(read('justfile')).toMatch(/^alias container-e2e := e2e$/m)
    expect(VERIFICATION_TARGETS.e2e.scripts).toEqual(['e2e', 'e2e-board'])
    expect(VERIFICATION_TARGETS.e2e.model).toBe('none')
  })

  it('routes code commits through the light gate only', () => {
    const hook = read('.githooks/pre-commit')
    expect(hook).toContain('just commit-check-light')
    expect(hook).not.toMatch(/just commit-check(?!-light)/)
  })

  it('keeps the cloud gate available and explicit', () => {
    const hook = read('.githooks/pre-commit')
    expect(hook).toContain('GitHub Actions')
    expect(read('justfile')).toMatch(
      /^commit-check:\n {4}\{\{ node \}\} scripts\/ts\/check-repo\.ts --coverage$/m,
    )
    expect(read('justfile')).toMatch(/^check-light: check-fast$/m)
  })

  it('rejects mixing the fast and coverage hero modes', () => {
    const result = spawnSync(
      process.execPath,
      ['scripts/ts/check-repo.ts', '--fast', '--coverage'],
      { cwd: root, encoding: 'utf8', timeout: 60_000 },
    )
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('不能同时使用')
  })

  it('runs heavy jobs on main but not on pull requests', () => {
    const workflow = read('.github/workflows/quality.yml')
    for (const job of ['reliability', 'mutation', 'interrupt']) {
      expect(workflow).toMatch(
        new RegExp(`${job}:\\n {4}if: github\\.event_name != 'pull_request'`),
      )
    }
    expect(workflow).toContain('just stability')
    expect(workflow).toContain('just mutation-incremental controlled')
    expect(workflow).toContain('just real-deploy-interrupt')
  })

  it('lets the aggregator skip heavy jobs only on pull requests', () => {
    const workflow = read('.github/workflows/quality.yml')
    const aggregator = workflow.slice(workflow.indexOf('  quality:\n    needs:'))
    expect(aggregator).toContain('HEAVY:')
    expect(aggregator).toContain('if [ "$EVENT" != "pull_request" ]')
    expect(aggregator).toContain('非 PR 运行不得跳过重型门禁')
  })

  it('uploads the artifacts the feedback loop parses', () => {
    const workflow = read('.github/workflows/quality.yml')
    for (const name of [
      'reliability-evidence-attempt-',
      'mutation-evidence-attempt-',
      'full-check-evidence-attempt-',
    ]) {
      expect(workflow).toContain(name)
    }
  })
})

describe('每日重型验证', () => {
  const workflow = read('.github/workflows/heavy-daily.yml')

  it('每天定时运行并保留手动触发', () => {
    expect(workflow).toContain("cron: '23 18 * * *'")
    expect(workflow).toContain('workflow_dispatch:')
  })

  it('逐项执行重型门禁，任一失败都让作业失败', () => {
    for (const id of [
      'coverage',
      'stability',
      'properties',
      'state-machine',
      'scenarios',
      'mutation',
      'interrupt',
    ]) {
      expect(workflow).toContain(`id: ${id}`)
    }
    expect(workflow.match(/continue-on-error: true/g)?.length).toBe(7)
    expect(workflow).toContain('Aggregate heavy outcomes')
    expect(workflow).toContain('exit "$failed"')
  })

  it('给每日重型验证的受控变异留出与质量门禁一致的时间预算', () => {
    const qualityMutation = jobSection(read('.github/workflows/quality.yml'), 'mutation')
    const heavy = jobSection(workflow, 'heavy')
    const qualityBudget = Number(
      qualityMutation.match(/FORGELOOP_MUTATION_TIMEOUT_MINUTES: '(\d+)'/)?.[1],
    )
    const heavyBudget = Number(heavy.match(/FORGELOOP_MUTATION_TIMEOUT_MINUTES: '(\d+)'/)?.[1])
    const heavyTimeout = Number(heavy.match(/timeout-minutes: (\d+)/)?.[1])
    expect(qualityBudget).toBeGreaterThan(0)
    expect(heavyBudget).toBeGreaterThanOrEqual(qualityBudget)
    expect(heavyTimeout).toBeGreaterThan(heavyBudget + 10)
  })

  it('自动获取报告：从本次运行工件生成简报并登记修复任务', () => {
    expect(workflow).toContain('--from-dir .cache/ci-artifacts')
    expect(workflow).toContain('issues: write')
    expect(workflow).toContain('gh issue create')
    expect(workflow).toContain('gh issue comment')
    expect(workflow).toContain('forgeloop:repair-request')
  })

  it('自动修复默认关闭，只产出可评审的 PR，从不自动合并', () => {
    expect(workflow).toContain("vars.ENABLE_AUTO_FIX == 'true'")
    expect(workflow).toContain('gh pr create')
    expect(workflow).not.toMatch(/gh pr merge/)
    expect(workflow).toContain('git push "https://x-access-token:${GH_TOKEN}')
  })

  it('在独立作业中受控构建并导出验证基础镜像，供同轮 heavy 消费', () => {
    const producer = jobSection(workflow, 'verification-base')
    const consumer = jobSection(workflow, 'heavy')
    expect(producer).not.toMatch(/^ {4}if:/m)
    expect(producer).toContain('outputs:\n      attempt: ${{ github.run_attempt }}')
    expect(producer.match(/just verify-image-build/g)).toHaveLength(1)
    expect(producer).toContain('just verify-image-save')
    expect(producer).toContain(
      'cp scripts/docker/verification/base-pin.json reports/verification-base/',
    )
    expect(producer).toMatch(
      /uses: actions\/upload-artifact@[0-9a-f]{40}[^\n]*\n {8}with:\n {10}name: verification-base-\$\{\{ github\.run_attempt \}\}\n {10}path: reports\/verification-base\/\n {10}if-no-files-found: error\n {10}retention-days: 1\n {10}compression-level: 0\n/,
    )
    expect(producer.indexOf('uses: actions/upload-artifact@')).toBeGreaterThan(
      producer.indexOf('just verify-image-build'),
    )
    expect(producer).not.toContain('secrets.')
    expect(producer).not.toContain('continue-on-error')

    expect(consumer).toMatch(/^ {4}needs: verification-base$/m)
    expect(consumer).not.toContain('just verify-image-build')
    expect(consumer).not.toContain('secrets.')
    expect(consumer).toMatch(
      /uses: actions\/download-artifact@[0-9a-f]{40}[^\n]*\n {8}with:\n {10}name: verification-base-\$\{\{ needs\.verification-base\.outputs\.attempt \}\}\n {10}path: reports\/verification-base\n/,
    )
    expect(consumer).toMatch(
      /- name: Verify and load shared base\n {8}run: \|\n {10}cp reports\/verification-base\/base-pin\.json scripts\/docker\/verification\/base-pin\.json\n {10}just verify-image-load reports\/verification-base\/\*\.tar\n/,
    )
    const download = consumer.indexOf('uses: actions/download-artifact@')
    const load = consumer.indexOf('- name: Verify and load shared base')
    const drill = consumer.indexOf('- name: Deployment interruption drill')
    expect(download).toBeGreaterThanOrEqual(0)
    expect(load).toBeGreaterThan(download)
    expect(drill).toBeGreaterThan(load)
    expect(consumer.slice(download, load)).not.toContain('continue-on-error')
    expect(consumer.slice(load, drill)).not.toContain('continue-on-error')
  })

  const outcomeKeys = [
    'COVERAGE',
    'STABILITY',
    'PROPERTIES',
    'STATE_MACHINE',
    'SCENARIOS',
    'MUTATION',
    'INTERRUPT',
  ] as const

  function runAggregate(overrides: Partial<Record<(typeof outcomeKeys)[number], string>> = {}): {
    readonly status: number | null
    readonly summary: string
  } {
    const script = stepScript(workflow, 'Aggregate heavy outcomes')
    const dir = mkdtempSync(join(tmpdir(), 'heavy-outcomes-'))
    const summary = join(dir, 'summary.md')
    const env: NodeJS.ProcessEnv = { ...process.env, GITHUB_STEP_SUMMARY: summary }
    for (const key of outcomeKeys) env[key] = overrides[key] ?? 'success'
    try {
      const result = spawnSync('bash', ['-euo', 'pipefail', '-c', script], {
        cwd: root,
        env,
        encoding: 'utf8',
        timeout: 30_000,
      })
      return { status: result.status, summary: readFileSync(summary, 'utf8') }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it('只有全部必跑项都成功才通过，拒绝 skipped、failure、cancelled 与缺失结果', () => {
    const passing = runAggregate()
    expect(passing.status).toBe(0)
    expect(passing.summary).toContain('| 全量行为 + 逐文件覆盖率 | success |')
    expect(passing.summary).toContain('| 部署中断演练 | success |')

    const allSkipped: Partial<Record<(typeof outcomeKeys)[number], string>> = {}
    for (const key of outcomeKeys) allSkipped[key] = 'skipped'
    expect(runAggregate(allSkipped).status).toBe(1)

    for (const key of outcomeKeys) {
      expect(runAggregate({ [key]: 'skipped' }).status, `${key} skipped 不得通过`).toBe(1)
    }
    expect(runAggregate({ INTERRUPT: 'failure' }).status).toBe(1)
    expect(runAggregate({ INTERRUPT: 'cancelled' }).status).toBe(1)
    expect(runAggregate({ INTERRUPT: '' }).status).toBe(1)
  })

  it('保留原有重型证据，并归档中断演练现场与所消费的基础镜像 pin', () => {
    const consumer = jobSection(workflow, 'heavy')
    const upload = consumer.slice(consumer.indexOf('uses: actions/upload-artifact@'))
    expect(upload).toContain('name: heavy-evidence-attempt-${{ github.run_attempt }}')
    expect(upload).toContain('if-no-files-found: warn')
    expect(upload).toContain('retention-days: 14')
    for (const entry of [
      'packages/forgeloop/coverage/',
      'packages/forgeloop/reports/junit.xml',
      'reports/docker-verification/',
      'reports/m1/',
      'reports/verification-base/base-pin.json',
    ]) {
      expect(upload).toContain(entry)
    }
  })
})

it('shares one pinned image between offline and interruption jobs', () => {
  const workflow = read('.github/workflows/quality.yml')
  expect(workflow.match(/just verify-image-build/g)).toHaveLength(1)
  expect(workflow).toContain('just verify-image-save')
  for (const job of ['e2e', 'interrupt']) {
    const content = workflow.split('  ' + job + ':\n')[1]?.split('\n\n')[0] ?? ''
    expect(content).toContain('needs: verification-base')
    expect(content).toContain('actions/download-artifact@')
    expect(content).toContain('base-pin.json')
    expect(content).toContain('just verify-image-load')
  }
})

it('loads the same checked base in both manually dispatched offline scenarios', () => {
  const workflow = read('.github/workflows/local-full.yml')
  const [producer, consumer = ''] = workflow.split('  isolated-scenarios:')
  expect(producer?.match(/just verify-image-build/g)).toHaveLength(1)
  expect(producer).toContain('just verify-image-save')
  expect(producer).toContain(
    'cp scripts/docker/verification/base-pin.json reports/verification-base/',
  )
  expect(consumer).toContain('needs: verification-base')
  expect(consumer).toContain('target: [m0-loop-e2e, real-deploy-interrupt]')
  expect(consumer).toContain('verification-base-${{ needs.verification-base.outputs.attempt }}')
  expect(consumer).toMatch(
    /actions\/download-artifact@[0-9a-f]{40}[\s\S]+cp reports\/verification-base\/base-pin.json[\s\S]+just verify-image-load[\s\S]+just "\$SCENARIO"/,
  )
  expect(consumer).not.toContain('just verify-image-build')
  expect(consumer).not.toContain('secrets.')
})

it('prepares the local verification base after packing the unchanged release candidate', () => {
  const candidate = read('.github/workflows/release.yml').split('  real-host:')[0] ?? ''
  expect(candidate.match(/just verify-image-build/g)).toHaveLength(1)
  expect(candidate).toMatch(
    /just package[\s\S]+just verify-image-build[\s\S]+FORGELOOP_CANDIDATE_TARBALL="\$\{files\[0\]\}" just e2e/,
  )
  expect(candidate).not.toContain('secrets.')
})

describe('isolated self-upgrade dispatch', () => {
  const workflow = read('.github/workflows/release.yml')
  const self = jobSection(workflow, 'real-self')
  it('requires an explicit opt-in for both stages and prepares the pinned base before model access', () => {
    expect(workflow).toMatch(/dual_upgrade:\n[^\n]*\n +type: boolean\n +default: false/)
    expect(self).toContain('if: inputs.real_self || inputs.dual_upgrade')
    expect(jobSection(workflow, 'real-host')).toContain(
      'if: inputs.real_host && !inputs.dual_upgrade',
    )
    expect(self).toMatch(
      /uses: pnpm\/action-setup@[a-f0-9]{40}[\s\S]+uses: actions\/setup-node@[a-f0-9]{40}[\s\S]+pnpm install --frozen-lockfile/,
    )
    expect(self).toMatch(
      /pnpm install --frozen-lockfile[\s\S]+just verify-image-build[\s\S]+OPENCODE_GO_API_KEY[\s\S]+just real-self-e2e/,
    )
    for (const key of ['SUCCESSOR', 'UPGRADE_CHECK']) {
      expect(self).toContain(
        'FORGELOOP_REAL_SELF_' + key + ": ${{ inputs.dual_upgrade && '1' || '0' }}",
      )
    }
    expect(self.match(/just real-self-e2e/g)).toHaveLength(1)
    expect(self).toContain('vars.ENABLE_REAL_HOST')
    expect(self).toContain('github.event.repository.default_branch')
  })

  const allowed = {
    SELF: 'true',
    RAW_EVIDENCE: 'false',
    PRIVATE_REPO: 'false',
    HOST: 'false',
    GITHUB_RUN_ATTEMPT: '1',
    FORGELOOP_VERIFY_TIMEOUT_SECONDS: '3600',
    ENABLED: 'true',
    GITHUB_REF: 'refs/heads/main',
    DEFAULT_BRANCH: 'main',
  }
  it.each([
    { name: 'authorized first run', env: allowed, code: 0 },
    { name: 'public raw archive', env: { ...allowed, RAW_EVIDENCE: 'true' }, code: 1 },
    {
      name: 'private raw archive',
      env: { ...allowed, RAW_EVIDENCE: 'true', PRIVATE_REPO: 'true' },
      code: 0,
    },
    { name: 'missing timeout', env: { ...allowed, FORGELOOP_VERIFY_TIMEOUT_SECONDS: '' }, code: 1 },
    { name: 'missing opt-in', env: { ...allowed, SELF: 'false' }, code: 1 },
    { name: 'simultaneous host run', env: { ...allowed, HOST: 'true' }, code: 1 },
    { name: 'rerun', env: { ...allowed, GITHUB_RUN_ATTEMPT: '2' }, code: 1 },
    { name: 'disabled switch', env: { ...allowed, ENABLED: '' }, code: 1 },
    { name: 'topic branch', env: { ...allowed, GITHUB_REF: 'refs/heads/topic' }, code: 1 },
  ])('checks authorization for $name', ({ env, code }) => {
    const script = stepScript(self, 'Check real-model authorization')
    const result = spawnSync('bash', ['-c', script], {
      env: { PATH: process.env['PATH'], ...env },
      encoding: 'utf8',
    })
    expect(result.status, result.stderr).toBe(code)
  })
})

it('bounds both paid release paths and leaves the offline candidate unmetered', () => {
  const workflow = read('.github/workflows/release.yml')
  const host = jobSection(workflow, 'real-host')
  const self = jobSection(workflow, 'real-self')
  expect(jobSection(workflow, 'candidate')).not.toContain('FORGELOOP_VERIFY_BATCH')
  expect(host).toMatch(/just verify-image-build[\s\S]+just verify-plugin verify-e2e/)
  expect(host).toContain("FORGELOOP_VERIFY_MAX_STARTS: '2'")
  expect(self).toContain("FORGELOOP_VERIFY_MAX_STARTS: '1'")
  for (const job of [host, self]) {
    expect(job).toContain('FORGELOOP_VERIFY_BATCH: release-${{ github.run_id }}')
    expect(job).toContain('FORGELOOP_VERIFY_TIMEOUT_SECONDS: ${{ inputs.paid_timeout_seconds }}')
    expect(job).toMatch(/GITHUB_RUN_ATTEMPT|github.run_attempt != 1/)
  }
})

describe('paid verification artifact privacy', () => {
  const workflow = read('.github/workflows/release.yml')
  const self = jobSection(workflow, 'real-self')
  it.each(['real-host', 'real-self'])(
    'only publishes named summaries after %s succeeds or fails',
    (job) => {
      const uploads = jobSection(workflow, job).split('- uses: actions/upload-artifact@').slice(1)
      const standard = uploads.filter((step) => step.includes('if: always()\n'))
      expect(standard).toHaveLength(1)
      const paths = standard.flatMap((step) =>
        step
          .split(/\r?\n/u)
          .filter((line) => line.includes('reports/docker-verification/'))
          .map((line) => line.trim()),
      )
      expect(paths).toEqual([
        'reports/docker-verification/*/container.json',
        'reports/docker-verification/*/scenario.json',
        'reports/docker-verification/*/verification-usage.json',
        ...(job === 'real-self'
          ? [
              'reports/docker-verification/*/real-self-e2e.json',
              'reports/docker-verification/*/real-self-stages.jsonl',
            ]
          : []),
      ])
      expect(uploads).toHaveLength(job === 'real-self' ? 2 : 1)
    },
  )
  it('requires an explicit private repository diagnostic request for raw evidence', () => {
    const uploads = self.split('- uses: actions/upload-artifact@').slice(1)
    const raw = uploads.filter((step) => step.includes('real-self-evidence/'))
    expect(raw).toHaveLength(1)
    expect(raw[0]).toContain('if: always() && inputs.evidence && github.event.repository.private')
    expect(self).toContain('RAW_EVIDENCE: ${{ inputs.evidence }}')
    expect(self).toContain('PRIVATE_REPO: ${{ github.event.repository.private }}')
  })
})
