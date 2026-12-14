import { expect, it } from 'vitest'
import {
  REQUIREMENT,
  REQUIREMENT_DOC,
  checkSelfRequirement,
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
