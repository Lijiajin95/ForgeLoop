import { describe, expect, it } from 'vitest'
import { approvalActionable } from '../src/client/parts/part-apply-06.js'

describe('approvalActionable', () => {
  it('还没有任务包时不提供批准入口', () => {
    expect(approvalActionable({ planVersion: null })).toBe(false)
    expect(approvalActionable({ planVersion: null, approval: 'stale' })).toBe(false)
  })

  it('有任务包且尚未批准时提供批准入口', () => {
    expect(approvalActionable({ planVersion: 3 })).toBe(true)
    expect(approvalActionable({ planVersion: 3, approval: 'stale' })).toBe(true)
    expect(approvalActionable({ planVersion: 3, approval: 'missing' })).toBe(true)
  })

  it('已批准或已准入后不再重复提供', () => {
    expect(approvalActionable({ planVersion: 3, approval: 'approved' })).toBe(false)
    expect(approvalActionable({ planVersion: 3, approval: 'admitted' })).toBe(false)
  })
})
