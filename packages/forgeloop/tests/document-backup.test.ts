import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { documentBackup } from '../src/cli/document-backup.js'
import { asRecord, parseJsonObject } from '../src/domain/json.js'
import { parseTaxonomy, renderTaxonomy, TAXONOMY_PATH } from '../src/domain/library-taxonomy.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { loadLibraryFromStore, publishLibraryEntry } from '../src/runtime/library-storage.js'
import { diffLibraryVersions } from '../src/runtime/library-history.js'
import { publishStateSnapshot, readStateSnapshot } from '../src/runtime/state-storage.js'

let dir: string
let root: string
let archive: string
let restored: string
let db: Database
const now = '2026-12-25T16:00:00Z'
const body = `<!-- library
{"id":"doc.test","title":"知识库","status":"draft","domain":"design","topics":["设计"],"summary":"目的","source":"code:sample","updatedAt":"2026-12-25"}
-->

第一版
`
const docs = 'projects/alpha/documents'
const database = 'projects/alpha/records.sqlite'
const binary = Buffer.from([0x89, 0x50, 0, 0xff, 0x0a])
const proof = 'attachments/证据/mobile.png'

function file(path: string, content: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

function run(action: string, project = 'alpha') {
  const args = [action, '--project', project, '--archive', archive]
  if (action !== 'verify') args.push('--records-root', action === 'backup' ? root : restored)
  return documentBackup(args)
}

function populate(): void {
  const repo = new Repository(db)
  for (const text of [body, body.replace('第一版', '第二版')]) {
    expect(
      publishLibraryEntry({
        recordsRoot: root,
        repo,
        body: text,
        changedBy: 'fixture',
        changeReason: '新版本',
        now,
      }).ok,
    ).toBe(true)
  }
  expect(
    publishStateSnapshot({
      recordsRoot: root,
      repo,
      snapshotId: 'handoff',
      at: now,
      kind: 'test',
      summary: '历史交接',
      body: '实际状态',
    }).ok,
  ).toBe(true)
  file(join(root, docs, TAXONOMY_PATH), renderTaxonomy({ nodes: [], assignments: [] }))
  file(join(root, docs, proof), binary)
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-doc-backup-'))
  root = join(dir, 'records')
  archive = join(dir, 'documents.json')
  restored = join(dir, 'restored')
  db = Database.open(join(root, database))
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

describe('项目文档备份', () => {
  it('命令行直接执行备份时写入可验证的归档并输出一行 JSON 报告', async () => {
    populate()
    const originalArgv = process.argv
    const output: string[] = []
    const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      output.push(String(chunk))
      return true
    })
    try {
      process.argv = [
        process.execPath,
        fileURLToPath(new URL('../src/cli/document-backup.ts', import.meta.url)),
        'backup',
        '--project',
        'alpha',
        '--records-root',
        root,
        '--archive',
        archive,
      ]
      vi.resetModules()
      await import('../src/cli/document-backup.js')
    } finally {
      process.argv = originalArgv
      write.mockRestore()
      vi.resetModules()
    }
    const report = run('verify')
    expect(report).toMatchObject({
      project: 'alpha',
      entries: 1,
      versions: 2,
      snapshots: 1,
      files: 5,
    })
    expect(report.sha256).toMatch(/^[a-f0-9]{64}$/u)
    expect(output.join('')).toBe(JSON.stringify(report) + '\n')
  })

  it.each(['verify', 'restore'])(
    '%s 拒绝把目录当作归档，保留目录内容且不创建恢复目标',
    (action) => {
      const existing = join(archive, 'keep.txt')
      file(existing, '保留原内容')
      expect(() => run(action)).toThrow(/^备份必须为普通文件$/u)
      expect(readFileSync(existing, 'utf8')).toBe('保留原内容')
      expect(existsSync(restored)).toBe(false)
    },
  )

  it('仅导出项目所属文档，脱离原现场后可验证、恢复、读取版本和状态', () => {
    populate()
    db.handle.exec(
      "INSERT INTO requirements(req_id,project,created_at) VALUES('private-id','alpha','2026-12-25')",
    )
    db.handle.exec("UPDATE library_entries SET reviewed_by='reviewer', reviewed_at='today'")
    for (const path of [
      'projects/alpha/sessions/secret.md',
      'projects/beta/documents/secret.md',
      'library/entries/not.ours/secret.md',
      'state/secret.md',
    ]) {
      file(join(root, path), 'confidential')
    }
    const before = run('backup')
    expect(before).toMatchObject({
      project: 'alpha',
      entries: 1,
      versions: 2,
      snapshots: 1,
      files: 5,
    })
    expect(before.sha256).toMatch(/^[a-f0-9]{64}$/u)
    const json = readFileSync(archive, 'utf8')
    expect(json).not.toMatch(/private-id|secret\.md|confidential|Y29uZmlkZW50aWFs/u)
    db.close()
    rmSync(root, { recursive: true })
    expect(run('verify')).toEqual(before)
    expect(existsSync(restored)).toBe(false)
    expect(run('restore')).toEqual(before)
    expect(readFileSync(join(restored, docs, proof))).toEqual(binary)
    expect(parseTaxonomy(readFileSync(join(restored, docs, TAXONOMY_PATH), 'utf8'))).toEqual({
      nodes: [],
      assignments: [],
    })
    const loaded = Database.open(join(restored, database), { readOnly: true })
    try {
      const repo = new Repository(loaded)
      expect(loaded.prepare('SELECT * FROM requirements').all()).toEqual([])
      expect(repo.libraryStore.byId('doc.test')?.reviewedBy).toBe('reviewer')
      expect(loadLibraryFromStore(restored, repo).entries[0]?.content).toContain('第二版')
      expect(
        diffLibraryVersions({ recordsRoot: restored, repo, id: 'doc.test', from: 1, to: 2 })
          .summary,
      ).toEqual({ added: 1, removed: 1, changed: true })
      expect(readStateSnapshot(restored, repo, 'handoff')).toBe('实际状态')
    } finally {
      loaded.close()
    }
  })

  it('空库支持往返，禁止覆盖备份及已有记录根', () => {
    expect(run('backup')).toMatchObject({ files: 0, entries: 0 })
    expect(() => run('backup')).toThrow()
    mkdirSync(restored)
    expect(() => run('restore')).toThrow()
    file(join(restored, 'keep'), 'keep')
    expect(() => run('restore')).toThrow()
    expect(readFileSync(join(restored, 'keep'), 'utf8')).toBe('keep')
    expect(run('verify')).toMatchObject({ files: 0 })
  })

  it('拒绝错误项目、命令、缺失参数及不正确的目标', () => {
    expect(() => documentBackup([])).toThrow()
    expect(() => run('delete')).toThrow()
    expect(() => run('backup', '../beta')).toThrow()
    expect(() => run('backup', 'none')).toThrow()
    expect(() => documentBackup(['backup', '--archive', archive, '--project', 'alpha'])).toThrow()
    expect(() => documentBackup(['verify', '--project', 'alpha'])).toThrow()
    expect(() =>
      documentBackup([
        'backup',
        '--project',
        'alpha',
        '--archive',
        join(root, 'bad.json'),
        '--records-root',
        root,
      ]),
    ).toThrow()
    run('backup')
    expect(() => run('restore', 'beta')).toThrow()
    expect(existsSync(restored)).toBe(false)
  })

  it('正文缺失或摘要不符时不会生成可用备份，包括旧版本及快照', () => {
    populate()
    const first = new Repository(db).libraryStore.version('doc.test', 1)
    if (!first) throw new Error('缺少测试数据')
    const historical = join(root, first.path)
    file(historical, '已修改')
    expect(() => run('backup')).toThrow()
    file(historical, body)
    const state = join(root, 'state/handoff.md')
    file(state, '未知状态')
    expect(() => run('backup')).toThrow()
    rmSync(state)
    expect(() => run('backup')).toThrow()
    expect(existsSync(archive)).toBe(false)
  })

  it('拒绝损坏的分类索引、版本身份与字节计数', () => {
    populate()
    file(join(root, docs, TAXONOMY_PATH), 'bad taxonomy')
    expect(() => run('backup')).toThrow()
    rmSync(join(root, docs, TAXONOMY_PATH))
    db.handle.exec('UPDATE library_entry_versions SET bytes=0 WHERE version=1')
    expect(() => run('backup')).toThrow(/版本正文/)
    db.handle.exec("UPDATE library_entries SET id='../beta'")
    expect(() => run('backup')).toThrow(/条目标识/)
    expect(existsSync(archive)).toBe(false)
  })

  it('恢复前检查记录根与归档边界', () => {
    const linked = join(dir, 'linked')
    symlinkSync(root, linked, 'junction')
    expect(() =>
      documentBackup([
        'backup',
        '--records-root',
        linked,
        '--project',
        'alpha',
        '--archive',
        archive,
      ]),
    ).toThrow()
    expect(existsSync(archive)).toBe(false)
    run('backup')
    expect(() =>
      documentBackup([
        'restore',
        '--records-root',
        join(linked, 'new'),
        '--project',
        'alpha',
        '--archive',
        archive,
      ]),
    ).toThrow()
    expect(existsSync(join(root, 'new'))).toBe(false)
  })

  it('失去完整版本链及索引时拒绝备份', () => {
    populate()
    db.handle.exec('DELETE FROM library_entry_versions WHERE version=1')
    expect(() => run('backup')).toThrow()
    db.handle.exec('DELETE FROM library_entries')
    expect(() => run('backup')).toThrow()
    expect(existsSync(archive)).toBe(false)
  })

  it('拒绝索引脱节、绝对路径和跨项目引用', () => {
    populate()
    db.prepare('UPDATE system_state_snapshots SET body_path = ?').run(
      join(root, 'state/handoff.md'),
    )
    expect(() => run('backup')).toThrow()
    db.handle.exec(
      "UPDATE system_state_snapshots SET body_path='state/handoff.md';UPDATE library_entry_versions SET path='projects/beta/secret' WHERE version=1",
    )
    expect(() => run('backup')).toThrow()
    db.handle.exec('DELETE FROM library_entry_versions')
    expect(() => run('backup')).toThrow()
    expect(existsSync(archive)).toBe(false)
  })

  it('不沿目录链接、外部硬链接或重定向的恢复根复制数据', () => {
    const outside = join(dir, 'private')
    const linked = join(root, docs)
    file(join(outside, 'secret'), 'do not copy')
    symlinkSync(outside, linked, 'junction')
    expect(() => run('backup')).toThrow()
    rmSync(linked)
    mkdirSync(linked)
    linkSync(join(outside, 'secret'), join(linked, 'file'))
    expect(() => run('backup')).toThrow()
    rmSync(join(linked, 'file'))
    run('backup')
    symlinkSync(outside, restored, 'junction')
    expect(() => run('restore')).toThrow()
    expect(existsSync(join(outside, database))).toBe(false)
  })

  it('拒绝损坏的备份且不残留恢复目录', () => {
    populate()
    run('backup')
    const json = readFileSync(archive, 'utf8')
    writeFileSync(archive, json.replace('新版本', '伪版本'))
    expect(() => run('verify')).toThrow()
    expect(() => run('restore')).toThrow()
    writeFileSync(archive, '{}')
    expect(() => run('verify')).toThrow()
    expect(existsSync(restored)).toBe(false)
  })
})

