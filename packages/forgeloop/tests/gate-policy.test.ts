import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { VERIFICATION_TARGETS } from '../../../scripts/ts/verification-container.ts'

const root = join(import.meta.dirname, '..', '..', '..')

function read(path: string): string {
  return readFileSync(join(root, path), 'utf8')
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

  it('在中断演练前准备并加载受控验证基础镜像', () => {
    const [producer, rest] = workflow.split('  heavy:\n')
    const base = producer?.split('  verification-base:\n')[1] ?? ''
    const heavy = rest?.split('  triage:\n')[0] ?? ''
    expect(base).toContain('runs-on: ubuntu-24.04')
    expect(base.match(/just verify-image-build/g)).toHaveLength(1)
    expect(base).toContain('just verify-image-save')
    expect(base).toContain(
      'cp scripts/docker/verification/base-pin.json reports/verification-base/',
    )
    expect(base).toContain('verification-base-${{ github.run_attempt }}')
    expect(base).toContain('actions/upload-artifact@')
    expect(base).not.toContain('secrets.')
    expect(heavy).toContain('needs: verification-base')
    expect(heavy).toContain('verification-base-${{ needs.verification-base.outputs.attempt }}')
    expect(heavy).toContain(
      'cp reports/verification-base/base-pin.json scripts/docker/verification/base-pin.json',
    )
    expect(heavy).toContain('just verify-image-load reports/verification-base/*.tar')
    expect(heavy.indexOf('just verify-image-load')).toBeLessThan(
      heavy.indexOf('just real-deploy-interrupt'),
    )
    expect(heavy).not.toContain('just verify-image-build')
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
