import { describe, expect, it } from 'vitest'
import { planFor, summarizePlan, splitByHeadings } from '../src/domain/migration-plan.js'

describe('迁移去向判定', () => {
  it('需求库条目源文件进需求库', () => {
    expect(planFor('docs/product/library/rules.input-triage.md')).toMatchObject({
      toLibrary: true,
      toState: false,
    })
  })

  it('分类索引作为结构化资料迁移', () => {
    expect(planFor('docs/product/library-index.md')).toMatchObject({
      toLibrary: false,
      toArchive: true,
    })
  })

  it.each(['docs/product/library/README.md', 'docs/README.md', 'README.zh-CN.md'])(
    '把旧版说明 %s 作为归档保留',
    (path) => {
      expect(planFor(path)).toEqual({
        path,
        toLibrary: false,
        toState: false,
        toArchive: true,
        reason: '旧版说明',
      })
    },
  )

  it('区分仓库入口、旧版说明和需要发布的条目', () => {
    const plans = [
      'README.md',
      'docs\\product\\library\\README.md',
      'docs/product/library/design.md',
    ].map(planFor)
    expect(summarizePlan(plans)).toEqual({
      total: 3,
      toLibrary: 1,
      toState: 0,
      toArchive: 1,
      skipped: 1,
    })
    expect(plans[1]?.path).toBe('docs/product/library/README.md')
  })

  it('验证与运维记录进状态域', () => {
    expect(planFor('docs/verification/status.md')).toMatchObject({
      toLibrary: false,
      toState: true,
    })
    expect(planFor('docs/ops/incident-2026-12.md').toState).toBe(true)
  })

  it('源码不迁移', () => {
    const plan = planFor('packages/forgeloop/src/tools.ts')
    expect(plan.toLibrary).toBe(false)
    expect(plan.toState).toBe(false)
    expect(plan.reason).toContain('源码')
  })

  it('普通项目文档进需求库', () => {
    expect(planFor('CONTEXT.md').toLibrary).toBe(true)
    expect(planFor('docs/development/architecture.md').toLibrary).toBe(true)
  })

  it('非文档不迁移', () => {
    expect(planFor('docs/product/assets/a.png').toState).toBe(false)
    expect(planFor('package.json').toLibrary).toBe(false)
  })

  it('反斜杠路径按正斜杠处理', () => {
    expect(planFor('docs\\verification\\status.md').toState).toBe(true)
  })

  it('仓库约束文件不迁移', () => {
    for (const file of ['AGENTS.md', 'CONTRIBUTING.md', 'README.md']) {
      const plan = planFor(file)
      expect(plan.toLibrary).toBe(false)
      expect(plan.toState).toBe(false)
      expect(plan.reason).toContain('留在仓库')
    }
  })

  it('Agent 技能包不迁移', () => {
    const plan = planFor('.agents/skills/frontend-design/SKILL.md')
    expect(plan.toLibrary).toBe(false)
    expect(plan.reason).toContain('留在仓库')
  })

  it('统计三类数量', () => {
    const counts = summarizePlan([
      planFor('docs/a.md'),
      planFor('docs/verification/b.md'),
      planFor('packages/c.ts'),
    ])
    expect(counts).toEqual({ toLibrary: 1, toState: 1, toArchive: 0, skipped: 1, total: 3 })
  })
})

describe('超限正文按标题切分', () => {
  it('未超限时原样返回', () => {
    expect(splitByHeadings('# 标题\n\n正文', 1000)).toEqual(['# 标题\n\n正文'])
  })

  it('超限时按二级标题切成多段', () => {
    const section = '## 小节\n\n' + 'x'.repeat(300)
    const body = section + '\n\n' + section + '\n\n' + section
    const chunks = splitByHeadings(body, 700)
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) expect(Buffer.byteLength(chunk, 'utf8')).toBeLessThan(1600)
  })

  it('切分后不丢内容', () => {
    const sections = ['## 甲\n\n内容甲', '## 乙\n\n内容乙', '## 丙\n\n内容丙']
    const body = sections.join('\n\n')
    const chunks = splitByHeadings(body, 40)
    const joined = chunks.join('\n')
    for (const marker of ['内容甲', '内容乙', '内容丙']) expect(joined).toContain(marker)
  })

  it('无标题可切时返回整段', () => {
    const body = 'y'.repeat(500)
    expect(splitByHeadings(body, 100)).toEqual([body])
  })
})
