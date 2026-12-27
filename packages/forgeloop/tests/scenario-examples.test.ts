import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { collectRebuildMaterials } from '../src/runtime/library-extract.js'

const roots: string[] = []

function project(): string {
  const root = mkdtempSync(join(tmpdir(), 'forgeloop-scenario-extract-'))
  roots.push(root)
  return root
}

function git(root: string, args: readonly string[]): string {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('rebuild extraction boundary scenarios', () => {
  it('reads a git commit whose body contains the record separator without losing the material', async () => {
    const root = project()
    mkdirSync(join(root, 'docs'), { recursive: true })
    writeFileSync(join(root, 'docs/order.md'), '# 取消规则\n\n签收前可以取消。\n', 'utf8')
    git(root, ['init', '-q'])
    writeFileSync(
      join(root, '.git', 'scenario-message.txt'),
      '订单取消规则\n\n第一段\u0002第二段\n',
      'utf8',
    )
    git(root, ['add', 'docs/order.md'])
    git(root, [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '--cleanup=verbatim',
      '-F',
      join(root, '.git', 'scenario-message.txt'),
    ])
    const head = git(root, ['rev-parse', 'HEAD']).trim()

    const result = await collectRebuildMaterials(root)

    expect(result.counts.git).toBe(1)
    expect(result.counts.doc).toBe(1)
    const material = result.materials.find((item) => item.kind === 'git')
    if (!material) throw new Error('缺少 Git 材料')
    expect(material.ref).toBe(head)
    expect(material.locator).toBe('（无文件变更）')
    expect(material.text).toBe('订单取消规则\n\n第一段')
  })
})
