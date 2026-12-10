import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..', '..', '..')

function read(path: string): string {
  return readFileSync(join(root, path), 'utf8')
}

describe('light local gate, heavy cloud gate', () => {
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
    expect(workflow).toContain('just mutation-incremental scope=controlled')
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