function alter(mutator: (data: Record<string, unknown>) => void) {
  const wrapper = parseJsonObject(readFileSync(archive, 'utf8'))
  const data = asRecord(wrapper['data'])
  if (!data) throw new Error('缺少归档')
  mutator(data)
  const sha256 = createHash('sha256').update(JSON.stringify(data)).digest('hex')
  writeFileSync(archive, JSON.stringify({ data, sha256 }))
}

describe('归档结构校验', () => {
  it.each([
    '../escape',
    'projects/alpha/documents/../../../escape',
    'projects/beta/documents/file',
    'projects/alpha/documents/..\\escape',
    'projects/alpha/documents/D:evil',
    'projects/alpha/documents/NUL.txt',
    'projects/alpha/documents/dir./x',
    'projects/alpha/records.sqlite',
  ])('拒绝越界或不可移植的条目 %s', (path) => {
    populate()
    run('backup')
    alter((data) => {
      data['files'] = [
        { path, base64: 'YQ==', sha256: createHash('sha256').update('a').digest('hex') },
      ]
    })
    expect(() => run('restore')).toThrow()
    expect(existsSync(restored)).toBe(false)
    expect(existsSync(join(dir, 'escape'))).toBe(false)
  })

  it.each([
    'lost',
    'wrong-hash',
    'not-base64',
    'duplicate',
    'bad-record',
    'wrong-table',
    'unknown-table',
    'malformed',
  ])('拒绝校验和有效但内容不完整的归档 %s', (problem) => {
    populate()
    run('backup')
    alter((data) => {
      const files: unknown = data['files']
      const tables = asRecord(data['tables'])
      if (!Array.isArray(files) || !tables) throw new Error('缺少测试数据')
      const first = asRecord(files[0])
      if (!first) throw new Error('缺少条目')
      if (problem === 'lost') files.splice(0, 1)
      if (problem === 'wrong-hash') first['sha256'] = '0'.repeat(64)
      if (problem === 'not-base64') first['base64'] = '...'
      if (problem === 'duplicate') files.push(first)
      if (problem === 'bad-record') tables['library_entries'] = [{ id: [] }]
      if (problem === 'unknown-table') tables['requirements'] = []
      if (problem === 'wrong-table') tables['library_entries'] = {}
      if (problem === 'malformed') data['files'] = ['invalid']
    })
    expect(() => run('verify')).toThrow()
    expect(() => run('restore')).toThrow()
    expect(existsSync(restored)).toBe(false)
  })
})
