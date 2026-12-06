import { describe, expect, it } from 'vitest'
import { supportsMigration } from '../src/client/parts/part-apply-02.js'

describe('项目迁移面板的渲染条件', () => {
  it('Reader 同时提供计划与执行方法时才渲染', () => {
    expect(
      supportsMigration(
        {
          projectMigrationPlan: () => Promise.resolve({}),
          projectMigrationRun: () => Promise.resolve({}),
        },
      ),
    ).toBe(true)
  })

  it('缺少执行方法时不渲染', () => {
    expect(supportsMigration({ projectMigrationPlan: () => Promise.resolve({}) })).toBe(false)
  })

  it('缺少计划方法时不渲染', () => {
    expect(supportsMigration({ projectMigrationRun: () => Promise.resolve({}) })).toBe(false)
  })

  it('两个方法都没有时不渲染', () => {
    expect(supportsMigration({})).toBe(false)
  })

  it('非函数值一律视为不支持', () => {
    expect(
      supportsMigration(
        { projectMigrationPlan: 'x', projectMigrationRun: () => Promise.resolve({}) },
      ),
    ).toBe(false)
  })

  it('非对象输入不渲染', () => {
    expect(supportsMigration(undefined)).toBe(false)
  })
})
