import { expect, it } from 'vitest'
import {
  REQUIREMENT,
  REQUIREMENT_DOC,
  checkSelfRequirement,
  publicSelfReport,
} from '../../../scripts/ts/real-self-evidence.ts'

it('accepts the exact FL-001 request recorded in the isolated baseline', () => {
  expect(REQUIREMENT_DOC).toContain(REQUIREMENT)
  expect(REQUIREMENT).toContain('FL-001')
  expect(REQUIREMENT).toContain('packages/forgeloop/src/runtime/coordinator.ts')
  expect(checkSelfRequirement(REQUIREMENT)).toEqual({ source: true, exact: true })
})

it('rejects a substituted source even when the goal is unchanged', () => {
  expect(checkSelfRequirement(REQUIREMENT.replaceAll('FL-001', 'FL-002'))).toEqual({
    source: false,
    exact: false,
  })
})

it('rejects changed instructions even with the original source', () => {
  expect(checkSelfRequirement(REQUIREMENT + '\n扩大范围')).toEqual({ source: true, exact: false })
})

it('failure report excludes raw errors, paths and nested evidence', () => {
  const report = publicSelfReport({
    reqId: 'req-20261215052050-4ac148',
    coordinatorLog: '/secret',
    evidence: { token: 'secret' },
    failures: [
      '执行失败：secret 已尝试多次仍未通过自验，末轮自验退出码 17；现场保留，等待自动重试',
    ],
  })
  expect(report).toEqual({
    mode: 'real-self-e2e',
    reqId: 'req-20261215052050-4ac148',
    failures: ['末轮自验退出码 17'],
  })
})

it('failure report rejects unknown text and malformed identifiers', () => {
  expect(publicSelfReport({ reqId: 'secret', failures: ['末轮自验退出码 1secret'] })).toEqual({
    mode: 'real-self-e2e',
    failures: ['未分类失败'],
  })
})

it('success report retains verified hashes without nested records or arbitrary values', () => {
  const commitSha = 'a'.repeat(40)
  expect(
    publicSelfReport({
      failures: [],
      intentState: 'verified',
      evidence: { token: 'secret' },
      values: { commitSha, buildSha: 'secret', tarball: 'secret' },
    }),
  ).toEqual({ mode: 'real-self-e2e', failures: [], intentState: 'verified', values: { commitSha } })
})

it.each([
  '末轮未产生改动',
  '末轮研发回合未完成',
  '末轮自验无退出码',
  '末轮候选改动为空',
  '末轮读取工作区状态失败',
])('failure report preserves %s', (reason) => {
  expect(
    publicSelfReport({
      failures: [`任务 secret 已尝试多次仍未通过自验，${reason}；现场保留，等待自动重试`],
    }).failures,
  ).toEqual([reason])
})
