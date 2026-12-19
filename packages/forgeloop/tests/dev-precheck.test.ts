import { expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

it('runs the cheap dev precheck (token budget + lint) in this repository', () => {
  const root = resolve(import.meta.dirname, '../../..')
  const result = spawnSync(process.execPath, ['scripts/ts/dev-precheck.ts'], {
    cwd: root,
    encoding: 'utf8',
  })

  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
  expect(result.stdout).toContain('[dev-precheck] OK')
})
