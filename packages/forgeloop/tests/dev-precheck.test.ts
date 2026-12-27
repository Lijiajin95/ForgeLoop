import { expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../../..')

it('runs the repository static gate as the dev precheck before candidate capture', () => {
  const result = spawnSync(process.execPath, ['scripts/ts/dev-precheck.ts'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 1_200_000,
  })
  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
  expect(result.stdout).toContain('[dev-precheck] OK')
  expect(result.stdout).toContain('[check-repo] typecheck')
  expect(result.stdout).toContain('[check-repo] typecheck-tests')
  expect(result.stdout).toContain('[check-repo] contracts')
  expect(result.stdout).toContain('[check-repo] budget')
  expect(result.stdout).not.toContain('[check-repo] test:fast')
}, 1_260_000)
