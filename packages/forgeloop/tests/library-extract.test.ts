import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  collectRebuildMaterials,
  orderMaterials,
  redactSecrets,
  type RebuildMaterial,
} from '../src/runtime/library-extract.js'
import { asyncResult } from './support/runtime.js'

function project(): string {
  return mkdtempSync(join(tmpdir(), 'forgeloop-extract-'))
}

function write(root: string, path: string, content: string): void {
  const full = join(root, path)
  mkdirSync(join(full, '..'), { recursive: true })
  writeFileSync(full, content, 'utf8')
}

function git(root: string, args: readonly string[], env: Record<string, string> = {}): void {
  execFileSync('git', [...args], {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: 'ignore',
  })
}

function commit(root: string, date: string, message: string): Promise<void> {
  return asyncResult(() => {
    git(root, ['add', '-A'])
    git(root, ['commit', '-m', message], {
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    })
  })
}

describe('multi-source extraction', () => {
  it('reports only excerpt lines and preserves the complete file digest at a UTF-8 boundary', async () => {
    const root = project()
    write(root, 'src/steps.ts', '甲\r\n乙\r\n丙')
    write(root, 'docs/pay.md', '# 付款\n确认\n结束')
    const { materials } = await collectRebuildMaterials(root, { sourceBytes: 11, docBytes: 14 })
    expect(materials.find((item) => item.kind === 'source')).toMatchObject({
      locator: 'L1-L2（截断）',
      text: '甲\r\n乙\r\n',
      digest: 'sha256:c4a0200a1e79f64108ae2abbade1b47c',
    })
    expect(materials.find((item) => item.kind === 'doc')).toMatchObject({
      locator: '付款 · L1-L2（截断）',
      text: '# 付款\n确',
      digest: 'sha256:ca7a5efd9e9a7388a6229771c14018c8',
    })
  })

  it('leaves complete headings unchanged and does not count a final newline as a source line', async () => {
    const root = project()
    write(root, 'src/steps.ts', '甲\n乙\n')
    write(root, 'guide.md', '# 付款\n')
    const { materials } = await collectRebuildMaterials(root, { sourceBytes: 8, docBytes: 9 })
    expect(materials.find((item) => item.kind === 'source')?.locator).toBe('L1-L2')
    expect(materials.find((item) => item.kind === 'doc')?.locator).toBe('付款')
  })

  it('redacts before bounding a document and omits headings outside the excerpt', async () => {
    const root = project()
    write(root, 'guide.md', 'token = abcdefghijklmnop\n# 标题')
    const { materials } = await collectRebuildMaterials(root, { docBytes: 13 })
    expect(materials[0]).toMatchObject({ text: 'token = ****\n', locator: 'L1-L1（截断）' })
  })

  it('reports a byte budget smaller than a complete code point instead of citing an empty line', async () => {
    const root = project()
    write(root, 'src/steps.ts', '一')
    write(root, 'guide.md', '二')
    const { materials, skipped } = await collectRebuildMaterials(root, {
      sourceBytes: 2,
      docBytes: 2,
    })
    expect(materials).toEqual([])
    expect(skipped).toContain('字节预算不足，跳过：src/steps.ts')
    expect(skipped).toContain('字节预算不足，跳过：guide.md')
  })

  it('retains recent and multiply referenced baseline paths under a tight budget', async () => {
    const root = project()
    git(root, ['init', '-q'])
    write(root, 'src/z-recent.ts', 'changed')
    await commit(root, '2026-11-01T10:00:00Z', 'newer')
    write(root, 'src/a.ts', 'old')
    write(root, 'src/y-shared.ts', 'shared')
    const { materials } = await collectRebuildMaterials(root, {
      source: 'always',
      sourceFiles: 2,
      sourceHints: {
        paths: ['src/a.ts', 'src/y-shared.ts', 'src/y-shared.ts', 'src/z-recent.ts'],
        topics: [],
        categories: [],
      },
    })
    expect(
      materials
        .filter((item) => item.kind === 'source')
        .map((item) => item.ref)
        .sort(),
    ).toEqual(['src/y-shared.ts', 'src/z-recent.ts'])
  })

  it('reserves bounded current source for baseline, changed and classified paths', async () => {
    const root = project()
    git(root, ['init', '-q'])
    write(root, 'src/q-latest.ts', 'export const current=1')
    await commit(root, '2026-10-01T00:00:00Z', 'latest')
    for (const name of ['a', 'b', 'c']) write(root, `docs/${name}.md`, '# doc')
    write(root, 'src/a.ts', 'unrelated')
    write(root, 'src/z-rule.ts', '退款'.repeat(5000))
    write(root, 'src/checkout.ts', 'checkout')
    write(root, 'src/z-cart.ts', 'cart')
    write(root, 'records/report.ts', 'ignored')
    const result = await collectRebuildMaterials(root, {
      source: 'always',
      recordsRoot: join(root, 'records'),
      sourceFiles: 4,
      sourceHints: { paths: ['src/z-rule.ts'], topics: ['checkout'], categories: ['cart'] },
    })
    const source = result.materials.filter((item) => item.kind === 'source')
    expect(source.map((item) => item.ref).sort()).toEqual([
      'src/checkout.ts',
      'src/q-latest.ts',
      'src/z-cart.ts',
      'src/z-rule.ts',
    ])
    expect(
      source.every((item) => Buffer.byteLength(item.text) <= 8000 && !item.text.includes('�')),
    ).toBe(true)
  })

  it('collects docs, acceptance titles and source fallback without touching the library dir', async () => {
    const root = project()
    write(root, 'README.md', '# 订单系统\n\n支持取消。\n')
    write(root, 'docs/product/library/entry.md', '<!-- library\n{}\n-->\n')
    write(
      root,
      'tests/cancel.test.ts',
      "describe('订单取消', () => {\n  it('签收前可以取消', () => {})\n})\n",
    )
    write(root, 'src/cancel.ts', 'export function cancel() {}\n')

    const result = await collectRebuildMaterials(root)

    expect(result.counts.doc).toBe(1)
    expect(result.counts.acceptance).toBe(1)
    expect(result.counts.source).toBe(1)
    expect(result.materials.some((item) => item.ref === 'docs/product/library/entry.md')).toBe(
      false,
    )
    expect(
      result.materials.some((item) => item.kind === 'acceptance' && item.text === '签收前可以取消'),
    ).toBe(true)
  })

  it('uses git history for commit evidence and document times', async () => {
    const root = project()
    write(root, 'docs/guide.md', '# 取消规则\n\n已发货订单可在签收前取消。\n')
    write(root, 'src/cancel.ts', 'export function cancel() {}\n')
    git(root, ['init'])
    await commit(root, '2026-11-01T10:00:00+0800', 'docs: 记录取消规则')

    const result = await collectRebuildMaterials(root)

    const doc = result.materials.find((item) => item.kind === 'doc')
    expect(doc?.time).toBe('2026-11-01')
    const commitMaterial = result.materials.find((item) => item.kind === 'git')
    expect(commitMaterial?.time).toBe('2026-11-01')
    expect(commitMaterial?.text).toContain('记录取消规则')
    expect(result.skipped.some((line) => line.includes('不是 Git 仓库'))).toBe(false)
  })

  it('redacts credentials before materials reach the model', async () => {
    const root = project()
    write(root, 'docs/config.md', '# 配置\n\napi_key = "sk-abcdef1234567890"\n')
    write(root, 'docs/token.md', '# 令牌\n\nAuthorization: Bearer abcdefghijklmnop\n')
    write(root, 'src/app.ts', 'const secret = "sk-abcdef1234567890"\n')

    const result = await collectRebuildMaterials(root)
    for (const material of result.materials) {
      expect(material.text).not.toContain('sk-abcdef1234567890')
      expect(material.text).not.toContain('abcdefghijklmnop')
    }
    expect(result.materials.some((item) => item.text.includes('****'))).toBe(true)
  })

  it('skips source extraction when documents and acceptance cases are sufficient', async () => {
    const root = project()
    write(root, 'docs/a.md', '# A\n\n规则 A。\n')
    write(root, 'docs/b.md', '# B\n\n规则 B。\n')
    write(root, 'docs/c.md', '# C\n\n规则 C。\n')
    write(root, 'src/app.ts', 'export const a = 1\n')

    const result = await collectRebuildMaterials(root)
    expect(result.counts.source).toBe(0)
    expect(result.skipped.some((line) => line.includes('跳过源码取证'))).toBe(true)
  })

  it('reports non-git projects and limits file counts', async () => {
    const root = project()
    for (const name of ['a', 'b', 'c', 'd']) write(root, `docs/${name}.md`, `# ${name}\n`)
    const result = await collectRebuildMaterials(root, { docFiles: 2 })
    expect(result.counts.doc).toBe(2)
    expect(result.skipped.some((line) => line.includes('项目文档超过 2 个'))).toBe(true)
    expect(result.skipped.some((line) => line.includes('不是 Git 仓库'))).toBe(true)
  })

  it('orders materials by time from newest to oldest with unknown last', () => {
    const materials: RebuildMaterial[] = [
      { evidenceId: 'doc:b', kind: 'doc', ref: 'b', locator: '', time: '', digest: '', text: '' },
      {
        evidenceId: 'doc:a',
        kind: 'doc',
        ref: 'a',
        locator: '',
        time: '2026-11-01',
        digest: '',
        text: '',
      },
      {
        evidenceId: 'git:c',
        kind: 'git',
        ref: 'c',
        locator: '',
        time: '2026-11-12',
        digest: '',
        text: '',
      },
      {
        evidenceId: 'acceptance:d',
        kind: 'acceptance',
        ref: 'd',
        locator: '',
        time: '2026-11-12',
        digest: '',
        text: '',
      },
    ]
    expect(orderMaterials(materials).map((item) => item.ref)).toEqual(['d', 'c', 'a', 'b'])
  })

  it('redacts private keys and bearer tokens directly', () => {
    expect(
      redactSecrets('-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----'),
    ).toBe('[已过滤私钥]')
    expect(redactSecrets('Bearer abcdefghijklmnop')).toBe('Bearer ****')
  })

  it('reports a repository without commits as a git read failure', async () => {
    const root = project()
    write(root, 'docs/a.md', '# A\n')
    git(root, ['init'])

    const result = await collectRebuildMaterials(root)
    expect(result.counts.git).toBe(0)
    expect(result.skipped.some((line) => line.includes('Git 记录读取失败'))).toBe(true)
  })

  it('skips oversized documents and source files', async () => {
    const root = project()
    const big = 'x'.repeat(1_100_000)
    write(root, 'docs/big.md', big)
    write(root, 'src/big.ts', big)

    const result = await collectRebuildMaterials(root)
    expect(result.counts.doc).toBe(0)
    expect(result.counts.source).toBe(0)
    expect(result.skipped.some((line) => line.includes('过大的文档'))).toBe(true)
    expect(result.skipped.some((line) => line.includes('过大的源码'))).toBe(true)
  })

  it('limits acceptance titles and git commits', async () => {
    const root = project()
    write(root, 'tests/a.test.ts', "it('一', () => {})\nit('二', () => {})\nit('三', () => {})\n")
    write(root, 'docs/a.md', '# A\n')
    git(root, ['init'])
    await commit(root, '2026-11-01T10:00:00+0800', 'first')
    write(root, 'docs/b.md', '# B\n')
    await commit(root, '2026-11-02T10:00:00+0800', 'second')

    const result = await collectRebuildMaterials(root, { acceptanceTitles: 2, commits: 1 })
    expect(result.counts.acceptance).toBe(2)
    expect(result.counts.git).toBe(1)
    expect(result.skipped.some((line) => line.includes('验收用例超过 2 条'))).toBe(true)
    expect(result.skipped.some((line) => line.includes('Git 提交超过 1 条'))).toBe(true)
  })

  it('uses 全文 for documents without a heading and ignores dependency directories', async () => {
    const root = project()
    write(root, 'notes.md', '没有标题的业务规则。\n')
    write(root, 'node_modules/x.md', '# 依赖文档\n')
    write(root, 'dist/y.md', '# 构建文档\n')

    const result = await collectRebuildMaterials(root)
    expect(result.counts.doc).toBe(1)
    expect(result.materials[0]?.locator).toBe('全文')
    expect(result.materials.some((item) => item.ref.startsWith('node_modules/'))).toBe(false)
    expect(result.materials.some((item) => item.ref.startsWith('dist/'))).toBe(false)
  })

  it('honours explicit limits for every source', async () => {
    const root = project()
    write(root, 'docs/a.md', '# A\n')
    write(root, 'docs/b.md', '# B\n')
    write(root, 'tests/a.test.ts', "it('a', () => {})\n")
    write(root, 'tests/b.test.ts', "it('b', () => {})\n")
    write(root, 'src/a.ts', 'export const a = 1\n')
    write(root, 'src/b.ts', 'export const b = 1\n')

    const result = await collectRebuildMaterials(root, {
      docFiles: 1,
      docBytes: 10,
      acceptanceFiles: 1,
      sourceFiles: 1,
      sourceBytes: 10,
    })
    expect(result.skipped.some((line) => line.includes('项目文档超过 1 个'))).toBe(true)
    expect(result.skipped.some((line) => line.includes('验收用例文件超过 1 个'))).toBe(true)
    expect(result.skipped.some((line) => line.includes('源码文件超过 1 个'))).toBe(true)
    expect(result.counts.source).toBe(1)
  })

  it('skips oversized acceptance files', async () => {
    const root = project()
    write(root, 'tests/big.test.ts', `it('x', () => {})\n${'x'.repeat(1_100_000)}`)

    const result = await collectRebuildMaterials(root)
    expect(result.counts.acceptance).toBe(0)
    expect(result.skipped.some((line) => line.includes('过大的用例文件'))).toBe(true)
  })

  it('returns empty materials when the project path is not a directory', async () => {
    const root = project()
    const file = join(root, 'not-a-directory')
    writeFileSync(file, 'x', 'utf8')

    const result = await collectRebuildMaterials(file)
    expect(result.materials).toEqual([])
    expect(result.skipped.some((line) => line.includes('不是 Git 仓库'))).toBe(true)
  })
})
