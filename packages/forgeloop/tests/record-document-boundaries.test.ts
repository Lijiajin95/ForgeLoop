import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { resolveConfig } from '../src/config.js'
import { TAXONOMY_PATH } from '../src/domain/library-taxonomy.js'
import { loadTaxonomy, saveTaxonomy } from '../src/runtime/library-taxonomy.js'
import { readProjectDoc, writeProjectDoc } from '../src/runtime/project-docs.js'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { publishStateSnapshot } from '../src/runtime/state-storage.js'
import { buildTools } from '../src/tools.js'
import { fieldOf, numberFieldOf, requireValue } from './support/runtime.js'

let root = ''
let projectPath = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fl-record-docs-'))
  projectPath = join(root, 'checkout')
  mkdirSync(projectPath)
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

it('rejects a legacy taxonomy redirected outside the checkout when records have no index', () => {
  const config = resolveConfig(
    { project: 'demo', projectPath, recordsRoot: join(root, 'records') },
    projectPath,
  )
  const outside = join(root, 'outside')
  const taxonomy = {
    nodes: [{ id: 'payments', name: 'Payments', scope: '', aliases: [], parent: '' }],
    assignments: [],
  }
  saveTaxonomy(outside, taxonomy)
  expect(loadTaxonomy(outside)).toEqual(taxonomy)
  const location = dirname(join(projectPath, TAXONOMY_PATH))
  mkdirSync(dirname(location), { recursive: true })
  symlinkSync(
    dirname(join(outside, TAXONOMY_PATH)),
    location,
    process.platform === 'win32' ? 'junction' : 'dir',
  )
  expect(() => loadTaxonomy(config)).toThrow('文档路径超出项目目录')
})

it('rejects a directory at the legacy taxonomy location instead of treating it as absent', () => {
  mkdirSync(join(projectPath, TAXONOMY_PATH), { recursive: true })
  expect(() => loadTaxonomy(projectPath)).toThrow('只允许读写普通文件')
})

it('preserves the checkout document when the records directory cannot be created', () => {
  const blocker = join(root, 'occupied')
  const config = resolveConfig(
    { project: 'demo', projectPath, recordsRoot: join(blocker, 'records') },
    projectPath,
  )
  writeFileSync(blocker, 'keep')
  writeFileSync(join(projectPath, 'plan.md'), 'original')
  expect(readProjectDoc(config, 'plan.md')).toMatchObject({ ok: true, content: 'original' })
  expect(writeProjectDoc(config, 'plan.md', 'replacement')).toEqual({
    ok: false,
    reason: '记录目录不可用',
  })
  expect(readFileSync(join(projectPath, 'plan.md'), 'utf8')).toBe('original')
  expect(readFileSync(blocker, 'utf8')).toBe('keep')
})

it('follows snapshot character offsets to the end and rechecks the digest on subsequent reads', async () => {
  const config = resolveConfig(
    { project: 'demo', projectPath, recordsRoot: join(root, 'records') },
    projectPath,
  )
  const runtime = new ForgeLoopRuntime({ config, ctx: {} })
  try {
    const tool = requireValue(
      buildTools(runtime, config).find((item) => item.name === 'forgeloop_system_state'),
    )
    const snapshotId = 'handoff-pages'
    const firstPage = '甲'.repeat(15999) + '\n'
    const lastPage = '乙'.repeat(16000)
    const saved = publishStateSnapshot({
      recordsRoot: config.recordsRoot,
      repo: runtime.repo,
      snapshotId,
      at: '2026-12-10T12:00:00Z',
      kind: 'handoff',
      summary: 'Long handoff',
      body: firstPage + lastPage,
    })
    if (!saved.ok) throw new Error(saved.reason)
    const first = await tool.execute({ snapshot_id: snapshotId }, {})
    expect(first).toMatchObject({
      ok: true,
      data: { snapshotId, content: firstPage, nextOffset: 16000 },
    })
    const offset = numberFieldOf(fieldOf(first, 'data'), 'nextOffset')
    const read = (start: number) => tool.execute({ snapshot_id: snapshotId, offset: start }, {})
    expect(await read(offset)).toMatchObject({
      ok: true,
      data: { snapshotId, content: lastPage, nextOffset: null },
    })
    expect(await read(-3)).toEqual(first)
    expect(await read(15999.9)).toMatchObject({
      ok: true,
      data: { content: '\n' + '乙'.repeat(15999), nextOffset: 31999 },
    })
    expect(await read(31999.7)).toMatchObject({
      ok: true,
      data: { content: '乙', nextOffset: null },
    })
    expect(await read(32000)).toMatchObject({ ok: true, data: { content: '', nextOffset: null } })
    writeFileSync(saved.bodyPath, firstPage + 'changed')
    expect(await read(offset)).toMatchObject({
      ok: false,
      text: '状态快照正文摘要不符：' + snapshotId,
    })
  } finally {
    runtime.close()
  }
})
