import { describe, expect, it } from 'vitest'
import { diffLines, renderLineDiff, summarizeDiff } from '../src/domain/library-diff.js'

describe('逐行差异', () => {
  it('相同文本没有差异行', () => {
    const rows = diffLines('甲\n乙', '甲\n乙')
    expect(rows.every((row) => row.kind === 'same')).toBe(true)
  })

  it('新增行标记为 add', () => {
    const rows = diffLines('甲', '甲\n乙')
    expect(rows.some((row) => row.kind === 'add' && row.text === '乙')).toBe(true)
  })

  it('删除行标记为 del', () => {
    const rows = diffLines('甲\n乙', '甲')
    expect(rows.some((row) => row.kind === 'del' && row.text === '乙')).toBe(true)
  })

  it('改动行同时给出删除与新增', () => {
    const rows = diffLines('甲', '丙')
    expect(rows.filter((row) => row.kind === 'del').length).toBe(1)
    expect(rows.filter((row) => row.kind === 'add').length).toBe(1)
  })

  it('保留相对顺序：删除在新增之前', () => {
    const rows = diffLines('甲\n乙', '甲\n丙')
    const delIndex = rows.findIndex((row) => row.kind === 'del')
    const addIndex = rows.findIndex((row) => row.kind === 'add')
    expect(delIndex).toBeLessThan(addIndex)
  })

  it('空到空无行', () => {
    expect(diffLines('', '')).toEqual([])
  })
})

describe('差异摘要', () => {
  it('统计新增与删除行数', () => {
    const rows = diffLines('甲\n乙', '甲\n丙')
    const summary = summarizeDiff(rows)
    expect(summary.added).toBe(1)
    expect(summary.removed).toBe(1)
    expect(summary.changed).toBe(true)
  })

  it('无差异时 changed 为 false', () => {
    expect(summarizeDiff(diffLines('甲', '甲')).changed).toBe(false)
  })
})

describe('差异渲染', () => {
  it('按前缀区分增删', () => {
    const text = renderLineDiff(diffLines('甲', '丙'))
    expect(text).toContain('- 甲')
    expect(text).toContain('+ 丙')
  })

  it('相同行带空格前缀', () => {
    const text = renderLineDiff(diffLines('甲', '甲'))
    expect(text).toContain('  甲')
  })
})
