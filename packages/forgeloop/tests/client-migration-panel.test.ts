import { describe, expect, it } from 'vitest'
import { supportsMigration } from '../src/client/parts/part-apply-02.js'

/**
 * 面板依赖 DSH 注入的 React runtime，其 h 绑定在 import 时固定，
 * 与其它客户端测试文件并行会互相覆盖；这里验证真正决定是否渲染的守卫函数。
 */
function reader(overrides: Record<string, unknown>): never {
  return overrides as never
}

describe('项目迁移面板的渲染条件', () => {
  it('Reader 同时提供计划与执行方法时才渲染', () => {
    expect(
      supportsMigration(
        reader({
          projectMigrationPlan: () => Promise.resolve({}),
          projectMigrationRun: () => Promise.resolve({}),
        }),
      ),
    ).toBe(true)
  })

  it('缺少执行方法时不渲染', () => {
    expect(supportsMigration(reader({ projectMigrationPlan: () => Promise.resolve({}) }))).toBe(false)
  })

  it('缺少计划方法时不渲染', () => {
    expect(supportsMigration(reader({ projectMigrationRun: () => Promise.resolve({}) }))).toBe(false)
  })

  it('两个方法都没有时不渲染', () => {
    expect(supportsMigration(reader({}))).toBe(false)
  })

  it('非函数值一律视为不支持', () => {
    expect(
      supportsMigration(
        reader({ projectMigrationPlan: 'x', projectMigrationRun: () => Promise.resolve({}) }),
      ),
    ).toBe(false)
  })
})
