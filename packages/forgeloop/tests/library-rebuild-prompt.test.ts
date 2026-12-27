import { describe, expect, it } from 'vitest'
import { LIBRARY_REBUILD_PROMPT_VERSION, libraryRebuildPrompt } from '../src/runtime/prompts.js'

describe('library rebuild prompt', () => {
  it('renders materials, library index and the JSON contract', () => {
    const text = libraryRebuildPrompt({
      materials: [
        {
          evidenceId: 'EV-67a46f1fd9b2',
          kind: 'doc',
          ref: 'docs/order.md',
          locator: '取消规则',
          time: '2026-11-01',
          digest: 'sha256:8968cc9af11d9faf9c5cff57239cb184',
          text: '已发货订单在签收前可以取消。',
        },
      ],
      libraryIndex: '- rules.existing｜已有规则｜confirmed',
      batch: 1,
      batches: 2,
    })

    expect(text).toContain('docs/order.md')
    expect(text).toContain('已发货订单在签收前可以取消。')
    expect(text).toContain('2026-11-01')
    expect(text).toContain('sha256:8968cc9af11d9faf9c5cff57239cb184')
    expect(text).toContain('rules.existing')
    expect(text).toContain('"candidates"')
    expect(text).toContain('批次 1/2')
    expect(text).toContain('不要向用户提问')
    expect(text).toContain('evidence')
    expect(text).toContain('至少一条')
    expect(text).toContain('代码是当前事实')
    expect(text).toContain('文档是意图')
    expect(text).toContain('沿用原条目 id')
    expect(text).toContain('不能反推逆命题')
    expect(text).toContain('未确定的边界写入 gaps')
    expect(text).toContain('id 最多 64 个字符')
    expect(text).not.toContain('同主题规则发生变化时用新的 id')

    expect(text).toContain('ref: docs/order.md')
    expect(text).toContain('locator: 取消规则')
    expect(text).toContain('time: 2026-11-01')
    expect(text).toContain('digest: sha256:8968cc9af11d9faf9c5cff57239cb184')
    expect(text).toContain('只返回 evidence_id 和 excerpt')
    expect(text).not.toContain('"locator":')
    expect(text).not.toContain('"ref":')
    expect(text).not.toContain('"digest":')
    expect(LIBRARY_REBUILD_PROMPT_VERSION).toBe('library-rebuild-v4')
  })

  it('renders placeholders when there are no materials or library entries', () => {
    const text = libraryRebuildPrompt({ materials: [], libraryIndex: '', batch: 2, batches: 2 })
    expect(text).toContain('（本批次没有可用证据）')
    expect(text).toContain('（库为空）')
  })

  it('labels evidence fields and omits empty time and digest lines', () => {
    const text = libraryRebuildPrompt({
      materials: [
        {
          evidenceId: 'EV-abc1234',
          kind: 'git',
          ref: 'abc1234',
          locator: 'docs/order.md',
          time: '',
          text: '提交说明',
        },
      ],
      libraryIndex: '',
      batch: 1,
      batches: 1,
    })
    expect(text).toContain('[EV-abc1234] [git]')
    expect(text).toContain('ref: abc1234')
    expect(text).toContain('locator: docs/order.md')
    expect(text).not.toContain('time: ')
    expect(text).not.toContain('digest: ')
  })
})
