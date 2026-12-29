import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { protectSelfChecks, selfCheckTargets } from '../../../scripts/ts/real-self-scope.ts'

describe('real self requirement check-script scope', () => {
  it('protects the check script even when the project lists it explicitly', () => {
    const updated = protectSelfChecks(
      JSON.stringify({
        activeRoots: ['packages/', 'scripts/ts/', 'scripts/m1-check.mjs'],
        other: 1,
      }),
    )
    expect(updated).toContain('"activeRoots"')
    expect(updated).toContain('"packages/"')
    expect(updated).not.toContain('"scripts/m1-check.mjs"')
    expect(updated).toContain('"other": 1')
    expect(updated).not.toContain('"scripts/ts/"')
  })

  it('removes the protected gate implementation root so candidates cannot raise their own bar', () => {
    const profiles = protectSelfChecks(
      JSON.stringify({ activeRoots: ['packages/', 'scripts/ts/', 'scripts/ts'] }),
    )
    expect(JSON.parse(profiles)).toEqual({
      activeRoots: ['packages/'],
    })
  })

  it('cannot turn a gate-only profile into an unrestricted empty scope', () => {
    expect(() =>
      protectSelfChecks(JSON.stringify({ activeRoots: ['scripts/', 'justfile', '.githooks/'] })),
    ).toThrow(/文件范围/)
  })

  it('is idempotent and leaves malformed profiles unchanged', () => {
    const once = protectSelfChecks('{"activeRoots":["packages/"]}')
    expect(protectSelfChecks(once)).toBe(once)
    expect(protectSelfChecks('not json')).toBe('not json')
    expect(protectSelfChecks('[]')).toBe('[]')
  })
})

it('runs the original watchdog plus changed or new successor tests even in a clean exported workspace', () => {
  const root = mkdtempSync(join(tmpdir(), 'fl-scope-'))
  try {
    const source = join(root, 'project')
    const candidate = join(root, 'workspace')
    const tests = 'packages/forgeloop/tests'
    for (const base of [source, candidate]) {
      mkdirSync(join(base, tests, 'nested'), { recursive: true })
      writeFileSync(join(base, tests, 'coordinator-stall.test.ts'), 'watchdog')
      writeFileSync(join(base, tests, 'session.test.ts'), 'unchanged')
      writeFileSync(join(base, tests, 'alerts.test.ts'), 'v1')
    }
    expect(selfCheckTargets(candidate, source)).toEqual(['tests/coordinator-stall.test.ts'])
    writeFileSync(join(candidate, tests, 'alerts.test.ts'), 'v2')
    writeFileSync(join(candidate, tests, 'nested/reason.test.ts'), 'four states')
    writeFileSync(join(candidate, tests, 'nested/helper.ts'), 'helper')
    writeFileSync(join(candidate, tests, 'coordinator-stall.test.ts'), 'watchdog v2')
    expect(selfCheckTargets(candidate, source)).toEqual([
      'tests/coordinator-stall.test.ts',
      'tests/alerts.test.ts',
      'tests/nested/reason.test.ts',
    ])
    expect(() => selfCheckTargets(candidate, join(root, 'missing'))).toThrow(/基线/)
    rmSync(join(candidate, tests, 'coordinator-stall.test.ts'))
    expect(() => selfCheckTargets(candidate, source)).toThrow(/coordinator-stall/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
