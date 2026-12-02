import { describe, expect, it } from 'vitest'
import { waitPrimitiveIssues } from '../src/domain/wait-primitives.js'

function contract(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    scan_root: 'src/runtime',
    sites: [
      {
        file: 'coordinator.ts',
        kind: 'setInterval',
        count: 2,
        purpose: '调度',
        bound: '每次只做一次有界 tick',
      },
      {
        file: 'ci-gate.ts',
        kind: 'sleep-loop',
        count: 1,
        purpose: 'CI 轮询',
        bound: '截止时间 900 秒',
      },
    ],
    ...overrides,
  }
}

function sources(overrides: Record<string, string> = {}): Map<string, string> {
  return new Map(
    Object.entries({
      'coordinator.ts': 'const a = setInterval(fn, 1)\nconst b = setInterval(fn, 2)\n',
      'ci-gate.ts': 'await deps.sleep(ms)\n',
      ...overrides,
    }),
  )
}

describe('wait primitives contract', () => {
  it('accepts registered polling sites with matching counts', () => {
    expect(waitPrimitiveIssues(contract(), sources())).toEqual([])
  })

  it('rejects an unregistered setInterval', () => {
    const issues = waitPrimitiveIssues(
      contract(),
      sources({ 'new-timer.ts': 'const t = setInterval(fn, 1000)\n' }),
    )
    expect(issues).toEqual(['wait_primitives 未登记的轮询点：new-timer.ts 有 1 个 setInterval'])
  })

  it('rejects a count that no longer matches the source', () => {
    const issues = waitPrimitiveIssues(
      contract(),
      sources({ 'coordinator.ts': 'const a = setInterval(fn, 1)\n' }),
    )
    expect(issues).toEqual(['wait_primitives coordinator.ts 的 setInterval 登记为 2 个，实际 1 个'])
  })

  it('rejects a registered file that does not exist', () => {
    const issues = waitPrimitiveIssues(
      contract(),
      new Map([['coordinator.ts', 'const a = setInterval(fn, 1)\nconst b = setInterval(fn, 2)\n']]),
    )
    expect(issues).toEqual(['wait_primitives 登记的文件不存在：ci-gate.ts'])
  })

  it('requires a purpose and a bound on every site', () => {
    const issues = waitPrimitiveIssues(
      contract({
        sites: [{ file: 'coordinator.ts', kind: 'setInterval', count: 2, purpose: '', bound: '' }],
      }),
      sources(),
    )
    expect(issues).toEqual([
      'wait_primitives.sites[0].purpose 不能为空',
      'wait_primitives.sites[0].bound 不能为空',
    ])
  })

  it('rejects an unknown kind and a non-positive count', () => {
    const issues = waitPrimitiveIssues(
      contract({ sites: [{ file: 'a.ts', kind: 'timer', count: 0 }] }),
      new Map(),
    )
    expect(issues).toEqual([
      'wait_primitives.sites[0].kind 只能是 setInterval、sleep-loop，实际 "timer"',
      'wait_primitives.sites[0].count 必须是正整数',
      'wait_primitives.sites[0].purpose 不能为空',
      'wait_primitives.sites[0].bound 不能为空',
    ])
  })

  it('rejects a duplicated site', () => {
    const site = {
      file: 'coordinator.ts',
      kind: 'setInterval',
      count: 2,
      purpose: '调度',
      bound: '有界',
    }
    const issues = waitPrimitiveIssues(contract({ sites: [site, { ...site }] }), sources())
    expect(issues).toEqual(['wait_primitives 重复登记：coordinator.ts setInterval'])
  })

  it('rejects a sleep-loop site whose source has no sleep call', () => {
    const issues = waitPrimitiveIssues(
      contract(),
      sources({ 'ci-gate.ts': 'while (true) { await tick() }\n' }),
    )
    expect(issues).toEqual(['wait_primitives ci-gate.ts 登记为 sleep-loop，但源码没有 sleep 调用'])
  })

  it('rejects a malformed contract', () => {
    expect(waitPrimitiveIssues(null, sources())).toEqual(['wait_primitives 必须是对象'])
    expect(waitPrimitiveIssues({ scan_root: '', sites: [] }, sources())).toEqual([
      'wait_primitives.scan_root 不能为空',
      'wait_primitives.sites 至少要登记一个等待点',
    ])
    expect(waitPrimitiveIssues({ scan_root: 'src', sites: [null] }, new Map())).toEqual([
      'wait_primitives.sites[0] 必须是对象',
    ])
    expect(
      waitPrimitiveIssues(
        { scan_root: 'src', sites: [{ file: '', kind: 'setInterval', count: 1 }] },
        new Map(),
      ),
    ).toEqual([
      'wait_primitives.sites[0].file 不能为空',
      'wait_primitives.sites[0].purpose 不能为空',
      'wait_primitives.sites[0].bound 不能为空',
    ])
    expect(
      waitPrimitiveIssues(
        { scan_root: 'src', sites: [{ file: 'a.ts', kind: 'setInterval', count: '1' }] },
        new Map(),
      ),
    ).toEqual([
      'wait_primitives.sites[0].count 必须是正整数',
      'wait_primitives.sites[0].purpose 不能为空',
      'wait_primitives.sites[0].bound 不能为空',
    ])
  })
})
